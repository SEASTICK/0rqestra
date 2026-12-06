// Tests for the droplet's deploy tools (deploy/orqestra-live-deploy and deploy/orqestra-live-ssh) in a sandbox:
// docker, systemctl, curl and sleep are stand-ins on PATH, and every path the tool touches is under a test
// root. The tool honours that test root only when it does not run as root, so when these tests run as root
// (a container), the tool is started as "nobody". Linux only (bash, flock, GNU tar), so CI's macOS and
// Windows runs skip it; the live-server workflow runs it on Ubuntu.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEPLOY = join(HERE, "..", "deploy");
const REPO = join(HERE, "..", "..", "..");
const AS_ROOT = process.getuid?.() === 0;
const DEV_URL = "https://wlwspolislzdkdqukdfd.supabase.co";
const COM_URL = "https://pcvfhmoedimxzpvsybkh.supabase.co";

// Health answers follow the port: 8787/8788 are dev, 8789/8790 commercial. The image behind a port is the one in
// the environment's image file (service ports) or the last one docker run started (check ports); images listed
// in mock/bad-images do not answer, and mock/wrong-env makes every server claim the other environment.
const MOCKS: Record<string, string> = {
  docker: `#!/bin/bash
echo "docker $*" >> "$MOCK/log"
case "$1" in
  build) [ -f "$MOCK/build-fail" ] && exit 1; for a; do case "$a" in -f) next=f ;; *) [ "$next" = f ] && echo "$a" > "$MOCK/dockerfile"; next= ;; esac; done ;;
  run) port="$(printf '%s\\n' "$@" | sed -n 's/^127.0.0.1:\\([0-9]*\\):8080$/\\1/p')"; echo "\${@: -1}" > "$MOCK/check-image-$port"; echo cid ;;
  image) [ -f "$MOCK/images" ] && cat "$MOCK/images" ;;
esac
exit 0
`,
  systemctl: `#!/bin/bash
echo "systemctl $*" >> "$MOCK/log"
`,
  sleep: `#!/bin/bash
exit 0
`,
  curl: `#!/bin/bash
url="\${@: -1}"; port="\${url#http://127.0.0.1:}"; port="\${port%%/*}"
case "$port" in
  8787) env=dev; img="$(sed -n 's/^IMAGE=//p' "$ORQ_LIVE_TEST_ROOT/etc/orqestra-live/image")" ;;
  8789) env=commercial; img="$(sed -n 's/^IMAGE=//p' "$ORQ_LIVE_TEST_ROOT/etc/orqestra-live-commercial/image")" ;;
  8788) env=dev; img="$(cat "$MOCK/check-image-8788" 2>/dev/null)" ;;
  8790) env=commercial; img="$(cat "$MOCK/check-image-8790" 2>/dev/null)" ;;
  *) exit 7 ;;
esac
[ -n "$img" ] || exit 7
grep -qxF "$img" "$MOCK/bad-images" 2>/dev/null && exit 7
if [ -f "$MOCK/wrong-env" ]; then [ "$env" = dev ] && env=commercial || env=dev; fi
if grep -qxF "$img" "$MOCK/old-images" 2>/dev/null; then printf '{"ok":true,"service":"0rqestra-live"}'; exit 0; fi
printf '{"ok":true,"service":"0rqestra-live","environment":"%s","protocol":1}' "$env"
`,
};

let box = "";
let root = "";
let mock = "";

function sh(cmd: string, args: string[], input?: Buffer | string) {
  return spawnSync(cmd, args, { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// Runs a copied tool in the sandbox, as nobody when the tests run as root.
function run(tool: string, args: string[], opts: { input?: Buffer | string | undefined; env?: Record<string, string> } = {}) {
  const env = { PATH: `${box}/bin:/usr/bin:/bin`, ORQ_LIVE_TEST_ROOT: root, MOCK: mock, LC_ALL: "C", ...opts.env };
  const command = AS_ROOT ? "setpriv" : "bash";
  const argv = AS_ROOT
    ? ["--reuid=65534", "--regid=65534", "--clear-groups", "/usr/bin/env", "-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), "bash", `${box}/${tool}`, ...args]
    : [`${box}/${tool}`, ...args];
  const res = spawnSync(command, argv, { input: opts.input, encoding: "utf8", env: AS_ROOT ? {} : env, maxBuffer: 16 * 1024 * 1024 });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

const deployTool = (args: string[], input?: Buffer | string) => run("orqestra-live-deploy", args, { input });
const read = (p: string) => readFileSync(join(root, p), "utf8");
const log = () => (existsSync(join(mock, "log")) ? readFileSync(join(mock, "log"), "utf8") : "");

function writeEnv(env: "dev" | "commercial", body: string) {
  const dir = join(root, "etc", env === "dev" ? "orqestra-live" : "orqestra-live-commercial");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "env"), body, { mode: 0o600 });
  return dir;
}

// A real bundle from bundle.sh (what CI sends), and hand-made bad ones.
let goodBundle: Buffer;
function tarOf(dir: string, args: string[]): Buffer {
  return execFileSync("tar", ["-czf", "-", "-C", dir, ...args], { maxBuffer: 128 * 1024 * 1024 });
}

const linuxOnly = process.platform === "linux" && sh("bash", ["-c", "command -v flock && command -v setpriv"]).status === 0;

describe.skipIf(!linuxOnly)("droplet deploy tool", () => {
  beforeEach(() => {
    box = mkdtempSync(join(tmpdir(), "orq-deploy-"));
    chmodSync(box, 0o777);
    root = join(box, "root");
    mock = join(box, "mock");
    for (const d of [root, mock, join(box, "bin"), join(root, "usr/local/share/orqestra-live")]) mkdirSync(d, { recursive: true });
    for (const [name, body] of Object.entries(MOCKS)) writeFileSync(join(box, "bin", name), body, { mode: 0o755 });
    for (const tool of ["orqestra-live-deploy", "orqestra-live-ssh"]) copyFileSync(join(DEPLOY, tool), join(box, tool));
    copyFileSync(join(DEPLOY, "trusted.Dockerfile"), join(root, "usr/local/share/orqestra-live/Dockerfile"));
    goodBundle ??= execFileSync("sh", [join(DEPLOY, "bundle.sh")], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 });
    const devDir = writeEnv("dev", `PORT=8080\nSUPABASE_URL=${DEV_URL}\nSUPABASE_PUBLISHABLE_KEY=sb_publishable_dev\n`);
    writeFileSync(join(devDir, "image"), "IMAGE=orqestra-live:gh-0ld0001\n");
    const comDir = writeEnv("commercial", `PORT=8080\nLIVE_ENVIRONMENT=commercial\nSUPABASE_URL=${COM_URL}\nSUPABASE_PUBLISHABLE_KEY=sb_publishable_com\n`);
    writeFileSync(join(comDir, "image"), "IMAGE=orqestra-live-commercial:gh-c0de001\n");
    if (AS_ROOT) execFileSync("chown", ["-R", "65534:65534", box]);
  });
  afterEach(() => rmSync(box, { recursive: true, force: true }));

  it("deploys dev with the trusted Dockerfile, start-tests it and keeps the previous image", () => {
    const r = deployTool(["deploy", "dev", "gh-abcdef1"], goodBundle);
    expect(r.out).toContain("deployed orqestra-live:gh-abcdef1");
    expect(r.code).toBe(0);
    expect(read("etc/orqestra-live/image")).toBe("IMAGE=orqestra-live:gh-abcdef1\n");
    expect(read("etc/orqestra-live/image.previous")).toBe("IMAGE=orqestra-live:gh-0ld0001\n");
    // The bundle's own Dockerfile is not used.
    expect(readFileSync(join(mock, "dockerfile"), "utf8").trim()).toBe(join(root, "usr/local/share/orqestra-live/Dockerfile"));
    expect(log()).toContain("-p 127.0.0.1:8788:8080");
    expect(log()).toContain("systemctl restart orqestra-live\n");
    expect(log()).not.toContain("commercial");
    // Commercial is untouched.
    expect(read("etc/orqestra-live-commercial/image")).toBe("IMAGE=orqestra-live-commercial:gh-c0de001\n");
    expect(existsSync(join(root, "etc/orqestra-live-commercial/image.previous"))).toBe(false);
  });

  it("deploys and rolls back commercial without touching dev", () => {
    expect(deployTool(["deploy", "commercial", "gh-feed123"], goodBundle).code).toBe(0);
    expect(read("etc/orqestra-live-commercial/image")).toBe("IMAGE=orqestra-live-commercial:gh-feed123\n");
    expect(log()).toContain("-p 127.0.0.1:8790:8080");
    expect(log()).toContain("systemctl restart orqestra-live-commercial");
    expect(log()).not.toMatch(/restart orqestra-live\n/);
    expect(read("etc/orqestra-live/image")).toBe("IMAGE=orqestra-live:gh-0ld0001\n");

    const back = deployTool(["rollback", "commercial"]);
    expect(back.out).toContain("rolled back to orqestra-live-commercial:gh-c0de001");
    expect(read("etc/orqestra-live-commercial/image")).toBe("IMAGE=orqestra-live-commercial:gh-c0de001\n");
    // A second rollback goes forward again.
    expect(read("etc/orqestra-live-commercial/image.previous")).toBe("IMAGE=orqestra-live-commercial:gh-feed123\n");
    expect(read("etc/orqestra-live/image")).toBe("IMAGE=orqestra-live:gh-0ld0001\n");
    expect(deployTool(["status", "commercial"]).out).toContain('"environment":"commercial"');
  });

  it("refuses an env file that points at the other environment's Supabase project", () => {
    writeEnv("commercial", `PORT=8080\nLIVE_ENVIRONMENT=commercial\nSUPABASE_URL=${DEV_URL}\n`);
    const r = deployTool(["deploy", "commercial", "gh-abcdef1"], goodBundle);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not the commercial project");
    expect(log()).not.toContain("docker build");
    writeEnv("dev", `SUPABASE_URL=${DEV_URL}\nLIVE_ENVIRONMENT=commercial\n`);
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], goodBundle).out).toContain("must be dev");
    writeEnv("dev", `SUPABASE_URL=${DEV_URL}\nSUPABASE_SERVICE_ROLE_KEY=x\n`);
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], goodBundle).out).toContain("secret key");
  });

  it("refuses bad tags, unknown environments and extra arguments before reading anything", () => {
    for (const args of [["deploy", "dev", "latest"], ["deploy", "dev", "gh-xyz1234"], ["deploy", "prod", "gh-abcdef1"], ["deploy", "dev", "gh-abcdef1", "x"], ["rollback"], ["shell", "dev"]]) {
      const r = deployTool(args, goodBundle);
      expect(r.code, args.join(" ")).toBe(2);
    }
    expect(log()).toBe("");
  });

  it("refuses bundles with links, unknown paths, .. or too much data, and builds nothing", () => {
    const src = join(box, "evil");
    mkdirSync(join(src, "apps/live-server/src"), { recursive: true });
    writeFileSync(join(src, "apps/live-server/src/main.ts"), "x");
    symlinkSync("/etc/shadow", join(src, "apps/live-server/src/link.ts"));
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], tarOf(src, ["apps"])).out).toMatch(/only hold regular files/);

    rmSync(join(src, "apps/live-server/src/link.ts"));
    writeFileSync(join(src, "run-me.sh"), "id");
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], tarOf(src, ["apps", "run-me.sh"])).out).toContain("path not allowed in the bundle: run-me.sh");

    rmSync(join(src, "run-me.sh"));
    const dotdot = execFileSync("tar", ["-czf", "-", "-C", join(src, "apps/live-server/src"), "--transform", "s,^,apps/live-server/src/../../../,", "main.ts"]);
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], dotdot).out).toMatch(/relative path|not allowed/);

    // 61 MB of zeros packs into a small upload but is refused after unpacking.
    writeFileSync(join(src, "apps/live-server/src/big.ts"), Buffer.alloc(61 * 1024 * 1024));
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], tarOf(src, ["apps"])).out).toContain("unpacked bundle is larger");
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], Buffer.from("not gzip")).out).toContain("not valid gzip");
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], "").out).toContain("empty bundle");

    expect(log()).not.toContain("docker build");
    expect(read("etc/orqestra-live/image")).toBe("IMAGE=orqestra-live:gh-0ld0001\n");
  });

  it("changes nothing when the new image fails its start test or claims the wrong environment", () => {
    writeFileSync(join(mock, "bad-images"), "orqestra-live:gh-abcdef1\n");
    const r = deployTool(["deploy", "dev", "gh-abcdef1"], goodBundle);
    expect(r.code).toBe(1);
    expect(r.out).toContain("did not pass the start test");
    expect(log()).not.toContain("systemctl restart");
    expect(read("etc/orqestra-live/image")).toBe("IMAGE=orqestra-live:gh-0ld0001\n");

    rmSync(join(mock, "bad-images"));
    writeFileSync(join(mock, "wrong-env"), "");
    expect(deployTool(["deploy", "commercial", "gh-abcdef1"], goodBundle).out).toContain("did not pass the start test");
    expect(read("etc/orqestra-live-commercial/image")).toBe("IMAGE=orqestra-live-commercial:gh-c0de001\n");
  });

  it("restores the previous image when the switched service does not come up", () => {
    // Passes the start test (check port) but fails on the service port: mark it bad only for the service.
    const curl = join(box, "bin", "curl");
    writeFileSync(curl, readFileSync(curl, "utf8").replace('[ -n "$img" ] || exit 7', '[ -n "$img" ] || exit 7\ncase "$port" in 8787) [ "$img" = orqestra-live:gh-abcdef1 ] && exit 7 ;; esac'));
    const r = deployTool(["deploy", "dev", "gh-abcdef1"], goodBundle);
    expect(r.code).toBe(1);
    expect(r.out).toContain("orqestra-live:gh-0ld0001 is running again");
    expect(read("etc/orqestra-live/image")).toBe("IMAGE=orqestra-live:gh-0ld0001\n");
  });

  it("accepts Edwin's older dev images, which do not name an environment, but not for commercial", () => {
    writeFileSync(join(mock, "old-images"), "orqestra-live:gh-0ld0001\norqestra-live-commercial:gh-c0de001\n");
    expect(deployTool(["status", "dev"]).code).toBe(0);
    expect(deployTool(["status", "commercial"]).code).toBe(1);
  });

  it("prunes only this environment's gh-* images and never the current or previous one", () => {
    writeFileSync(join(mock, "images"), ["orqestra-live:gh-abcdef1", "orqestra-live:gh-0ld0001", "orqestra-live:gh-0000005", "orqestra-live:gh-0000004", "orqestra-live:gh-0000003", "orqestra-live:test-x"].join("\n"));
    expect(deployTool(["deploy", "dev", "gh-abcdef1"], goodBundle).code).toBe(0);
    const removed = log().split("\n").filter((l) => l.startsWith("docker image rm")).map((l) => l.split(" ").pop());
    expect(removed).toEqual(["orqestra-live:gh-0000003"]);
  });

  describe("SSH forced command", () => {
    // The real wrapper fixes PATH; this copy drops that line so the stand-ins for id and sudo are used.
    beforeEach(() => {
      const p = join(box, "orqestra-live-ssh");
      writeFileSync(p, readFileSync(p, "utf8").replace(/^PATH=.*$/m, ""));
      writeFileSync(join(box, "bin", "id"), '#!/bin/bash\necho "${FAKE_USER:-orqdeploy-dev}"\n', { mode: 0o755 });
      writeFileSync(join(box, "bin", "sudo"), '#!/bin/bash\necho "sudo $*" >> "$MOCK/log"\n', { mode: 0o755 });
      if (AS_ROOT) execFileSync("chown", ["-R", "65534:65534", box]);
    });
    const ssh = (env: string, command: string, user = `orqdeploy-${env}`) =>
      run("orqestra-live-ssh", [env], { env: { SSH_ORIGINAL_COMMAND: command, FAKE_USER: user } });

    it("passes only deploy, rollback and status, for the environment fixed by the key", () => {
      expect(ssh("dev", "deploy gh-abcdef1").code).toBe(0);
      expect(ssh("commercial", "rollback").code).toBe(0);
      expect(ssh("commercial", "status").code).toBe(0);
      expect(log()).toBe(
        "sudo -n /usr/local/sbin/orqestra-live-deploy deploy dev gh-abcdef1\n" +
          "sudo -n /usr/local/sbin/orqestra-live-deploy rollback commercial\n" +
          "sudo -n /usr/local/sbin/orqestra-live-deploy status commercial\n",
      );
    });

    it("refuses everything else, including another environment and shell tricks", () => {
      const refused: Array<[string, string, string?]> = [
        ["dev", "bash"],
        ["dev", ""],
        ["dev", "deploy gh-abcdef1; id"],
        ["dev", "deploy gh-abcdef1 commercial"],
        ["dev", "rollback commercial"],
        ["dev", "deploy $(id)"],
        ["dev", "status", "orqdeploy-commercial"],
        ["prod", "status", "orqdeploy-prod"],
      ];
      for (const [env, cmd, user] of refused) expect(ssh(env, cmd, user).code, `${env}: ${cmd}`).toBe(2);
      expect(log()).toBe("");
    });
  });
});

describe.skipIf(!linuxOnly || sh("bash", ["-c", "command -v visudo"]).status !== 0)("sudoers rule", () => {
  it("validates and lets each deploy user run only its own environment", () => {
    const res = sh("visudo", ["-c", "-q", "-f", join(DEPLOY, "orqestra-live.sudoers")]);
    expect(res.status, res.stderr).toBe(0);
    const text = readFileSync(join(DEPLOY, "orqestra-live.sudoers"), "utf8");
    const rules = text.split("\n").filter((l) => /^[a-z]/.test(l) && !l.startsWith("Defaults"));
    expect(rules).toHaveLength(2);
    for (const env of ["dev", "commercial"]) {
      const tool = "/usr/local/sbin/orqestra-live-deploy";
      expect(rules).toContain(`orqdeploy-${env} ALL=(root) NOPASSWD: ${tool} deploy ${env} *, ${tool} rollback ${env}, ${tool} status ${env}`);
    }
  });
});
