import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseManifest, parseUpdateConfig } from "../../apps/desktop/src/main/update/manifest.ts";
import { verifyUpdateSignature } from "../../apps/desktop/src/main/update/signature.ts";
import { buildManifest } from "./build-manifest.mjs";
import { loadPrivateKey, publicKeyBase64, releaseFileNames, sha512File, signDigest } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const FEED = "https://seastick.github.io/0rqestra-realeases";
const DOWNLOADS = "https://github.com/OWNER/REPO/releases/download";

// Child processes get the real environment (Windows needs it) minus anything that steers the scripts.
function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const name of ["UPDATE_SIGNING_PRIVATE_KEY", "UPDATE_SIGNING_PRIVATE_KEY_PASSWORD", "RELEASES_PAGES_URL", "DOWNLOAD_BASE", "COMMERCIAL_SUPABASE_URL", "COMMERCIAL_SUPABASE_PUBLISHABLE_KEY"]) {
    if (!(name in extra)) delete env[name];
  }
  return env;
}

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-test-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function newKey(passphrase) {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({
    format: "pem",
    type: "pkcs8",
    ...(passphrase ? { cipher: "aes-256-cbc", passphrase } : {}),
  });
  return { pem, publicKey: publicKeyBase64(privateKey) };
}

// A signed release file set, as the build and publish jobs produce it.
async function releaseSet(version, key) {
  const names = releaseFileNames(version);
  for (const [name, content] of [
    [names.windows, "windows installer"],
    [names.macUpdate, "mac update"],
    [names.macDmg, "mac disk image"],
  ]) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  for (const name of [names.windows, names.macUpdate]) {
    const file = path.join(dir, name);
    fs.writeFileSync(`${file}.sig`, `${signDigest(loadPrivateKey(key.pem), version, await sha512File(file))}\n`);
  }
  return names;
}

describe("update signing, checked against the app's verifier", () => {
  it("a file signed by the release script is accepted by the app", async () => {
    const key = newKey();
    const names = await releaseSet("1.2.3", key);
    const file = path.join(dir, names.windows);
    const signature = fs.readFileSync(`${file}.sig`, "utf8");
    expect(verifyUpdateSignature(key.publicKey, "1.2.3", await sha512File(file), signature)).toBe(true);
  });

  it("the app rejects another version, another file, and another key", async () => {
    const key = newKey();
    const names = await releaseSet("1.2.3", key);
    const file = path.join(dir, names.windows);
    const signature = fs.readFileSync(`${file}.sig`, "utf8");
    const digest = await sha512File(file);
    expect(verifyUpdateSignature(key.publicKey, "1.2.4", digest, signature)).toBe(false);
    expect(verifyUpdateSignature(key.publicKey, "1.2.3", await sha512File(path.join(dir, names.macUpdate)), signature)).toBe(false);
    expect(verifyUpdateSignature(newKey().publicKey, "1.2.3", digest, signature)).toBe(false);
    expect(verifyUpdateSignature("", "1.2.3", digest, signature)).toBe(false);
    expect(verifyUpdateSignature(key.publicKey, "1.2.3", digest, "")).toBe(false);
  });

  it("loads a key given as PEM, as base64 of PEM, or password protected", () => {
    const plain = newKey();
    expect(publicKeyBase64(loadPrivateKey(plain.pem))).toBe(plain.publicKey);
    expect(publicKeyBase64(loadPrivateKey(Buffer.from(plain.pem).toString("base64")))).toBe(plain.publicKey);
    const locked = newKey("secret");
    expect(publicKeyBase64(loadPrivateKey(locked.pem, "secret"))).toBe(locked.publicKey);
    expect(() => loadPrivateKey(locked.pem)).toThrow();
    expect(() => loadPrivateKey("")).toThrow(/missing/);
  });
});

describe("build-manifest", () => {
  it("writes a manifest the app accepts, with signatures that verify", async () => {
    const key = newKey();
    const names = await releaseSet("0.3.0", key);
    const { manifest, page } = buildManifest({ channel: "stable", version: "0.3.0", filesDir: dir, notes: "- Fix", downloadBase: DOWNLOADS });
    const parsed = parseManifest(JSON.stringify(manifest), DOWNLOADS);
    expect(parsed.version).toBe("0.3.0");
    expect(parsed.notes).toBe("- Fix");
    expect(Object.keys(parsed.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "windows-x86_64"]);
    expect(parsed.platforms["windows-x86_64"].url).toBe(`${DOWNLOADS}/v0.3.0/${names.windows}`);
    expect(parsed.platforms["darwin-aarch64"]).toEqual(parsed.platforms["darwin-x86_64"]);
    const digest = await sha512File(path.join(dir, names.macUpdate));
    expect(verifyUpdateSignature(key.publicKey, "0.3.0", digest, parsed.platforms["darwin-aarch64"].signature)).toBe(true);
    expect(page).toContain(`href="${DOWNLOADS}/v0.3.0/${names.windows}"`);
    expect(page).toContain(`href="${DOWNLOADS}/v0.3.0/${names.macDmg}"`);
  });

  it("points a test release at its own test-v tag", async () => {
    await releaseSet("0.3.0", newKey());
    const { manifest } = buildManifest({ channel: "test", version: "0.3.0", filesDir: dir, notes: "", downloadBase: DOWNLOADS });
    expect(manifest.platforms["windows-x86_64"].url.startsWith(`${DOWNLOADS}/test-v0.3.0/`)).toBe(true);
    expect(manifest.notes).toBe("Improvements and fixes.");
    expect(() => parseManifest(JSON.stringify(manifest), DOWNLOADS)).not.toThrow();
  });

  it("refuses an incomplete file set", async () => {
    const names = await releaseSet("0.3.0", newKey());
    fs.rmSync(path.join(dir, `${names.macUpdate}.sig`));
    expect(() => buildManifest({ channel: "stable", version: "0.3.0", filesDir: dir, notes: "", downloadBase: DOWNLOADS })).toThrow(
      /Missing release file/,
    );
  });
});

describe("release scripts", () => {
  // A copy of the two files the scripts edit, so the real ones are never touched.
  function fakeRepo(publicKey) {
    const desktop = path.join(dir, "apps/desktop");
    fs.mkdirSync(desktop, { recursive: true });
    fs.copyFileSync(path.join(here, "../../apps/desktop/package.json"), path.join(desktop, "package.json"));
    fs.writeFileSync(
      path.join(desktop, "update-config.json"),
      JSON.stringify({ channel: "stable", feedUrl: FEED, downloadBase: DOWNLOADS, publicKey }),
    );
    const read = (name) => JSON.parse(fs.readFileSync(path.join(desktop, name), "utf8"));
    return { read };
  }
  const prepare = (...args) =>
    spawnSync(process.execPath, [path.join(here, "prepare-release.mjs"), ...args, dir], { encoding: "utf8", env: childEnv() });

  it("prepare-release sets only the version for stable", () => {
    const repo = fakeRepo("key");
    const before = repo.read("package.json");
    expect(prepare("stable", "0.4.0").status).toBe(0);
    expect(repo.read("package.json")).toEqual({ ...before, version: "0.4.0" });
    expect(repo.read("update-config.json")).toEqual({ channel: "stable", feedUrl: FEED, downloadBase: DOWNLOADS, publicKey: "key" });
  });

  it("prepare-release gives a test build its own name, app id, and update address", () => {
    const repo = fakeRepo("key");
    const before = repo.read("package.json");
    expect(prepare("test", "0.4.1").status).toBe(0);
    const after = repo.read("package.json");
    expect(after.version).toBe("0.4.1");
    // Its own package name gives it its own install folder and user-data folder.
    expect(after.name).toBe(`${before.name}-updatertest`);
    expect(after.name).not.toBe(before.name);
    expect(after.build.appId).toBe(`${before.build.appId}.updatertest`);
    expect(after.build.productName).toBe(`${before.build.productName} Updater Test`);
    expect(after.build.nsis.shortcutName).toBe("Orqestra Dev Updater Test");
    expect(repo.read("update-config.json")).toEqual({ channel: "test", feedUrl: `${FEED}/test`, downloadBase: DOWNLOADS, publicKey: "key" });
    expect(parseUpdateConfig(JSON.stringify(repo.read("update-config.json")))).not.toBeNull();
  });

  it("prepare-release makes the customer app Orqestra with its own identity, data and updates", () => {
    const repo = fakeRepo("key");
    const desktop = path.join(dir, "apps/desktop");
    fs.writeFileSync(path.join(desktop, "app-flavor.json"), JSON.stringify({ flavor: "dev", name: "Orqestra Dev", appUserModelId: "dev.orqestra.desktop" }));
    fs.writeFileSync(path.join(desktop, "teams-config.json"), JSON.stringify({ supabaseUrl: "https://dev.supabase.co", publishableKey: "dev" }));
    const before = repo.read("package.json");
    const run = spawnSync(process.execPath, [path.join(here, "prepare-release.mjs"), "commercial", "0.5.0", dir], { encoding: "utf8", env: childEnv({ COMMERCIAL_SUPABASE_URL: "https://shop123.supabase.co", COMMERCIAL_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" }) });
    expect(run.status).toBe(0);
    const after = repo.read("package.json");
    expect(after.name).toBe(`${before.name}-commercial`);
    expect(after.build.appId).toBe("app.orqestra.desktop");
    expect(after.build.productName).toBe("Orqestra");
    // Windows shortcuts and the uninstall entry: "Orqestra", never Orqestra Dev's name.
    expect(after.build.nsis).toMatchObject({ shortcutName: "Orqestra", uninstallDisplayName: "Orqestra ${version}" });
    expect(repo.read("update-config.json")).toEqual({ channel: "commercial", feedUrl: `${FEED}/commercial`, downloadBase: DOWNLOADS, publicKey: "key" });
    // The installed app must accept what the release wrote, or it never checks for updates ("Installed app only").
    expect(parseUpdateConfig(JSON.stringify(repo.read("update-config.json")))).toEqual(repo.read("update-config.json"));
    expect(repo.read("app-flavor.json")).toEqual({ flavor: "commercial", name: "Orqestra", appUserModelId: "app.orqestra.desktop" });
  });

  it("prepare-release refuses to build the customer app without its own backend, or with Dev's", () => {
    fakeRepo("key");
    const desktop = path.join(dir, "apps/desktop");
    fs.writeFileSync(path.join(desktop, "app-flavor.json"), "{}");
    const dev = JSON.stringify({ supabaseUrl: "https://dev.supabase.co", publishableKey: "dev" });
    fs.writeFileSync(path.join(desktop, "teams-config.json"), dev);
    const build = (env) => spawnSync(process.execPath, [path.join(here, "prepare-release.mjs"), "commercial", "0.5.0", dir], { encoding: "utf8", env: childEnv(env) });
    expect(build({}).status).toBe(1);
    expect(build({ COMMERCIAL_SUPABASE_URL: "https://dev.supabase.co/", COMMERCIAL_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" }).status).toBe(1);
    expect(build({ COMMERCIAL_SUPABASE_URL: "https://wlwspolislzdkdqukdfd.supabase.co", COMMERCIAL_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" }).status).toBe(1);
    expect(build({ COMMERCIAL_SUPABASE_URL: "https://shop123.supabase.co", COMMERCIAL_SUPABASE_PUBLISHABLE_KEY: "sb_secret_x" }).status).toBe(1);
    expect(fs.readFileSync(path.join(desktop, "teams-config.json"), "utf8")).toBe(dev);
  });

  it("prepare-release gives the customer app its own backend when one is set", () => {
    fakeRepo("key");
    const desktop = path.join(dir, "apps/desktop");
    fs.writeFileSync(path.join(desktop, "app-flavor.json"), "{}");
    fs.writeFileSync(path.join(desktop, "teams-config.json"), JSON.stringify({ supabaseUrl: "https://dev.supabase.co", publishableKey: "dev" }));
    const run = spawnSync(process.execPath, [path.join(here, "prepare-release.mjs"), "commercial", "0.5.0", dir], { encoding: "utf8", env: childEnv({ COMMERCIAL_SUPABASE_URL: "https://shop123.supabase.co", COMMERCIAL_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" }) });
    expect(run.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(desktop, "teams-config.json"), "utf8"))).toEqual({ supabaseUrl: "https://shop123.supabase.co", publishableKey: "sb_publishable_x" });
  });

  it("prepare-release reads the customer backend from the repository when no variables are set, and still refuses Dev's", () => {
    fakeRepo("key");
    const desktop = path.join(dir, "apps/desktop");
    fs.writeFileSync(path.join(desktop, "app-flavor.json"), "{}");
    fs.writeFileSync(path.join(desktop, "teams-config.json"), JSON.stringify({ supabaseUrl: "https://dev.supabase.co", publishableKey: "dev" }));
    fs.mkdirSync(path.join(dir, "tools/releasing"), { recursive: true });
    const backend = (value) => fs.writeFileSync(path.join(dir, "tools/releasing/commercial-backend.json"), JSON.stringify(value));
    const build = (env = {}) => spawnSync(process.execPath, [path.join(here, "prepare-release.mjs"), "commercial", "0.5.0", dir], { encoding: "utf8", env: childEnv(env) });
    backend({ supabaseUrl: "https://wlwspolislzdkdqukdfd.supabase.co", publishableKey: "sb_publishable_x" });
    expect(build().status).toBe(1);
    backend({ supabaseUrl: "https://shop123.supabase.co/", publishableKey: "sb_publishable_x" });
    expect(build().status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(desktop, "teams-config.json"), "utf8"))).toEqual({ supabaseUrl: "https://shop123.supabase.co", publishableKey: "sb_publishable_x" });
    // The repository variables win over the file.
    expect(build({ COMMERCIAL_SUPABASE_URL: "https://other9.supabase.co", COMMERCIAL_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_y" }).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(desktop, "teams-config.json"), "utf8")).supabaseUrl).toBe("https://other9.supabase.co");
  });

  it("prepare-release gives the customer app its own Live Sync server and never Dev's", () => {
    fakeRepo("key");
    const desktop = path.join(dir, "apps/desktop");
    fs.writeFileSync(path.join(desktop, "app-flavor.json"), "{}");
    const dev = JSON.stringify({ supabaseUrl: "https://dev.supabase.co", publishableKey: "dev", liveUrl: "wss://201-79-3-175.sslip.io" });
    const build = (env) => {
      fs.writeFileSync(path.join(desktop, "teams-config.json"), dev);
      return spawnSync(process.execPath, [path.join(here, "prepare-release.mjs"), "commercial", "0.5.0", dir], { encoding: "utf8", env: childEnv({ COMMERCIAL_SUPABASE_URL: "https://shop123.supabase.co", COMMERCIAL_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x", ...env }) });
    };
    const written = () => JSON.parse(fs.readFileSync(path.join(desktop, "teams-config.json"), "utf8"));
    // Without one, the customer app has no Live Sync (and never Dev's).
    expect(build({}).status).toBe(0);
    expect(written()).toEqual({ supabaseUrl: "https://shop123.supabase.co", publishableKey: "sb_publishable_x" });
    expect(build({ COMMERCIAL_LIVE_URL: "wss://commercial.201-79-3-175.sslip.io" }).status).toBe(0);
    expect(written()).toEqual({ supabaseUrl: "https://shop123.supabase.co", publishableKey: "sb_publishable_x", liveUrl: "wss://commercial.201-79-3-175.sslip.io" });
    for (const bad of ["wss://201-79-3-175.sslip.io", "wss://201-79-3-175.sslip.io/v1/live", "ws://live.example.com", "https://live.example.com", "wss://live.example.com/?t=1", "wss://u:p@live.example.com"]) {
      expect(build({ COMMERCIAL_LIVE_URL: bad }).status).toBe(1);
    }
  });

  it("prepare-release refuses to build without a public key or with bad arguments", () => {
    fakeRepo("");
    expect(prepare("stable", "0.4.0").status).toBe(1);
    expect(prepare("beta", "0.4.0").status).toBe(2);
    expect(prepare("stable", "0.4").status).toBe(2);
  });

  it("sign-update refuses a key that does not match the app's public key", () => {
    // The repository's own update-config.json decides; a fresh random key can never match it.
    const result = spawnSync(process.execPath, [path.join(here, "sign-update.mjs"), "--check"], {
      encoding: "utf8",
      env: childEnv({ UPDATE_SIGNING_PRIVATE_KEY: newKey().pem }),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/publicKey|does not match/);
  });

  it("generate-update-key writes a usable key and never overwrites one", () => {
    const out = path.join(dir, "update.key");
    const script = path.join(here, "generate-update-key.mjs");
    const stdout = execFileSync(process.execPath, [script, out], { encoding: "utf8", env: childEnv() });
    const printed = stdout.trim().split("\n").at(-1);
    expect(publicKeyBase64(loadPrivateKey(fs.readFileSync(out, "utf8")))).toBe(printed);
    expect(spawnSync(process.execPath, [script, out], { env: childEnv() }).status).toBe(1);
  });
});
