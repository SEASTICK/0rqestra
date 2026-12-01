import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConnectionService, ConnectionStore, migrateFile, type SecretBox } from "./store.js";
import { CATALOG, findMethod } from "./catalog.js";
import { checkBaseUrl, cleanError } from "./openai-compatible.js";
import { ChatService, parseSend } from "../chat-service.js";
import { parseAgents, parseTeamMembers } from "../team/team-service.js";
import { adapterOf, EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";

// A key store that is obviously not plain text, like safeStorage.
const box: SecretBox = {
  available: () => true,
  encrypt: (text) => Buffer.from(`sealed:${[...text].reverse().join("")}`),
  decrypt: (data) => [...data.toString().replace(/^sealed:/, "")].reverse().join(""),
};
const noKeyStore: SecretBox = { available: () => false, encrypt: () => { throw new Error("no"); }, decrypt: () => { throw new Error("no"); } };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "orq-conn-"));
const SECRET = "sk-test-0123456789abcdefSECRET";

// A local stand-in for an OpenAI-compatible server (Ollama, LM Studio, a hosted API).
interface Seen { method: string; url: string; auth: string | undefined; body: Record<string, unknown> | null }
let server: http.Server;
let base = "";
const seen: Seen[] = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString()));
    req.on("end", () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      seen.push({ method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization, body });
      const needsKey = req.url?.startsWith("/keyed/");
      if (needsKey && req.headers.authorization !== `Bearer ${SECRET}`) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
      }
      // /empty/: a running server with no models installed.
      const empty = req.url?.startsWith("/empty/");
      const url = (req.url ?? "").replace(/^\/(keyed|empty)/, "");
      if (req.method === "GET" && url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ object: "list", data: empty ? [] : [{ id: "llama3.2:3b" }, { id: "meta-llama/Llama-4-Scout" }, { id: "broken:1b" }, { id: "bad model!" }] }));
      }
      if (req.method === "POST" && url === "/v1/chat/completions") {
        if (body?.model === "broken:1b") { res.writeHead(500, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "model failed to load" } })); }
        if (body?.model === "missing") { res.writeHead(404, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "model 'missing' not found" } })); }
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const part of ["Hello", " from ", String(body?.model)]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
      if (req.method === "POST" && url === "/v1/responses") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: "Research answer." }] }], usage: { input_tokens: 5, output_tokens: 3 } }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function collect(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

class CliFake implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [{ id: "default", label: "Default", efforts: [], isDefault: true }], limits: [], problem: null };
  }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const q = new EventQueue<ChatEvent>();
    q.push({ type: "completed", text: `answer from ${this.id}`, usage: null, limits: [] });
    q.end();
    return { events: q, stop: () => {} };
  }
}

describe("upgrade: existing Claude Code and Codex assignments", () => {
  it("first start without a connections file keeps the subscription tools under their old ids", () => {
    const file = migrateFile(null);
    expect(file).toEqual({ version: 1, builtIns: ["claude", "codex", "gemini", "copilot", "kimi"], connections: [] });
    const dir = tmp();
    const store = new ConnectionStore(dir, box);
    store.ensureWritten();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "connections.json"), "utf8")).builtIns).toEqual(["claude", "codex", "gemini", "copilot", "kimi"]);
  });

  it("agents saved before connections existed still parse and still reach the same tools", async () => {
    // The team as the window sent it before this version (tool ids only, no connection fields).
    const saved = [
      { id: "a1", name: "Builder", role: "Builder", priority: 1, tool: "codex", model: "gpt-6.2-sol", effort: "high", backups: ["a2"] },
      { id: "a2", name: "Backup builder", role: "Builder", priority: 2, tool: "claude", model: "sonnet", effort: null },
      { id: "a3", name: "Reviewer", role: "Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ];
    const agents = parseAgents(saved);
    expect(agents.map((a) => [a.tool, a.model, a.effort])).toEqual([["codex", "gpt-6.2-sol", "high"], ["claude", "sonnet", null], ["claude", null, null]]);
    expect(agents[0]!.backups).toEqual(["a2"]);
    expect(parseTeamMembers([{ name: "Builder", role: "Builder", ready: true, tool: "codex", model: "gpt-6.2-sol" }])[0]).toMatchObject({ tool: "codex", model: "gpt-6.2-sol" });
    // With connections added, the old ids still go to the subscription tools, never to a connection.
    const dir = tmp();
    const service = new ConnectionService(new ConnectionStore(dir, box));
    service.save({ method: "custom-openai", name: "Local", baseUrl: `${base}/v1`, model: "llama3.2:3b" });
    const claude = new CliFake("claude");
    const codex = new CliFake("codex");
    const set = { claude, codex, connections: service };
    expect(adapterOf(set, "claude")).toBe(claude);
    expect(adapterOf(set, "codex")).toBe(codex);
    // The Manager's saved choice (chat target) is sent as before and answered by Claude Code.
    const chat = new ChatService(set, () => os.tmpdir());
    const done = new Promise<ChatEvent[]>((resolve) => { const got: ChatEvent[] = []; chat.start({ requestId: "req-legacy1", projectId: "p1", provider: "claude", model: "sonnet", effort: null, history: [], text: "Hi" }, (_id, e) => { got.push(e); if (e.type === "completed") resolve(got); }); });
    expect((await done).at(-1)).toMatchObject({ type: "completed", text: "answer from claude" });
    expect(claude.requests[0]).toMatchObject({ provider: "claude", model: "sonnet" });
  });

  it("an unreadable or newer file is never guessed at", () => {
    expect(migrateFile({ version: 1, connections: [{ id: "conn_x", method: "custom-openai" }, { id: "claude", method: "claude-cli" }] }).connections).toEqual([]);
    expect(() => migrateFile({ version: 99, connections: [] })).toThrow(/newer/);
  });
});

describe("custom model: test, assign, and use after a restart (local mock server)", () => {
  it("is saved, discovered, tested, used by the chat and a team agent, and still works after the app restarts", async () => {
    const dir = tmp();
    let n = 0;
    const first = new ConnectionService(new ConnectionStore(dir, box), undefined, () => 1000, () => `conn_test${String(++n).padStart(8, "0")}`);
    const found = await first.discover({ method: "custom-ollama", baseUrl: `${base}/v1` });
    expect(found).toEqual({ models: ["broken:1b", "llama3.2:3b", "meta-llama/Llama-4-Scout"], problem: null, listed: true });
    const saved = first.save({ method: "custom-ollama", name: "My Llama", baseUrl: `${base}/v1/`, model: "meta-llama/Llama-4-Scout", models: found.models });
    expect(saved).toMatchObject({ id: "conn_test00000001", baseUrl: `${base}/v1`, billing: "local", hasKey: false, keyRequired: false });
    expect(saved.roles).toEqual(["chat", "planning", "research", "files", "commands"]);
    const test = await first.test(saved.id);
    expect(test).toMatchObject({ ok: true, message: "Connected.", text: "Hello from meta-llama/Llama-4-Scout" });
    expect(first.list()[0]!.lastTest).toMatchObject({ ok: true });

    // Restart: new store and service read the same folder.
    const second = new ConnectionService(new ConnectionStore(dir, box));
    expect(second.list().map((c) => [c.id, c.name, c.model])).toEqual([[saved.id, "My Llama", "meta-llama/Llama-4-Scout"]]);
    const chat = new ChatService({ claude: new CliFake("claude"), codex: new CliFake("codex"), connections: second }, () => os.tmpdir());
    const statuses = await chat.providers(true);
    const status = statuses.find((s) => s.provider === saved.id)!;
    expect(status).toMatchObject({ name: "My Llama", installed: true, signedIn: true, subscription: true, billing: "local" });
    expect(status.models.find((m) => m.isDefault)?.id).toBe("meta-llama/Llama-4-Scout");

    // The window sends the agent's connection id and a model with a slash.
    expect(parseSend({ requestId: "req-conn001", projectId: "p1", provider: saved.id, model: "llama3.2:3b", effort: null, history: [], text: "Hi" }).provider).toBe(saved.id);
    const events: ChatEvent[] = await new Promise((resolve) => { const got: ChatEvent[] = []; chat.start({ requestId: "req-conn001", projectId: "p1", provider: saved.id, model: "llama3.2:3b", effort: null, history: [], text: "Hi" }, (_id, e) => { got.push(e); if (e.type === "completed" || e.type === "failed") resolve(got); }); });
    expect(events.at(-1)).toMatchObject({ type: "completed", text: "Hello from llama3.2:3b", usage: { inputTokens: 12, outputTokens: 4 } });
    expect(seen.at(-1)!.body).toMatchObject({ model: "llama3.2:3b", stream: true });
    expect(seen.at(-1)!.body!.tools).toBeUndefined();

    // A team agent on the connection (as the window sends it after the restart).
    const [agent] = parseAgents([{ id: "w1", name: "Local builder", role: "Builder", priority: 1, tool: saved.id, toolName: "My Llama", model: "meta-llama/Llama-4-Scout", effort: null, models: ["meta-llama/Llama-4-Scout"] }]);
    expect(agent).toMatchObject({ tool: saved.id, toolName: "My Llama", model: "meta-llama/Llama-4-Scout" });
    const reply = await collect(adapterOf({ claude: new CliFake("claude"), codex: new CliFake("codex"), connections: second }, agent!.tool).chat({ provider: agent!.tool, model: agent!.model, effort: null, history: [], text: "Build it", cwd: "", raw: true }).events);
    expect(reply.at(-1)).toMatchObject({ type: "completed", text: "Hello from meta-llama/Llama-4-Scout" });
  });

  it("reports a wrong model, a stopped server and a removed connection clearly", async () => {
    const service = new ConnectionService(new ConnectionStore(tmp(), box));
    const c = service.save({ method: "custom-openai", name: "Mock", baseUrl: `${base}/v1`, model: "missing" });
    expect(await service.test(c.id)).toMatchObject({ ok: false, problem: "model_missing", message: expect.stringMatching(/missing is not on this server.*llama3\.2:3b/) });
    const down = service.save({ method: "custom-openai", name: "Down", baseUrl: "http://127.0.0.1:1/v1", model: "x" });
    expect((await service.test(down.id)).message).toMatch(/Nothing answered|Could not reach/);
    expect(service.remove(c.id)).toBe(true);
    const gone = await collect(adapterOf({ claude: new CliFake("claude"), codex: new CliFake("codex"), connections: service }, c.id).chat({ provider: c.id, model: null, effort: null, history: [], text: "x", cwd: "", raw: true }).events);
    expect(gone[0]).toMatchObject({ type: "failed", reason: "not_installed", message: expect.stringMatching(/was removed.*Add AI/) });
  });

  it("Ollama preset: works without a key, and the check tells a stopped server, no models and a failing model apart", async () => {
    const service = new ConnectionService(new ConnectionStore(tmp(), box));
    const preset = findMethod("custom-ollama")!.method;
    expect(preset).toMatchObject({ baseUrl: "http://localhost:11434/v1", keyRequired: false });
    expect(findMethod("custom-ollama")!.vendor.name).toBe("Local or self-hosted model");
    // Stopped: nothing listens on Ollama's port in this test (a closed local port stands in for it).
    const down = service.save({ method: "custom-ollama", name: "Ollama", baseUrl: "http://127.0.0.1:1/v1", model: "llama3.2" });
    expect(down.hasKey).toBe(false);
    const stopped = await service.test(down.id);
    expect(stopped).toMatchObject({ ok: false, problem: "unreachable", message: expect.stringMatching(/Start Ollama|ollama serve|Start the server/) });
    // Running with nothing pulled.
    const empty = service.save({ method: "custom-ollama", name: "Empty", baseUrl: `${base}/empty/v1`, model: "llama3.2" });
    expect(await service.test(empty.id)).toMatchObject({ ok: false, problem: "no_models", message: expect.stringMatching(/ollama pull llama3\.2/) });
    // Listed, but the model fails when asked.
    const broken = service.save({ method: "custom-ollama", name: "Broken", baseUrl: `${base}/v1`, model: "broken:1b" });
    expect(await service.test(broken.id)).toMatchObject({ ok: false, problem: "model_failed", message: expect.stringMatching(/broken:1b did not answer.*500.*choose another model/) });
    // A good model answers, and the check can try another model without saving it.
    const good = service.save({ method: "custom-ollama", name: "Ollama", baseUrl: `${base}/v1`, model: "llama3.2:3b" });
    expect(await service.test(good.id)).toMatchObject({ ok: true, problem: null, text: "Hello from llama3.2:3b" });
    expect(await service.test(good.id, "meta-llama/Llama-4-Scout")).toMatchObject({ ok: true, text: "Hello from meta-llama/Llama-4-Scout" });
    expect(seen.filter((s) => s.method === "POST").every((s) => s.auth === undefined)).toBe(true);
  });

  it("a renamed connection keeps its id, so agents stay on it; a model gone after a restart is reported", async () => {
    const dir = tmp();
    const service = new ConnectionService(new ConnectionStore(dir, box));
    const c = service.save({ method: "custom-ollama", name: "Ollama", baseUrl: `${base}/v1`, model: "llama3.2:3b" });
    const renamed = service.save({ id: c.id, method: "custom-ollama", name: "Desk Llama", baseUrl: `${base}/v1`, model: "llama3.2:3b" });
    expect(renamed.id).toBe(c.id);
    // After a restart, the agent saved with the id still reaches the same connection, under its new name.
    const after = new ConnectionService(new ConnectionStore(dir, box));
    expect((await after.adapter(c.id)!.status()).name).toBe("Desk Llama");
    const reply = await collect(after.adapter(c.id)!.chat({ provider: c.id, model: "llama3.2:3b", effort: null, history: [], text: "Hi", cwd: "", raw: true }).events);
    expect(reply.at(-1)).toMatchObject({ type: "completed", text: "Hello from llama3.2:3b" });
    // The agent's model was deleted from the server: the check names it and what to do.
    expect(await after.test(c.id, "deleted:7b")).toMatchObject({ ok: false, problem: "model_missing", message: expect.stringMatching(/deleted:7b is not on this server\. Run "ollama pull deleted:7b"/) });
  });
});

describe("API keys", () => {
  it("are encrypted on their own, never in connections.json or in what the window gets, and sent only as a header", async () => {
    const dir = tmp();
    const service = new ConnectionService(new ConnectionStore(dir, box));
    // An API provider must use its official endpoint; the mock stands in through a custom endpoint.
    expect(() => service.save({ method: "xai-api", name: "Grok", baseUrl: `${base}/v1`, model: "grok", key: SECRET })).toThrow(/official endpoint/);
    expect(() => service.save({ method: "xai-api", name: "Grok", baseUrl: "", model: "grok" })).toThrow(/needs an API key/);
    const c = service.save({ method: "custom-openai", name: "Keyed", baseUrl: `${base}/keyed/v1`, model: "llama3.2:3b", key: SECRET });
    expect(c.hasKey).toBe(true);
    expect(JSON.stringify(service.list())).not.toContain(SECRET);
    expect(fs.readFileSync(path.join(dir, "connections.json"), "utf8")).not.toContain(SECRET);
    expect(fs.readFileSync(path.join(dir, "connection-keys.json"), "utf8")).not.toContain(SECRET);
    expect((await service.test(c.id)).ok).toBe(true);
    expect(seen.at(-1)!.auth).toBe(`Bearer ${SECRET}`);
    expect(seen.at(-1)!.url).not.toContain(SECRET);
    // Editing without a key keeps it; a wrong key is refused with the provider's reason and no key in it.
    service.save({ id: c.id, method: "custom-openai", name: "Keyed 2", baseUrl: `${base}/keyed/v1`, model: "llama3.2:3b" });
    expect(new ConnectionService(new ConnectionStore(dir, box)).list()[0]).toMatchObject({ name: "Keyed 2", hasKey: true });
    service.save({ id: c.id, method: "custom-openai", name: "Keyed 2", baseUrl: `${base}/keyed/v1`, model: "llama3.2:3b", key: "sk-wrong-000000000000000" });
    const refused = await service.test(c.id);
    expect(refused).toMatchObject({ ok: false });
    expect(refused.message).toMatch(/refused the key \(401\)/);
    expect(refused.message).not.toMatch(/sk-wrong/);
    // Removing the key, then the connection, deletes the sealed key too.
    service.remove(c.id);
    expect(fs.readFileSync(path.join(dir, "connection-keys.json"), "utf8")).toBe("{}");
  });

  it("are refused without a secure key store, and never sent over plain http to another computer", () => {
    const service = new ConnectionService(new ConnectionStore(tmp(), noKeyStore));
    expect(() => service.save({ method: "custom-openai", name: "x", baseUrl: `${base}/v1`, model: "m", key: SECRET })).toThrow(/secure key storage/);
    expect(service.save({ method: "custom-openai", name: "x", baseUrl: `${base}/v1`, model: "m" }).hasKey).toBe(false);
    expect(() => checkBaseUrl("http://example.com/v1", true)).toThrow(/https/);
    expect(checkBaseUrl("http://example.com/v1/", false)).toBe("http://example.com/v1");
    expect(() => checkBaseUrl("https://user:pw@example.com/v1", false)).toThrow(/key field/);
    expect(() => checkBaseUrl("file:///etc/passwd", false)).toThrow();
    expect(cleanError(`{"error":{"message":"bad key ${SECRET}"}}`)).not.toContain(SECRET);
  });
});

describe("catalog and dedicated wire formats", () => {
  it("lists every provider the screen promises, with a reason for each unavailable method", () => {
    expect(CATALOG.map((v) => v.id)).toEqual(["anthropic", "openai", "google", "xai", "mistral", "deepseek", "alibaba", "meta", "github", "moonshot", "perplexity", "cohere", "custom"]);
    for (const v of CATALOG) for (const m of v.methods) {
      if (!m.supported) expect(m.note.length, m.id).toBeGreaterThan(20);
      if (m.supported && m.kind !== "cli") { expect(m.wire, m.id).toBeTruthy(); expect(m.roles).not.toContain("tools"); }
      if (m.kind === "api") expect(m.billing, m.id).toBe("api");
    }
    expect(findMethod("claude-cli")?.method.tool).toBe("claude");
    expect(findMethod("perplexity-api")?.method.roles).toEqual(["chat", "research"]);
  });

  it("speaks the Responses format for Perplexity's Agent API", async () => {
    const service = new ConnectionService(new ConnectionStore(tmp(), box));
    // Same code path as Perplexity, pointed at the mock through the store (the official URL is only checked on save).
    const c = service.save({ method: "custom-openai", name: "Research", baseUrl: `${base}/v1`, model: "sonar" });
    const adapter = service.adapter(c.id)!;
    (service as unknown as { store: ConnectionStore }).store.put({ ...service.list().map(({ id, vendor, method, name, baseUrl, model, models, createdAt, updatedAt, lastTest }) => ({ id, vendor, method, name, baseUrl, model, models, createdAt, updatedAt, lastTest }))[0]!, wire: "responses" });
    const events = await collect(adapter.chat({ provider: c.id, model: "sonar", effort: null, history: [], text: "Find sources", cwd: "", raw: true }).events);
    expect(events.at(-1)).toMatchObject({ type: "completed", text: "Research answer.", usage: { inputTokens: 5, outputTokens: 3 } });
    expect(seen.at(-1)).toMatchObject({ url: "/v1/responses", body: { model: "sonar", input: "Find sources" } });
  });
});
