import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolEngine } from "./engine";
import { FileJournalStore, INTERRUPTED, MemoryJournalStore, NOT_RUN, mendConversation, parseJournal, type RunJournal } from "./journal";
import type { CommandRunner } from "./permissions";
import type { OfferedModel } from "./router";
import { ModelError, type EngineMessage, type ModelClient, type ModelTurn, type ToolCall, type TurnRequest } from "./standard";

// The run journal and resume (PI-1). Everything is local: a temporary folder, a scripted fake AI, a fake command
// runner and a journal in memory or in a temporary folder. No real model, no network, no keys.

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-journal-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const ABLE = { tools: true, vision: true, pdf: true, reasoning: true };
const MODELS: OfferedModel[] = [
  { id: "claude-opus-x", abilities: ABLE, outputPrice: 75 },
  { id: "gpt-x", abilities: { ...ABLE, reasoning: false }, outputPrice: 10 },
];
let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `call_${++n}`, name, arguments: JSON.stringify(args) });
const turn = (calls: ToolCall[], text = ""): ModelTurn => ({ text, toolCalls: calls, finish: calls.length ? "tool_calls" : "stop", usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0, chargedMicros: 2000, estimated: false } });
const kindOf = (r: TurnRequest) => (r.system.includes("lead engineer") ? "lead" : r.system.includes("a reviewer") ? "reviewer" : "worker");

type Step = (r: TurnRequest) => ModelTurn | Promise<ModelTurn>;
function scripted(script: Record<string, Step[]>, seen: TurnRequest[] = []): ModelClient {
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
const fakeRun = (log: string[], hook?: () => void): CommandRunner => async (command) => {
  log.push(command);
  hook?.();
  return { code: 0, output: "Tests  3 passed (3)", ended: null, ms: 5 };
};
const base = (client: ModelClient, extra: Partial<ConstructorParameters<typeof ToolEngine>[0]> = {}) => ({ folder: dir, goal: "Make the page", client, models: MODELS, commands: true, browse: false, approve: async () => true, sleep: async () => {}, ...extra });
const toolTexts = (r: TurnRequest) => r.messages.filter((m): m is Extract<EngineMessage, { role: "tool" }> => m.role === "tool").map((m) => m.content);

describe("the run journal", () => {
  it("is written as the run goes, and holds the conversation, the files, the cost and how it ended", async () => {
    const store = new MemoryJournalStore();
    const engine = new ToolEngine(base(scripted({ lead: [() => turn([call("write_file", { path: "index.html", content: "<h1>Hej</h1>" })]), () => turn([call("finish", { status: "done", summary: "Made the page." })])] }), { journal: { store } }));
    const r = await engine.run();
    expect(r.status).toBe("done");
    const j = (await store.load(engine.id))!;
    expect(store.writes).toBeGreaterThan(2);
    expect(j).toMatchObject({ runId: engine.id, status: "done", summary: "Made the page.", files: [{ path: "index.html", kind: "write", agent: "Lead" }] });
    expect(j.agents).toHaveLength(1);
    expect(j.agents[0]).toMatchObject({ kind: "lead", status: "done", pending: [] });
    expect(j.agents[0]!.messages.some((m) => m.role === "tool" && m.name === "write_file")).toBe(true);
    expect(j.budget.micros).toBe(4000);
    expect(j.usage[0]).toMatchObject({ agentName: "Lead", turns: 2, chargedMicros: 4000 });
  });

  it("goes on after a stop where it was: same run id, earlier work kept, nothing done twice, cost counted once", async () => {
    const store = new MemoryJournalStore();
    const commands: string[] = [];
    const box = {} as { engine: ToolEngine };
    const first = scripted({ lead: [
      () => turn([call("write_file", { path: "index.html", content: "<h1>Hej</h1>" })]),
      () => { box.engine.stop(); return turn([call("run_command", { command: "npm run build" })]); },
    ] });
    const engine = box.engine = new ToolEngine(base(first, { journal: { store }, run: fakeRun(commands) }));
    const stopped = await engine.run();
    expect(stopped.status).toBe("stopped");
    const saved = (await store.load(engine.id))!;
    expect(saved.status).toBe("stopped");

    const seen: TurnRequest[] = [];
    const second = scripted({ lead: [() => turn([call("finish", { status: "done", summary: "Built and checked." })])] }, seen);
    const resumed = new ToolEngine(base(second, { journal: { store, resume: saved }, run: fakeRun(commands) }));
    const r = await resumed.run();
    expect(resumed.id).toBe(engine.id);
    expect(r.status).toBe("done");
    // The model saw its own earlier steps: the person does not explain again.
    expect(seen[0]!.messages[0]).toMatchObject({ role: "user", content: "Make the page" });
    expect(seen[0]!.messages.filter((m) => m.role === "assistant")).toHaveLength(2);
    // The file and the command from before the stop were done once, and are not done again.
    expect(commands).toEqual(["npm run build"]);
    expect(r.files).toEqual([{ path: "index.html", kind: "write", agent: "Lead" }]);
    // Cost: two turns before, one after, each counted once.
    expect(r.totals.chargedMicros).toBe(6000);
    expect((await store.load(engine.id))!.status).toBe("done");
  });

  it("never runs a call again that may have had an effect when the app stopped in the middle of it", async () => {
    const store = new MemoryJournalStore();
    const commands: string[] = [];
    let atCrash: RunJournal | null = null;
    // The journal as it is on disk while the command runs: what a restart would find.
    const runner = fakeRun(commands, () => { atCrash = JSON.parse(store.saved.values().next().value!); });
    const engine = new ToolEngine(base(scripted({ lead: [() => turn([call("run_command", { command: "npm run migrate" }), call("read_file", { path: "x.txt" })])] }), { journal: { store }, run: runner }));
    await engine.run();
    const crash = parseJournal(atCrash)!;
    const pending = crash.agents[0]!.pending;
    expect(pending).toHaveLength(1);

    const seen: TurnRequest[] = [];
    const r = await new ToolEngine(base(scripted({ lead: [() => turn([call("finish", { status: "done", summary: "Checked the state." })])] }, seen), { journal: { store, resume: crash }, run: fakeRun(commands) })).run();
    expect(r.status).toBe("done");
    expect(commands).toEqual(["npm run migrate"]);
    // The call that was running is answered as interrupted, the one that had not started as not run.
    expect(toolTexts(seen[0]!)).toEqual([INTERRUPTED, NOT_RUN]);
  });

  it("keeps the work done before a provider error, and goes on from there with another try", async () => {
    const store = new MemoryJournalStore();
    const engine = new ToolEngine(base(scripted({ lead: [
      () => turn([call("write_file", { path: "a.txt", content: "a" })]),
      () => { throw new ModelError("Anthropic is unavailable.", "refused", 502, "provider_error"); },
    ] }), { journal: { store } }));
    const failed = await engine.run();
    expect(failed.status).toBe("failed");
    const saved = (await store.load(engine.id))!;
    expect(saved).toMatchObject({ status: "failed", files: [{ path: "a.txt" }] });
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("a");

    const r = await new ToolEngine(base(scripted({ lead: [() => turn([call("finish", { status: "done", summary: "Done." })])] }), { journal: { store, resume: saved } })).run();
    expect(r.status).toBe("done");
    expect(r.files.map((f) => f.path)).toEqual(["a.txt"]);
    expect(r.totals.chargedMicros).toBe(4000);
  });

  it("resumed agents that were working go on with their own conversation, and the lead collects them", async () => {
    const store = new MemoryJournalStore();
    const box = {} as { engine: ToolEngine };
    const workerSeen: TurnRequest[] = [];
    const first = scripted({
      lead: [
        () => turn([call("delegate", { title: "Write the page", instructions: "Write page.html", role: "Builder", areas: ["page.html"] })]),
        () => turn([call("wait_for_agents", {})]),
      ],
      "Builder 1": [
        () => turn([call("write_file", { path: "page.html", content: "<p>1</p>" })]),
        () => { box.engine.stop(); return turn([call("read_file", { path: "page.html" })]); },
      ],
    }, workerSeen);
    const engine = box.engine = new ToolEngine(base(first, { goal: "Build a todo app with an API and a page, using parallel agents", journal: { store } }));
    await engine.run();
    const saved = (await store.load(engine.id))!;
    expect(saved.agents.map((a) => a.name)).toEqual(["Lead", "Builder 1"]);

    const seen: TurnRequest[] = [];
    const second = scripted({
      lead: [() => turn([call("wait_for_agents", {})]), () => turn([call("finish", { status: "done", summary: "Page built." })])],
      "Builder 1": [() => turn([call("finish", { status: "done", summary: "Wrote page.html." })])],
    }, seen);
    const r = await new ToolEngine(base(second, { goal: "Build a todo app with an API and a page, using parallel agents", journal: { store, resume: saved } })).run();
    expect(r.status).toBe("done");
    const builder = seen.find((x) => x.metadata.agent === "Builder 1")!;
    expect(builder.messages.some((m) => m.role === "tool" && m.name === "write_file")).toBe(true);
    const leadWait = seen.filter((x) => kindOf(x) === "lead")[1]!;
    expect(toolTexts(leadWait).at(-1)).toContain("Wrote page.html.");
    const end = (await store.load(engine.id))!;
    expect(end.agents.find((a) => a.name === "Builder 1")).toMatchObject({ status: "done", collected: true });
  });

  it("counts the money used before the stop against the run's limit, and a higher limit lets it go on", async () => {
    const store = new MemoryJournalStore();
    const engine = new ToolEngine(base(scripted({ lead: [() => turn([call("list_files", {})]), () => turn([call("list_files", {})]), () => turn([call("list_files", {})])] }), { journal: { store }, limits: { maxMicros: 4000 } }));
    const limited = await engine.run();
    expect(limited.status).toBe("limit");
    const saved = (await store.load(engine.id))!;
    const again = await new ToolEngine(base(scripted({}), { journal: { store, resume: saved }, limits: { maxMicros: 4000 } })).run();
    expect(again.status).toBe("limit");
    expect(again.totals.chargedMicros).toBe(4000);
    const raised = await new ToolEngine(base(scripted({ lead: [() => turn([call("finish", { status: "done", summary: "Done." })])] }), { journal: { store, resume: saved }, limits: { maxMicros: 10_000 } })).run();
    expect(raised.status).toBe("done");
    expect(raised.totals.chargedMicros).toBe(6000);
  });

  it("does not run a finished run again", async () => {
    const store = new MemoryJournalStore();
    const engine = new ToolEngine(base(scripted({}), { journal: { store } }));
    await engine.run();
    const seen: TurnRequest[] = [];
    const r = await new ToolEngine(base(scripted({}, seen), { journal: { store, resume: (await store.load(engine.id))! } })).run();
    expect(r.status).toBe("done");
    expect(seen).toHaveLength(0);
  });
});

describe("journal files and checks", () => {
  it("writes and reads a journal file, owner only, and refuses a run id that is not one", async () => {
    const store = new FileJournalStore(path.join(dir, "runs"));
    const engine = new ToolEngine(base(scripted({}), { journal: { store } }));
    await engine.run();
    const file = path.join(dir, "runs", `${engine.id}.json`);
    expect(fs.existsSync(file)).toBe(true);
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o077).toBe(0);
    expect((await store.load(engine.id))!.status).toBe("done");
    expect(await store.load("../../etc/passwd")).toBeNull();
    await expect(store.save({ ...(await store.load(engine.id))!, runId: "../x" })).rejects.toThrow();
    expect(fs.readdirSync(path.join(dir, "runs")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses a damaged journal", () => {
    const ok = { version: 1, runId: "r-1", goal: "g", agents: [{ id: "a1", kind: "lead", parentId: null, messages: [], areas: [""], pending: [] }], budget: { turns: 0, tokens: 0, micros: 0, elapsedMs: 0 } };
    expect(parseJournal(ok)).not.toBeNull();
    expect(parseJournal({ ...ok, version: 2 })).toBeNull();
    expect(parseJournal({ ...ok, runId: "../x" })).toBeNull();
    expect(parseJournal({ ...ok, agents: [{ ...ok.agents[0], kind: "worker", parentId: "a9" }] })).toBeNull();
    expect(parseJournal({ ...ok, agents: [] })).toBeNull();
    expect(parseJournal("x")).toBeNull();
  });

  it("answers every call of the last step, and leaves an answered step as it is", () => {
    const a = { id: "c1", name: "write_file", arguments: "{}" }, b = { id: "c2", name: "read_file", arguments: "{}" };
    const messages: EngineMessage[] = [{ role: "user", content: "go" }, { role: "assistant", content: "", toolCalls: [a, b] }];
    expect(mendConversation(messages, ["c1"]).slice(2)).toEqual([{ role: "tool", toolCallId: "c1", name: "write_file", content: INTERRUPTED }, { role: "tool", toolCallId: "c2", name: "read_file", content: NOT_RUN }]);
    const done: EngineMessage[] = [...messages, { role: "tool", toolCallId: "c1", name: "write_file", content: "ok" }, { role: "tool", toolCallId: "c2", name: "read_file", content: "x" }];
    expect(mendConversation(done, [])).toEqual(done);
  });
});
