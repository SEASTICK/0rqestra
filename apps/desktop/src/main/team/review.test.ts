import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { AgentLocks } from "./assignment.js";
import { answerReviewerNeed, bottlenecks } from "./review.js";
import { isVerified } from "./mission.js";
import { TEXT_ONLY_DISABLED, textOnlyFlags } from "../providers/codex.js";
// @ts-expect-error The window's code is plain JavaScript.
import { applyTeamEvent, newTeamRun, slowText } from "../../ui/live-chat.mjs";

// Reviewer optimization (Lightweight Manager, phase 7.1): several reviewers at once, reviews given to the first free
// qualified reviewer in the team's order, queued when all are busy; compact review context the reviewer can extend;
// the review queue, slow provider requests and bottlenecks measured in code. The Manager is never asked here.

let dir: string;
let ws: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-rev-")); ws = path.join(dir, "ws"); fs.mkdirSync(ws); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

type Answer = string | { fail: "provider_error"; message?: string };
const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isReview = (p: string) => p.includes("Review another agent's work");
const who = (p: string) => /^Your name in the team: (.+?)\.\r?$/m.exec(p)?.[1] ?? "?";
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "x.js";
const deliver = (p: string) => `Done.\n<orqestra-file path="${fileOf(p)}">\n// ${fileOf(p)}\nmodule.exports = {};\n</orqestra-file>`;

// Requests going on at once, per kind, across every tool.
const live = { work: 0, review: 0, maxWork: 0, maxReview: 0 };
beforeEach(() => { live.work = 0; live.review = 0; live.maxWork = 0; live.maxReview = 0; });

class Tool implements ProviderAdapter {
  calls: { prompt: string; who: string; review: boolean; task: string; at: number }[] = [];
  constructor(readonly id: ProviderId, public script: (prompt: string, n: number) => Answer = (p) => (isReview(p) ? APPROVE : deliver(p)), public delay = 30) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    const review = isReview(request.text);
    this.calls.push({ prompt: request.text, who: who(request.text), review, task: taskOf(request.text), at: Date.now() });
    if (review) { live.review += 1; live.maxReview = Math.max(live.maxReview, live.review); } else { live.work += 1; live.maxWork = Math.max(live.maxWork, live.work); }
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text, this.calls.length);
    queue.push({ type: "started", model: null });
    setTimeout(() => {
      if (review) live.review -= 1; else live.work -= 1;
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50 } as never, limits: [] });
      else queue.push({ type: "failed", reason: answer.fail, message: answer.message ?? "It failed.", text: "" });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
  reviews(name?: string) { return this.calls.filter((c) => c.review && (!name || c.who === name)); }
  work() { return this.calls.filter((c) => !c.review); }
}

const ROLES = ["Developer", "Reviewer", "Security Reviewer", "Manager"];
const agent = (id: string, role: string, priority: number, tool: ProviderId, more: Partial<TeamAgent> = {}): TeamAgent => ({ id, name: id, role, priority, tool, model: null, effort: null, ...more });
const MANAGER = agent("mgr", "Manager", 0, "claude");
const devs = (n: number) => [agent("Dev 1", "Developer", 1, "codex"), agent("Dev 2", "Developer", 1, "claude"), agent("Dev 3", "Developer", 1, "codex"), agent("Dev 4", "Developer", 1, "claude")].slice(0, n);
const reviewers = (n: number) => [agent("Rev 1", "Reviewer", 1, "claude"), agent("Rev 2", "Reviewer", 2, "codex"), agent("Rev 3", "Reviewer", 3, "claude"), agent("Rev 4", "Reviewer", 4, "codex")].slice(0, n);
const task = (id: string, file: string, more: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Deliver ${file}.`, dependsOn: [], deliverables: [file], ...more });
const planOf = (tasks: Record<string, unknown>[]) => parsePlan({ goal: "G", tasks }, ROLES);
const four = () => planOf([task("a", "a.js"), task("b", "b.js"), task("c", "c.js"), task("d", "d.js")]);

function harness(plan: ReturnType<typeof planOf>, agents: TeamAgent[], tools: { claude: Tool; codex: Tool }, more: Record<string, unknown> = {}) {
  const events: TeamEvent[] = [];
  const run = new TeamRun({ plan, agents, adapters: tools, workspace: ws, cwd: dir, emit: (e) => void events.push(e), ...more });
  const finished = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  const results = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result" && e.result.taskId === id).map((e) => e.result);
  return { run, events, finished, results };
}
const allReviews = (t: { claude: Tool; codex: Tool }) => [...t.claude.reviews(), ...t.codex.reviews()];

describe("phase 7.1: any of several agents (AgentLocks.acquireAny)", () => {
  it("takes the first free agent in the order given, else waits for whichever is given back first", async () => {
    const locks = new AgentLocks();
    expect(locks.acquireAny(["r1", "r2"], "a")).toEqual({ now: "r1" });
    expect(locks.acquireAny(["r1", "r2"], "b")).toEqual({ now: "r2" });
    const c = locks.acquireAny(["r1", "r2"], "c");
    expect("wait" in c).toBe(true);
    locks.release("r2", "b");
    expect(await (c as { wait: Promise<string> }).wait).toBe("r2");
    expect(locks.owner("r2")).toBe("c");
    const d = locks.acquireAny(["r1"], "d") as { wait: Promise<string> };
    locks.abort();
    expect(await d.wait).toBe("");
  });
});

describe("phase 7.1: parallel reviewers (TeamRun)", () => {
  it("four Developers and two Reviewers: reviews run side by side, one review per task, each on its reviewer's own provider", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex") };
    const h = harness(four(), [MANAGER, ...devs(4), ...reviewers(2)], tools);
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(live.maxReview).toBe(2);
    // Exactly one review per task (no duplicated review), spread over both reviewers.
    expect(allReviews(tools).map((c) => c.task).sort()).toEqual(["a", "b", "c", "d"]);
    expect(new Set(allReviews(tools).map((c) => c.who))).toEqual(new Set(["Rev 1", "Rev 2"]));
    // Each reviewer ran on its own configured tool.
    expect(tools.claude.reviews().every((c) => c.who === "Rev 1")).toBe(true);
    expect(tools.codex.reviews().every((c) => c.who === "Rev 2")).toBe(true);
    // Never the author's own review; the Manager was never asked.
    expect([...tools.claude.calls, ...tools.codex.calls].some((c) => c.who === "mgr")).toBe(false);
    expect(h.finished().reviews!.reviewers).toBe(2);
  });

  it("with one Reviewer the reviews queue (never two at once), the wait is measured, and the bottleneck is reported in code", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex") };
    const h = harness(four(), [...devs(4), ...reviewers(1)], tools);
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(live.maxReview).toBe(1);
    const r = h.finished().reviews!;
    expect(r.reviews).toBe(4);
    expect(r.waits).toBeGreaterThanOrEqual(2);
    expect(r.waitMs).toBeGreaterThan(0);
    expect(h.events.some((e) => e.type === "task" && /Review queued: waiting for Rev 1/.test(e.note ?? ""))).toBe(true);
    // A queued review that starts is shown as active (no queue note), with the reviewer that took it.
    for (const id of ["a", "b", "c", "d"]) {
      const mine = h.events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === id);
      const q = mine.findIndex((e) => /Review queued/.test(e.note ?? ""));
      if (q >= 0) expect(mine.slice(q + 1).some((e) => e.status === "reviewing" && !e.note && e.agentId === "Rev 1")).toBe(true);
    }
    // The same measured numbers above the notice threshold name the bottleneck once, without an AI call.
    const b = bottlenecks({ ...r, waitMs: 40_000, waits: 4 }, { waits: 0, waitMs: 0 }, { reviewers: ["Rev 1"] });
    expect(b.map((x) => x.kind)).toEqual(["review"]);
    expect(b[0]!.message).toMatch(/Another agent with the review capability/);
    expect(b[0]!.message).toMatch(/1 code reviewer for up to/);
  });

  it("gives reviews deterministically: the first free reviewer in the team's order, preferring another tool than the author's", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex") };
    // One Codex author: Rev 1 (Claude) is preferred over Rev 2 (Codex) when both are free.
    const h = harness(planOf([task("a", "a.js")]), [devs(1)[0]!, ...reviewers(2)], tools);
    await h.run.start();
    expect(allReviews(tools).map((c) => c.who)).toEqual(["Rev 1"]);
  });

  it("security review only by a qualified Security Reviewer, the code review by a Reviewer, never the same review twice", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex") };
    const sec = agent("Sec", "Security Reviewer", 1, "codex");
    const h = harness(planOf([task("a", "auth.js", { review: ["review", "security-review"] }), task("b", "b.js")]), [...devs(2), ...reviewers(2), sec], tools);
    await h.run.start();
    expect(h.finished().status).toBe("done");
    const forA = allReviews(tools).filter((c) => c.task === "a");
    expect(forA.filter((c) => c.who === "Sec")).toHaveLength(1);
    expect(forA.filter((c) => c.who !== "Sec")).toHaveLength(1);
    expect(allReviews(tools).filter((c) => c.task === "b").every((c) => c.who !== "Sec")).toBe(true);
  });

  it("never lets an author review its own work: a Developer that may also review is not its own reviewer", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex") };
    const both = agent("Dev+Rev", "Developer", 1, "codex", { capabilities: ["code", "review"] });
    const h = harness(planOf([task("a", "a.js")]), [both], tools);
    await h.run.start();
    expect(h.run.statusOf("a")).toBe("unverified");
    expect(allReviews(tools)).toHaveLength(0);
    expect(isVerified(h.results("a").at(-1)!)).toBe(false);
  });

  it("does not hand a review to a backup reviewer only because the primary reviewer is busy", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex") };
    const primary = agent("Rev 1", "Reviewer", 1, "claude", { backups: ["Rev B"] });
    const backup = agent("Rev B", "Reviewer", 2, "codex");
    const h = harness(four(), [...devs(4), primary, backup], tools);
    await h.run.start();
    expect(h.finished().status).toBe("done");
    expect(allReviews(tools).every((c) => c.who === "Rev 1")).toBe(true);
  });

  it("a mandatory security review with no free qualified reviewer that answers stays blocked, never approved", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex", (p) => (isReview(p) && who(p) === "Sec" ? { fail: "provider_error", message: "crashed" } : isReview(p) ? APPROVE : deliver(p))) };
    const h = harness(planOf([task("a", "auth.js", { review: ["review", "security-review"] })]), [devs(2)[1]!, ...reviewers(1), agent("Sec", "Security Reviewer", 1, "codex")], tools);
    await h.run.start();
    expect(h.run.statusOf("a")).toBe("unverified");
    expect(h.results("a").at(-1)!.verification.some((v) => v.state === "blocked")).toBe(true);
  });
});

describe("phase 7.1: a reviewer asking for more", () => {
  it("a reviewer that asks for a file of the task gets it in code, then reviews; never a file outside the task", async () => {
    const claude = new Tool("claude", (p) => (p.includes("## What you asked for") ? APPROVE : `<orqestra-need>${JSON.stringify([{ kind: "file", ref: "a.js", why: "see it whole" }])}</orqestra-need>`));
    const codex = new Tool("codex");
    const h = harness(planOf([task("a", "a.js")]), [devs(1)[0]!, ...reviewers(1)], { claude, codex });
    await h.run.start();
    expect(h.run.statusOf("a")).toBe("done");
    expect(claude.reviews()).toHaveLength(2);
    expect(claude.reviews()[1]!.prompt).toContain("You asked for a.js");
    expect(h.finished().reviews!.contextRequests).toBe(1);
    expect(answerReviewerNeed("secret.env", ["x"], () => null)).toMatch(/Not given/);
    expect(answerReviewerNeed("#4", ["x"], () => null)).toMatch(/no item #4/);
    expect(answerReviewerNeed("#1", ["the detail"], () => null)).toContain("the detail");
  });

  it("keeps a reviewer's findings written as objects, so a rejection reaches the author with its reasons", async () => {
    const { parseReview } = await import("./prompts.js");
    const r = parseReview('<orqestra-review>{"approved": false, "problems": [{"criterion": "Newest first", "problem": "sorts oldest first"}]}</orqestra-review>');
    expect(r.problems).toEqual(["Newest first: sorts oldest first"]);
  });

  it("keeps the full review context (the compact context was not kept, see the phase 7.1 report)", async () => {
    const big = `${"// a large source file\n".repeat(200)}module.exports = { important: true };`;
    fs.writeFileSync(path.join(ws, "lib.js"), big);
    const codex = new Tool("codex", (p) => (p.includes("module.exports = { important: true }") ? deliver(p) : `<orqestra-need>${JSON.stringify([{ kind: "file", ref: "lib.js", why: "x" }])}</orqestra-need>`));
    const claude = new Tool("claude");
    const h = harness(planOf([task("a", "a.js")]), [devs(1)[0]!, ...reviewers(1)], { claude, codex });
    await h.run.start();
    expect(claude.reviews()[0]!.prompt).toContain("module.exports = { important: true }");
  });
});

describe("phase 7.1: efficient re-review", () => {
  const reject = (...problems: string[]) => `<orqestra-review>${JSON.stringify({ approved: false, problems })}</orqestra-review>`;

  it("a re-review gets the change since the reviewed version and the earlier findings; every required review runs again", async () => {
    let attempt = 0;
    const codex = new Tool("codex", (p) => {
      if (isReview(p)) return who(p) === "Sec" ? APPROVE : (p.includes("Earlier review findings") ? APPROVE : reject("Empty input is not handled"));
      attempt += 1;
      return `Done.
<orqestra-file path="auth.js">
function check(x) {
${attempt > 1 ? "  if (!x) return false;\n" : ""}  return x.ok;
}
module.exports = { check };
</orqestra-file>`;
    });
    const claude = new Tool("claude", (p) => (isReview(p) ? (p.includes("Earlier review findings") ? APPROVE : reject("Empty input is not handled")) : deliver(p)));
    const h = harness(planOf([task("a", "auth.js", { review: ["review", "security-review"] })]), [devs(1)[0]!, ...reviewers(1), agent("Sec", "Security Reviewer", 1, "codex")], { claude, codex });
    await h.run.start();
    expect(h.run.statusOf("a")).toBe("done");
    const second = claude.reviews().at(-1)!.prompt;
    expect(second).toContain("Earlier review findings on this task");
    expect(second).toContain("Empty input is not handled");
    // The diff is against the version the first review saw (written before it), not against nothing.
    expect(second).toMatch(/\+\s*if \(!x\) return false;/);
    expect(second).toContain("This is attempt 2");
    // The security review ran on both versions (never skipped because it approved the first).
    expect(codex.reviews("Sec")).toHaveLength(2);
  });

  it("an earlier approval never approves new code: a redone task that the new review rejects is not done and shows no approval", async () => {
    let reviews = 0;
    const claude = new Tool("claude", (p) => {
      if (!isReview(p)) return deliver(p);
      reviews += 1;
      return taskOf(p) === "b" && reviews > 2 ? reject("The new version breaks the contract") : APPROVE;
    });
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : fileOf(p) === "api.js" ? `Done.
<orqestra-file path="api.js">
export function login() {}
</orqestra-file>` : `Done.
<orqestra-file path="client.js">
import { signIn } from "./api.js";
</orqestra-file>`));
    const h = harness(planOf([task("a", "api.js"), task("b", "client.js")]), [devs(1)[0]!, devs(3)[2]!, ...reviewers(1)], { claude, codex });
    await h.run.start();
    expect(h.run.statusOf("b")).toBe("failed");
    const last = h.results("b").at(-1)!;
    expect(last.verification.some((v) => v.state === "passed" && v.by === "reviewer")).toBe(false);
    expect(isVerified(last)).toBe(false);
  });

  it("a rejection without listed findings still tells the author why, in the reviewer's own words", async () => {
    const { parseReview } = await import("./prompts.js");
    expect(parseReview('The sort runs oldest first, against the spec.\n<orqestra-review>{"approved": false, "problems": []}</orqestra-review>').problems).toEqual(["Not approved: The sort runs oldest first, against the spec."]);
    expect(parseReview("I could not decide; the contract is missing.").problems[0]).toMatch(/could not be read; the reviewer wrote: I could not decide/);
    expect(parseReview('<orqestra-review>{"approved": false}</orqestra-review>').problems[0]).toMatch(/gave no reason/);
  });
});

describe("phase 7.1: provider performance", () => {
  it("reports a request with no output for a while as slow once, keeps waiting, and records its timing", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex", undefined, 120) };
    const h = harness(planOf([task("a", "a.js")]), [devs(1)[0]!, ...reviewers(1)], tools, { slowMs: 30 });
    await h.run.start();
    expect(h.run.statusOf("a")).toBe("done");
    const slow = h.events.filter((e): e is Extract<TeamEvent, { type: "slow" }> => e.type === "slow");
    expect(slow.filter((s) => s.tool === "codex")).toHaveLength(1);
    expect(slow[0]!.started).toBe(true);
    // Not retried while the provider still worked.
    expect(tools.codex.work()).toHaveLength(1);
    const usage = h.events.filter((e): e is Extract<TeamEvent, { type: "usage" }> => e.type === "usage").map((e) => e.entry);
    expect(usage.every((u) => u.timing && u.timing.durationMs >= 0)).toBe(true);
    expect(h.finished().slowCalls).toBe(slow.length);
  });

  it("the window shows the slow request on its task and the measured bottlenecks after the run", async () => {
    const tools = { claude: new Tool("claude"), codex: new Tool("codex", undefined, 120) };
    const plan = planOf([task("a", "a.js")]);
    const h = harness(plan, [devs(1)[0]!, ...reviewers(1)], tools, { slowMs: 30 });
    await h.run.start();
    let win = newTeamRun("r1", plan) as Record<string, unknown>;
    for (const e of h.events) win = applyTeamEvent(win, e);
    const slow = (win.slow as { taskId: string; tool: string; started: boolean }[]);
    expect(slow[0]).toMatchObject({ taskId: "a", tool: "codex", started: true });
    expect(slowText(slow[0])).toMatch(/Dev 1 \(Codex\) has not answered for .*still working/);
    expect(win.slowCalls).toBe(1);
    expect(Array.isArray(win.capacity)).toBe(true);
  });

  it("turns off only Codex features the installed Codex lists, for team agents", () => {
    const flags = textOnlyFlags("plugins   stable  true\nshell_tool  stable true\nsomething_else stable false\n");
    expect(flags).toEqual(["--disable", "plugins", "--disable", "shell_tool"]);
    expect(textOnlyFlags("")).toEqual([]);
    expect(TEXT_ONLY_DISABLED).toContain("computer_use");
  });
});
