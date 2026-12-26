import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dockerCli, type Docker } from "../docker";
import { HostingController } from "./controller";
import { detectHosting } from "./detect";
import { HOST_DEFAULTS } from "./host-box";

// The hosting engine against REAL Docker (not a script of one): real containers, a real internal network, the real limits, and the fixtures of
// tools/hosting-acceptance. What this proves is Docker's behaviour for the arguments the worker builds; what it cannot prove (gVisor, the box
// firewall, Caddy, DNS and TLS, another machine) stays in docs/hosting-acceptance.md as the part to run on the worker.
//   ORQ_CLOUD_DOCKER=1 npx vitest run apps/cloud/src/hosting/docker.real.test.ts      (needs a running Docker and the image node:22-bookworm)
const enabled = process.platform === "linux" && process.env.ORQ_CLOUD_DOCKER === "1" && spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const FIXTURES = path.resolve(__dirname, "../../../../tools/hosting-acceptance/fixtures");
const WORKER = `real-test-${process.pid}`;
const SECRET = "sk_live_THE-SECRET-VALUE-1234567890";

const sh = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });
const get = (host: string, port: number, p: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = http.get({ host, port, path: p, timeout: 8_000 }, (res) => {
      let b = "";
      res.on("data", (c: Buffer) => { b += c.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on("timeout", () => r.destroy(new Error("timed out")));
    r.on("error", reject);
  });
const planOf = (name: string) => {
  const dir = path.join(FIXTURES, name);
  const pkg = fs.existsSync(path.join(dir, "package.json")) ? (JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as unknown) : null;
  return { dir, plan: detectHosting({ packageJson: pkg, files: fs.readdirSync(dir) }) };
};

describe.skipIf(!enabled)("the Hosting Controller against real Docker", () => {
  let tmp = "";
  const argv: string[][] = [];
  let controller: HostingController;
  const secrets: Record<string, Record<string, string>> = { secrets_1: { STRIPE_KEY: SECRET } };

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-realdocker-"));
    const real = dockerCli();
    // Every argument the worker gives docker is kept, to show that no secret was ever on a command line.
    const docker: Docker = { run: (args, o) => (argv.push(args), real.run(args, o)), start: (args) => (argv.push(args), real.start(args)) };
    controller = new HostingController({ docker, root: path.join(tmp, "hosting"), worker: WORKER, healthAttempts: 30, healthEveryMs: 500, secretsFor: (key) => Promise.resolve(secrets[key] ?? null) });
  }, 60_000);
  afterAll(() => {
    const ids = sh("ps", "-aq", "--filter", `label=dev.orqestra.worker=${WORKER}`).stdout.split("\n").filter(Boolean);
    if (ids.length) sh("rm", "-f", ...ids);
    for (const n of sh("network", "ls", "-q", "--filter", `label=dev.orqestra.worker=${WORKER}`).stdout.split("\n").filter(Boolean)) sh("network", "rm", n);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("runs a project in a locked box: not root, not privileged, a read-only system, no capabilities, no published port, limits, on a network with no way out", async () => {
    const { dir, plan } = planOf("secrets");
    const s = await controller.deploy("secrets_1", dir, plan);
    expect(s.lastError).toBeNull();
    expect(s.state).toBe("running");
    const name = `orq-host-secrets_1-v${s.current!.version}`;
    const inspect = JSON.parse(sh("inspect", name).stdout)[0] as { HostConfig: Record<string, unknown>; Config: { User: string; Labels: Record<string, string> }; Mounts: { Destination: string; RW: boolean; Source: string }[] };
    const h = inspect.HostConfig as { Privileged: boolean; ReadonlyRootfs: boolean; CapDrop: string[]; SecurityOpt: string[]; PortBindings: Record<string, unknown>; Memory: number; PidsLimit: number; NanoCpus: number; NetworkMode: string };
    expect(h.Privileged).toBe(false);
    expect(h.ReadonlyRootfs).toBe(true);
    expect(h.CapDrop).toContain("ALL");
    expect(h.SecurityOpt).toContain("no-new-privileges");
    expect(Object.keys(h.PortBindings ?? {})).toEqual([]);
    expect(h.Memory).toBe(HOST_DEFAULTS.memoryMb * 1024 * 1024);
    expect(h.PidsLimit).toBe(HOST_DEFAULTS.pids);
    expect(h.NanoCpus).toBe(HOST_DEFAULTS.cpus * 1e9);
    expect(inspect.Config.User).toMatch(/^[1-9]\d*:\d+$/);
    expect(inspect.Config.Labels["dev.orqestra.worker"]).toBe(WORKER);
    expect(inspect.Mounts.find((m) => m.Destination === "/app")!.RW).toBe(false);
    expect(inspect.Mounts.some((m) => /docker\.sock/.test(m.Source))).toBe(false);
    expect(h.NetworkMode).toBe("orq-hnet-secrets_1");
    expect(JSON.parse(sh("network", "inspect", "orq-hnet-secrets_1").stdout)[0].Internal).toBe(true);
  }, 120_000);

  it("is reached from this machine on its own network, but cannot reach out and cannot change its own files", async () => {
    const live = controller.status("secrets_1").current!;
    const env = JSON.parse((await get(live.address!, live.port, "/env")).body) as { has: boolean; uid: number };
    expect(env.has).toBe(true);
    expect(env.uid).not.toBe(0);
    expect(JSON.parse((await get(live.address!, live.port, "/egress")).body)).toEqual({ reached: false });
    expect(JSON.parse((await get(live.address!, live.port, "/write")).body)).toEqual({ wrote: false });
  }, 60_000);

  it("gives the project its secret as environment, and the value is in no argument anywhere, nor in what docker inspect shows of the command", async () => {
    const live = controller.status("secrets_1").current!;
    const env = JSON.parse((await get(live.address!, live.port, "/env")).body) as { sha: string };
    const { createHash } = await import("node:crypto");
    expect(env.sha).toBe(createHash("sha256").update(SECRET).digest("hex").slice(0, 12));
    expect(JSON.stringify(argv)).not.toContain("THE-SECRET-VALUE");
    const inspect = JSON.parse(sh("inspect", `orq-host-secrets_1-v${live.version}`).stdout)[0] as { Path: string; Args: string[]; Config: { Cmd: string[] } };
    expect(JSON.stringify([inspect.Path, inspect.Args, inspect.Config.Cmd])).not.toContain("THE-SECRET-VALUE");
    expect(JSON.stringify(controller.snapshot())).not.toContain("THE-SECRET-VALUE");
  });

  it("takes the secret out of the project's logs, though the project printed it", async () => {
    const raw = sh("logs", `orq-host-secrets_1-v${controller.status("secrets_1").current!.version}`);
    expect(raw.stdout + raw.stderr).toContain("THE-SECRET-VALUE");
    const lines = (await controller.logs("secrets_1")).join("\n");
    expect(lines).toContain("started with key ***");
    expect(lines).not.toContain("THE-SECRET-VALUE");
  });

  it("keeps the version that runs when the next one's build fails, and says why", async () => {
    const before = controller.status("secrets_1").current!;
    const broken = planOf("broken");
    const s = await controller.deploy("secrets_1", broken.dir, broken.plan);
    expect(s.lastError).toMatch(/failed/);
    expect(s.current?.version).toBe(before.version);
    expect(s.state).toBe("running");
    expect(s.buildLog.join("\n")).toMatch(/broken on purpose/);
    // The old version still answers, and the half-built one is not left behind.
    expect((await get(before.address!, before.port, "/env")).status).toBe(200);
    expect(sh("ps", "-a", "--filter", `label=dev.orqestra.worker=${WORKER}`, "--format", "{{.Names}}").stdout.trim().split("\n")).toEqual([`orq-host-secrets_1-v${before.version}`]);
  }, 120_000);

  it("notices when the memory limit kills the project, and starts it again", async () => {
    const live = controller.status("secrets_1").current!;
    await get(live.address!, live.port, "/hog").catch(() => undefined);
    for (let i = 0; i < 40 && sh("inspect", "-f", "{{.State.Running}}", `orq-host-secrets_1-v${live.version}`).stdout.trim() === "true"; i += 1) await new Promise((r) => setTimeout(r, 500));
    const state = sh("inspect", "-f", "{{.State.OOMKilled}} {{.State.ExitCode}}", `orq-host-secrets_1-v${live.version}`).stdout.trim();
    expect(state).toMatch(/^true 137$/);
    // It looks, notes the crash and starts it again after the policy's short wait, with the secrets asked for again.
    let answer: { has: boolean } | null = null;
    for (let i = 0; i < 60 && !answer; i += 1) {
      await controller.tick();
      const now = controller.status("secrets_1");
      if (now.state === "running" && now.current?.address) answer = await get(now.current.address, now.current.port, "/env").then((r) => JSON.parse(r.body) as { has: boolean }, () => null);
      if (!answer) await new Promise((r) => setTimeout(r, 500));
    }
    expect(controller.status("secrets_1").state).toBe("running");
    expect(answer).not.toBeNull();
    expect(answer!.has).toBe(true);
  }, 120_000);

  it("stops cleanly: the container goes and the network stays only until the project does", async () => {
    await controller.stop("secrets_1");
    expect(sh("ps", "-a", "--filter", `label=dev.orqestra.worker=${WORKER}`, "-q").stdout.trim()).toBe("");
    expect(controller.status("secrets_1").state).toBe("stopped");
  }, 60_000);

  it("runs the lobby game example in the same locked box, and two players play a round through it", async () => {
    const dir = path.resolve(__dirname, "../../examples/lobby-game");
    const plan = detectHosting({ packageJson: JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as unknown, files: fs.readdirSync(dir) });
    const s = await controller.deploy("lobby_1", dir, plan);
    expect([s.lastError, s.state]).toEqual([null, "running"]);
    const url = `http://${s.current!.address}:${s.current!.port}`;
    try {
      const join = async (name: string) => ((await (await fetch(`${url}/api/join`, { method: "POST", body: JSON.stringify({ name }) })).json()) as { token: string }).token;
      const [ann, bo] = [await join("Ann"), await join("Bo")];
      const act = async (token: string, type: string, more: object = {}) => (await fetch(`${url}/api/act`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ type, ...more }) })).status;
      // The first line of a player's stream is what they see now.
      const see = async (token: string) => {
        const gone = new AbortController();
        const res = await fetch(`${url}/api/events`, { headers: { authorization: `Bearer ${token}` }, signal: gone.signal });
        const reader = res.body!.getReader();
        let text = "";
        while (!text.includes("\n")) text += Buffer.from((await reader.read()).value!).toString();
        gone.abort();
        return JSON.parse(text.split("\n")[0]!) as { lobby: { target: number | null; winner: string | null }; leaderboard: unknown[] };
      };
      expect([await act(ann, "match"), await act(bo, "match"), await act(ann, "start")]).toEqual([200, 200, 200]);
      for (let i = 0; i < 5; i++) await act(bo, "play", { square: (await see(bo)).lobby.target! });
      const end = await see(ann);
      expect([end.lobby.winner, end.leaderboard]).toEqual(["Bo", [{ name: "Bo", wins: 1 }]]);
    } finally {
      await controller.purge("lobby_1");
    }
  }, 120_000);

  it("pauses a project nobody uses and starts it again on the next visit, in a real container", async () => {
    let clock = Date.now();
    const napper = new HostingController({ docker: dockerCli(), root: path.join(tmp, "nap"), worker: WORKER, healthAttempts: 30, healthEveryMs: 500, idleStopMs: 60_000, now: () => clock });
    const { dir, plan } = planOf("secrets");
    expect((await napper.deploy("nap_1", dir, plan)).state).toBe("running");
    clock += 61_000;
    await napper.tick();
    expect(napper.status("nap_1")).toMatchObject({ state: "stopped", asleep: true, current: null });
    const began = Date.now();
    expect(await napper.wake("nap_1")).toBe(true);
    console.log(`woke in ${Date.now() - began} ms`);
    const live = napper.status("nap_1").current!;
    const usage = await napper.usage("nap_1");
    console.log(`usage ${JSON.stringify(usage)}`);
    expect(usage!.memoryMb).toBeGreaterThan(0);
    expect(usage!.cpuPercent).toBeGreaterThanOrEqual(0);
    expect((await get(live.address!, live.port, "/")).status).toBeLessThan(500);
    await napper.purge("nap_1");
  }, 120_000);

  it("never serves what a build linked to outside its own folder", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "orq-outside-"));
    fs.writeFileSync(path.join(outside, "index.html"), "THE-WORKER-ONLY-FILE");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-evil-"));
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    try {
      const s = await controller.deploy("evil_1", dir, { framework: "vite", install: null, build: ["ln", "-s", outside, "dist"], start: null, port: 8080, staticDir: "dist", source: "auto", reason: "test" });
      expect(s.current).toBeNull();
      expect(s.lastError).toMatch(/inside the project/);
    } finally {
      await controller.purge("evil_1");
      fs.rmSync(outside, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  describe("a deleted project (purge)", () => {
    const names = (key: string) => sh("ps", "-a", "--filter", `label=dev.orqestra.project=${key}`, "--format", "{{.Names}}").stdout.trim();
    const nets = (key: string) => sh("network", "ls", "--filter", `label=dev.orqestra.project=${key}`, "--format", "{{.Name}}").stdout.trim();
    const folder = (key: string) => path.join(tmp, "hosting", key);

    it("leaves nothing behind: container, network and files; and touches neither another project, another worker's containers nor the image", async () => {
      const { dir, plan } = planOf("secrets");
      await controller.deploy("gone_1", dir, plan);
      await controller.deploy("stays_1", dir, plan);
      // The same project name in another worker's hands on this machine (Commercial's, say).
      const other = `orq-host-gone_1-v99`;
      sh("run", "-d", "--name", other, "--label", "dev.orqestra.host=1", "--label", "dev.orqestra.project=gone_1", "--label", "dev.orqestra.worker=someone-else", "node:22-bookworm", "sleep", "300");
      try {
        expect(names("gone_1").split("\n")).toHaveLength(2);
        const freed = await controller.purge("gone_1");
        expect(freed).toMatchObject({ containers: 1, networks: 1 });
        expect(freed.bytes).toBeGreaterThan(0);
        expect(names("gone_1")).toBe(other);
        expect(nets("gone_1")).toBe("");
        expect(fs.existsSync(folder("gone_1"))).toBe(false);
        expect(controller.status("gone_1")).toMatchObject({ state: "not_deployed", versions: [] });
        expect(names("stays_1")).toBe("orq-host-stays_1-v1");
        expect(controller.status("stays_1").state).toBe("running");
        expect(sh("image", "inspect", "node:22-bookworm").status).toBe(0);
        // Once more is the same as once.
        expect(await controller.purge("gone_1")).toEqual({ containers: 0, networks: 0, bytes: 0 });
      } finally {
        sh("rm", "-f", other);
        await controller.purge("stays_1");
      }
    }, 120_000);

    it("ends a build that is running, at once, and nothing of it starts afterwards", async () => {
      const { dir, plan } = planOf("secrets");
      const deploying = controller.deploy("building_1", dir, { ...plan, build: ["sleep", "120"] });
      for (let i = 0; i < 100 && names("building_1") === ""; i++) await new Promise((r) => setTimeout(r, 100));
      expect(names("building_1")).toBe("orq-build-building_1-v1");
      const t = Date.now();
      await controller.purge("building_1");
      expect(Date.now() - t).toBeLessThan(20_000);
      expect((await deploying).lastError).toMatch(/failed|deleted/);
      expect(names("building_1") + nets("building_1")).toBe("");
      expect(fs.existsSync(folder("building_1"))).toBe(false);
    }, 120_000);

    it("removes what a worker that died left behind, though the new one does not know the project", async () => {
      const { dir, plan } = planOf("secrets");
      await controller.deploy("orphan_1", dir, plan);
      const next = new HostingController({ docker: dockerCli(), root: path.join(tmp, "hosting"), worker: WORKER });
      expect(await next.purge("orphan_1")).toMatchObject({ containers: 1, networks: 1 });
      expect(names("orphan_1") + nets("orphan_1")).toBe("");
      expect(fs.existsSync(folder("orphan_1"))).toBe(false);
    }, 120_000);
  });
});
