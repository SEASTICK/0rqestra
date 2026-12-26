import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { HostingController, parseStats, HostingError, type HostEvent } from "./controller";
import { detectHosting } from "./detect";

// The controller against a scripted docker: it checks the calls and the states, not the isolation (host-box.test.ts and the
// real-docker tests do that).
interface Script {
  buildCode: number;
  runCode: number;
  ip: string;
  healthy: boolean;
  // What `docker inspect` says about the running container ("true 0", "false 137"), and what `docker logs` prints.
  running: string;
  logs: string;
}

describe("the Hosting Controller", () => {
  let tmp = "";
  let script: Script;
  let calls: string[][];
  let events: HostEvent[];
  let now = 1_000;
  const nets = new Set<string>();
  let envLog: { args: string[]; env: Record<string, string> | undefined }[] = [];

  const res = (code: number, stdout = "", stderr = "") => Promise.resolve({ code, stdout, stderr });
  const docker: Docker = {
    run(args, opts) {
      calls.push(args);
      envLog.push({ args, env: opts?.env });
      const [c, sub] = args;
      if (c === "network" && sub === "inspect") return res(nets.has(args[2]!) ? 0 : 1);
      if (c === "network" && sub === "create") {
        nets.add(args.at(-1)!);
        return res(0);
      }
      if (c === "run" && args.includes("--rm")) return res(script.buildCode, "built ok\n", script.buildCode ? "boom\n" : "");
      if (c === "run") return res(script.runCode, "id\n", script.runCode ? "no space left\n" : "");
      if (c === "inspect" && args.includes("{{.State.Running}} {{.State.ExitCode}}")) return res(0, `${script.running}\n`);
      if (c === "inspect") return res(0, `${script.ip}\n`);
      if (c === "logs") return res(0, script.logs, "");
      return res(0);
    },
    start() {
      throw new Error("not used");
    },
  };
  const make = (more: Partial<ConstructorParameters<typeof HostingController>[0]> = {}) =>
    new HostingController({
      docker, root: path.join(tmp, "hosting"), user: "1000:1000", now: () => now, sleep: () => Promise.resolve(), healthAttempts: 3,
      probe: () => Promise.resolve(script.healthy), onEvent: (e) => events.push(e), ...more,
    });
  const project = (name: string, files: Record<string, string>): string => {
    const dir = path.join(tmp, "src", name);
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };
  const nodePlan = detectHosting({ packageJson: { scripts: { start: "node server.js", build: "echo" } }, files: ["package.json", "server.js"] });
  const names = (verb: string) => calls.filter((c) => c[0] === verb).map((c) => c[c.indexOf("--name") + 1] ?? c.at(-1));

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-hosting-"));
    script = { buildCode: 0, runCode: 0, ip: "172.30.0.2", healthy: true, running: "true 0", logs: "" };
    now = 1_000;
    calls = [];
    envLog = [];
    events = [];
    nets.clear();
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("is not deployed until it is", () => {
    expect(make().status("padel")).toMatchObject({ state: "not_deployed", current: null, versions: [] });
  });

  it("deploys: copies the files, builds, starts, waits until it answers, and reports its address", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x", "node_modules/big/x.js": "x", ".git/config": "x" });
    const c = make();
    const s = await c.deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "running", versions: [1], lastError: null });
    expect(s.current).toMatchObject({ version: 1, kind: "container", address: "172.30.0.2", port: 3000 });
    // The version folder has the project's files but neither node_modules nor .git.
    const dir = path.join(tmp, "hosting", "padel", "v1");
    expect(fs.existsSync(path.join(dir, "server.js"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "node_modules"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".git"))).toBe(false);
    // The build ran before the start, and the network was made once.
    const kinds = calls.map((a) => (a[0] === "run" ? (a.includes("--rm") ? "build" : "serve") : a.slice(0, 2).join(" ")));
    expect(kinds.indexOf("build")).toBeLessThan(kinds.indexOf("serve"));
    expect(kinds.filter((k) => k === "network create")).toHaveLength(1);
    expect(s.buildLog).toEqual(expect.arrayContaining(["$ npm run build", "built ok"]));
    expect(events.map((e) => e.type)).toEqual(["deploy_started", "deploy_ok"]);
  });

  it("starts the new version next to the old one and stops the old one only after the new one answers", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    calls.length = 0;
    const s = await c.deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "running", versions: [1, 2] });
    expect(s.current?.version).toBe(2);
    const serve = calls.findIndex((a) => a[0] === "run" && !a.includes("--rm"));
    const stopOld = calls.findIndex((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v1");
    expect(serve).toBeGreaterThan(-1);
    expect(stopOld).toBeGreaterThan(serve);
  });

  it("keeps the old version running when the new build fails, and removes what failed", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    script.buildCode = 1;
    calls.length = 0;
    const s = await c.deploy("padel", src, nodePlan);
    expect(s.state).toBe("running");
    expect(s.current?.version).toBe(1);
    // The scripted docker fails every build step, so the first one (install) is the one reported.
    expect(s.lastError).toMatch(/npm install failed \(exit 1\)/);
    expect(s.buildLog).toEqual(expect.arrayContaining(["boom"]));
    expect(fs.existsSync(path.join(tmp, "hosting", "padel", "v2"))).toBe(false);
    expect(calls.some((a) => a[0] === "run" && !a.includes("--rm"))).toBe(false);
    expect(names("rm")).not.toContain("orq-host-padel-v1");
    expect(events.at(-1)).toMatchObject({ type: "deploy_failed", version: 2 });
  });

  it("keeps the old version when the new one never answers, and removes the new container", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    script.healthy = false;
    calls.length = 0;
    const s = await c.deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "running" });
    expect(s.current?.version).toBe(1);
    expect(s.lastError).toMatch(/did not answer on port 3000/);
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v2")).toBe(true);
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v1")).toBe(false);
  });

  it("is failed, not running, when the first deploy cannot start", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    script.runCode = 125;
    const s = await make().deploy("padel", src, nodePlan);
    expect(s).toMatchObject({ state: "failed", current: null, versions: [] });
    expect(s.lastError).toMatch(/no space left/);
  });

  it("goes back to an earlier version, and stops the one it leaves", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    await c.deploy("padel", src, nodePlan);
    calls.length = 0;
    const s = await c.rollback("padel");
    expect(s).toMatchObject({ state: "running" });
    expect(s.current?.version).toBe(1);
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v2")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "rolled_back", version: 1 });
    await expect(c.rollback("padel")).rejects.toThrow(/no earlier version/);
  });

  it("serves a page of files without any container", async () => {
    const src = project("site", { "index.html": "<h1>hi</h1>" });
    const plan = detectHosting({ packageJson: null, files: ["index.html"] });
    const s = await make().deploy("site", src, plan);
    expect(s).toMatchObject({ state: "running" });
    expect(s.current).toMatchObject({ kind: "files", address: null, root: path.join(tmp, "hosting", "site", "v1", ".orq-public") });
    expect(calls.some((a) => a[0] === "run")).toBe(false);
  });

  it("stops and starts again from the last version that ran", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    expect(await c.stop("padel")).toMatchObject({ state: "stopped", current: null });
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-padel-v1")).toBe(true);
    const s = await c.start("padel");
    expect(s).toMatchObject({ state: "running" });
    expect(s.current?.version).toBe(1);
    expect((await c.start("padel")).current?.version).toBe(1);
  });

  it("keeps only the newest versions on disk", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make({ keepVersions: 2 });
    for (let i = 0; i < 4; i++) await c.deploy("padel", src, nodePlan);
    expect(c.status("padel").versions).toEqual([3, 4]);
    expect(fs.readdirSync(path.join(tmp, "hosting", "padel")).sort()).toEqual(["v3", "v4"]);
  });

  it("refuses without changing anything: bad id, unknown plan, too big, too many projects, and a second deploy at once", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make({ maxProjects: 1 });
    await expect(c.deploy("../x", src, nodePlan)).rejects.toThrow(HostingError);
    await expect(c.deploy("a", src, detectHosting({ packageJson: null, files: ["notes.txt"] }))).rejects.toThrow(/start command/);
    await expect(c.deploy("a", src, nodePlan, { diskMb: 0.000001 })).rejects.toThrow(/over its/);
    await c.deploy("padel", src, nodePlan);
    await expect(c.deploy("other", src, nodePlan)).rejects.toThrow(/Only 1 projects/);
    expect(c.status("other").state).toBe("not_deployed");
    // A project may redeploy itself even when the machine is full.
    await expect(c.deploy("padel", src, nodePlan)).resolves.toMatchObject({ state: "running" });
    // A second deploy while one is running is refused.
    const first = c.deploy("padel", src, nodePlan);
    await expect(c.deploy("padel", src, nodePlan)).rejects.toThrow(/already running/);
    await first;
    // An invalid id is thrown without an event (it is not a project name to log); the other four are logged.
    expect(events.filter((e) => e.type === "refused")).toHaveLength(4);
  });

  it("is not left half-way when something unexpected breaks", async () => {
    const c = make();
    const s = await c.deploy("padel", path.join(tmp, "does-not-exist"), nodePlan);
    expect(s.state).toBe("failed");
    expect(s.lastError).toBeTruthy();
    expect(await make().deploy("x", project("x", { "package.json": "{}", "server.js": "x" }), nodePlan)).toMatchObject({ state: "running" });
  });

  it("starts a project again when it stops on its own, after the policy's wait, and keeps what it printed", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    await c.tick();
    expect(c.status("padel").state).toBe("running");
    script.running = "false 137";
    script.logs = "listening\nTypeError: x is not a function\n";
    await c.tick();
    expect(c.status("padel")).toMatchObject({ state: "starting" });
    expect(c.status("padel").lastError).toMatch(/exit 137.*again in 2 s/);
    expect(await c.logs("padel")).toEqual(["listening", "TypeError: x is not a function"]);
    // Not yet due: nothing happens.
    calls.length = 0;
    now += 1_000;
    await c.tick();
    expect(calls.some((a) => a[0] === "run")).toBe(false);
    // Due: it starts again and is running.
    script.running = "true 0";
    now += 1_500;
    await c.tick();
    expect(c.status("padel")).toMatchObject({ state: "running", lastError: null });
    expect(calls.some((a) => a[0] === "run" && !a.includes("--rm"))).toBe(true);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["crashed", "restarting", "restarted"]));
  });

  it("gives up after too many crashes in a short time, and says why; a manual start works afterwards", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make({ restart: { maxRestarts: 2, windowMs: 60_000, baseDelayMs: 1_000, maxDelayMs: 4_000 } });
    await c.deploy("padel", src, nodePlan);
    script.running = "false 1";
    script.logs = "boom\n";
    for (let i = 0; i < 3; i++) {
      await c.tick();
      now += 5_000;
      await c.tick();
    }
    const s = c.status("padel");
    expect(s).toMatchObject({ state: "failed", current: null });
    expect(s.lastError).toMatch(/left stopped/);
    expect(events.at(-1)).toMatchObject({ type: "gave_up" });
    expect(await c.logs("padel")).toEqual(["boom"]);
    // Fixed, and started by hand.
    script.running = "true 0";
    expect((await c.start("padel")).state).toBe("running");
  });

  it("counts a failed restart as another crash", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    await c.deploy("padel", src, nodePlan);
    script.running = "false 1";
    await c.tick();
    script.runCode = 125;
    now += 3_000;
    await c.tick();
    expect(c.status("padel").lastError).toMatch(/Could not start/);
    expect(events.filter((e) => e.type === "crashed")).toHaveLength(2);
  });

  it("reads the project's log with a cap, without control characters, and returns nothing for an unknown project", async () => {
    const src = project("padel", { "package.json": "{}", "server.js": "x" });
    const c = make();
    expect(await c.logs("nobody")).toEqual([]);
    await c.deploy("padel", src, nodePlan);
    script.logs = `${Array.from({ length: 5 }, (_, i) => `line ${i}`).join("\n")}\n\u001b[31mred\u0000\n`;
    expect((await c.logs("padel", 3)).length).toBe(3);
    // eslint-disable-next-line no-control-regex
    expect((await c.logs("padel", 1_000_000)).join("\n")).not.toMatch(/[\u0000-\u0008\u001b]/);
    expect((await c.logs("padel", Number.NaN)).length).toBeGreaterThan(0);
    await expect(c.logs("../x")).rejects.toThrow(HostingError);
    const calls1 = calls.filter((a) => a[0] === "logs").at(-1)!;
    expect(calls1).toContain("200");
  });

  it("does not look at a project while it is being deployed, and does nothing for pages of files", async () => {
    const c = make();
    await c.deploy("site", project("site", { "index.html": "x" }), detectHosting({ packageJson: null, files: ["index.html"] }));
    calls.length = 0;
    await c.tick();
    expect(calls).toEqual([]);
  });

  it("stops a project nobody has opened for a while, and not one that is being used", async () => {
    const c = make({ idleStopMs: 10 * 60_000 });
    await c.deploy("busy", project("busy", { "package.json": "{}", "server.js": "x" }), nodePlan);
    await c.deploy("idle", project("idle", { "package.json": "{}", "server.js": "x" }), nodePlan);
    now += 9 * 60_000;
    c.touch("busy");
    now += 2 * 60_000;
    await c.tick();
    expect(c.status("busy").state).toBe("running");
    expect(c.status("idle")).toMatchObject({ state: "stopped" });
    expect(c.status("idle")).toMatchObject({ asleep: true, lastError: null });
    expect(calls.some((a) => a[0] === "rm" && a.at(-1) === "orq-host-idle-v1")).toBe(true);
    // A visit starts it again, once however many come at the same time, and the idle clock starts from then.
    calls.length = 0;
    expect(await Promise.all([c.wake("idle"), c.wake("idle")])).toEqual([true, true]);
    expect(calls.filter((a) => a[0] === "run")).toHaveLength(1);
    expect(c.status("idle")).not.toHaveProperty("asleep");
    now += 60_000;
    await c.tick();
    expect(c.status("idle").state).toBe("running");
    // Without a limit nothing is ever stopped for being idle.
    const never = make();
    await never.deploy("old", project("old", { "package.json": "{}", "server.js": "x" }), nodePlan);
    now += 365 * 24 * 3_600_000;
    await never.tick();
    expect(never.status("old").state).toBe("running");
  });

  it("wakes only what was paused for being idle, also after a restart of the worker", async () => {
    const c = make({ idleStopMs: 60_000, maxProjects: 1 });
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    now += 61_000;
    await c.tick();
    const after = make({ idleStopMs: 60_000, maxProjects: 1 });
    after.restore(JSON.parse(JSON.stringify(c.snapshot())));
    expect(after.status("padel")).toMatchObject({ state: "stopped", asleep: true });
    // No room on the machine: it stays paused, to be woken later.
    await after.deploy("other", project("other", { "package.json": "{}", "server.js": "x" }), nodePlan);
    expect(await after.wake("padel")).toBe(false);
    expect(after.status("padel").asleep).toBe(true);
    await after.stop("other");
    expect(await after.wake("padel")).toBe(true);
    // Stopped by a person: a visit does not start it.
    await after.stop("padel");
    expect(await after.wake("padel")).toBe(false);
    expect(await after.wake("never")).toBe(false);
  });

  it("says what a running project takes, and leaves out what it cannot read", async () => {
    expect(parseStats("0.60%;12.3MiB / 512MiB\n")).toEqual({ cpuPercent: 1, memoryMb: 12 });
    expect(parseStats("134.00%;1.5GiB / 2GiB")).toEqual({ cpuPercent: 134, memoryMb: 1536 });
    expect(parseStats("--;-- / --")).toEqual({});
    const c = make();
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    const real = docker.run;
    docker.run = (args, o) => (args[0] === "stats" ? res(1) : real(args, o));
    const unread = await c.usage("padel");
    expect(unread).toMatchObject({ diskMb: 1 });
    expect(unread).not.toHaveProperty("cpuPercent");
    await c.stop("padel");
    expect(await c.usage("padel")).toBeNull();
    expect(await c.usage("never")).toBeNull();
  });

  it("removes hosting containers it does not know, and only those", async () => {
    const c = make();
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    const listed = "orq-host-padel-v1\norq-host-ghost-v4\nsome-other-container\norq-host-$(rm -rf)-v1\n";
    const real = docker.run;
    docker.run = (args, o) => (args[0] === "ps" ? res(0, listed) : real(args, o));
    calls.length = 0;
    expect(await c.cleanup()).toBe(1);
    docker.run = real;
    expect(calls.filter((a) => a[0] === "rm").map((a) => a.at(-1))).toEqual(["orq-host-ghost-v4"]);
  });

  it("labels everything with its own worker, and cleans up only what carries that label, so two workers on one machine leave each other alone", async () => {
    const dev = make({ worker: "dev-hosting-1" });
    await dev.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    const made = calls.filter((a) => a[0] === "network" && a[1] === "create" || a[0] === "run");
    expect(made.length).toBeGreaterThan(1);
    for (const args of made) {
      expect(args).toContain("dev.orqestra.worker=dev-hosting-1");
      expect(args).toContain("dev.orqestra.host=1");
    }
    calls.length = 0;
    await dev.cleanup();
    const listing = calls.find((a) => a[0] === "ps")!;
    expect(listing).toContain("label=dev.orqestra.host=1");
    expect(listing).toContain("label=dev.orqestra.worker=dev-hosting-1");
    // A worker without an id (the way it was) still lists by the host label only, and never claims another worker's label.
    calls.length = 0;
    await make().cleanup();
    expect(calls.find((a) => a[0] === "ps")!.some((x) => x.startsWith("label=dev.orqestra.worker="))).toBe(false);
    // An id that is not a plain name is not put on a label.
    calls.length = 0;
    const odd = make({ worker: "a b;c" });
    await odd.deploy("odd", project("odd", { "package.json": "{}", "server.js": "x" }), nodePlan);
    expect(calls.flat().some((x) => x.startsWith("dev.orqestra.worker="))).toBe(false);
  });

  describe("a project's own secrets", () => {
    const VALUE = "sk_live_THE-SECRET-VALUE-1234567890";
    const withSecrets = (more: Partial<ConstructorParameters<typeof HostingController>[0]> = {}) => make({ secretsFor: () => Promise.resolve({ STRIPE_KEY: VALUE, DATABASE_URL: "postgres://user:pw-12345@db/app" }), ...more });
    const deployIt = (c: HostingController) => c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);

    it("hands them to the container as environment by name, with the value in docker's environment and in no argument anywhere", async () => {
      const c = withSecrets();
      await deployIt(c);
      const started = envLog.find((x) => x.args[0] === "run" && !x.args.includes("--rm"))!;
      expect(started.args).toEqual(expect.arrayContaining(["-e", "STRIPE_KEY", "-e", "DATABASE_URL"]));
      expect(started.env).toEqual({ STRIPE_KEY: VALUE, DATABASE_URL: "postgres://user:pw-12345@db/app" });
      // Not in one argument of any docker call (a command line can be read by every process on the machine), nor in any event or the status.
      expect(JSON.stringify(calls)).not.toContain("THE-SECRET-VALUE");
      expect(JSON.stringify(calls)).not.toContain("pw-12345");
      expect(JSON.stringify([events, c.status("padel"), c.snapshot()])).not.toContain("THE-SECRET-VALUE");
      // The build never gets them: it runs third-party install scripts.
      for (const b of envLog.filter((x) => x.args.includes("--rm"))) expect(b.env).toBeUndefined();
    });

    it("never writes them into the state it keeps for a restart", async () => {
      const c = withSecrets();
      await deployIt(c);
      expect(JSON.stringify(c.snapshot())).not.toMatch(/THE-SECRET-VALUE|pw-12345|STRIPE_KEY/);
    });

    it("takes them out of what the project prints, of the crash log, of the status and of the events", async () => {
      const c = withSecrets();
      await deployIt(c);
      script.logs = `listening\nusing key ${VALUE} to charge\nconnect postgres://user:pw-12345@db/app failed\n`;
      const logs = (await c.logs("padel")).join("\n");
      expect(logs).toContain("listening");
      expect(logs).not.toMatch(/THE-SECRET-VALUE|pw-12345/);
      expect(logs).toContain("using key *** to charge");
      // A start that fails and quotes a value in its error says nothing of it.
      const d = withSecrets();
      const real = docker.run;
      docker.run = (args, o) => (args[0] === "run" && !args.includes("--rm") ? res(1, "", `could not start with ${VALUE}`) : real(args, o));
      try {
        const failed = await d.deploy("other", project("other", { "package.json": "{}", "server.js": "x" }), nodePlan);
        expect(failed.lastError).toMatch(/Could not start the project: could not start with \*\*\*/);
        expect(JSON.stringify([failed, events])).not.toContain("THE-SECRET-VALUE");
      } finally {
        docker.run = real;
      }
    });

    it("asks again at every start, so a changed or removed secret is what the next start gets", async () => {
      let current: Record<string, string> = { A_KEY: "first-value-1" };
      const c = make({ secretsFor: () => Promise.resolve(current) });
      await deployIt(c);
      await c.stop("padel");
      current = { A_KEY: "second-value-2" };
      await c.start("padel");
      const runs = envLog.filter((x) => x.args[0] === "run" && !x.args.includes("--rm"));
      expect(runs.map((r) => r.env)).toEqual([{ A_KEY: "first-value-1" }, { A_KEY: "second-value-2" }]);
      await c.stop("padel");
      current = {};
      await c.start("padel");
      expect(envLog.filter((x) => x.args[0] === "run" && !x.args.includes("--rm")).at(-1)!.env).toBeUndefined();
    });

    it("does not start a project whose secrets cannot be read, and does not start it without them", async () => {
      const c = make({ secretsFor: () => Promise.reject(new Error("db down")) });
      const s = await deployIt(c);
      expect(s.lastError).toMatch(/secrets could not be read/);
      expect(calls.filter((x) => x[0] === "run" && !x.includes("--rm"))).toEqual([]);
    });

    it("gives a container only names that are plain and not ones that change how the box behaves", async () => {
      const c = make({ secretsFor: () => Promise.resolve({ OK_NAME: "value-1234", PATH: "/evil", NODE_OPTIONS: "--require /x", LD_PRELOAD: "/x.so", HTTPS_PROXY: "http://x", lower: "x", "A-B": "y", NPM_CONFIG_REGISTRY: "http://evil" }) });
      await deployIt(c);
      const started = envLog.find((x) => x.args[0] === "run" && !x.args.includes("--rm"))!;
      expect(started.env).toEqual({ OK_NAME: "value-1234" });
      expect(started.args.filter((a, i) => started.args[i - 1] === "-e" && !a.includes("="))).toEqual(["OK_NAME"]);
    });
  });

  it("says which attempt its build log is of and whether that build worked, so each build's log can be kept under its own number", async () => {
    const c = make();
    expect(c.status("padel").build ?? null).toBeNull();
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "x" }), nodePlan);
    expect(c.status("padel").build).toEqual({ attempt: 1, ok: true });
    script.buildCode = 1;
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "y" }), nodePlan);
    expect(c.status("padel").build).toEqual({ attempt: 2, ok: false });
    expect(c.status("padel").buildLog.join("\n")).toMatch(/boom|failed/);
    // The version that worked still runs, and the next attempt is the next number.
    expect(c.status("padel").current?.version).toBe(1);
    script.buildCode = 0;
    await c.deploy("padel", project("padel", { "package.json": "{}", "server.js": "z" }), nodePlan);
    expect(c.status("padel").build).toEqual({ attempt: 3, ok: true });
  });
});

