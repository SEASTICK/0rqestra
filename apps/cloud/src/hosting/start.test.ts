import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { readHostingConfig, startHosting } from "./start";
import type { StorageLike } from "./source";

const SECRET = "h".repeat(40);
const OWNER = "00000000-0000-4000-8000-0000000000aa";
const ON = { ORQ_HOSTING: "1", ORQ_HOSTING_SECRET: SECRET, ORQ_HOSTING_DOMAIN: "sites.test" };

describe("hosting settings", () => {
  it("is off unless it is switched on, and then changes nothing in the worker's other settings", () => {
    expect(readHostingConfig({})).toEqual({ config: null });
    expect(readHostingConfig({ ORQ_HOSTING: "0", ORQ_HOSTING_DOMAIN: "x" })).toEqual({ config: null });
    expect(readHostingConfig({ ORQ_HOSTING: "true" })).toEqual({ config: null });
  });

  it("reads a domain or an sslip address, with the defaults", () => {
    expect(readHostingConfig(ON)).toEqual({ config: { gatewayPort: 8830, secret: SECRET, url: { mode: "domain", domain: "sites.test" }, maxProjects: 3, idleMinutes: 15 } });
    expect(readHostingConfig({ ORQ_HOSTING: "1", ORQ_HOSTING_SECRET: SECRET, ORQ_HOSTING_SSLIP_IP: "161.35.194.152", ORQ_HOSTING_GATEWAY_PORT: "9000", ORQ_HOSTING_MAX_PROJECTS: "5", ORQ_HOSTING_IDLE_MINUTES: "30" }))
      .toEqual({ config: { gatewayPort: 9000, secret: SECRET, url: { mode: "sslip", ip: "161.35.194.152" }, maxProjects: 5, idleMinutes: 30 } });
  });

  it("reads the relay its projects' members come through, and takes only an address that is encrypted", () => {
    const relay = "wss://live.example.test/v1/hosting";
    expect(readHostingConfig({ ...ON, ORQ_HOSTING_RELAY: relay })).toMatchObject({ config: { relay } });
    for (const bad of ["ws://live.example.test/v1/hosting", "https://live.example.test/v1/hosting", "wss://live.example.test/", "wss://a:b@live.example.test/v1/hosting", "nonsense"]) expect(readHostingConfig({ ...ON, ORQ_HOSTING_RELAY: bad })).toEqual({ problems: ["ORQ_HOSTING_RELAY"] });
  });

  it("names what is wrong and never says a value", () => {
    const problems = (env: Record<string, string>) => (readHostingConfig({ ORQ_HOSTING: "1", ...env }) as { problems: string[] }).problems;
    expect(problems({})).toEqual(["ORQ_HOSTING_SECRET", "ORQ_HOSTING_DOMAIN or ORQ_HOSTING_SSLIP_IP"]);
    expect(problems({ ...ON, ORQ_HOSTING_SECRET: "short" })).toEqual(["ORQ_HOSTING_SECRET"]);
    for (const d of ["orqestra.se", "x.orqestra.se", "no_dot", "a b.se"]) expect(problems({ ...ON, ORQ_HOSTING_DOMAIN: d })).toEqual(["ORQ_HOSTING_DOMAIN"]);
    expect(problems({ ...ON, ORQ_HOSTING_DOMAIN: "", ORQ_HOSTING_SSLIP_IP: "300.1.1.1" })).toEqual(["ORQ_HOSTING_SSLIP_IP"]);
    expect(problems({ ...ON, ORQ_HOSTING_SSLIP_IP: "1.2.3.4" })[0]).toMatch(/not together/);
    expect(problems({ ...ON, ORQ_HOSTING_GATEWAY_PORT: "80", ORQ_HOSTING_MAX_PROJECTS: "11", ORQ_HOSTING_IDLE_MINUTES: "-1" })).toEqual(["ORQ_HOSTING_GATEWAY_PORT", "ORQ_HOSTING_MAX_PROJECTS", "ORQ_HOSTING_IDLE_MINUTES"]);
    expect(JSON.stringify(problems({ ...ON, ORQ_HOSTING_SECRET: "tiny" }))).not.toContain("tiny");
  });
});

// The whole path in one process: a request in a pretend database, files in a pretend bucket, docker scripted, and a real server that
// plays the project. The gateway is reached over a real socket.
describe("hosting started on a worker", () => {
  let tmp = "";
  let appPort = 0;
  const app = http.createServer((req, res) => res.end(`hello from the project (${req.url})`));
  const LINK = "a-secret-link-for-the-test-1234";
  type Row = { id: string; owner_id: string; project_id: string; action: string; manual: unknown; limits: unknown };
  const db = { queue: [] as Row[], finished: [] as { id: string; status: string; message: string }[], reports: [] as { project: string; status: Record<string, unknown>; url: string | null }[], links: new Set<string>(), checks: 0 };
  const dockerCalls: string[][] = [];
  const ok = (stdout = "") => Promise.resolve({ code: 0, stdout, stderr: "" });
  const docker: Docker = {
    run: (args) => (dockerCalls.push(args), args[0] === "network" && args[1] === "inspect" ? Promise.resolve({ code: 1, stdout: "", stderr: "" }) : args[0] === "inspect" ? ok("127.0.0.1\n") : args[0] === "ps" ? ok("") : ok("id\n")),
    start: () => {
      throw new Error("not used");
    },
  };
  const store: StorageLike = {
    list: (prefix) => Promise.resolve(prefix === `${OWNER}/padel` ? [`${prefix}/package.json`, `${prefix}/server.js`, `${prefix}/node_modules/x/i.js`] : []),
    get: (key) => Promise.resolve(Buffer.from(key.endsWith("package.json") ? JSON.stringify({ scripts: { start: "node server.js" } }) : "x")),
  };
  // The database's functions, as the worker calls them over REST.
  const fetchFn = ((url: string, init: { body: string }) => {
    const fn = url.split("/").pop()!;
    const a = JSON.parse(init.body) as Record<string, unknown>;
    let out: unknown = null;
    if (fn === "hosting_claim") out = db.queue.shift() ?? null;
    else if (fn === "hosting_finish") {
      db.finished.push({ id: a.p_request as string, status: a.p_status as string, message: a.p_message as string });
      out = true;
    }
    else if (fn === "hosting_report") db.reports.push({ project: a.p_project as string, status: a.p_status as Record<string, unknown>, url: a.p_url as string | null });
    else if (fn === "hosting_check") {
      db.checks++;
      const hash = typeof a.p_token_hash === "string" ? a.p_token_hash.replace(/^\\x/, "") : null;
      // As the real function: a project is known by its own id, and an unknown one is refused.
      out = { allow: a.p_owner === OWNER && a.p_project === "padel" && hash !== null && db.links.has(hash), epoch: 1, reason: "link" };
    }
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(out === null ? "" : JSON.stringify(out)) });
  }) as never;
  const get = (port: number, host: string, p: string, cookie?: string) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: p, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
      }).on("error", reject);
    });
  const until = async (test: () => boolean, ms = 4_000) => {
    const end = Date.now() + ms;
    while (!test()) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  beforeAll(async () => {
    await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
    appPort = (app.address() as net.AddressInfo).port;
  });
  afterAll(() => void app.close());
  let stop: (() => Promise<void>) | null = null;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-start-"));
    db.queue.length = 0;
    db.finished.length = 0;
    db.reports.length = 0;
    db.links.clear();
    db.checks = 0;
    dockerCalls.length = 0;
  });
  afterEach(async () => {
    await stop?.();
    stop = null;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const begin = () => startHosting({
    config: { gatewayPort: 0, secret: SECRET, url: { mode: "domain", domain: "sites.test" }, maxProjects: 3, idleMinutes: 0 },
    auth: { url: "https://db.test", serviceKey: "k", fetch: fetchFn },
    store, docker, workRoot: tmp, worker: "w1", pollMs: 25, log: () => undefined,
  });
  const request = (id: string, action: string, manual: unknown = null): Row => ({ id: `10000000-0000-4000-8000-00000000000${id}`, owner_id: OWNER, project_id: "padel", action, manual, limits: {} });

  it("takes a deploy from the queue, runs the project, tells the database, and lets in only a link the owner made", async () => {
    db.links.add(createHash("sha256").update(LINK).digest("hex"));
    db.queue.push(request("1", "deploy", { port: appPort }));
    const h = await begin();
    stop = h.stop;
    await until(() => db.finished.length === 1);
    expect(db.finished[0]).toMatchObject({ status: "done", message: "Version 1 is running." });
    // The files came from the bucket, without node_modules, and the container was made the locked way.
    const run = dockerCalls.find((a) => a[0] === "run" && !a.includes("--rm"))!;
    expect(run).toEqual(expect.arrayContaining(["--read-only", "--cap-drop", "ALL", "--network"]));
    expect(run.join(" ")).not.toMatch(/--publish|-p |--privileged/);
    // The database was told, with an address and without anything inside the machine.
    const last = db.reports.at(-1)!;
    expect(last).toMatchObject({ status: { state: "running", version: 1 }, url: expect.stringMatching(/^https:\/\/padel-[0-9a-f]{12}-[0-9a-f]{8}\.sites\.test\/$/) as string });
    expect(JSON.stringify(db.reports)).not.toContain("127.0.0.1");
    const host = new URL(last.url!).host;
    // Nobody is let in without a link; with the owner's link they are.
    expect((await get(h.gatewayPort, host, "/")).status).toBe(403);
    expect((await get(h.gatewayPort, "nobody.sites.test", "/")).status).toBe(404);
    const entered = await get(h.gatewayPort, host, `/__orq/link?k=${LINK}`);
    expect(entered.status).toBe(303);
    const page = await get(h.gatewayPort, host, "/lobby", String(entered.headers["set-cookie"]).split(";")[0]);
    expect(page).toMatchObject({ status: 200, body: "hello from the project (/lobby)" });
    expect(db.checks).toBeGreaterThan(0);
    // A stop takes the project off its address.
    db.queue.push(request("2", "stop"));
    await until(() => db.finished.length === 2);
    expect(db.finished[1]).toMatchObject({ status: "done", message: "Stopped." });
    expect((await get(h.gatewayPort, host, "/", String(entered.headers["set-cookie"]).split(";")[0])).status).toBe(404);
  });

  it("takes its projects back after the worker restarts, and does not tear them down", async () => {
    db.queue.push(request("1", "deploy", { port: appPort }));
    const first = await begin();
    await until(() => db.finished.length === 1);
    await first.stop();
    dockerCalls.length = 0;
    const second = await begin();
    stop = second.stop;
    expect(second.service.statuses().map((s) => [s.state, s.versions])).toEqual([["running", [1]]]);
    expect(dockerCalls.filter((a) => a[0] === "rm")).toEqual([]);
    // Windows has no owner-only file modes (it reports 0o666), so this is checked where the worker runs.
    if (process.platform !== "win32") expect(fs.statSync(path.join(tmp, "hosting-state.json")).mode & 0o077).toBe(0);
  });

  it("says what is wrong when a project has no files in the cloud, and goes on", async () => {
    db.queue.push({ ...request("1", "deploy"), project_id: "empty" });
    const h = await begin();
    stop = h.stop;
    await until(() => db.finished.length === 1);
    expect(db.finished[0]).toMatchObject({ status: "failed", message: expect.stringMatching(/^(?=.{1,240}$).*on your computer only.*Add a teammate.*Keep files in Orqestra Cloud/) as string });
  });
});
