// Cloud Execution end to end, on this machine, with nothing paid and no AI company called:
//   - Postgres with every migration, behind the real PostgREST (Docker), so every read and write goes through the same
//     roles and row-level security as in Supabase;
//   - Storage: a small stand-in for Supabase's Storage API that keeps the bytes in memory but asks Postgres, in the
//     caller's role, whether each read, write and delete is allowed (the bucket's real policies decide);
//   - the AI gateway's own code (supabase/functions/ai-gateway/core.ts) with the run tokens and the real books
//     (gateway_reserve, gateway_settle), and a scripted model in place of the AI company;
//   - the worker as it ships (apps/cloud/dist/worker.cjs, from main.ts) in its own process, with gVisor, the run
//     firewall, a disk per run and the package mirror;
//   - the app's own client for cloud runs (main/cloud/cloud-runs.ts over main/teams/supabase-api.ts), as the web app
//     and the desktop app use it.
// A person starts a task; several agents build and test it in the cloud; the person "closes the browser" (stops
// asking); the worker is killed mid-run and another worker resumes it; the person opens Orqestra on another device,
// answers the run's question, and finds the result, the files and the preview; the cost is on their account only.
// Another person can see, answer, stop, read or preview none of it.
//
// Needs root, Docker with runsc, and a local Postgres (as run-box.docker.test.ts and cloud-c1.pg.test.ts):
//   ORQ_CLOUD_DOCKER=1 ORQ_CLOUD_ROOT=1 PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/cloud-e2e.pg.test.ts
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CloudRuns, type CloudBackend, type CloudView } from "../../desktop/src/main/cloud/cloud-runs";
import { SupabaseApi } from "../../desktop/src/main/teams/supabase-api";
import { bridgeName } from "./firewall";

// The Edge Functions' own code (Deno, outside this app's TypeScript project), loaded as the test starts.
type Fetch = (url: string, init: { body?: string }) => Promise<Response>;
type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };
type RunCap = { id: string; userId: string; capMicros: number } | null;
type Database = {
  reserve(user: string, provider: string, model: string, project: string | null, micros: number, providerMicros: number, agent: string | null, task: string | null, run?: RunCap): Promise<unknown>;
  settle(hold: string, outcome: string, usage: Usage, providerCost: number, charged: number, info: { estimated: boolean; status: number | null }): Promise<unknown>;
};
type Gateway = {
  cloudRunOf(v: unknown): RunCap;
  configFrom(env: (n: string) => string | undefined): unknown;
  modelList(config: unknown, user: string): unknown;
  handle(user: string, body: unknown, o: { config: unknown; db: Database; run: RunCap; fetch: Fetch }): Promise<{ status: number; body?: unknown; stream?: ReadableStream }>;
};
type PreviewCore = {
  previewLink(config: { domain: string; secret: string }, input: unknown, user: string, row: unknown): Promise<{ status: number; body: unknown }>;
  grantFor(secret: string, token: string, user: string, exp: number): Promise<string>;
};
let gw: Gateway;
let pv: PreviewCore;
const load = async <T>(file: string) => (await import(pathToFileURL(path.resolve(file)).href)) as T;

const enabled = process.platform === "linux" && Boolean(process.env.PG_BIN) && process.env.ORQ_CLOUD_DOCKER === "1" && process.env.ORQ_CLOUD_ROOT === "1";
const PGRST_IMAGE = "postgrest/postgrest:v12.2.3";
const JWT_SECRET = `e2e-${randomUUID()}-${randomUUID()}`;
const PREVIEW = { domain: "preview.test", secret: `preview-${randomUUID()}-${randomUUID()}` };
const MODEL = "gpt-e2e";
const DB = `orq_cloud_e2e_${process.pid}`;

type Psql = (sql: string) => Promise<string>;
let psql: Psql;
let drop: () => Promise<unknown>;
let A: string;
let B: string;
const children: ChildProcess[] = [];
const servers: http.Server[] = [];
let pgrstName = "";
let front = 0;
let pgrst = 0;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "orq-e2e-"));

// ---- tokens, as Supabase Auth would issue them (HS256 with the project's JWT secret) ----
const b64u = (v: string | Buffer) => Buffer.from(v).toString("base64url");
function jwt(claims: Record<string, unknown>): string {
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...claims }));
  return `${head}.${body}.${createHmac("sha256", JWT_SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
function claimsOf(token: string | undefined): Record<string, unknown> | null {
  const [h, b, s] = (token ?? "").split(".");
  if (!h || !b || !s || createHmac("sha256", JWT_SECRET).update(`${h}.${b}`).digest("base64url") !== s) return null;
  const c = JSON.parse(Buffer.from(b, "base64url").toString("utf8")) as Record<string, unknown>;
  return typeof c.exp === "number" && c.exp * 1000 > Date.now() ? c : null;
}
const bearer = (req: http.IncomingMessage) => /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
const ANON = () => jwt({ role: "anon" });
const SERVICE = () => jwt({ role: "service_role" });
const person = (user: string) => jwt({ role: "authenticated", sub: user, aud: "authenticated" });

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const freePort = () => new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => resolve(p));
  });
});
const readBody = (req: http.IncomingMessage) => new Promise<Buffer>((resolve) => {
  const parts: Buffer[] = [];
  req.on("data", (c: Buffer) => parts.push(c));
  req.on("end", () => resolve(Buffer.concat(parts)));
});
const waitFor = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 120_000): Promise<T> => {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 300));
  }
};

// ---- PostgREST calls from the test's own stand-ins (gateway, preview function) ----
async function rest(token: string, method: string, pathAndQuery: string, body?: unknown): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`http://127.0.0.1:${pgrst}${pathAndQuery}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}
const serviceRpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const r = await rest(SERVICE(), "POST", `/rpc/${fn}`, args);
  if (r.status >= 300) throw new Error(JSON.stringify(r.data));
  return r.data as T;
};

// ---- Storage: Supabase's object routes, each checked in Postgres in the caller's role ----
const objects = new Map<string, Buffer>();
const NAME = /^[A-Za-z0-9._/-]{1,900}$/;
async function asCaller(claims: Record<string, unknown>, sql: string): Promise<string[]> {
  const role = claims.role === "authenticated" || claims.role === "cloud_worker" || claims.role === "service_role" ? claims.role : "anon";
  // The claims are set in a DO block, which prints nothing: every line of output is a row of the query.
  const out = await psql(`begin; set local role ${role}; do $c$ begin perform set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true); end $c$; ${sql}; commit;`);
  return out.split(/\r?\n/).filter(Boolean);
}
async function storage(req: http.IncomingMessage, res: http.ServerResponse, rest: string): Promise<void> {
  const claims = claimsOf(bearer(req));
  if (!claims) return void res.writeHead(401).end();
  const send = (status: number, body: unknown) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const list = /^object\/list\/([a-z0-9-]+)$/.exec(rest);
  if (list && req.method === "POST") {
    const q = JSON.parse((await readBody(req)).toString("utf8")) as { prefix?: string; limit?: number; offset?: number };
    const prefix = (q.prefix ?? "").replace(/\/+$/, "");
    if (prefix && !NAME.test(prefix)) return send(400, { error: "bad prefix" });
    const rows = await asCaller(claims, `select id::text || ' ' || name from storage.objects where bucket_id = ${lit(list[1]!)}${prefix ? ` and name like ${lit(`${prefix}/%`)}` : ""} order by name`);
    const seen = new Map<string, string | null>();
    for (const row of rows) {
      const [id, name] = [row.slice(0, 36), row.slice(37)];
      const restName = prefix ? name.slice(prefix.length + 1) : name;
      const [first, ...more] = restName.split("/");
      if (!seen.has(first!)) seen.set(first!, more.length ? null : id);
    }
    const items = [...seen].map(([name, id]) => ({ name, id }));
    return send(200, items.slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 100)));
  }
  const many = /^object\/([a-z0-9-]+)$/.exec(rest);
  if (many && req.method === "DELETE") {
    const { prefixes } = JSON.parse((await readBody(req)).toString("utf8")) as { prefixes: string[] };
    const names = prefixes.filter((n) => NAME.test(n));
    if (!names.length) return send(200, []);
    const gone = await asCaller(claims, `delete from storage.objects where bucket_id = ${lit(many[1]!)} and name in (${names.map(lit).join(",")}) returning name`);
    for (const n of gone) objects.delete(`${many[1]}/${n}`);
    return send(200, gone.map((name) => ({ name })));
  }
  const one = /^object\/(?:authenticated\/)?([a-z0-9-]+)\/(.+)$/.exec(rest);
  if (!one) return send(404, { error: "not found" });
  const bucket = one[1]!;
  const name = one[2]!.split("/").map(decodeURIComponent).join("/");
  if (!NAME.test(name)) return send(400, { error: "bad name" });
  if (req.method === "GET") {
    const found = await asCaller(claims, `select id from storage.objects where bucket_id = ${lit(bucket)} and name = ${lit(name)}`);
    const bytes = objects.get(`${bucket}/${name}`);
    if (!found.length || !bytes) return send(400, { statusCode: "404", error: "not_found", message: "Object not found" });
    return void res.writeHead(200, { "content-type": "application/octet-stream" }).end(bytes);
  }
  if (req.method === "POST" || req.method === "PUT") {
    const body = await readBody(req);
    const upsert = req.headers["x-upsert"] === "true";
    try {
      await asCaller(claims, `insert into storage.objects (bucket_id, name, owner) values (${lit(bucket)}, ${lit(name)}, ${typeof claims.sub === "string" ? lit(claims.sub) : "null"})${upsert ? " on conflict (bucket_id, name) do update set created_at = now()" : ""} returning id`);
    } catch (e) {
      return send(/duplicate/.test(String(e)) ? 409 : 403, { error: "refused", message: String(e).slice(0, 200) });
    }
    objects.set(`${bucket}/${name}`, body);
    return send(200, { Key: `${bucket}/${name}` });
  }
  return send(405, { error: "method" });
}

// ---- the scripted model behind the gateway: what each agent does, from its own conversation ----
type Msg = { role: string; content?: unknown; tool_calls?: unknown[] };
let callNo = 0;
let modelCalls = 0;
let testResult = "";
const hold = { armed: false, reached: null as null | (() => void), release: null as null | (() => void) };
const tool = (name: string, args: Record<string, unknown>) => ({ name, args });
function next(agent: string, messages: Msg[]): { name: string; args: Record<string, unknown> } {
  const script: Record<string, (() => { name: string; args: Record<string, unknown> })[]> = {
    Lead: [
      () => tool("write_file", { path: "package.json", content: JSON.stringify({ name: "sum-app", private: true, scripts: { test: "node --test" } }) }),
      () => tool("delegate", { title: "Module", instructions: "Write src/sum.js and src/sum.test.js.", role: "Builder", areas: ["src"], need: "strong" }),
      () => tool("delegate", { title: "Page", instructions: "Write web/index.html.", role: "Designer", areas: ["web"], need: "light" }),
      () => tool("wait_for_agents", {}),
      () => tool("run_tests", {}),
      () => tool("run_command", { command: "cat /etc/os-release" }),
      () => tool("finish", { status: "done", summary: "Built and tested." }),
    ],
    "Builder 1": [
      () => tool("write_file", { path: "src/sum.js", content: "module.exports = (a, b) => a + b;\n" }),
      () => tool("write_file", { path: "src/sum.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert');\nconst sum = require('./sum');\ntest('sum', () => assert.strictEqual(sum(2, 3), 5));\n" }),
      () => tool("finish", { status: "done", summary: "Module and test written." }),
    ],
    "Designer 2": [
      () => tool("write_file", { path: "web/index.html", content: "<!doctype html><title>Sum</title><h1>Sum of 2 and 3 is 5</h1>\n" }),
      () => tool("finish", { status: "done", summary: "Page written." }),
    ],
  };
  // The worker may be killed between any two saves of the journal. Do what a real model does with what the resumed run
  // then says: redo a call that was interrupted or never started, and collect subtasks it is told to collect.
  const told = String(messages[messages.length - 1]?.content ?? "");
  if (agent === "Lead" && /These agents of yours go on with their work|collect the remaining subtask results/i.test(told)) return tool("wait_for_agents", {});
  // How far the script has got: a step is taken when the call it names ran. A collect it was told to make is extra.
  const steps = script[agent] ?? [];
  let done = 0;
  for (const [i, m] of messages.entries()) {
    const result = String(messages[i + 1]?.content ?? "");
    const called = (m.tool_calls?.[0] as { function?: { name?: string } } | undefined)?.function?.name;
    const step = steps[done]?.();
    if (m.role !== "assistant" || !step || called !== step.name) continue;
    // An interrupted delegate may have started its agent all the same: the restart names the agents still at work.
    const started = called === "delegate" && result.split("go on with their work:")[1]?.includes(`${String(step.args.role)} `);
    if (!started && /^(Interrupted:|Not run: Orqestra)/.test(result)) continue;
    if (called === "run_tests") testResult = result;
    done++;
  }
  return (steps[done] ?? (() => tool("finish", { status: "done", summary: `${agent} done` })))();
}
const providerFetch: Fetch = async (_url, init) => {
  const body = JSON.parse(String(init.body)) as { messages: Msg[]; stream?: boolean };
  const system = body.messages.find((m) => m.role === "system");
  const agent = /You are ([^,]+),/.exec(typeof system?.content === "string" ? system.content : JSON.stringify(system?.content ?? ""))?.[1] ?? "unknown";
  const step = body.messages.filter((m) => m.role === "assistant").length;
  modelCalls++;
  // The lead's call before the tests: held until the test has killed the worker that asked.
  if (agent === "Lead" && step === 4 && hold.armed) {
    hold.armed = false;
    await new Promise<void>((r) => {
      hold.release = r;
      hold.reached?.();
    });
    return new Response("upstream went away", { status: 502 });
  }
  const t = next(agent, body.messages);
  const id = `call_${++callNo}`;
  const chunks = [
    { id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } }] } }] },
    { id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { id: "x", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } },
  ];
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
};

// ---- the gateway and the preview function, as Edge Functions would run them ----
const gatewayEnv: Record<string, string> = {
  GATEWAY_ENABLED: "true",
  GATEWAY_RATES: JSON.stringify({ [MODEL]: { provider: "openai", input: 2, output: 8 } }),
  OPENAI_API_KEY: "not-a-key-the-provider-is-scripted",
};
const db: Database = {
  reserve: (user, provider, model, project, micros, providerMicros, agent, task, run) =>
    serviceRpc("gateway_reserve", { p_user: user, p_provider: provider, p_model: model, p_project: project, p_micros: micros, p_provider_micros: providerMicros, p_agent: agent, p_task: task, p_run: run?.id ?? null, p_run_cap: run?.capMicros ?? null }),
  settle: (h, outcome, usage, providerCost, charged, info) =>
    serviceRpc("gateway_settle", { p_hold: h, p_outcome: outcome, p_input: usage.input, p_output: usage.output, p_cache_read: usage.cacheRead, p_cache_write: usage.cacheWrite, p_provider_cost: providerCost, p_charged: charged, p_estimated: info.estimated, p_status: info.status }),
};
async function gateway(req: http.IncomingMessage, res: http.ServerResponse, sub: string): Promise<void> {
  const json = (status: number, body: unknown) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const runToken = req.headers["x-orqestra-run-token"];
  let userId: string;
  let run: RunCap = null;
  if (typeof runToken === "string") {
    run = gw.cloudRunOf(await serviceRpc("gateway_run_token", { p_token: runToken }).catch(() => null));
    if (!run) return json(401, { error: { code: "run_token_invalid" } });
    userId = run.userId;
  } else {
    const c = claimsOf(bearer(req));
    if (!c || typeof c.sub !== "string") return json(401, { error: { code: "not_signed_in" } });
    userId = c.sub;
  }
  const config = gw.configFrom((n) => gatewayEnv[n]);
  if (req.method === "GET" && sub === "models") return json(200, gw.modelList(config, userId));
  if (req.method !== "POST" || sub !== "chat/completions") return json(404, {});
  const body = JSON.parse((await readBody(req)).toString("utf8"));
  const reply = await gw.handle(userId, body, { config, db, run, fetch: providerFetch });
  if ("stream" in reply) {
    res.writeHead(reply.status, { "content-type": "text/event-stream" });
    Readable.fromWeb(reply.stream as never).pipe(res);
    return;
  }
  return json(reply.status, reply.body);
}
async function previewFunction(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const token = bearer(req);
  const c = claimsOf(token);
  if (!c || typeof c.sub !== "string") return void res.writeHead(401).end();
  const input = JSON.parse((await readBody(req)).toString("utf8")) as { run?: string };
  const rows = await rest(token!, "GET", `/cloud_runs?select=user_id,result&id=eq.${encodeURIComponent(String(input.run ?? ""))}`);
  const row = Array.isArray(rows.data) ? (rows.data[0] as { user_id?: unknown; result?: unknown } | undefined) ?? null : null;
  const answer = await pv.previewLink(PREVIEW, input, c.sub, row);
  void res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
}

// ---- Supabase Auth: password and refresh grants, with the database's access token hook deciding the claims ----
const authUsers = new Map<string, { id: string; password: string }>();
const refreshTokens = new Map<string, string>();
async function authToken(req: http.IncomingMessage, res: http.ServerResponse, grant: string): Promise<void> {
  const input = JSON.parse((await readBody(req)).toString("utf8")) as { email?: string; password?: string; refresh_token?: string };
  let user: string | undefined;
  if (grant === "password") {
    const u = authUsers.get(String(input.email ?? ""));
    if (u && u.password === input.password) user = u.id;
  } else if (grant === "refresh_token") user = refreshTokens.get(String(input.refresh_token ?? ""));
  if (!user) return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_grant" }));
  const event = { user_id: user, claims: { role: "authenticated", sub: user, aud: "authenticated" }, authentication_method: grant };
  const hooked = JSON.parse(await psql(`select public.cloud_access_token_hook(${lit(JSON.stringify(event))}::jsonb)::text`)) as { claims: Record<string, unknown> };
  const refresh = randomUUID();
  refreshTokens.set(refresh, user);
  void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: jwt(hooked.claims), refresh_token: refresh, expires_in: 3600 }));
}

// ---- the project's front door: the paths Supabase serves ----
async function startFront(): Promise<number> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const p = url.pathname;
    void (async () => {
      if (p.startsWith("/rest/v1/")) {
        const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req);
        const headers: Record<string, string> = {};
        for (const h of ["authorization", "content-type", "accept", "prefer"]) if (typeof req.headers[h] === "string") headers[h] = req.headers[h] as string;
        const r = await fetch(`http://127.0.0.1:${pgrst}${p.slice("/rest/v1".length)}${url.search}`, { method: req.method ?? "GET", headers, ...(body ? { body: new Uint8Array(body) } : {}) });
        const answer = Buffer.from(await r.arrayBuffer());
        if (process.env.ORQ_E2E_LOG && r.status >= 300) process.stdout.write(`[rest] ${req.method} ${p} -> ${r.status} ${answer.toString("utf8").slice(0, 200)}\n`);
        res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" }).end(answer);
      } else if (p.startsWith("/storage/v1/")) {
        await storage(req, res, p.slice("/storage/v1/".length));
        if (process.env.ORQ_E2E_LOG && res.statusCode >= 300) process.stdout.write(`[storage] ${req.method} ${p.replace(/[0-9a-f]{40,}/g, "<h>")} -> ${res.statusCode}\n`);
      }
      else if (p.startsWith("/functions/v1/ai-gateway/")) await gateway(req, res, p.slice("/functions/v1/ai-gateway/".length));
      else if (p === "/functions/v1/cloud-preview") await previewFunction(req, res);
      else if (p === "/auth/v1/token") await authToken(req, res, url.searchParams.get("grant_type") ?? "");
      else res.writeHead(404).end();
    })().catch((e) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ message: String(e).slice(0, 300) }));
    });
  });
  servers.push(server);
  const port = await freePort();
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return port;
}

// ---- the app's client, as a signed-in device uses it ----
function device(user: string): CloudRuns {
  const api = new SupabaseApi({ url: `http://127.0.0.1:${front}`, publishableKey: ANON(), source: "e2e" }, fetch as never);
  const token = person(user);
  const backend: CloudBackend = {
    rpc: (fn, args) => api.rpc(token, fn, args),
    select: (table, query) => api.select(token, table, query),
    download: (name) => api.downloadObject(token, "cloud-projects", name),
    preview: (run, t) => api.invoke(token, "cloud-preview", { run, token: t }),
    userId: () => user,
  };
  return new CloudRuns(backend);
}

// ---- the worker as it ships ----
const workerLog: string[] = [];
// A worker's own Auth account, registered as in production (the owner in the SQL editor). The worker signs in with
// it, and the access token hook in the database decides its token's claims.
const workerAccounts = new Map<string, { email: string; password: string }>();
async function registerWorker(id: string): Promise<void> {
  const user = randomUUID();
  const email = `${id}-${user.slice(0, 8)}@workers.test`;
  await psql(`insert into auth.users (id, email) values ('${user}', '${email}')`);
  await psql(`select public.admin_cloud_worker_register('${id}', '${email}', 1)`);
  workerAccounts.set(id, { email, password: randomUUID() + randomUUID() });
  authUsers.set(email, { id: user, password: workerAccounts.get(id)!.password });
}
function workerAccount(id: string): { email: string; password: string } {
  const a = workerAccounts.get(id);
  if (!a) throw new Error(`Worker ${id} is not registered.`);
  return a;
}
let workerPorts: { egress: number; mirror: number; preview: number };
function startWorker(id: string): ChildProcess {
  const child = spawn(process.execPath, [path.resolve("apps/cloud/dist/worker.cjs")], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME,
      ORQ_WORKER_ID: id, ORQ_SUPABASE_URL: `http://127.0.0.1:${front}`, ORQ_ALLOW_HTTP: "1",
      ORQ_SUPABASE_PUBLISHABLE_KEY: ANON(), ORQ_WORKER_EMAIL: workerAccount(id).email, ORQ_WORKER_PASSWORD: workerAccount(id).password,
      ORQ_WORK_ROOT: path.join(work, id), ORQ_RUNTIME: process.env.ORQ_CLOUD_RUNTIME ?? "runsc", ORQ_ISOLATION: "on",
      ORQ_LISTEN_HOST: "0.0.0.0", ORQ_EGRESS_PORT: String(workerPorts.egress), ORQ_MIRROR_PORT: String(workerPorts.mirror),
      ORQ_PREVIEW_DOMAIN: PREVIEW.domain, ORQ_PREVIEW_SECRET: PREVIEW.secret, ORQ_PREVIEW_PORT: String(workerPorts.preview), ORQ_POLL_MS: "300",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (d) => {
    workerLog.push(String(d));
    if (process.env.ORQ_E2E_LOG) process.stdout.write(`[${id}] ${d}`);
  });
  child.stderr?.on("data", (d) => process.env.ORQ_E2E_LOG && process.stderr.write(`[${id}] ${d}`));
  children.push(child);
  return child;
}
const exited = (c: ChildProcess) => new Promise<void>((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once("exit", () => r())));

// The preview, opened the way a browser would: the grant link, then the page with the cookie it set.
async function openPreview(url: string): Promise<{ enter: number; page: string | null }> {
  const u = new URL(url);
  const get = (p: string, cookie?: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port: workerPorts.preview, path: p, headers: { host: u.host, ...(cookie ? { cookie } : {}) } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    r.on("error", reject);
    r.end();
  });
  const enter = await get(`${u.pathname}${u.search}`);
  const cookie = (enter.headers["set-cookie"] ?? [])[0]?.split(";")[0];
  if (enter.status !== 303 || !cookie) return { enter: enter.status, page: null };
  const location = String(enter.headers.location ?? "/");
  const page = await get(location.startsWith("/") ? location : "/", cookie);
  return { enter: enter.status, page: page.status === 200 ? page.body : null };
}

describe.skipIf(!enabled)("Cloud Execution end to end (real PostgREST, Postgres, Docker with gVisor; scripted AI)", () => {
  beforeAll(async () => {
    execFileSync("npm", ["--prefix", "apps/cloud", "run", "build"], { stdio: "ignore" });
    gw = await load<Gateway>("supabase/functions/ai-gateway/core.ts");
    pv = await load<PreviewCore>("supabase/functions/cloud-preview/core.ts");
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as { createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<unknown> }>; USERS: Record<string, string> };
    ({ psql, drop } = await h.createDatabase(DB));
    ({ a: A, b: B } = h.USERS as { a: string; b: string });
    // As in Supabase: PostgREST signs in as authenticator and takes the role in the token; auth.uid() reads the
    // claims PostgREST sets for the request.
    await psql(`
      set client_min_messages = warning;
      do $$ begin if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login noinherit; end if; end $$;
      grant anon, authenticated, service_role, cloud_worker to authenticator;
      create or replace function auth.uid() returns uuid language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
      update public.gateway_limits set monthly_cap_micros = 1000000000, free_cap_micros = 1000000000;
      update public.billing_plans set requests_per_minute = 1000, max_open_requests = 50;
      update private.cloud_settings set enabled = true, runs_per_day = 10, max_attempts = 3, max_concurrent = 2;
      insert into public.billing_testers (user_id) values ('${A}'), ('${B}') on conflict do nothing;
      insert into public.billing_accounts (user_id, balance_micros) values ('${A}', 1000000), ('${B}', 1000000)
        on conflict (user_id) do update set balance_micros = excluded.balance_micros;
      insert into public.sync_items (user_id, id, kind, body, at, rev) values ('${A}', 'sum', 'project', '{}', 1, 1), ('${B}', 'sum', 'project', '{}', 1, 1);
    `);
    pgrst = await freePort();
    pgrstName = `orq-e2e-pgrst-${process.pid}`;
    execFileSync("docker", ["run", "-d", "--rm", "--name", pgrstName, "--network", "host",
      "-e", `PGRST_DB_URI=postgres://authenticator@127.0.0.1:${process.env.PG_PORT ?? "5432"}/${DB}`, "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon",
      "-e", `PGRST_JWT_SECRET=${JWT_SECRET}`, "-e", `PGRST_SERVER_PORT=${pgrst}`, "-e", "PGRST_SERVER_HOST=127.0.0.1", PGRST_IMAGE], { stdio: "ignore" });
    await waitFor("PostgREST", async () => (await fetch(`http://127.0.0.1:${pgrst}/`)).ok, 60_000);
    front = await startFront();
    await registerWorker("w1");
    workerPorts = { egress: await freePort(), mirror: await freePort(), preview: await freePort() };
  }, 300_000);

  afterAll(async () => {
    for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
    await Promise.all(children.map(exited));
    hold.release?.();
    for (const s of servers) s.close();
    if (pgrstName) execFileSync("docker", ["rm", "-f", pgrstName], { stdio: "ignore" });
    if (!process.env.ORQ_E2E_KEEP_DB) await drop?.();
    // The killed worker's run disk is still mounted here (a restarted worker unmounts it, main.ts).
    for (const line of fs.readFileSync("/proc/mounts", "utf8").split("\n")) {
      const at = line.split(" ")[1];
      if (at?.startsWith(work)) execFileSync("umount", ["-l", at]);
    }
    fs.rmSync(work, { recursive: true, force: true });
  }, 120_000);

  it("a task started in the app is built and tested by several agents in the cloud, survives a lost worker, and is found on another device", async () => {
    const laptop = device(A);
    const balanceBefore = Number(await psql(`select balance_micros from public.billing_accounts where user_id = '${A}'`));
    const othersBefore = Number(await psql(`select balance_micros from public.billing_accounts where user_id = '${B}'`));

    // 1. The person starts the task (the web app's Cloud default).
    const runId = await laptop.start({ projectId: "sum", goal: "Build a sum module with a test and a page that shows the result", budgetMicros: 300_000 });
    hold.armed = true;
    const reached = new Promise<void>((r) => (hold.reached = r));
    const w1 = startWorker("w1");

    // 2. Several agents work in the cloud; the person follows along for a moment.
    let seen: CloudView | null = null;
    await waitFor("agents at work", async () => {
      seen = await laptop.view(runId);
      return seen && seen.events.filter((e) => e.kind === "agent").length >= 2 ? seen : null;
    });
    expect(["running", "waiting"]).toContain(seen!.run.status);

    // 3. The browser is closed: from here on no device asks about the run until step 5.
    // 4. The agents go on without anyone watching. Mid-run the worker's machine is lost (killed, no clean stop).
    await reached;
    const builtBeforeLoss = (await psql(`select count(*) from storage.objects where bucket_id = 'cloud-projects' and name like '\\_runs/${runId}/manifests/%'`)).split("\n").pop();
    expect(Number(builtBeforeLoss)).toBeGreaterThan(0);
    w1.kill("SIGKILL");
    await exited(w1);
    hold.release?.();
    // Its lease would run out after two minutes; here it is run out at once instead of waiting.
    await psql(`update public.cloud_runs set lease_until = now() - interval '1 second' where id = '${runId}'`);
    // The worker comes back on the same machine under the same id (systemd restarts it), clears what the killed
    // process left (its container, network, firewall rules and mounted disk) and resumes the run.
    startWorker("w1");

    // 5. The person opens Orqestra on another device. The run asks before running the tests (a command); they allow it.
    const phone = device(A);
    const question = await waitFor("the run's question", async () => {
      const v = await phone.view(runId);
      return v?.questions[0] ?? null;
    });
    expect(question.kind).toBe("command");
    // Another person can neither see nor answer it.
    const other = device(B);
    expect(await other.view(runId)).toBeNull();
    expect(await other.answer(question.id, true)).toBe(false);
    await expect(other.stop(runId)).rejects.toThrow(/unknown_run/);
    expect(await phone.answer(question.id, true)).toBe(true);

    // 6. The result, the files and the preview are there.
    const done = await waitFor("the finished run with its costs", async () => {
      const v = await phone.view(runId);
      return v && !["queued", "running", "waiting"].includes(v.run.status) && v.cost ? v : null;
    }, 240_000);
    // A run that ends otherwise says why: what it told the person, its last steps and what the worker logged.
    const why = () => JSON.stringify({ summary: done.run.summary, events: done.events.slice(-30), worker: workerLog.join("").slice(-4000) }, null, 1);
    expect(done.run.status, done.run.status === "done" ? "" : why()).toBe("done");
    expect(done.run.attempt).toBe(2);
    expect(workerLog.join("")).toMatch(/removed what an earlier run of this worker left: 1 containers, 1 networks/);
    expect(done.run.summary).toMatch(/^Built and tested\./);
    expect(testResult).toMatch(/pass/i);
    expect(done.run.files).toEqual(expect.arrayContaining(["package.json", "src/sum.js", "src/sum.test.js", "web/index.html"]));
    const agents = new Set((await phone.view(runId))!.events.filter((e) => e.kind === "agent").map((e) => String(e.data.name)));
    expect(agents).toEqual(new Set(["Lead", "Builder 1", "Designer 2"]));
    expect((await phone.file(runId, "src/sum.js")).text).toBe("module.exports = (a, b) => a + b;\n");
    const preview = done.run.previews.find((p) => p.token);
    expect(preview).toBeTruthy();
    const link = await phone.preview(runId, preview!.token!);
    expect(await openPreview(link)).toEqual({ enter: 303, page: expect.stringContaining("Sum of 2 and 3 is 5") });

    // Another person cannot read the files or open the preview, and their own grant is refused by the preview.
    await expect(other.file(runId, "src/sum.js")).rejects.toThrow();
    await expect(device(B).preview(runId, preview!.token!)).rejects.toThrow();
    // Who may have a link is the preview function's to decide (above: B gets none). The preview itself takes only what that function
    // signed: not the owner's grant with another name in it, and not one signed with another key.
    const enterAs = async (grant: string) => (await openPreview(`https://${preview!.token}.${PREVIEW.domain}/__orq/enter?g=${encodeURIComponent(grant)}`)).enter;
    expect(await enterAs((await pv.grantFor(PREVIEW.secret, preview!.token!, A, Date.now() + 60_000)).replace(A, B))).toBe(403);
    expect(await enterAs(await pv.grantFor("x".repeat(40), preview!.token!, B, Date.now() + 60_000))).toBe(403);
    // The project files are kept under the person's own folder in storage, readable by them only.
    expect(Number(await psql(`select count(*) from storage.objects where bucket_id = 'cloud-projects' and name = '${A}/sum/src/sum.js'`))).toBe(1);
    expect(Number(await psql(`select count(*) from storage.objects where bucket_id = 'cloud-projects' and name like '${B}/%'`))).toBe(0);

    // 7. The cost is on this person's account, and only theirs: what the gateway charged for the run's AI is what
    // the run's cost says, and it left the person's balance; the call cut off with the lost worker was never charged.
    const charged = Number(await psql(`select coalesce(sum(u.charged_micros), 0) from public.ai_usage u join public.gateway_holds g on g.id = u.hold_id where g.run_id = '${runId}'`));
    const owners = await psql(`select string_agg(distinct g.user_id::text, ',') from public.gateway_holds g where g.run_id = '${runId}'`);
    expect(charged).toBeGreaterThan(0);
    expect(owners).toBe(A);
    expect(done.cost!.ai).toBe(charged);
    expect(done.cost!.total).toBeGreaterThanOrEqual(done.cost!.ai);
    expect(done.cost!.cpu + done.cost!.memory).toBeGreaterThan(0);
    const costRow = await psql(`select user_id::text from public.cloud_run_costs where run_id = '${runId}'`);
    expect(costRow).toBe(A);
    const unsettledCharged = Number(await psql(`select count(*) from public.gateway_holds g left join public.ai_usage u on u.hold_id = g.id where g.run_id = '${runId}' and g.settled_at is null and u.id is not null`));
    expect(unsettledCharged).toBe(0);
    const balanceAfter = Number(await psql(`select balance_micros from public.billing_accounts where user_id = '${A}'`));
    expect(balanceBefore - balanceAfter).toBe(charged);
    expect(Number(await psql(`select balance_micros from public.billing_accounts where user_id = '${B}'`))).toBe(othersBefore);
    // Nothing of the run is left on the worker: no container, network, firewall rule or mounted disk.
    expect(execFileSync("docker", ["ps", "-aq", "--filter", `label=dev.orqestra.run=${runId}`]).toString().trim()).toBe("");
    expect(execFileSync("docker", ["network", "ls", "-q", "--filter", `label=dev.orqestra.run=${runId}`]).toString().trim()).toBe("");
    expect(execFileSync("iptables", ["-w", "-S", "INPUT"]).toString()).not.toContain(bridgeName(runId));
    expect(fs.readFileSync("/proc/mounts", "utf8")).not.toContain(runId);
    // The other person sees no runs and no costs of this person's.
    expect(await other.runs("sum")).toEqual([]);
    expect(modelCalls).toBeGreaterThan(8);
  }, 600_000);

  it("the person can stop a run, and runs of two people on a project of the same name stay apart", async () => {
    const mine = device(B);
    const runId = await mine.start({ projectId: "sum", goal: "Something long", budgetMicros: 100_000 });
    expect(["cancelled", "stopping"]).toContain(await mine.stop(runId));
    const ended = await waitFor("the stopped run", async () => {
      const v = await mine.view(runId);
      return v && ["cancelled", "stopped"].includes(v.run.status) ? v : null;
    });
    expect(["cancelled", "stopped"]).toContain(ended.run.status);
    const theirs = await device(A).runs("sum");
    expect(theirs.map((r) => r.id)).not.toContain(runId);
    expect((await mine.runs("sum")).map((r) => r.id)).toEqual([runId]);
  }, 120_000);
});
