#!/usr/bin/env node
// Sets the release version and the channel identity before a release build.
//   node tools/releasing/prepare-release.mjs <stable|test|commercial> <X.Y.Z> [repository-root]
// A test build gets its own name, app id, and update address, so it installs next to the real app
// and only ever follows the test channel.
// A commercial build is the customer app "Orqestra": its own name, app id, user-data folder and update
// address (/commercial), and app-flavor.json says "commercial", so it behaves as a new customer's app. Its
// backend is COMMERCIAL_SUPABASE_URL and COMMERCIAL_SUPABASE_PUBLISHABLE_KEY (a separate Supabase project).
// Without them, or with Orqestra Dev's project, the build stops: the customer app never uses Dev's backend.
// stable and test stay "Orqestra Dev": the app as it is, with its data, id and updates unchanged.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, VERSION_PATTERN, writeJson } from "./lib.mjs";

const [channel, version, rootArg] = process.argv.slice(2);
if (!["stable", "test", "commercial"].includes(channel) || !VERSION_PATTERN.test(version ?? "")) {
  console.error("usage: prepare-release.mjs <stable|test|commercial> <X.Y.Z> [repository-root]");
  process.exit(2);
}
const root = rootArg ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkgPath = path.join(root, "apps/desktop/package.json");
const configPath = path.join(root, "apps/desktop/update-config.json");
const flavorPath = path.join(root, "apps/desktop/app-flavor.json");
const teamsPath = path.join(root, "apps/desktop/teams-config.json");
// Orqestra Dev's Supabase project (also in apps/desktop/src/main/teams/teams-config.ts).
const DEV_BACKEND_REFS = ["wlwspolislzdkdqukdfd"];

const pkg = readJson(pkgPath);
const config = readJson(configPath);
if (!config.publicKey) {
  console.error('apps/desktop/update-config.json has no "publicKey". See docs/release.md.');
  process.exit(1);
}
pkg.version = version;
config.channel = channel;
config.feedUrl = (process.env.RELEASES_PAGES_URL ?? config.feedUrl).replace(/\/+$/, "").replace(/\/(test|commercial)$/, "");
if (channel === "test") {
  // The package name decides both the install folder (%LOCALAPPDATA%Programs<name>) and the
  // user-data folder (%APPDATA%<name>). Without its own name a test build installs over the
  // stable app and shares its projects and settings.
  pkg.name = `${pkg.name}-updatertest`;
  pkg.build.appId = `${pkg.build.appId}.updatertest`;
  pkg.build.productName = `${pkg.build.productName} Updater Test`;
  pkg.build.nsis = { ...pkg.build.nsis, shortcutName: "Orqestra Dev Updater Test", uninstallDisplayName: "Orqestra Dev Updater Test ${version}" };
  config.feedUrl = `${config.feedUrl}/test`;
}
if (channel === "commercial") {
  pkg.name = `${pkg.name}-commercial`;
  pkg.build.appId = "app.orqestra.desktop";
  pkg.build.productName = "Orqestra";
  // On Windows the shortcuts and the uninstall entry carry this name. Orqestra Dev's say "Orqestra Dev".
  pkg.build.nsis = { ...pkg.build.nsis, shortcutName: "Orqestra", uninstallDisplayName: "Orqestra ${version}" };
  config.feedUrl = `${config.feedUrl}/commercial`;
  writeJson(flavorPath, { flavor: "commercial", name: "Orqestra", appUserModelId: pkg.build.appId });
  // The customer backend: the repository variables when set, otherwise tools/releasing/commercial-backend.json in the
  // repository. Both values are public (a project address and its publishable key), never a secret key.
  const backendPath = path.join(root, "tools/releasing/commercial-backend.json");
  const file = fs.existsSync(backendPath) ? readJson(backendPath) : {};
  const url = (process.env.COMMERCIAL_SUPABASE_URL?.trim() || String(file.supabaseUrl ?? "").trim()).replace(/\/+$/, "");
  const key = process.env.COMMERCIAL_SUPABASE_PUBLISHABLE_KEY?.trim() || String(file.publishableKey ?? "").trim();
  if (!url || !key) {
    console.error("The customer app needs its own backend: set the repository variables COMMERCIAL_SUPABASE_URL and COMMERCIAL_SUPABASE_PUBLISHABLE_KEY, or tools/releasing/commercial-backend.json. It never uses Orqestra Dev's.");
    process.exit(1);
  }
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) {
    console.error("COMMERCIAL_SUPABASE_URL must look like https://<project>.supabase.co");
    process.exit(1);
  }
  const dev = readJson(teamsPath);
  if (url === String(dev.supabaseUrl ?? "").trim().replace(/\/+$/, "") || DEV_BACKEND_REFS.some((ref) => url.includes(`//${ref}.`))) {
    console.error("COMMERCIAL_SUPABASE_URL is Orqestra Dev's project. The customer app needs a separate one.");
    process.exit(1);
  }
  if (!key.startsWith("sb_publishable_")) {
    console.error("COMMERCIAL_SUPABASE_PUBLISHABLE_KEY must be the project's publishable key (sb_publishable_…).");
    process.exit(1);
  }
  // The customer app's own Live Sync server (COMMERCIAL_LIVE_URL, or "liveUrl" in commercial-backend.json). Optional:
  // without it the customer app has no Live Sync. Never Orqestra Dev's server: nothing else from Dev's file comes along.
  const live = (process.env.COMMERCIAL_LIVE_URL?.trim() || String(file.liveUrl ?? "").trim()).replace(/\/+$/, "");
  const out = { supabaseUrl: url, publishableKey: key };
  if (live) {
    const liveHost = URL.canParse(live) ? new URL(live) : null;
    if (!liveHost || liveHost.protocol !== "wss:" || liveHost.username || liveHost.password || liveHost.search || liveHost.hash || !["", "/", "/v1/live"].includes(liveHost.pathname)) {
      console.error("COMMERCIAL_LIVE_URL must be the customer Live Sync server's wss:// address.");
      process.exit(1);
    }
    const devLive = String(dev.liveUrl ?? "").trim();
    if (devLive && URL.canParse(devLive) && new URL(devLive).host === liveHost.host) {
      console.error("COMMERCIAL_LIVE_URL is Orqestra Dev's Live Sync server. The customer app needs its own.");
      process.exit(1);
    }
    out.liveUrl = `wss://${liveHost.host}`;
  }
  writeJson(teamsPath, out);
}
writeJson(pkgPath, pkg);
writeJson(configPath, config);
console.log(`Prepared ${pkg.build.productName} ${version} on the ${channel} channel (${config.feedUrl})`);
