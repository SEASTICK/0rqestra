// console-bootstrap.sh (the SSH-free bootstrap in DigitalOcean's console): it refuses the wrong machine, a script that
// differs from the pinned commit, anything but the expected public keys, and (worker) a failed server check, all before
// anything changes. On the right machine it runs the reviewed setup-ci.sh with the public keys it was given and prints
// only the public host key line: no private key is made, shown or kept there.
// id, curl, docker, caddy and the repository's own server scripts are stand-ins.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "tools/deploy/console-bootstrap.sh");
const COMMIT = "a".repeat(40);

const pub = (name, c = "x") => `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${c.repeat(43)} orqestra-${name}-deploy`;
const KEYS = { worker: [pub("worker")], web: [pub("web-staging", "s"), pub("web-production", "p")] };
let dir;
let bin;
let repoTar;

// A fake repository at COMMIT: this script itself, and setup-ci.sh / verify-server.sh that only record what they got.
const makeRepo = (scriptBody, verify = `echo "PASS checks"\n`) => {
  const src = path.join(dir, "src", "0rqestra-x");
  for (const d of ["tools/deploy", "apps/cloud/deploy", "apps/web/deploy"]) fs.mkdirSync(path.join(src, d), { recursive: true });
  fs.writeFileSync(path.join(src, "tools/deploy/console-bootstrap.sh"), scriptBody);
  fs.writeFileSync(path.join(src, "apps/cloud/deploy/setup-ci.sh"), `echo "worker=$WORKER_DEPLOY_PUBKEY" >> "${dir}/setup.log"\n`);
  fs.writeFileSync(path.join(src, "apps/cloud/deploy/verify-server.sh"), verify);
  fs.writeFileSync(path.join(src, "apps/web/deploy/setup-ci.sh"), `echo "staging=$STAGING_DEPLOY_PUBKEY production=$PRODUCTION_DEPLOY_PUBKEY" >> "${dir}/setup.log"\n`);
  repoTar = path.join(dir, "repo.tar.gz");
  spawnSync("tar", ["-czf", repoTar, "-C", path.join(dir, "src"), "0rqestra-x"]);
};

const run = (role, { ip, input = "y\nn\n", keys = KEYS[role] } = {}) => {
  const copy = path.join(dir, "orq-bootstrap.sh");
  fs.copyFileSync(SCRIPT, copy);
  return spawnSync("bash", [copy, COMMIT, role, ...keys], {
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TERM: "dumb",
      STUB_IP: ip,
      STUB_TAR: repoTar,
      ORQ_WORK_BASE: dir,
      ORQ_HOST_KEY: path.join(dir, "host.pub"),
    },
  });
};

beforeEach(() => {
  if (process.platform !== "linux") return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-bootstrap-"));
  bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
  for (const b of ["docker", "caddy"]) fs.writeFileSync(path.join(bin, b), `#!/bin/sh\necho "${b} $*" >> "${dir}/setup.log"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh
for a in "$@"; do case "$a" in
  *169.254.169.254*) printf '%s' "$STUB_IP"; exit 0 ;;
  https://codeload.github.com/0rqestra/0rqestra/tar.gz/${COMMIT}) cat "$STUB_TAR"; exit 0 ;;
esac; done
echo "unexpected curl $*" >&2; exit 22
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "host.pub"), "ssh-ed25519 AAAAC3NzaHOSTKEY root@worker\n");
  makeRepo(fs.readFileSync(SCRIPT, "utf8"));
});
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

// The script runs on the Linux droplets only; the stand-ins and /dev/shm are Linux too.
describe.skipIf(process.platform !== "linux")("console-bootstrap.sh", () => {
  it("refuses a bad commit or role", () => {
    for (const args of [["main", "worker", ...KEYS.worker], [COMMIT, "both", ...KEYS.worker], [COMMIT], [COMMIT, "worker"], [COMMIT, "web", ...KEYS.worker]]) {
      const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8" });
      expect(r.status).toBe(2);
    }
  });

  it("stops on the wrong machine before downloading or changing anything", () => {
    const r = run("worker", { ip: "201.79.3.175" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/not 161\.35\.194\.152 \(worker\)\. Nothing was changed/);
    expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
  });

  it("stops when the script is not the one in the pinned commit", () => {
    makeRepo("#!/bin/sh\necho other\n");
    const r = run("worker", { ip: "161.35.194.152" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/differs from the one in/);
    expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
  });

  it("stops before any change when the answer is not yes", () => {
    const r = run("worker", { ip: "161.35.194.152", input: "n\n" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/stopped before any change/);
    expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
  });

  it("refuses a private key, a swapped or foreign key, before anything changes", () => {
    const cases = [
      ["worker", ["-----BEGIN OPENSSH PRIVATE KEY-----"]],
      ["worker", [pub("web-production")]],
      ["web", [KEYS.web[1], KEYS.web[0]]],
      ["web", [KEYS.web[0], `${KEYS.web[1]} extra`]],
    ];
    for (const [role, keys] of cases) {
      const r = run(role, { ip: role === "web" ? "201.79.3.175" : "161.35.194.152", keys });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/not the public key for .*Nothing was changed/);
      expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
    }
  });

  it("worker: a failed server check stops before the question and any change", () => {
    makeRepo(fs.readFileSync(SCRIPT, "utf8"), `echo "FAIL  ufw is active"\nexit 1\n`);
    const r = run("worker", { ip: "161.35.194.152" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/a server check failed/);
    expect(r.stdout).not.toContain("Continue with the deploy user");
    expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
  });

  it("worker: sets up the deploy user with the given public key and prints only the public host line", () => {
    const r = run("worker", { ip: "161.35.194.152" });
    expect(r.status, r.stderr).toBe(0);
    expect(fs.readFileSync(path.join(dir, "setup.log"), "utf8")).toBe(`worker=${KEYS.worker[0]}\n`);
    expect(r.stdout).not.toMatch(/PRIVATE KEY/);
    expect(r.stdout).toContain("bash tools/deploy/bootstrap-ci.sh --known-hosts worker '161.35.194.152 ssh-ed25519 AAAAC3NzaHOSTKEY'");
    expect(fs.readdirSync(dir).filter((n) => n.startsWith("orqestra-bootstrap."))).toEqual([]);
  });

  it("web: sets up both deploy users with the given public keys, prints the host line, builds nothing without a yes", () => {
    fs.writeFileSync(path.join(dir, "host.pub"), "ssh-ed25519 AAAAC3NzaHOSTKEY root@web\n");
    const r = run("web", { ip: "201.79.3.175" });
    expect(r.status, r.stderr).toBe(0);
    const log = fs.readFileSync(path.join(dir, "setup.log"), "utf8");
    expect(log).toBe(`staging=${KEYS.web[0]} production=${KEYS.web[1]}\n`);
    expect(r.stdout).not.toMatch(/PRIVATE KEY/);
    expect(r.stdout).toContain("bash tools/deploy/bootstrap-ci.sh --known-hosts web '201.79.3.175 ssh-ed25519 AAAAC3NzaHOSTKEY'");
  });
});
