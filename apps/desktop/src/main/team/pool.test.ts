import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { pickAI, TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents, parseToolModels } from "./team-service.js";
import { IntelligentRouter } from "../intelligent-routing.js";

// The shared AI pool: every signed-in AI works for every role, and the AI is chosen when the work starts.

class Tool implements ProviderAdapter {
  prompts: string[] = [];
  starts: number[] = [];
  asked: { model: string | null | undefined; effort: string | null | undefined; review: boolean }[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string) => string | { fail: string }, private readonly delay = 25) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    this.asked.push({ model: request.model, effort: request.effort, review: isReview(request.text) });
    this.starts.push(Date.now());
    const q = new EventQueue<ChatEvent>();
    const a = this.answer(request.text);
    setTimeout(() => {
      if (typeof a === "string") q.push({ type: "completed", text: a, usage: null, limits: [] });
      else q.push({ type: "failed", reason: "not_subscription", message: a.fail, text: "" });
      q.end();
    }, this.delay);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-pool-")); fs.mkdirSync(path.join(dir, "ws")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const isReview = (p: string) => /<orqestra-review>/.test(p) && /review/i.test(p.slice(0, 400));
const file = (p: string) => { const name = /deliver[^\n]*?([a-z]\.md)/i.exec(p)?.[1] ?? "a.md"; return `Done.\n<orqestra-file path="${name}">\nx\n</orqestra-file>`; };
const approve = `<orqestra-review>${JSON.stringify({ approved: true, problems: [] })}</orqestra-review>`;
const worker = (p: string) => (isReview(p) ? approve : file(p));
const work = (t: Tool) => t.prompts.filter((p) => !isReview(p)).length;
const reviews = (t: Tool) => t.prompts.filter(isReview).length;

const team = () => parseAgents([
  { id: "b", name: "Builder", role: "Builder", priority: 1, tool: "codex", model: "gpt-x", effort: "high" },
  { id: "r", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
]);
const threeTasks = () => parsePlan({ goal: "x", tasks: ["a", "b", "c"].map((n) => ({ id: n, title: `Part ${n}`, role: "Builder", goal: `Write ${n}.md.`, dependsOn: [], deliverables: [`${n}.md`] })) }, ["Builder", "Code Reviewer"]);

describe("AI pool", () => {
  it("puts tasks that run at the same time on different AIs, even with one Builder in the tree", async () => {
    const codex = new Tool("codex", worker), claude = new Tool("claude", worker), gemini = new Tool("gemini", worker);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: threeTasks(), agents: team(), adapters: { codex, claude, gemini }, workspace: path.join(dir, "ws"), cwd: dir, emit: (e) => void events.push(e), pool: ["claude", "codex", "gemini"] }).start();
    expect([work(codex), work(claude), work(gemini)]).toEqual([1, 1, 1]);
    // All three started together.
    const firsts = [codex.starts[0]!, claude.starts[0]!, gemini.starts[0]!];
    expect(Math.max(...firsts) - Math.min(...firsts)).toBeLessThan(15);
    // The window learns which AI each task worked on.
    const working = events.filter((e) => e.type === "task" && e.status === "working") as Extract<TeamEvent, { type: "task" }>[];
    expect(new Set(working.map((e) => e.tool))).toEqual(new Set(["codex", "claude", "gemini"]));
    const outs = events.filter((e) => e.type === "output" && e.kind === "work") as Extract<TeamEvent, { type: "output" }>[];
    expect(outs.every((o) => o.agentId === "b" && o.tool)).toBe(true);
    expect(events.find((e) => e.type === "run-finished")).toMatchObject({ status: "done" });
  });

  it("starts on the agent's own AI when every AI is free, and reviews on another AI than the author's", async () => {
    const codex = new Tool("codex", worker), claude = new Tool("claude", worker), gemini = new Tool("gemini", worker);
    const plan = parsePlan({ goal: "x", tasks: [{ id: "a", title: "A", role: "Builder", goal: "Write a.md.", dependsOn: [], deliverables: ["a.md"] }] }, ["Builder", "Code Reviewer"]);
    await new TeamRun({ plan, agents: team(), adapters: { codex, claude, gemini }, workspace: path.join(dir, "ws"), cwd: dir, emit: () => {}, pool: ["claude", "codex", "gemini"] }).start();
    expect(work(codex)).toBe(1);
    expect(reviews(codex)).toBe(0);
    expect(reviews(claude) + reviews(gemini)).toBe(1);
  });

  it("lets another AI take over when one cannot work (no plan), without a failed attempt", async () => {
    const kimi = new Tool("kimi", () => ({ fail: "Prompt turn ended with reason: failed" }));
    const claude = new Tool("claude", worker), codex = new Tool("codex", worker);
    const agents = parseAgents([
      { id: "b", name: "Builder", role: "Builder", priority: 1, tool: "kimi", model: null, effort: null },
      { id: "r", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ]);
    const plan = parsePlan({ goal: "x", tasks: [{ id: "a", title: "A", role: "Builder", goal: "Write a.md.", dependsOn: [], deliverables: ["a.md"] }] }, ["Builder", "Code Reviewer"]);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, adapters: { kimi, claude, codex }, workspace: path.join(dir, "ws"), cwd: dir, emit: (e) => void events.push(e), pool: ["claude", "codex", "kimi"] }).start();
    expect(kimi.prompts).toHaveLength(1);
    const done = events.filter((e) => e.type === "task" && e.status === "done") as Extract<TeamEvent, { type: "task" }>[];
    expect(done).toHaveLength(1);
    expect(done[0]!.attempt).toBe(1);
    expect(done[0]!.tool).not.toBe("kimi");
    expect((events.find((e) => e.type === "run-finished") as { summary: string }).summary).toMatch(/Kimi could not work/);
  });

  it("keeps each agent on its own AI without a pool", async () => {
    const codex = new Tool("codex", worker), claude = new Tool("claude", worker);
    await new TeamRun({ plan: threeTasks(), agents: team(), adapters: { codex, claude }, workspace: path.join(dir, "ws"), cwd: dir, emit: () => {} }).start();
    expect(work(codex)).toBe(3);
    expect(work(claude)).toBe(0);
  });
});

describe("team routing quality telemetry", () => {
  it("measures rejected delivery and approved retry against the author model", async () => {
    let workCalls = 0;
    const codex = new Tool("codex", (prompt) => {
      if (isReview(prompt)) return approve;
      workCalls += 1;
      return workCalls === 1 ? 'Rejected draft.\n<orqestra-file path="wrong.md">\nx\n</orqestra-file>' : file(prompt);
    });
    const claude = new Tool("claude", worker);
    const router = new IntelligentRouter();
    const plan = parsePlan({ goal: "x", tasks: [{ id: "a", title: "A", role: "Builder", goal: "Write a.md.", dependsOn: [], deliverables: ["a.md"] }] }, ["Builder", "Code Reviewer"]);
    await new TeamRun({ plan, agents: team(), adapters: { codex, claude }, workspace: path.join(dir, "ws"), cwd: dir, emit: () => {}, router }).start();
    expect(router.telemetry.profile("codex", "gpt-x", "writing")).toMatchObject({ samples: 2, passRate: 1, verifiedSamples: 2, verifiedPassRate: 0.5, qualityRejections: 1, retries: 1 });
  });
});

describe("pickAI", () => {
  const base = { preferred: "codex", avoid: [] as string[], load: new Map<string, number>(), used: new Map<string, number>(), unavailable: () => false };
  it("prefers a free AI, then the one used least, then the agent's own", () => {
    expect(pickAI(["claude", "codex", "gemini"], base)).toBe("codex");
    expect(pickAI(["claude", "codex", "gemini"], { ...base, load: new Map([["codex", 1]]) })).toBe("claude");
    expect(pickAI(["claude", "codex", "gemini"], { ...base, load: new Map([["codex", 1]]), used: new Map([["claude", 2]]) })).toBe("gemini");
  });
  it("avoids an AI when another can work, and skips AIs that cannot work", () => {
    expect(pickAI(["claude", "codex"], { ...base, avoid: ["codex"], load: new Map([["claude", 3]]) })).toBe("claude");
    expect(pickAI(["claude", "codex"], { ...base, unavailable: (t) => t === "codex" })).toBe("claude");
    expect(pickAI(["codex"], { ...base, avoid: ["codex"] })).toBe("codex");
    expect(pickAI(["codex"], { ...base, unavailable: () => true })).toBeNull();
  });
});

describe("routing (AI & Billing)", () => {
  const plan = () => parsePlan({ goal: "x", tasks: [
    { id: "a", title: "Code", role: "Builder", goal: "Write a.md.", dependsOn: [], deliverables: ["a.md"] },
    { id: "b", title: "Text", role: "Writer", goal: "Write b.md.", dependsOn: ["a"], deliverables: ["b.md"] },
  ] }, ["Builder", "Writer", "Code Reviewer"]);
  const agents = (model: string | null) => parseAgents([
    { id: "b", name: "Builder", role: "Builder", priority: 1, tool: "codex", model, effort: null },
    { id: "w", name: "Writer", role: "Writer", priority: 1, tool: "codex", model, effort: null },
    { id: "r", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
  ]);
  const toolModels = {
    codex: [{ id: "gpt-5.5", efforts: ["low", "medium", "high"] }, { id: "gpt-5.5-mini", efforts: ["low", "medium"] }, { id: "gpt-5.5-pro", efforts: ["medium", "high"] }],
    claude: [{ id: "default", efforts: [] }, { id: "opus", efforts: [] }, { id: "haiku", efforts: [] }],
  };
  it("Balanced: a strong model for code and its review, a light one for text", async () => {
    const codex = new Tool("codex", worker), claude = new Tool("claude", worker);
    await new TeamRun({ plan: plan(), agents: agents(null), adapters: { codex, claude }, workspace: path.join(dir, "ws"), cwd: dir, emit: () => {}, routing: "balanced", toolModels }).start();
    const work = codex.asked.filter((a) => !a.review);
    expect(work.map((a) => `${a.model}/${a.effort}`)).toEqual(["gpt-5.5-pro/high", "gpt-5.5-mini/low"]);
    expect(claude.asked.filter((a) => a.review).map((a) => a.model)).toEqual(["opus", null]);
  });
  it("Economy: light models for reviews; a model the person set always wins", async () => {
    const codex = new Tool("codex", worker), claude = new Tool("claude", worker);
    await new TeamRun({ plan: plan(), agents: agents("gpt-5.5"), adapters: { codex, claude }, workspace: path.join(dir, "ws"), cwd: dir, emit: () => {}, routing: "economy", toolModels }).start();
    expect(codex.asked.filter((a) => !a.review).map((a) => a.model)).toEqual(["gpt-5.5", "gpt-5.5"]);
    expect(claude.asked.filter((a) => a.review).map((a) => a.model)).toEqual(["haiku", "haiku"]);
  });
  it("without routing every request keeps the agent's own model", async () => {
    const codex = new Tool("codex", worker), claude = new Tool("claude", worker);
    await new TeamRun({ plan: plan(), agents: agents(null), adapters: { codex, claude }, workspace: path.join(dir, "ws"), cwd: dir, emit: () => {} }).start();
    expect([...codex.asked, ...claude.asked].every((a) => a.model === null && a.effort === null)).toBe(true);
  });
});

describe("parseToolModels", () => {
  it("keeps model names a command line accepts, for known AIs only", () => {
    expect(parseToolModels({ codex: [{ id: "gpt-5.5", efforts: ["high", "; rm"] }, { id: "--bad flag" }], evil: [{ id: "x" }] })).toEqual({ codex: [{ id: "gpt-5.5", efforts: ["high"] }] });
    expect(parseToolModels(null)).toEqual({});
  });
});
