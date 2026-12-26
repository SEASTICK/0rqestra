// The Dev worker's CI deploy tools (deploy/orqestra-dev-worker-ci and -ssh) with stand-ins for the installer and systemd, and the
// workflow and rules that hold them apart from the Commercial worker's. When these tests run as root, the tools are started as
// "nobody", the only way they take stand-ins. Linux only.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DEPLOY = path.join(__dirname, "..", "deploy");
const ROOT = path.join(__dirname, "..", "..", "..");
const AS_ROOT = process.getuid?.() === 0;
const VERSION = "gh-20261224-101500-abcdef123456";
const DEV_ENV = 'ORQ_SUPABASE_URL=https://wlwspolislzdkdqukdfd.supabase.co\nORQ_WORKER_ID="dev-hosting-1"\n';
const body = "module.exports = 'worker';\n";
const sum = crypto.createHash("sha256").update(body).digest("hex");

describe.skipIf(process.platform !== "linux")("Dev worker CI deploy tools", () => {
  let box = "";
  beforeEach(() => {
    box = fs.mkdtempSync(path.join(os.tmpdir(), "orq-dev-ci-"));
    for (const d of ["bin", "state", "base"]) fs.mkdirSync(path.join(box, d));
    for (const t of ["orqestra-dev-worker-ci", "orqestra-dev-worker-ssh"]) fs.copyFileSync(path.join(DEPLOY, t), path.join(box, t));
    const script = (name: string, text: string) => fs.writeFileSync(path.join(box, "bin", name), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
    // The installer records what it was asked and moves "current"; the service is ready unless the release is listed as broken.
    script("orqestra-install-dev-release", `echo "installer $*" >> "${box}/log"
case "$1" in install) v=$4 ;; switch) v=$2 ;; *) exit 0 ;; esac
mkdir -p "${box}/base/releases/$v" && ln -sfn "${box}/base/releases/$v" "${box}/base/current"`);
    script("systemctl", `echo "systemctl $*" >> "${box}/log"
if [ "$1" = show ]; then
  if grep -qx "$(basename "$(readlink "${box}/base/current")")" "${box}/loops" 2>/dev/null; then echo $RANDOM$RANDOM; else echo 4242; fi
fi`);
    script("journalctl", `now=$(basename "$(readlink "${box}/base/current")")
grep -qx "$now" "${box}/broken" 2>/dev/null && exit 0
echo "worker dev-hosting-1 ready"; grep -qx "$now" "${box}/crashes" 2>/dev/null || echo "worker dev-hosting-1: hosting only"`);
    fs.writeFileSync(path.join(box, "dev.env"), DEV_ENV, { mode: 0o644 });
    fs.chmodSync(box, 0o777);
    if (AS_ROOT) execFileSync("chown", ["-R", "65534:65534", box]);
  });
  afterEach(() => fs.rmSync(box, { recursive: true, force: true }));

  const run = (tool: string, args: string[], input = "", env: Record<string, string> = {}) => {
    const file = path.join(box, tool);
    const cmd = AS_ROOT ? "setpriv" : "bash";
    const argv = AS_ROOT ? ["--reuid=65534", "--regid=65534", "--clear-groups", "bash", file, ...args] : [file, ...args];
    const r = spawnSync(cmd, argv, { input, encoding: "utf8", env: { PATH: `${box}/bin:${process.env.PATH}`, ORQ_DEV_CI_BIN: `${box}/bin`, ORQ_DEV_CI_STATE: `${box}/state`, ORQ_DEV_WORKER_BASE: `${box}/base`, ORQ_DEV_CI_WAIT: "0", ORQ_DEV_CI_SETTLE: "0", ORQ_DEV_WORKER_ENV: `${box}/dev.env`, ORQ_DEV_CI_TRIES: "2", ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const log = () => (fs.existsSync(path.join(box, "log")) ? fs.readFileSync(path.join(box, "log"), "utf8") : "");
  const current = () => path.basename(fs.readlinkSync(path.join(box, "base/current")));

  it("installs, restarts only the Dev service, and can go back", () => {
    expect(run("orqestra-dev-worker-ci", ["deploy", VERSION, sum], body).code).toBe(0);
    const second = VERSION.replace("101500", "111500");
    expect(run("orqestra-dev-worker-ci", ["deploy", second, sum], body).code).toBe(0);
    expect(current()).toBe(second);
    expect(run("orqestra-dev-worker-ci", ["rollback"]).code).toBe(0);
    expect(current()).toBe(VERSION);
    const touched = log().split("\n").filter((l) => l.startsWith("systemctl"));
    // The Commercial worker is only ever asked whether it runs.
    expect(touched.every((l) => l.endsWith(" orqestra-worker-dev") || l === "systemctl is-active orqestra-worker")).toBe(true);
  });

  it("goes back by itself when the new release does not come up", () => {
    run("orqestra-dev-worker-ci", ["deploy", VERSION, sum], body);
    const broken = VERSION.replace("101500", "111500");
    fs.writeFileSync(path.join(box, "broken"), `${broken}\n`, { mode: 0o644 });
    const r = run("orqestra-dev-worker-ci", ["deploy", broken, sum], body);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`back on ${VERSION}`);
    expect(current()).toBe(VERSION);
  });

  it("does not take \"ready\" for started: hosting can still fail after it", () => {
    run("orqestra-dev-worker-ci", ["deploy", VERSION, sum], body);
    const half = VERSION.replace("101500", "121500");
    fs.writeFileSync(path.join(box, "crashes"), `${half}\n`, { mode: 0o644 });
    expect(run("orqestra-dev-worker-ci", ["deploy", half, sum], body).out).toContain(`back on ${VERSION}`);
  });

  it("keeps \"rollback\" meaning the release before, also after a failed one", () => {
    const second = VERSION.replace("101500", "111500"), broken = VERSION.replace("101500", "141500");
    run("orqestra-dev-worker-ci", ["deploy", VERSION, sum], body);
    run("orqestra-dev-worker-ci", ["deploy", second, sum], body);
    fs.writeFileSync(path.join(box, "broken"), `${broken}\n`, { mode: 0o644 });
    run("orqestra-dev-worker-ci", ["deploy", broken, sum], body);
    expect(current()).toBe(second);
    expect(run("orqestra-dev-worker-ci", ["rollback"]).code).toBe(0);
    expect(current()).toBe(VERSION);
  });

  it("goes back when the new process does not stay the same one", () => {
    run("orqestra-dev-worker-ci", ["deploy", VERSION, sum], body);
    const loop = VERSION.replace("101500", "131500");
    fs.writeFileSync(path.join(box, "loops"), `${loop}\n`, { mode: 0o644 });
    expect(run("orqestra-dev-worker-ci", ["deploy", loop, sum], body).out).toContain(`back on ${VERSION}`);
  });

  it("installs nothing when the machine's Dev settings are not Dev's", () => {
    for (const bad of [DEV_ENV.replace("wlwspolislzdkdqukdfd", "pcvfhmoedimxzpvsybkh"), DEV_ENV.replace("dev-hosting-1", "do-ams3-1"), ""]) {
      fs.writeFileSync(path.join(box, "dev.env"), bad);
      const r = run("orqestra-dev-worker-ci", ["deploy", VERSION, sum], body);
      expect([r.code, r.out.startsWith("refused")]).toEqual([2, true]);
    }
    expect(log()).toBe("");
  });

  it("refuses a bad upload, and the key can ask for nothing else", () => {
    expect(run("orqestra-dev-worker-ci", ["deploy", VERSION, "0".repeat(64)], "").out).toContain("empty upload");
    expect(run("orqestra-dev-worker-ci", ["deploy", "../x", sum], body).out).toContain("bad version");
    expect(run("orqestra-dev-worker-ci", ["restart"]).code).toBe(2);
    for (const asked of ["", "bash -i", "cat /etc/orqestra/worker.env", "status; id", `deploy ${VERSION} ${sum} extra`, "deploy ../x y"]) {
      const r = run("orqestra-dev-worker-ssh", [], "", { SSH_ORIGINAL_COMMAND: asked });
      expect([r.code, r.out.startsWith("refused")]).toEqual([2, true]);
    }
    expect(log()).toBe("");
  });
});

describe("the Dev deploy is apart from the Commercial worker", () => {
  // Windows checks the files out with CRLF.
  const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
  const code = (file: string) => read(file).split("\n").filter((l) => !l.trim().startsWith("#")).join("\n").replaceAll("systemctl is-active orqestra-worker ", "");

  it("names none of the Commercial worker's files, service, user or secrets", () => {
    const commercial = /\/etc\/orqestra\/worker\.env|\/opt\/orqestra-worker\/|orqestra-worker-ci\b|orqworker-deploy\b|orqestra-worker(\.service|\b(?!-))|WORKER_DEPLOY_KEY(?<!DEV_WORKER_DEPLOY_KEY)|worker-production/;
    for (const file of ["orqestra-dev-worker-ci", "orqestra-dev-worker-ssh", "orqestra-dev-worker-ci.sudoers", "orqestra-dev-worker-ci-sshd.conf", "setup-dev-ci.sh"]) expect([file, code(`apps/cloud/deploy/${file}`).match(commercial)?.[0]]).toEqual([file, undefined]);
    expect(code(".github/workflows/worker-dev-deploy.yml").match(commercial)?.[0]).toBeUndefined();
  });

  it("never leaves a build running on the machine, and can set up the key without building", () => {
    const update = read("apps/cloud/deploy/update-dev-worker.sh");
    expect(update).toContain('timeout -k 15s "${ORQ_BUILD_MINUTES:-10}m" docker run --init --name "$box"');
    expect(update).toContain('docker rm -f "$box"');
    expect(read("apps/cloud/deploy/setup-dev-ci.sh")).toContain("--ssh-only) ssh_only=1");
  });

  it("keeps the key behind the worker-dev environment, and runs only when asked", () => {
    const flow = read(".github/workflows/worker-dev-deploy.yml");
    const [build, dev] = flow.split("\n  dev:\n");
    expect(build).not.toContain("secrets.");
    expect(dev).toContain("environment: worker-dev\n");
    expect(flow).toContain("paths: ['apps/cloud/deploy/dev-release']");
    expect(flow).not.toContain("pull_request");
    expect(build).toContain("required_reviewers");
    // Administrators are let past an environment's rules unless that is turned off.
    expect(build).toContain('[ "$bypass" = false ]');
  });
});
