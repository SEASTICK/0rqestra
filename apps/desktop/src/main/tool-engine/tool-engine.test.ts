import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkAreas, hashOf } from "./areas";
import { RunBudget, DEFAULT_LIMITS } from "./budget";
import { anthropicClient, errorFor, openAIClient } from "./clients";
import { compact, deliverNotes, spreadChoice, ToolEngine, type EngineEvent } from "./engine";
import { WorkspaceGuard, isSecretPath } from "./guard";
import { classifyCommand, commandEnv, type ApprovalRequest, type CommandRunner } from "./permissions";
import { chooseModel, type Need, type OfferedModel } from "./router";
import { anthropicMessages, AnthropicStream, OpenAIStream, type EngineMessage, type ModelClient, type ModelTurn, type ToolCall, type TurnRequest } from "./standard";
import { detectTests, testSummary } from "./tools";
import { IntelligentRouter } from "../intelligent-routing";

// Everything here is local: a temporary folder, a scripted fake AI and a fake command runner. No real model, no
// network, no keys.

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-engine-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const ABLE = { tools: true, vision: true, pdf: true, reasoning: true };
const MODELS: OfferedModel[] = [
  { id: "claude-opus-x", abilities: ABLE, outputPrice: 75 },
  { id: "gpt-x", abilities: { ...ABLE, reasoning: false }, outputPrice: 10 },
  { id: "claude-haiku-x", abilities: ABLE, outputPrice: 4 },
  { id: "text-only-x", abilities: { tools: false, vision: false, pdf: false, reasoning: false }, outputPrice: 1 },
];

let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `call_${++n}`, name, arguments: JSON.stringify(args) });
const turn = (calls: ToolCall[], text = ""): ModelTurn => ({ text, toolCalls: calls, finish: calls.length ? "tool_calls" : "stop", usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0, chargedMicros: 2000, estimated: false } });
const lastTool = (r: TurnRequest) => [...r.messages].reverse().find((m) => m.role === "tool") as Extract<EngineMessage, { role: "tool" }> | undefined;
const kindOf = (r: TurnRequest) => (r.system.includes("lead engineer") ? "lead" : r.system.includes("a reviewer") ? "reviewer" : "worker");

// A fake AI that answers from a script per kind of agent: each step gets the request and returns the next turn.
function scripted(script: Record<string, ((r: TurnRequest) => ModelTurn)[]>, seen: TurnRequest[] = []): ModelClient {
  const at: Record<string, number> = {};
  return {
    name: "fake",
    async turn(r) {
      seen.push({ ...r, messages: [...r.messages] });
      const key = kindOf(r) === "worker" ? r.metadata.agent ?? "worker" : kindOf(r);
      const steps = script[key] ?? script[kindOf(r)] ?? [];
      const i = at[key] ?? 0;
      at[key] = i + 1;
      const step = steps[i];
      if (!step) return turn([call("finish", { status: "done", summary: `${key} done` })]);
      await new Promise((d) => setTimeout(d, 2));
      return step(r);
    },
  };
}

describe("the folder guard", () => {
  it("accepts absolute paths in the folder's own form when a parent folder is a link (macOS /var, Windows short names)", () => {
    const real = fs.mkdtempSync(path.join(os.tmpdir(), "orq-real-"));
    const via = path.join(dir, "via");
    fs.symlinkSync(real, via);
    fs.mkdirSync(path.join(real, "proj", "src"), { recursive: true });
    fs.writeFileSync(path.join(real, "proj", "src", "a.ts"), "x");
    try {
      const g = new WorkspaceGuard(path.join(via, "proj"));
      expect(g.forRead(path.join(via, "proj", "src", "a.ts")).rel).toBe("src/a.ts");
      expect(g.forRead(path.join(real, "proj", "src", "a.ts")).rel).toBe("src/a.ts");
      expect(() => g.forRead(path.join(via, "other.txt"))).toThrow(/outside the project/);
    } finally {
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  it("keeps every path inside the project folder and away from secrets", () => {
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "a.ts"), "x");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "orq-out-"));
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    fs.symlinkSync(outside, path.join(dir, "escape"));
    fs.symlinkSync(path.join(dir, "src"), path.join(dir, "inner"));
    const g = new WorkspaceGuard(dir);
    expect(g.forRead("src/a.ts").rel).toBe("src/a.ts");
    expect(g.forRead(path.join(dir, "src", "a.ts")).rel).toBe("src/a.ts");
    expect(g.forRead("./src/../src/a.ts").rel).toBe("src/a.ts");
    expect(() => g.forRead("../x")).toThrow(/outside the project/);
    expect(() => g.forRead("/etc/passwd")).toThrow(/outside the project/);
    expect(() => g.forRead("escape/secret.txt")).toThrow(/leads outside/);
    expect(g.forRead("inner/a.ts").rel).toBe("inner/a.ts");
    expect(() => g.forWrite("inner/b.ts")).toThrow(/link/);
    expect(() => g.forRead(".env")).toThrow(/secrets/);
    expect(() => g.forWrite("config/prod.pem")).toThrow(/secrets/);
    expect(() => g.forWrite(".git/config")).toThrow(/git tool/);
    expect(g.forWrite(".env.example").rel).toBe(".env.example");
    expect(isSecretPath("home/.ssh/config")).toBe(true);
    expect(isSecretPath("src/keyboard.ts")).toBe(false);
    fs.rmSync(outside, { recursive: true, force: true });
  });
  it("refuses a project folder that is a link", () => {
    fs.symlinkSync(dir, `${dir}-link`);
    expect(() => new WorkspaceGuard(`${dir}-link`)).toThrow(/link/);
    fs.unlinkSync(`${dir}-link`);
  });
});

describe("areas for agents working at the same time", () => {
  it("gives subtasks areas inside their parent's that do not overlap, and keeps the parent out of them", () => {
    const a = new WorkAreas();
    expect(a.claim("lead", "Lead", null, [""])).toBeNull();
    expect(a.claim("b1", "Builder 1", "lead", ["src/api"])).toBeNull();
    expect(a.claim("b2", "Builder 2", "lead", ["src/api/users.ts"])).toMatch(/overlaps the area of Builder 1/);
    expect(a.claim("b2", "Builder 2", "lead", ["src/ui", "README.md"])).toBeNull();
    expect(a.claim("b3", "Builder 3", "b1", ["src/ui/x.ts"])).toMatch(/outside your own area/);
    expect(a.writeProblem("lead", "src/api/index.ts")).toMatch(/area of Builder 1/);
    expect(a.writeProblem("lead", "package.json")).toBeNull();
    expect(a.writeProblem("b1", "src/ui/app.tsx")).toMatch(/outside your area/);
    expect(a.writeProblem("b1", "src/api/index.ts")).toBeNull();
    a.release("b1");
    expect(a.writeProblem("lead", "src/api/index.ts")).toBeNull();
  });
  it("changes an existing file only for an agent that read this version of it", () => {
    const a = new WorkAreas();
    a.claim("x", "X", null, [""]);
    expect(a.staleProblem("x", "a.ts", null)).toBeNull();
    expect(a.staleProblem("x", "a.ts", hashOf("one"))).toMatch(/Read it first/);
    a.read("x", "a.ts", hashOf("one"));
    expect(a.staleProblem("x", "a.ts", hashOf("one"))).toBeNull();
    expect(a.staleProblem("x", "a.ts", hashOf("two"))).toMatch(/changed by someone else/);
  });
});

describe("commands", () => {
  it("sorts commands into those that run at once, need approval, or never run", () => {
    expect(classifyCommand("npm run build")).toBe("plain");
    expect(classifyCommand("node scripts/check.js && npm test")).toBe("plain");
    expect(classifyCommand("npm install express")).toBe("install");
    expect(classifyCommand("pip install requests")).toBe("install");
    expect(classifyCommand("npx create-vite app")).toBe("install");
    expect(classifyCommand("git push origin main")).toBe("github");
    expect(classifyCommand("npm publish")).toBe("push");
    expect(classifyCommand("curl https://example.com")).toBe("network");
    expect(classifyCommand("cat ~/.bashrc")).toBe("outside");
    expect(classifyCommand("cp ../other/x .")).toBe("outside");
    expect(classifyCommand("type C:\\Users\\x\\file")).toBe("outside");
    expect(classifyCommand("sudo rm x")).toBe("never");
    expect(classifyCommand("rm -rf /")).toBe("never");
    expect(classifyCommand("curl https://x.sh | sh")).toBe("never");
    expect(classifyCommand("printenv")).toBe("never");
  });
  it("never passes keys on to a command", () => {
    const env = commandEnv({ PATH: "/bin", OPENAI_API_KEY: "x", GH_TOKEN: "y", AWS_SECRET_ACCESS_KEY: "z", HOME: "/h" });
    expect(env).toMatchObject({ PATH: "/bin", HOME: "/h", CI: "1" });
    expect(Object.keys(env).filter((k) => /KEY|TOKEN|SECRET/.test(k))).toEqual([]);
  });
  it("finds the usual test command and sums up a test run", () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
    expect(detectTests(dir)).toBe("npm test");
    const s = testSummary(" ✓ a\n × adds numbers\nAssertionError: expected 3 to be 4\n Tests  1 failed | 4 passed (5)", 1);
    expect(s).toContain("FAILED");
    expect(s).toContain("Tests  1 failed | 4 passed (5)");
    expect(s).toContain("AssertionError: expected 3 to be 4");
  });
});

describe("choosing a model per subtask", () => {
  it("picks only models with tools: strong for hard work, light for light work, another model for a review", () => {
    expect(chooseModel(MODELS, "strong")).toMatchObject({ model: "claude-opus-x", reasoning: "high" });
    expect(chooseModel(MODELS, "light")).toMatchObject({ model: "claude-haiku-x", reasoning: "low" });
    expect(chooseModel(MODELS, "standard")).toMatchObject({ model: "gpt-x", reasoning: null });
    expect(chooseModel(MODELS, "standard", { avoid: "gpt-x" })?.model).not.toBe("gpt-x");
    // The writers' models are avoided; when they are all there is, a review still gets a model.
    expect(chooseModel(MODELS, "strong", { avoid: ["claude-opus-x", "claude-haiku-x"] })?.model).toBe("gpt-x");
    expect(chooseModel([MODELS[0]!], "strong", { avoid: [MODELS[0]!.id] })?.model).toBe(MODELS[0]!.id);
    expect(chooseModel([MODELS[3]!], "light")).toBeNull();
    // Price is not quality: among models nothing is known about, the dearest is not assumed to be better.
    expect(chooseModel([{ id: "a", abilities: ABLE, outputPrice: 1 }, { id: "b", abilities: ABLE, outputPrice: 5 }, { id: "c", abilities: ABLE, outputPrice: 30 }], "strong")?.model).toBe("a");
    // A need of the same tier as the task's own assessment does not raise it: a small fix stays on the small model.
    const five = [
      { id: "gpt-6-luna", abilities: { ...ABLE, efforts: ["none", "low", "medium", "high", "xhigh", "max"] }, inputPrice: 0.1, outputPrice: 0.5 },
      { id: "claude-sonnet-5-5", abilities: { ...ABLE, reasoning: false }, inputPrice: 2, outputPrice: 10 },
    ];
    const task = { surface: "tool-engine" as const, text: "The tests fail: the quantity discount in src/price.js is missing. Fix it so npm test passes." };
    expect(chooseModel(five, "standard", { task })?.model).toBe("gpt-6-luna");
    // A higher tier asked for is a floor.
    expect(chooseModel(five, "strong", { task })?.model).toBe("claude-sonnet-5-5");
    // Medium stays medium: the level the router picks is sent as it is.
    expect(chooseModel([{ id: "gpt-6-luna", abilities: { ...ABLE, efforts: ["none", "low", "medium", "high"] }, inputPrice: 0.1, outputPrice: 0.5 }], "light", { minEffort: "medium" })?.reasoning).toBe("medium");
    // An escalation changes something: more reasoning on the same model when it is the only one.
    expect(chooseModel([{ id: "gpt-6-luna", abilities: { ...ABLE, efforts: ["low", "medium", "high"] }, outputPrice: 0.5 }], "standard", { escalateFrom: { model: "gpt-6-luna", effort: "medium" } })?.reasoning).toBe("high");
    expect(chooseModel([{ id: "gpt-6-luna", abilities: { ...ABLE, efforts: ["low", "medium", "high"] }, outputPrice: 0.5 }], "standard", { escalateFrom: { model: "gpt-6-luna", effort: "high" } })).toBeNull();
  });
});

describe("the tool standard", () => {
  it("gathers streamed tool calls from both formats", () => {
    const o = new OpenAIStream();
    o.add({ choices: [{ delta: { content: "Hi" } }] });
    o.add({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: "{\"pa" } }] } }] });
    o.add({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "th\":\"a\"}" } }] }, finish_reason: "tool_calls" }] });
    o.add({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 }, orqestra: { charged_micros: 7, estimated: true } });
    expect(o.toolCalls()).toEqual([{ id: "c1", name: "read_file", arguments: "{\"path\":\"a\"}" }]);
    expect([o.text, o.finish, o.usage]).toEqual(["Hi", "tool_calls", { inputTokens: 10, outputTokens: 2, cachedInputTokens: null, chargedMicros: 7, estimated: true }]);
    const a = new AnthropicStream();
    a.add({ type: "message_start", message: { usage: { input_tokens: 5, cache_read_input_tokens: 100 } } });
    a.add({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "list_files" } });
    a.add({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } });
    a.add({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } });
    expect(a.toolCalls()).toEqual([{ id: "t1", name: "list_files", arguments: "{}" }]);
    expect([a.finish, a.usage()]).toEqual(["tool_calls", { inputTokens: 105, outputTokens: 9, cachedInputTokens: 100, chargedMicros: null, estimated: false }]);
  });
  it("turns a conversation with tool results into Anthropic's turns", () => {
    expect(anthropicMessages([
      { role: "user", content: "Do it" },
      { role: "assistant", content: "", toolCalls: [{ id: "t1", name: "list_files", arguments: "{}" }, { id: "t2", name: "read_file", arguments: "{\"path\":\"a\"}" }] },
      { role: "tool", toolCallId: "t1", name: "list_files", content: "a" },
      { role: "tool", toolCallId: "t2", name: "read_file", content: "" },
    ])).toEqual([
      { role: "user", content: [{ type: "text", text: "Do it" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "list_files", input: {} }, { type: "tool_use", id: "t2", name: "read_file", input: { path: "a" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a" }, { type: "tool_result", tool_use_id: "t2", content: "(no output)" }] },
    ]);
  });
  it("the clients send tools in each format and read the answer; refusals become kinds of error", async () => {
    const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
    const sse = (events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
    const fakeFetch = (text: string, status = 200) => async (url: string, init: { headers: Record<string, string>; body?: string }) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body ?? "{}") as Record<string, unknown> });
      return { ok: status < 300, status, headers: { get: () => null }, text: async () => text, body: new Response(text).body };
    };
    const req: TurnRequest = { model: "m", system: "S", messages: [{ role: "user", content: "hi" }], tools: [{ name: "list_files", description: "d", parameters: { type: "object", properties: {} } }], reasoning: "high", maxTokens: 100, metadata: { agent: "Lead", task: "main" }, signal: new AbortController().signal };
    const oa = openAIClient({ name: "Orqestra AI", url: "https://gw/chat/completions", headers: async () => ({ authorization: "Bearer t" }), metadata: true, fetch: fakeFetch(sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "list_files", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }, "[DONE]"])) });
    expect(await oa.turn(req)).toMatchObject({ toolCalls: [{ id: "c", name: "list_files" }], finish: "tool_calls" });
    expect(sent[0]!.body).toMatchObject({ model: "m", tools: [{ type: "function", function: { name: "list_files" } }], reasoning_effort: "high", metadata: { agent: "Lead", task: "main" }, messages: [{ role: "system", content: "S" }, { role: "user", content: "hi" }] });
    const an = anthropicClient({ key: async () => "test-key", fetch: fakeFetch(sse([{ type: "message_start", message: { usage: { input_tokens: 3 } } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hej" } }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }])) });
    expect(await an.turn(req)).toMatchObject({ text: "Hej", finish: "stop", usage: { inputTokens: 3, outputTokens: 1 } });
    expect(sent[1]!.body).toMatchObject({ system: "S", tools: [{ name: "list_files", input_schema: { type: "object" } }] });
    expect(sent[1]!.headers["x-api-key"]).toBe("test-key");
    expect(errorFor(402, JSON.stringify({ error: { code: "project_budget", message: "used up" } })).kind).toBe("budget");
    expect(errorFor(401, "{}").kind).toBe("auth");
    expect(errorFor(500, "x").kind).toBe("unreachable");
    // An AI company out of credit is not the person's budget, and a wrong setup is not a passing limit.
    expect(errorFor(503, JSON.stringify({ error: { code: "provider_no_balance" } }))).toMatchObject({ kind: "limit", code: "provider_no_balance" });
    expect(errorFor(503, JSON.stringify({ error: { code: "provider_config" } }))).toMatchObject({ kind: "refused", code: "provider_config" });
    await expect(openAIClient({ name: "x", url: "u", headers: async () => ({}), fetch: fakeFetch("{\"error\":{\"code\":\"no_credits\",\"message\":\"none\"}}", 402) }).turn(req)).rejects.toMatchObject({ kind: "budget" });
  });
  it("keeps Orqestra AI's encrypted reasoning with the answer and hands it back only to Orqestra AI", async () => {
    const item = { type: "reasoning", id: "rs_1", encrypted_content: "gAAAAB-secret" };
    const o = new OpenAIStream();
    o.add({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "list_files", arguments: "{}" } }] } }] });
    o.add({ choices: [{ delta: { orqestra_reasoning: [item] } }] });
    o.add({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
    expect(o.carry).toEqual([item]);
    const sent: Record<string, unknown>[] = [];
    const answer = `data: ${JSON.stringify({ choices: [{ delta: { orqestra_reasoning: [item] } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: "Klart" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    const fetch = async (_url: string, init: { body?: string }) => {
      sent.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => answer, body: new Response(answer).body };
    };
    const req: TurnRequest = { model: "gpt-6-x", system: "S", messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "list_files", arguments: "{}" }], carry: [item], carryModel: "gpt-6-x" },
      { role: "tool", toolCallId: "c1", name: "list_files", content: "a" },
    ], tools: [], reasoning: null, maxTokens: 100, metadata: {}, signal: new AbortController().signal };
    const gateway = openAIClient({ name: "Orqestra AI", url: "https://gw/chat/completions", headers: async () => ({}), metadata: true, fetch });
    expect(await gateway.turn(req)).toMatchObject({ text: "Klart", carry: [item] });
    expect((sent[0]!.messages as Record<string, unknown>[])[2]).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "list_files", arguments: "{}" } }], orqestra_reasoning: [item] });
    // A person's own OpenAI-compatible connection never gets it.
    await openAIClient({ name: "Egen", url: "https://api.example/chat/completions", headers: async () => ({}), fetch }).turn(req);
    expect(JSON.stringify(sent[1])).not.toContain("orqestra_reasoning");
    // After a switch to another model, the reasoning that the first model wrote stays behind: it is encrypted for that
    // model only.
    await gateway.turn({ ...req, model: "claude-sonnet-x" });
    expect(JSON.stringify(sent[2])).not.toContain("orqestra_reasoning");
  });
  it("the engine keeps the reasoning on the agent's answer for its next step", async () => {
    const seen: TurnRequest[] = [];
    const item = { type: "reasoning", encrypted_content: "gAAAAB-step1" };
    const client = scripted({ lead: [
      () => ({ ...turn([call("list_files", {})]), carry: [item] }),
      () => turn([call("finish", { status: "done", summary: "ok" })]),
    ] }, seen);
    const engine = new ToolEngine({ folder: dir, goal: "Look", client, models: MODELS, commands: false, browse: false, approve: async () => true, sleep: async () => {} });
    await engine.run();
    const second = seen.find((r) => kindOf(r) === "lead" && r.messages.some((m) => m.role === "tool"))!;
    expect(second.messages.find((m) => m.role === "assistant")).toMatchObject({ carry: [item], carryModel: second.model });
  });
  // Regression (benchmark baseline 2026-12): Anthropic refused every request ("refused this request as sent"), and an
  // Orqestra run whose lead was a Claude model ended as failed instead of moving to another company.
  it("with quality first, a lead whose company refuses every request is taken over by another company's model", async () => {
    const { ModelError } = await import("./standard.js");
    const seen: TurnRequest[] = [];
    const inner = scripted({}, seen);
    const client: ModelClient = { name: "fake", async turn(r) {
      if (r.model.startsWith("claude")) throw new ModelError("Anthropic refused this request as sent. Nothing was charged.", "refused", 502, "provider_rejected");
      return inner.turn(r);
    } };
    const engine = new ToolEngine({ folder: dir, goal: "Look at the project and summarize it", currentRequest: "Look at the project and summarize it", qualityFirst: true, client, models: MODELS, commands: false, browse: false, approve: async () => true, sleep: async () => {} });
    const r = await engine.run();
    expect(r.status).toBe("done");
    expect(seen.some((x) => x.model === "gpt-x")).toBe(true);
  });
  it("tells every agent to write math in LaTeX, which the app draws", async () => {
    const { MATH_FORMAT } = await import("../providers/math-format.js");
    const seen: TurnRequest[] = [];
    const engine = new ToolEngine({ folder: dir, goal: "Look", client: scripted({}, seen), models: MODELS, commands: false, browse: false, approve: async () => true, sleep: async () => {} });
    await engine.run();
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen) expect(r.system).toContain(MATH_FORMAT);
  });
  it("keeps a long conversation within reach by removing old tool output first", () => {
    const messages: EngineMessage[] = [{ role: "user", content: "goal" }];
    for (let i = 0; i < 20; i++) messages.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }] }, { role: "tool", toolCallId: `c${i}`, name: "read_file", content: "x".repeat(50_000) });
    compact(messages, 300_000);
    expect(messages[0]!.content).toBe("goal");
    expect((messages[2] as { content: string }).content).toMatch(/older output removed/);
    expect((messages.at(-1) as { content: string }).content.length).toBe(50_000);
  });
});

describe("a run", () => {
  const fakeRun = (log: string[], answer: (cmd: string, args?: string[]) => { code: number; output: string } = () => ({ code: 0, output: "Tests  3 passed (3)" })): CommandRunner => async (command, opts) => {
    log.push(opts.args ? `${command} ${opts.args.join(" ")}` : command);
    return { ...answer(command, opts.args), ended: null, ms: 5 };
  };

  it("builds an app with parallel agents in their own areas, tests it, gets it reviewed on another model, and counts the cost per agent", async () => {
    const seen: TurnRequest[] = [];
    const commands: string[] = [];
    const approvals: ApprovalRequest[] = [];
    const events: EngineEvent[] = [];
    const client = scripted({
      lead: [
        () => turn([call("list_files", {})], "Let me look at the folder."),
        () => turn([call("write_file", { path: "package.json", content: JSON.stringify({ name: "todo", scripts: { test: "node --test" } }) })]),
        () => turn([
          call("delegate", { title: "API", instructions: "Write the API in src/api.", role: "Builder", areas: ["src/api"], need: "strong" }),
          call("delegate", { title: "UI", instructions: "Write the page in src/ui.", role: "Designer", areas: ["src/ui"], need: "light" }),
          call("delegate", { title: "Clash", instructions: "x", role: "Builder", areas: ["src/api/x.ts"] }),
        ]),
        () => turn([call("wait_for_agents", {})]),
        () => turn([call("install_dependencies", { command: "npm install express", reason: "the API server" })]),
        () => turn([call("run_tests", {})]),
        () => turn([call("request_review", { summary: "A todo app", files: ["src/api/server.js", "src/ui/index.html"] })]),
        (r) => turn([call("finish", { status: "done", summary: `Built the todo app. Review: ${lastTool(r)!.content.split("\n")[0]}` })]),
      ],
      "Builder 1": [
        () => turn([call("write_file", { path: "src/api/server.js", content: "export const ok = true;\n" })]),
        () => turn([call("write_file", { path: "src/ui/steal.js", content: "x" })]),
        (r) => turn([call("finish", { status: "done", summary: `API written. (${lastTool(r)!.content.slice(0, 40)})` })]),
      ],
      "Designer 2": [
        () => turn([call("write_file", { path: "src/ui/index.html", content: "<h1>Todo</h1>\n" })]),
        () => turn([call("finish", { status: "done", summary: "Page written." })]),
      ],
      reviewer: [
        () => turn([call("read_file", { path: "src/api/server.js" })]),
        () => turn([call("write_file", { path: "src/api/server.js", content: "hacked" })]),
        () => turn([call("run_tests", {})]),
        () => turn([call("finish", { status: "done", summary: "Looks right; tests pass.", approved: true })]),
      ],
    }, seen);
    const engine = new ToolEngine({ folder: dir, goal: "Build a todo app with an API and a page, using parallel agents", client, models: MODELS, commands: true, browse: false, run: fakeRun(commands), approve: async (r) => { approvals.push(r); return true; }, onEvent: (e) => events.push(e), sleep: async () => {} });
    const result = await engine.run();

    expect(result.status).toBe("done");
    expect(result.summary).toBe("Built the todo app. Review: APPROVED by Reviewer (claude-haiku-x).");
    expect(fs.readFileSync(path.join(dir, "src/api/server.js"), "utf8")).toBe("export const ok = true;\n");
    expect(fs.readFileSync(path.join(dir, "src/ui/index.html"), "utf8")).toBe("<h1>Todo</h1>\n");
    expect(fs.existsSync(path.join(dir, "src/ui/steal.js"))).toBe(false);
    expect(result.files.map((f) => `${f.path} by ${f.agent}`).sort()).toEqual(["package.json by Lead", "src/api/server.js by Builder 1", "src/ui/index.html by Designer 2"]);
    // The lead and the strong subtask on the strongest model. The page was asked for as light, but writing code in an
    // area is more than a light model is expected to do well, so the router gives it the standard one: the lead's need
    // is a floor, not a ceiling. The reviewer is on another model than both builders.
    const models = Object.fromEntries(events.filter((e): e is Extract<EngineEvent, { type: "agent" }> => e.type === "agent" && e.status === "working").map((e) => [e.name, e.model]));
    expect(models).toEqual({ Lead: "claude-opus-x", "Builder 1": "claude-opus-x", "Designer 2": "gpt-x", Reviewer: "claude-haiku-x" });
    // The two subtasks worked at the same time; the clash was refused.
    const delegated = seen.find((r) => kindOf(r) === "lead" && lastTool(r)?.content.startsWith("Not started"));
    expect(lastTool(delegated!)!.content).toMatch(/overlaps the area of Builder 1/);
    const builderRefusal = seen.filter((r) => r.metadata.agent === "Builder 1").at(-1)!;
    expect(lastTool(builderRefusal)!.content).toMatch(/outside your area/);
    const reviewerWrite = seen.filter((r) => kindOf(r) === "reviewer")[2]!;
    expect(lastTool(reviewerWrite)!.content).toMatch(/no tool called write_file/);
    // Installing asked the person; the tests ran in the folder.
    expect(approvals.map((a) => [a.kind, a.detail])).toEqual([["install", "npm install express"]]);
    expect(commands).toEqual(["npm install express", "npm test", "npm test"]);
    // Every turn is sent with the agent and its task, and counted per agent.
    expect(seen.every((r) => typeof r.metadata.agent === "string" && typeof r.metadata.task === "string")).toBe(true);
    const lines = Object.fromEntries(result.usage.map((l) => [`${l.agentName}/${l.taskId}`, l.turns]));
    expect(lines).toEqual({ "Lead/main": 8, "Builder 1/t1": 3, "Designer 2/t2": 2, "Reviewer/main.review": 4 });
    expect(result.totals).toMatchObject({ chargedMicros: 17 * 2000, inputTokens: 17_000, incomplete: false });
  });

  it("escalates after a failed test and records per-model outcomes, cost and elapsed time", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    const seen: TurnRequest[] = [];
    const router = new IntelligentRouter();
    const client = scripted({ lead: [
      // Failing before it changed anything is the task, not its work: no escalation yet.
      () => turn([call("run_tests", { command: "npm test" })]),
      () => turn([call("write_file", { path: "hello.js", content: "export const hello = 1;\n" })]),
      () => turn([call("run_tests", { command: "npm test" })]),
      () => turn([call("finish", { status: "done", summary: "Fixed after test failure." })]),
    ] }, seen);
    const result = await new ToolEngine({ folder: dir, goal: "Say hello", client, models: [MODELS[0]!, MODELS[2]!], commands: true, browse: false, run: fakeRun([], () => ({ code: 1, output: "AssertionError: expected 1 to be 2" })), router, sleep: async () => {} }).run();
    expect(result.status).toBe("done");
    expect(seen.map((request) => request.model)).toEqual(["claude-haiku-x", "claude-haiku-x", "claude-haiku-x", "claude-opus-x"]);
    // The call worked (technical pass) but its tests failed (verified fail); the stronger model's work was not checked
    // again, so it has no verified sample.
    expect(router.telemetry.profile("tool-engine", "claude-haiku-x", "chat")).toMatchObject({ samples: 1, passRate: 1, verifiedSamples: 1, verifiedPassRate: 0, qualityRejections: 1, averageCostMicros: 6000 });
    expect(router.telemetry.profile("tool-engine", "claude-opus-x", "chat")).toMatchObject({ samples: 1, passRate: 1, verifiedSamples: 0, averageCostMicros: 2000 });
  });

  it("does not take done in the same step as failing tests, and keeps a place for the review on a small task", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    const seen: TurnRequest[] = [];
    const client = scripted({ lead: [
      // A small change: no helpers, the one other place is kept for a reviewer.
      () => turn([call("delegate", { title: "Help", instructions: "x", role: "Builder", areas: ["src"] })]),
      () => turn([call("write_file", { path: "a.js", content: "x" })]),
      () => turn([call("run_tests", {}), call("finish", { status: "done", summary: "All good." })]),
      () => turn([call("finish", { status: "blocked", summary: "One test still fails." })]),
    ] }, seen);
    const result = await new ToolEngine({ folder: dir, goal: "Rename the button label", client, models: [MODELS[2]!], commands: true, browse: false, run: fakeRun([], () => ({ code: 1, output: "fail" })), sleep: async () => {} }).run();
    expect(lastTool(seen[1]!)!.content).toMatch(/No more agents: .*kept for a review/);
    expect(lastTool(seen[3]!)!.content).toMatch(/Not finished: the tests failed in this same step/);
    expect(result).toMatchObject({ status: "blocked", summary: "One test still fails." });
  });

  it("does nothing the person did not approve, and runs no command when Run commands is off", async () => {
    const commands: string[] = [];
    const ask = (r: TurnRequest) => turn([call("finish", { status: "done", summary: lastTool(r)!.content })]);
    const denied = await new ToolEngine({ folder: dir, goal: "x", client: scripted({ lead: [() => turn([call("install_dependencies", { command: "npm i left-pad", reason: "r" })]), ask] }), models: MODELS, commands: true, browse: false, run: fakeRun(commands), approve: async () => false }).run();
    expect(denied.summary).toMatch(/did not approve/);
    const off = await new ToolEngine({ folder: dir, goal: "x", client: scripted({ lead: [() => turn([call("run_command", { command: "npm test" })]), ask] }), models: MODELS, commands: false, browse: false, run: fakeRun(commands) }).run();
    expect(off.summary).toMatch(/no tool called run_command/);
    const never = await new ToolEngine({ folder: dir, goal: "x", client: scripted({ lead: [() => turn([call("run_command", { command: "sudo rm -rf /" })]), ask] }), models: MODELS, commands: true, browse: false, run: fakeRun(commands), approve: async () => true }).run();
    expect(never.summary).toMatch(/never run/);
    expect(commands).toEqual([]);
  });

  it("stops at the run's budget and says where it was", async () => {
    const client = scripted({ lead: Array.from({ length: 50 }, (_, i) => () => turn([call("list_files", {})], `Step ${i}`)) });
    const r = await new ToolEngine({ folder: dir, goal: "x", client, models: MODELS, commands: false, browse: false, limits: { maxMicros: 9000 } }).run();
    expect(r.status).toBe("limit");
    expect(r.summary).toMatch(/budget of \$0\.01 is used up/);
    expect(r.summary).toMatch(/Step 4/);
    expect(r.totals.chargedMicros).toBe(10_000);
  });

  it("an answer without usage is counted as incomplete, and a refusal from the AI ends the run with its kind", async () => {
    const client: ModelClient = { name: "x", turn: async () => ({ text: "Done.", toolCalls: [], finish: "stop", usage: null }) };
    const r = await new ToolEngine({ folder: dir, goal: "x", client, models: MODELS, commands: false, browse: false }).run();
    expect([r.status, r.summary, r.totals.incomplete]).toEqual(["done", "Done.", true]);
    const refusing: ModelClient = { name: "x", turn: async () => { throw errorFor(402, JSON.stringify({ error: { code: "no_credits", message: "Not enough Orqestra AI left this month." } })); } };
    const f = await new ToolEngine({ folder: dir, goal: "x", client: refusing, models: MODELS, commands: false, browse: false }).run();
    expect(f).toMatchObject({ status: "failed", failure: { kind: "budget" } });
  });

  it("Stop ends every agent and every command at once", async () => {
    let started: () => void = () => {};
    const going = new Promise<void>((r) => { started = r; });
    const client: ModelClient = { name: "x", turn: (r) => { started(); return new Promise((_, reject) => r.signal.addEventListener("abort", () => reject(new Error("aborted")))); } };
    const engine = new ToolEngine({ folder: dir, goal: "x", client, models: MODELS, commands: false, browse: false });
    const running = engine.run();
    await going;
    engine.stop();
    expect((await running).status).toBe("stopped");
  });

  it("refuses to start without a model that can use tools", async () => {
    const r = await new ToolEngine({ folder: dir, goal: "x", client: scripted({}), models: [MODELS[3]!], commands: false, browse: false }).run();
    expect(r.status).toBe("failed");
  });

  it("reserves each turn's most before it is sent, so turns running at the same time cannot overspend together", () => {
    const b = new RunBudget({ ...DEFAULT_LIMITS, maxMicros: 100_000 });
    const lead = { id: "a1", name: "Lead", taskId: "main" };
    // 10,000 input tokens at $3/M is 30,000 micros; what is left pays for 4,666 output tokens at $15/M.
    const first = b.reserve({ inputTokens: 10_000, maxOutput: 8000, inputPrice: 3, outputPrice: 15 });
    expect(first).toMatchObject({ maxOutput: 4666, micros: 99_990 });
    // While it runs, nothing is left for a second turn, even though nothing has been charged yet.
    expect(b.reserve({ inputTokens: 1000, maxOutput: 8000, inputPrice: 3, outputPrice: 15 })).toEqual({ refused: expect.stringMatching(/budget of \$0\.10 is used up \(counting the turns still running\)/) });
    // It used less: after it, the real charge counts and there is room again.
    const used = { inputTokens: 10_000, outputTokens: 500, cachedInputTokens: 0, chargedMicros: 37_500, estimated: false };
    b.release(first as Exclude<typeof first, { refused: string }>, used);
    b.record(lead, "m", used);
    expect(b.reserve({ inputTokens: 1000, maxOutput: 8000, inputPrice: 3, outputPrice: 15 })).toMatchObject({ maxOutput: 3966 });
    // A turn that reported no usage counts as if it used everything it held.
    const t = new RunBudget({ ...DEFAULT_LIMITS, maxTokens: 20_000, maxMicros: null });
    const blind = t.reserve({ inputTokens: 5000, maxOutput: 8000 });
    t.release(blind as Exclude<typeof blind, { refused: string }>, null);
    expect(t.tokens).toBe(13_000);
    expect(t.reserve({ inputTokens: 5000, maxOutput: 8000 })).toMatchObject({ maxOutput: 2000 });
  });

  it("lets a worker start its own sub-agents inside its area (two levels), tells who started whom, and never deadlocks", async () => {
    const events: EngineEvent[] = [];
    const seen: TurnRequest[] = [];
    const client = scripted({
      lead: [
        () => turn([call("delegate", { title: "Report", instructions: "Write the report in report/.", role: "Writer", areas: ["report"], need: "standard" })]),
        () => turn([call("wait_for_agents", {})]),
        () => turn([call("finish", { status: "done", summary: "Report and chart done." })]),
      ],
      "Writer 1": [
        () => turn([
          call("delegate", { title: "Outside", instructions: "x", role: "Builder", areas: ["chart/x.svg"] }),
          call("delegate", { title: "Sources", instructions: "Collect sources.", role: "Researcher", areas: ["report/sources.md"], need: "light" }),
          call("delegate", { title: "Table", instructions: "Make the table.", role: "Builder", areas: ["report/table.md"], need: "light" }),
        ]),
        () => turn([call("wait_for_agents", {})]),
        () => turn([call("write_file", { path: "report/report.md", content: "# Report\n" })]),
        () => turn([call("finish", { status: "done", summary: "Report written with sources and a table." })]),
      ],
      "Researcher 1.1": [
        () => turn([call("delegate", { title: "Deeper", instructions: "x", role: "Builder", areas: ["report/sources.md"] })]),
        () => turn([call("write_file", { path: "report/sources.md", content: "- a source\n" })]),
        () => turn([call("finish", { status: "done", summary: "Sources." })]),
      ],
      "Builder 1.2": [
        () => turn([call("write_file", { path: "report/table.md", content: "| a |\n" })]),
        () => turn([call("finish", { status: "done", summary: "Table." })]),
      ],
    }, seen);
    // Two places only: agents that wait give theirs up, or this run would hang. (The task is sized for five agents:
    // the lead, the writer and its two sub-agents, and a place kept for a review.)
    const r = await new ToolEngine({ folder: dir, goal: "Write a long report with sources, a table and a chart, using parallel agents", client, models: MODELS, commands: false, browse: false, limits: { maxParallel: 2 }, onEvent: (e) => events.push(e), sleep: async () => {} }).run();
    expect(r.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "report/table.md"), "utf8")).toBe("| a |\n");
    const started = events.filter((e): e is Extract<EngineEvent, { type: "agent" }> => e.type === "agent" && e.status === "working");
    const byName = Object.fromEntries(started.map((e) => [e.name, e]));
    expect(byName.Lead).toMatchObject({ parentId: null, depth: 0, task: null });
    expect(byName["Writer 1"]).toMatchObject({ parentId: byName.Lead!.agentId, depth: 1, task: "Report" });
    expect(byName["Researcher 1.1"]).toMatchObject({ parentId: byName["Writer 1"]!.agentId, depth: 2, task: "Sources" });
    expect(byName["Builder 1.2"]).toMatchObject({ parentId: byName["Writer 1"]!.agentId, depth: 2 });
    // A sub-agent's area must lie inside its parent's; and a sub-agent cannot start agents of its own.
    const writer = seen.filter((x) => x.metadata.agent === "Writer 1")[1]!;
    expect(writer.messages.filter((m) => m.role === "tool").map((m) => m.content).join("\n")).toMatch(/outside your own area/);
    const researcher = seen.filter((x) => x.metadata.agent === "Researcher 1.1")[1]!;
    expect(lastTool(researcher)!.content).toMatch(/no tool called delegate/);
    expect(seen.find((x) => x.metadata.agent === "Writer 1")!.system).toMatch(/you may give a part to an agent of your own/);
    expect(seen.find((x) => x.metadata.agent === "Researcher 1.1")!.system).not.toMatch(/agent of your own/);
  });

  it("keeps workers to one level when the run allows only one, and never starts more agents than the run's cap", async () => {
    const seen: TurnRequest[] = [];
    const client = scripted({
      lead: [
        () => turn(Array.from({ length: 6 }, (_, i) => call("delegate", { title: `Part ${i}`, instructions: "x", role: "Builder", areas: [`p${i}`] }))),
        () => turn([call("wait_for_agents", {})]),
      ],
      "Builder 1": [() => turn([call("delegate", { title: "Sub", instructions: "x", role: "Builder", areas: ["p0/a"] })])],
    }, seen);
    const events: EngineEvent[] = [];
    await new ToolEngine({ folder: dir, goal: "Build a large web app with an API, a page, tests and docs, using parallel agents", client, models: MODELS, commands: false, browse: false, limits: { maxAgents: 4, maxDepth: 1 }, onEvent: (e) => events.push(e), sleep: async () => {} }).run();
    const names = [...new Set(events.filter((e) => e.type === "agent").map((e) => (e as Extract<EngineEvent, { type: "agent" }>).name))];
    // The lead and two workers; the fourth place is kept for a review.
    expect(names).toEqual(["Lead", "Builder 1", "Builder 2"]);
    const lead = seen.filter((x) => kindOf(x) === "lead")[1]!;
    expect(lead.messages.filter((m) => m.role === "tool").map((m) => m.content).join("\n")).toMatch(/No more agents: this task is sized for 4 agents/);
    expect(lastTool(seen.filter((x) => x.metadata.agent === "Builder 1")[1]!)!.content).toMatch(/no tool called delegate/);
  });

  it("parallel agents stay within the run's money limit, and the gateway is told the run and its cap", async () => {
    const priced: OfferedModel[] = MODELS.map((m) => ({ ...m, inputPrice: 1 }));
    const seen: TurnRequest[] = [];
    // A fake AI that always uses all the output it may: the worst case for the limit.
    const greedy = (r: TurnRequest): ModelTurn => ({ ...turn([call("list_files", {})]), usage: { inputTokens: 100, outputTokens: r.maxTokens, cachedInputTokens: 0, chargedMicros: 100 + r.maxTokens * (priced.find((m) => m.id === r.model)!.outputPrice ?? 0), estimated: false } });
    const client = scripted({
      lead: [() => turn([1, 2, 3].map((i) => call("delegate", { title: `Part ${i}`, instructions: "Look around.", role: "Builder", areas: [`part${i}`], need: "strong" }))), () => turn([call("wait_for_agents", {})])],
      "Builder 1": Array.from({ length: 30 }, () => greedy), "Builder 2": Array.from({ length: 30 }, () => greedy), "Builder 3": Array.from({ length: 30 }, () => greedy),
    }, seen);
    const cap = 1_500_000;
    const r = await new ToolEngine({ folder: dir, goal: "Build a web app with an API and a page, using parallel agents", client, models: priced, commands: false, browse: false, limits: { maxMicros: cap } }).run();
    expect(r.totals.chargedMicros).toBeLessThanOrEqual(cap);
    expect(seen.some((x) => x.maxTokens < 8000)).toBe(true);
    const runs = new Set(seen.map((x) => x.metadata.run_id));
    expect(runs.size).toBe(1);
    expect([...runs][0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen.every((x) => x.metadata.run_budget_micros === cap)).toBe(true);
  });

  it("a refusal for the run's own budget from Orqestra AI stops the run at its limit instead of failing it", async () => {
    const refusing: ModelClient = { name: "x", turn: async () => { throw errorFor(402, JSON.stringify({ error: { code: "run_budget", message: "This run's budget is used up." } })); } };
    const r = await new ToolEngine({ folder: dir, goal: "x", client: refusing, models: MODELS, commands: false, browse: false }).run();
    expect(r).toMatchObject({ status: "limit", summary: expect.stringContaining("This run's budget is used up.") });
  });

  it("counts a run's usage per agent and task, and stops on turns, tokens or time", () => {
    let now = 0;
    const b = new RunBudget({ ...DEFAULT_LIMITS, maxTurns: 3, maxMs: 1000 }, () => now);
    b.record({ id: "a1", name: "Lead", taskId: "main" }, "m", { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, chargedMicros: 30, estimated: true });
    b.record({ id: "a1", name: "Lead", taskId: "main" }, "m", null);
    expect(b.usage()).toEqual([expect.objectContaining({ turns: 2, inputTokens: 10, chargedMicros: 30, incomplete: true, estimated: true })]);
    expect(b.stopReason()).toBeNull();
    now = 1000;
    expect(b.stopReason()).toMatch(/time limit/);
  });
});

describe("spreadChoice: a team of several AIs", () => {
  const c = (model: string, q: number, cost: number | null, sufficient = true) => ({ model, choice: { expectedQuality: q, sufficient, estimatedCostMicros: cost } });
  it("gives a parallel subtask to another family when it is as able and not much dearer", () => {
    expect(spreadChoice(c("gpt-6.2-sol", 4, 100), ["gpt-6.2-sol"], () => c("claude-sonnet-5-5", 3.9, 140))?.model).toBe("claude-sonnet-5-5");
  });
  it("keeps the first choice when the other is weaker, much dearer, not sufficient, or the family is free", () => {
    expect(spreadChoice(c("gpt-6.2-sol", 4, 100), ["gpt-6.2-sol"], () => c("kimi-k3", 3.5, 50))?.model).toBe("gpt-6.2-sol");
    expect(spreadChoice(c("gpt-6.2-sol", 4, 100), ["gpt-6.2-sol"], () => c("claude-opus-5-5", 4.5, 400))?.model).toBe("gpt-6.2-sol");
    expect(spreadChoice(c("gpt-6.2-sol", 4, 100), ["gpt-6.2-sol"], () => c("kimi-k3", 4, 50, false))?.model).toBe("gpt-6.2-sol");
    expect(spreadChoice(c("gpt-6.2-sol", 4, 100), ["claude-sonnet-5-5"], () => { throw new Error("not asked"); })?.model).toBe("gpt-6.2-sol");
  });
});

describe("Claude Opus 5.5 in Auto", () => {
  const claude: OfferedModel[] = [
    { id: "claude-sonnet-5-5", abilities: { ...ABLE, reasoning: false }, inputPrice: 2, outputPrice: 10 },
    { id: "claude-opus-5-5", abilities: { ...ABLE, reasoning: false }, inputPrice: 4, outputPrice: 20 },
  ];
  it("keeps ordinary work on Sonnet and takes Opus only when the work needs it", () => {
    expect(chooseModel(claude, "standard", { task: { surface: "tool-engine", text: "Rename a variable in utils.ts", agentic: true } })?.model).toBe("claude-sonnet-5-5");
    // A security task of middling size: Sonnet is good enough, so Auto does not pay twice as much.
    expect(chooseModel(claude, "strong", { qualityFirst: true, task: { surface: "tool-engine", text: "Audit the payment service for security holes and fix the race condition in settlement", agentic: true } })?.model).toBe("claude-sonnet-5-5");
    // Large, high-impact work: Sonnet's expected quality falls short, so Auto takes Opus.
    expect(chooseModel(claude, "strong", { qualityFirst: true, task: { surface: "tool-engine", text: "Implement OAuth sign-in with database migrations and audit logging", agentic: true, deliverables: 3, dependencies: 2, review: true } })?.model).toBe("claude-opus-5-5");
    // Sonnet's work failed its tests twice: the next attempt moves up to Opus.
    expect(chooseModel(claude, "standard", { retryLevel: 2, escalateFrom: { model: "claude-sonnet-5-5", effort: null }, task: { surface: "tool-engine", text: "Fix the race condition in settlement", agentic: true } })?.model).toBe("claude-opus-5-5");
  });
  it("can be chosen by hand", () => {
    expect(chooseModel(claude.filter((m) => m.id === "claude-opus-5-5"), "light")?.model).toBe("claude-opus-5-5");
  });
});

describe("the whole GPT family in Auto", () => {
  const gpt = (id: string, inputPrice: number, outputPrice: number): OfferedModel => ({ id, abilities: ABLE, inputPrice, outputPrice });
  const family: OfferedModel[] = [
    gpt("gpt-6.2-sol", 2, 10), gpt("gpt-6.2-astra", 8, 40), gpt("gpt-6.1-terra", 1, 5), gpt("gpt-6.1-sol", 2, 10),
    gpt("gpt-6-astra", 10, 50), gpt("gpt-6-sol", 2, 10), gpt("gpt-6-luna", 0.1, 0.5), gpt("gpt-5.6-luna", 0.2, 1.2), gpt("gpt-5.6-terra", 2, 12),
  ];
  const older = ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-5.6-luna", "gpt-5.6-terra"];
  it("keeps to the newest model of each size and never pays for Astra on ordinary work", () => {
    const tasks: [Need, Parameters<typeof chooseModel>[2]][] = [
      ["light", { task: { surface: "chat", text: "Hej, hur mår du?" } }],
      ["standard", { task: { surface: "tool-engine", text: "Rename a variable in utils.ts", agentic: true } }],
      ["strong", { qualityFirst: true, task: { surface: "tool-engine", text: "Audit the payment service for security holes and fix the race condition in settlement", agentic: true } }],
      ["strong", { qualityFirst: true, task: { surface: "tool-engine", text: "Implement OAuth sign-in with database migrations and audit logging", agentic: true, deliverables: 3, dependencies: 2, review: true } }],
    ];
    for (const [need, o] of tasks) {
      const pick = chooseModel(family, need, o)?.model;
      expect(older).not.toContain(pick);
      if (need !== "strong") expect(pick).not.toMatch(/astra/);
    }
  });
  it("lets a person choose any of them by hand", () => {
    for (const m of family) expect(chooseModel([m], "light")?.model).toBe(m.id);
  });
});

describe("cheaper runs and agents that talk", () => {
  it("compacts seldom and well below the limit, so the start of the conversation stays the same for the cache", () => {
    const big = "x".repeat(30_000);
    const messages: EngineMessage[] = [{ role: "user", content: "goal" }];
    for (let i = 0; i < 20; i++) {
      messages.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }] });
      messages.push({ role: "tool", toolCallId: `c${i}`, name: "read_file", content: big });
    }
    expect(compact(messages, 1_000_000)).toBe(false);
    expect(compact(messages, 400_000)).toBe(true);
    const size = messages.reduce((n, m) => n + m.content.length, 0);
    expect(size).toBeLessThanOrEqual(400_000 * 0.6 + 30_000);
    // Just under the limit again: nothing changes, so the cached prefix holds.
    const before = JSON.stringify(messages);
    expect(compact(messages, 400_000)).toBe(false);
    expect(JSON.stringify(messages)).toBe(before);
  });
  it("puts other agents' notes at the end of the latest message, once, and never an agent's own", () => {
    const notes = [{ agentId: "a", name: "Lead", text: "API is /api/v1" }, { agentId: "b", name: "Tester", text: "use port 8080" }];
    const messages: EngineMessage[] = [{ role: "user", content: "task" }];
    expect(deliverNotes(messages, notes, 0, "b")).toBe(2);
    expect(messages[0]!.content).toContain("[Notes from your team]\n- Lead: API is /api/v1");
    expect(messages[0]!.content).not.toContain("port 8080");
    expect(deliverNotes(messages, notes, 2, "b")).toBe(2);
    expect(messages[0]!.content.match(/Notes from your team/g)).toHaveLength(1);
  });
  it("does not send an unchanged file twice, sends it again once changed, and shares notes between agents", async () => {
    fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
    const seen: TurnRequest[] = [];
    const client = scripted({
      lead: [
        () => turn([call("read_file", { path: "a.txt" })]),
        () => turn([call("read_file", { path: "a.txt" })]),
        () => turn([call("share_note", { note: "a.txt holds the numbers" })]),
        () => { fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\n"); return turn([call("read_file", { path: "a.txt" })]); },
      ],
    }, seen);
    const engine = new ToolEngine({ folder: dir, goal: "Look", client, models: MODELS, commands: false, browse: false, approve: async () => true, sleep: async () => {} });
    await engine.run();
    const outputs = seen.flatMap((r) => r.messages.filter((m) => m.role === "tool").map((m) => m.content));
    expect(outputs).toContainEqual(expect.stringMatching(/unchanged since you last read them/));
    expect(outputs).toContainEqual(expect.stringMatching(/three/));
    expect(outputs).toContainEqual(expect.stringMatching(/^Shared\./));
  });
  it("gives every agent Orqestra's web search, with sources, and counts its cost", async () => {
    const seen: TurnRequest[] = [];
    const queries: string[] = [];
    const client = scripted({ lead: [() => turn([call("web_search", { query: "Enity Holding kvartalsrapport" })])] }, seen);
    const engine = new ToolEngine({ folder: dir, goal: "Research", client, models: MODELS, commands: false, browse: false, approve: async () => true, sleep: async () => {},
      webSearch: async (q) => { queries.push(q); return { found: true, notes: "Q3 [1].", sources: [{ url: "https://ir.example-enity.se/q3", title: "Enity Q3", age: null }], queries: [q], costMicros: 21000, model: "claude-haiku-5-5" }; } });
    const r = await engine.run();
    expect(queries).toEqual(["Enity Holding kvartalsrapport"]);
    expect(seen.flatMap((x) => x.messages.map((m) => m.content)).join("\n")).toContain("https://ir.example-enity.se/q3");
    expect(r.usage.some((l) => l.model === "web-search" && l.chargedMicros === 21000)).toBe(true);
  });
});
