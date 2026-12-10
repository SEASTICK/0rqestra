import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import type { RunState } from "./checkpoint.js";
import { blockerDisposition, blockerKey, DecisionLog, failureAction, mayAttempt, teamSignature } from "./orchestration.js";
import type { TaskReason } from "./recovery.js";
import { ProjectDecisions } from "./communication.js";
// @ts-expect-error The window's code is plain JavaScript.
import { applyTeamEvent, autoDecisionAllowed, decisionMessage, DECISION_PREFIX, markDecisionsAsked, newTeamRun, pendingDecisions } from "../../ui/live-chat.mjs";

// Deterministic Orchestration (Lightweight Manager, phase 5). Routine transitions are code: the queue and agent
// availability, dependencies, file reservations, retries and budgets, backups after a usage limit. The Manager is
// asked only at a decision point, once per unresolved blocker, and a task without a qualified agent blocks only itself
// and the tasks that wait for it. These tests count every request: specialist requests per tool, and the Manager
// requests the window would make (pendingDecisions after each run's end, as App.jsx does).

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-orch-")); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

type Answer = string | { limit: true } | { fail: "provider_error" | "not_signed_in" };
const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (...problems: string[]) => `<orqestra-review>${JSON.stringify({ approved: false, problems })}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
const who = (p: string) => /^Your name in the team: (.+?)\.\r?$/m.exec(p)?.[1] ?? "?";
const fileOf = (p: string) => /Deliver exactly these files: ([^\s,]+)/.exec(p)?.[1] ?? "notes/x.md";
const deliver = (p: string) => `Done.\n<orqestra-file path="${fileOf(p)}">\n${/\.js$/.test(fileOf(p)) ? `// ${fileOf(p)}` : `content of ${fileOf(p)}`}\n</orqestra-file>`;

// A tool whose answer is scripted per request; it records who was asked for what, and when.
class Tool implements ProviderAdapter {
  calls: { prompt: string; who: string; review: boolean; at: number }[] = [];
  // What Orqestra AI would charge per request (micro-dollars); 0: a subscription, which reports no cost.
  charge = 0;
  constructor(readonly id: ProviderId, public script: (prompt: string, n: number) => Answer = (p) => (isReview(p) ? APPROVE : deliver(p)), public delay = 5) {}
  async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
  chat(request: ChatRequest) {
    this.calls.push({ prompt: request.text, who: who(request.text), review: isReview(request.text), at: Date.now() });
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text, this.calls.length);
    setTimeout(() => {
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: { inputTokens: 100, outputTokens: 20, ...(this.charge ? { chargedMicros: this.charge } : {}) } as never, limits: [] });
      else if ("limit" in answer) queue.push({ type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: "" });
      else queue.push({ type: "failed", reason: answer.fail, message: "It failed.", text: "" });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
  work(name?: string) { return this.calls.filter((c) => !c.review && (!name || c.who === name)); }
  reviews() { return this.calls.filter((c) => c.review); }
}

const ROLES = ["Developer", "Reviewer", "Database", "Manager"];
const agent = (id: string, role: string, priority: number, tool: ProviderId, more: Partial<TeamAgent> = {}): TeamAgent => ({ id, name: id, role, priority, tool, model: null, effort: null, ...more });
const MANAGER = agent("mgr", "Manager", 0, "claude");
const dev = agent("dev", "Developer", 1, "codex");
const rev = agent("rev", "Reviewer", 1, "claude");
const db = agent("db", "Database", 1, "codex");
const task = (id: string, role: string, file: string, dependsOn: string[] = []) => ({ id, title: `Task ${id}`, role, goal: `Deliver ${file}.`, dependsOn, deliverables: [file] });
const planOf = (tasks: ReturnType<typeof task>[]) => parsePlan({ goal: "G", tasks }, ROLES);

function harness(plan: ReturnType<typeof planOf>, agents: TeamAgent[], tools: { claude: Tool; codex: Tool }, more: Record<string, unknown> = {}) {
  const events: TeamEvent[] = [];
  fs.mkdirSync(path.join(dir, "ws"), { recursive: true });
  const run = new TeamRun({ plan, agents, adapters: tools, workspace: path.join(dir, "ws"), cwd: dir, emit: (e) => void events.push(e), ...more });
  // The window's side: the run card, and the Manager requests it would make at each run's end (App.jsx).
  const win = { run: newTeamRun("r1", plan) as Record<string, unknown>, managerCalls: 0, sent: [] as string[] };
  const seen = { n: 0 };
  const sync = () => {
    for (; seen.n < events.length; seen.n += 1) {
      const e = events[seen.n]!;
      win.run = applyTeamEvent(win.run, e);
      if (e.type === "run-finished") {
        const pending = pendingDecisions(win.run);
        if (pending.length) { win.managerCalls += 1; win.sent.push(decisionMessage(win.run, pending)); win.run = markDecisionsAsked(win.run, pending.map((d: { key: string }) => d.key)); }
      }
    }
    return win;
  };
  const tasks = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === id);
  const finishedAll = () => events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished");
  return { run, events, sync, tasks, last: (id: string) => tasks(id).at(-1)!, finished: () => finishedAll().at(-1)!, decisions: () => events.filter((e) => e.type === "decision") };
}

describe("routine transitions are code: zero Manager requests after planning", () => {
  it("runs a specialist flow with a queue, dependencies, statuses and reservations without the Manager", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", undefined, 20);
    const authorized: { paths: string[]; taskId?: string }[] = [];
    const plan = planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js"), task("t3", "Developer", "c.js", ["t1", "t2"])]);
    const h = harness(plan, [MANAGER, dev, rev], { claude, codex }, { writeGuard: { authorize: async (paths: string[], taskId?: string) => void authorized.push({ paths, ...(taskId ? { taskId } : {}) }) } });
    await h.run.start();
    const w = h.sync();
    // One Developer: the second task waited in the queue, the third for its dependencies.
    expect(h.tasks("t2").map((s) => s.status)).toContain("queued");
    expect(h.tasks("t3")[0]!.status).toBe("waiting");
    for (const id of ["t1", "t2", "t3"]) expect(h.last(id).status).toBe("done");
    // Each task's files were confirmed before its agent was asked, and again before writing.
    for (const id of ["t1", "t2", "t3"]) expect(authorized.filter((a) => a.taskId === id)).toHaveLength(2);
    // Exactly one worker and one review request per task; one start per task; no duplicate.
    expect(codex.work()).toHaveLength(3);
    expect(claude.reviews()).toHaveLength(3);
    expect(h.finished().starts).toEqual({ tasks: 3, attempts: 3, duplicates: 0, repeatedDecisions: 0 });
    // Nothing reached the Manager, and the Manager was never asked to work.
    expect(h.decisions()).toHaveLength(0);
    expect(w.managerCalls).toBe(0);
    expect([...claude.calls, ...codex.calls].some((c) => c.who === "mgr")).toBe(false);
  });
});

describe("concurrent events, double starts and reconnects", () => {
  it("starts each task once per attempt under repeated team events and a repeated start", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", undefined, 25);
    const team = [dev, agent("dev2", "Developer", 2, "codex"), rev];
    const plan = planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js"), task("t3", "Developer", "c.js")]);
    const h = harness(plan, team, { claude, codex }, { agentsNow: () => team.map((a) => ({ ...a })) });
    const started = h.run.start();
    // A repeated start (a reconnect replaying the request) never runs anything twice.
    await expect(h.run.start()).rejects.toThrow(/already started/);
    // A burst of identical team updates while tasks queue and run: nothing changes, nothing extra starts.
    for (let i = 0; i < 20; i += 1) expect(h.run.agentsChanged()).toBe(false);
    await started;
    for (const id of ["t1", "t2", "t3"]) {
      expect(h.last(id).status).toBe("done");
      expect(h.tasks(id).filter((s) => s.status === "working")).toHaveLength(1);
    }
    expect(codex.work()).toHaveLength(3);
    expect(h.finished().starts?.duplicates).toBe(0);
  });

  it("after a restart, never starts a task whose last state is unknown, and retries it once", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const plan = planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js", ["t1"]), task("t3", "Developer", "c.js", ["t2"])]);
    fs.mkdirSync(path.join(dir, "ws"), { recursive: true });
    fs.writeFileSync(path.join(dir, "ws", "a.js"), "// a.js");
    // Saved while t2 was working (the app closed): its outcome is unknown. t3 was blocked waiting for it.
    const restore: RunState = {
      status: { t1: "done", t2: "working", t3: "blocked" },
      outputs: { t1: { title: "Task t1", role: "Developer", summary: "a", files: ["a.js"] } },
      tasks: {}, written: [{ path: "a.js", bytes: 7 }], causes: { t1: "own", t2: "own", t3: "dependency" }, reasons: { t3: "dependency" }, decisions: ["k-old"],
    };
    const h = harness(plan, [dev, rev], { claude, codex }, { restore });
    // Nothing runs by itself: the unknown task is stopped and waits for the person.
    await new Promise((r) => setTimeout(r, 30));
    expect(codex.calls.length + claude.calls.length).toBe(0);
    expect(h.run.statusOf("t2")).toBe("stopped");
    expect(h.run.statusOf("t1")).toBe("done");
    // The decision points asked before the restart stay asked.
    expect(h.run.decisionLog.has("k-old")).toBe(true);
    // Two retries at once (a double click, a reconnect): one runs, the other is refused.
    const first = h.run.retry("t2", [dev, rev]);
    await expect(h.run.retry("t2", [dev, rev])).rejects.toThrow(/still working/);
    await first;
    // The finished task never ran again; the dependent that waited for t2 continued with it.
    expect(codex.work().map((c) => fileOf(c.prompt))).toEqual(["b.js", "c.js"]);
    expect(h.last("t3").status).toBe("done");
  });
});

describe("blocked dependencies and isolated blockers", () => {
  it("blocks only the task without a qualified agent and the tasks that wait for it; independent work continues", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const plan = planOf([task("t1", "Database", "schema.sql"), task("t2", "Developer", "api.js", ["t1"]), task("t3", "Developer", "page.js")]);
    const h = harness(plan, [MANAGER, dev, rev], { claude, codex });
    await h.run.start();
    expect(h.last("t3").status).toBe("done");
    expect(h.last("t1")).toMatchObject({ status: "blocked", reason: { kind: "agent_missing", detail: expect.stringContaining("database") } });
    expect(h.last("t2")).toMatchObject({ status: "blocked", reason: { kind: "dependency", after: ["t1"] } });
    expect(codex.work().map((c) => fileOf(c.prompt))).toEqual(["page.js"]);
    // One decision point, with what waits for it; the Manager is asked once, with the task, blocker and decision.
    expect(h.decisions()).toHaveLength(1);
    const w = h.sync();
    expect(w.managerCalls).toBe(1);
    expect(w.sent[0]).toMatch(/Task t1 “Task t1” \(Database\): No agent in the team may do this task/);
    expect(w.sent[0]).toContain("Waiting for it: “Task t2”");
    expect(w.sent[0]).toMatch(/Decision needed: Re-plan this task for an agent the team has, or ask/);
    expect(w.sent[0]).toMatch(/Keep the existing plan/);
    // The Manager never became the worker.
    expect([...claude.calls, ...codex.calls].some((c) => c.who === "mgr")).toBe(false);
    // Retrying with the same team is refused (nothing runs); with a Database agent the task and its dependent run.
    await expect(h.run.retry("t1", [MANAGER, dev, rev])).rejects.toThrow(/database/);
    await h.run.retry("t1", [MANAGER, dev, rev, db]);
    expect(h.last("t1").status).toBe("done");
    expect(h.last("t2").status).toBe("done");
    expect(h.sync().managerCalls).toBe(1);
  });

  it("a team change during the run re-opens the blocked task and its dependents, without the Manager", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex", undefined, 40);
    let now: TeamAgent[] = [dev, rev];
    const plan = planOf([task("t1", "Database", "schema.sql"), task("t2", "Developer", "api.js", ["t1"]), task("t3", "Developer", "page.js")]);
    const h = harness(plan, now, { claude, codex }, { agentsNow: () => now });
    const done = h.run.start();
    await new Promise((r) => setTimeout(r, 15));
    expect(h.run.statusOf("t1")).toBe("blocked");
    now = [dev, rev, db];
    expect(h.run.agentsChanged()).toBe(true);
    // The same update again does nothing.
    expect(h.run.agentsChanged()).toBe(false);
    await done;
    for (const id of ["t1", "t2", "t3"]) expect(h.last(id).status).toBe("done");
    expect(h.finished().status).toBe("done");
    // The decision point raised at the start was settled by the change: the Manager is not asked.
    expect(h.sync().managerCalls).toBe(0);
    expect(h.finished().starts?.duplicates).toBe(0);
  });

  it("a reservation is confirmed before the agent is asked; a blocked task goes on once the reservation is free", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    let held = true;
    const refused = Object.assign(new Error("Not written: Ola is working on “Login”, which reserves b.js."), { conflicts: [{ name: "Ola", task: "Login", branch: "main", overlaps: [{ yours: "b.js", theirs: "b.js" }] }] });
    const guard = { authorize: async (paths: string[]) => { if (held && paths.includes("b.js")) throw refused; } };
    const plan = planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")]);
    const h = harness(plan, [dev, rev], { claude, codex }, { writeGuard: guard });
    await h.run.start();
    expect(h.last("t2")).toMatchObject({ status: "blocked", reason: { kind: "reservation", conflicts: [{ name: "Ola" }] } });
    // No request was spent on work that could not be written.
    expect(codex.work().map((c) => fileOf(c.prompt))).toEqual(["a.js"]);
    // Another team's reservation is a coordination decision: one Manager request.
    expect(h.sync().managerCalls).toBe(1);
    held = false;
    await h.run.retry("t2", [dev, rev], guard);
    expect(h.last("t2").status).toBe("done");
    expect(h.sync().managerCalls).toBe(1);
  });
});

describe("retries, budgets and permissions, decided in code", () => {
  it("retries after a rejected review within the attempts", async () => {
    const claude = new Tool("claude", (p, n) => (isReview(p) ? (n === 1 ? reject("Add a heading") : APPROVE) : deliver(p)));
    const codex = new Tool("codex");
    const h = harness(planOf([task("t1", "Developer", "a.js")]), [dev, rev], { claude, codex });
    await h.run.start();
    expect(h.last("t1")).toMatchObject({ status: "done", attempt: 2 });
    expect(codex.work()).toHaveLength(2);
    expect(codex.work()[1]!.prompt).toContain("Add a heading");
    expect(h.sync().managerCalls).toBe(0);
  });

  it("stops at the run's budget with a clear blocker, and never spends more requests than the budget", async () => {
    const claude = new Tool("claude", (p) => (isReview(p) ? reject("Still wrong") : deliver(p)));
    const codex = new Tool("codex");
    const h = harness(planOf([task("t1", "Developer", "a.js")]), [dev, rev], { claude, codex }, { limits: { maxCalls: 3, maxAttempts: 5 } });
    await h.run.start();
    expect(h.last("t1")).toMatchObject({ status: "failed", reason: { kind: "limit", title: expect.stringMatching(/limit of agent requests/) } });
    expect(claude.calls.length + codex.calls.length).toBe(3);
    // The budget is the person's decision (Retry gives a fresh one), not the Manager's.
    expect(h.decisions()).toHaveLength(0);
    expect(h.sync().managerCalls).toBe(0);
  });

  it("counts the requests an earlier run of the same chain used: a re-plan never gets a fresh budget", async () => {
    const claude = new Tool("claude", (p) => (isReview(p) ? reject("Still wrong") : deliver(p)));
    const codex = new Tool("codex");
    const h = harness(planOf([task("t1", "Developer", "a.js")]), [dev, rev], { claude, codex }, { limits: { maxCalls: 5, maxAttempts: 5 }, spentCalls: 3 });
    await h.run.start();
    expect(h.last("t1")).toMatchObject({ status: "failed", reason: { kind: "limit" } });
    expect(claude.calls.length + codex.calls.length).toBe(2);
  });

  it("pauses parallel tasks: running requests finish, no new request starts until Resume", async () => {
    const claude = new Tool("claude");
    const codex = new Tool("codex", undefined, 30);
    const h = harness(planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")]), [dev, agent("dev2", "Developer", 2, "codex"), rev], { claude, codex });
    const done = h.run.start();
    await new Promise((r) => setTimeout(r, 5));
    expect(codex.calls.length).toBe(2);
    expect(h.run.pause()).toBe(true);
    await new Promise((r) => setTimeout(r, 80));
    // Both work requests finished while paused; their reviews wait.
    expect(claude.calls.length).toBe(0);
    expect(h.events.filter((e) => e.type === "paused")).toEqual([{ type: "paused", paused: true }]);
    expect(h.run.resume()).toBe(true);
    await done;
    expect(h.last("t1")).toMatchObject({ status: "done" });
    expect(h.last("t2")).toMatchObject({ status: "done" });
  });

  it("stops a paused run: the waiting tasks end without another request", async () => {
    const claude = new Tool("claude");
    const codex = new Tool("codex", undefined, 20);
    const h = harness(planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")]), [dev, agent("dev2", "Developer", 2, "codex"), rev], { claude, codex });
    const done = h.run.start();
    await new Promise((r) => setTimeout(r, 5));
    h.run.pause();
    await new Promise((r) => setTimeout(r, 50));
    h.run.stop();
    await done;
    expect(claude.calls.length).toBe(0);
    expect(h.events.at(-1)).toMatchObject({ type: "run-finished", status: "stopped" });
  });

  it("checks the agent's permission before every new attempt: a revoked agent never starts it again", async () => {
    let now: TeamAgent[] = [dev, rev];
    const claude = new Tool("claude", (p) => {
      if (!isReview(p)) return deliver(p);
      now = [agent("dev", "Developer", 1, "codex", { permissions: ["read", "report"] }), rev];
      return reject("Add a heading");
    });
    const codex = new Tool("codex");
    const h = harness(planOf([task("t1", "Developer", "a.js")]), now, { claude, codex }, { agentsNow: () => now });
    await h.run.start();
    expect(h.last("t1")).toMatchObject({ status: "blocked", reason: { kind: "agent_missing", detail: expect.stringContaining("may not change project files") } });
    expect(codex.work()).toHaveLength(1);
  });

  it("does not retry the same signed-out tool; a provider error is retried", async () => {
    const codex = new Tool("codex", (p, n) => (n === 1 ? { fail: "provider_error" } : deliver(p)));
    const h = harness(planOf([task("t1", "Developer", "a.js")]), [dev, rev], { claude: new Tool("claude"), codex });
    await h.run.start();
    expect(h.last("t1").status).toBe("done");
    expect(codex.work()).toHaveLength(2);
    const out = new Tool("codex", () => ({ fail: "not_signed_in" }));
    const h2 = harness(planOf([task("t1", "Developer", "a.js")]), [dev, rev], { claude: new Tool("claude"), codex: out });
    await h2.run.start();
    expect(h2.last("t1")).toMatchObject({ status: "failed", reason: { kind: "signed_out" } });
    expect(out.calls).toHaveLength(1);
  });
});

describe("backup agents: only at a usage limit, only approved and qualified", () => {
  it("skips a backup without the permission and uses the approved one that qualifies", async () => {
    const noWrite = agent("nowrite", "Developer", 2, "claude", { permissions: ["read", "report"] });
    const good = agent("good", "Developer", 3, "claude");
    const primary = agent("dev", "Developer", 1, "codex", { backups: ["nowrite", "good"], backupMode: "auto" });
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : { limit: true }));
    const claude = new Tool("claude");
    const h = harness(planOf([task("t1", "Developer", "a.js")]), [primary, noWrite, good, rev], { claude, codex });
    await h.run.start();
    expect(h.last("t1").status).toBe("done");
    expect(claude.work("nowrite")).toHaveLength(0);
    expect(claude.work("good")).toHaveLength(1);
    expect(h.sync().managerCalls).toBe(0);
  });

  it("a busy primary queues the task: a free backup with the same role is not used until a usage limit", async () => {
    const good = agent("good", "Developer", 9, "claude");
    const primary = agent("dev", "Developer", 1, "codex", { backups: ["good"], backupMode: "auto" });
    const codex = new Tool("codex", undefined, 20), claude = new Tool("claude");
    const h = harness(planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")]), [primary, good, rev], { claude, codex });
    await h.run.start();
    expect(h.tasks("t2").map((s) => s.status)).toContain("queued");
    for (const id of ["t1", "t2"]) expect(h.tasks(id).filter((s) => s.status === "working").every((s) => s.agentId === "dev")).toBe(true);
    expect(claude.work("good")).toHaveLength(0);
    // At a usage limit the same backup continues (from the checkpoint), and takes the next task too.
    const limited = new Tool("codex", (p) => (isReview(p) ? APPROVE : { limit: true }), 20), claude2 = new Tool("claude");
    const h2 = harness(planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")]), [primary, good, rev], { claude: claude2, codex: limited });
    await h2.run.start();
    expect(h2.last("t1").status).toBe("done");
    expect(h2.last("t2").status).toBe("done");
    expect(claude2.work("good").map((c) => fileOf(c.prompt)).sort()).toEqual(["a.js", "b.js"]);
  });

  it("the Manager is never the backup: with neither the agent nor a backup available, the task waits", async () => {
    const primary = agent("dev", "Developer", 1, "codex", { backups: ["mgr"], backupMode: "auto" });
    const codex = new Tool("codex", () => ({ limit: true })), claude = new Tool("claude");
    const h = harness(planOf([task("t1", "Developer", "a.js")]), [MANAGER, primary, rev], { claude, codex });
    await h.run.start();
    expect(h.last("t1")).toMatchObject({ status: "failed", reason: { kind: "usage_limit" } });
    expect(claude.calls.some((c) => c.who === "mgr")).toBe(false);
    // A usage limit is the person's to settle (wait for the reset, or add a backup): no Manager request.
    expect(h.sync().managerCalls).toBe(0);
  });
});

describe("decision points: enough context, asked once per unresolved blocker", () => {
  it("does not ask the Manager again for the same blocker after a retry; new information asks again", async () => {
    let findings = ["Add a heading"];
    const claude = new Tool("claude", (p) => (isReview(p) ? reject(...findings) : deliver(p)));
    const codex = new Tool("codex");
    const h = harness(planOf([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js", ["t1"])]), [dev, rev], { claude, codex }, { limits: { maxAttempts: 2 } });
    await h.run.start();
    expect(h.last("t1")).toMatchObject({ status: "failed", reason: { kind: "review_rejected" } });
    let w = h.sync();
    expect(w.managerCalls).toBe(1);
    expect(w.sent[0]).toContain("Add a heading");
    expect(w.sent[0]).toMatch(/Decision needed: Decide how to continue/);
    expect(w.sent[0]).toContain("Waiting for it: “Task t2”");
    // The person retries; the same findings come back: the same blocker, no new Manager request.
    await h.run.retry("t1", [dev, rev]);
    w = h.sync();
    expect(w.managerCalls).toBe(1);
    expect(h.finished().decisions?.[0]).toMatchObject({ fresh: false });
    expect(h.run.decisionLog.repeats).toBeGreaterThan(0);
    // New information (other findings): a new decision point, one more request.
    findings = ["The form posts to the wrong address"];
    await h.run.retry("t1", [dev, rev]);
    expect(h.sync().managerCalls).toBe(2);
  });

  it("repeated status updates for the same blocker give one key; the person's own request asks again", () => {
    const reason = (title: string, findings: string[]): TaskReason => ({ kind: "review_rejected", title, detail: findings.join(" "), findings });
    const a = blockerKey("t1", reason("Vera did not approve the work after 2 attempts.", ["Add a heading"]));
    const b = blockerKey("t1", reason("Vera did not approve the work after 3 attempts.", ["Add a heading"]));
    expect(a).toBe(b);
    expect(blockerKey("t1", reason("x", ["Fix the title"]))).not.toBe(a);
    // For a missing agent the team is part of the information: a changed team is new information.
    const missing: TaskReason = { kind: "agent_missing", title: "No agent", detail: "No agent can do database work." };
    expect(blockerKey("t1", missing, teamSignature([dev]))).not.toBe(blockerKey("t1", missing, teamSignature([dev, db])));
    expect(teamSignature([dev, rev])).toBe(teamSignature([rev, dev, MANAGER]));
    const log = new DecisionLog();
    const d = { key: a, taskId: "t1", title: "T", role: "Developer", kind: "review_rejected" as const, blocker: "b", detail: "d", decision: "x", waiting: [] };
    expect(log.raise(d)).toBe(true);
    expect(log.raise(d)).toBe(false);
    expect(log.raise(d)).toBe(false);
    expect(log.repeats).toBe(2);
    expect(log.report()).toEqual([{ ...d, fresh: true }]);
    expect(log.report()).toEqual([{ ...d, fresh: false }]);
    log.ask(a);
    expect(log.raise(d)).toBe(true);
  });

  it("classifies blockers and failures in code", () => {
    expect(blockerDisposition({ kind: "dependency" })).toBe("routine");
    expect(blockerDisposition({ kind: "stale_version" })).toBe("routine");
    for (const k of ["signed_out", "usage_limit", "limit", "model_unavailable"] as const) expect(blockerDisposition({ kind: k })).toBe("user");
    for (const k of ["agent_missing", "needs_context", "review_rejected"] as const) expect(blockerDisposition({ kind: k })).toBe("manager");
    expect(blockerDisposition({ kind: "reservation" })).toBe("user");
    expect(blockerDisposition({ kind: "reservation", conflicts: [{ name: "Ola", task: "x", branch: null, overlaps: [] }] })).toBe("manager");
    expect(failureAction({ reason: "usage_limit" }, false)).toBe("switch");
    expect(failureAction({ reason: "not_signed_in" }, false)).toBe("next-agent");
    expect(failureAction({ message: "The limit of 25 agent requests for this run is reached." }, false)).toBe("stop");
    expect(failureAction({ reason: "provider_error" }, true)).toBe("stop");
    expect(failureAction({ reason: "provider_error" }, false)).toBe("retry");
    expect(mayAttempt({ attempt: 2, maxAttempts: 3, callsLeft: 1, stopped: false, qualified: true })).toEqual({ ok: true });
    expect(mayAttempt({ attempt: 2, maxAttempts: 3, callsLeft: 0, stopped: false, qualified: true })).toEqual({ ok: false, why: "budget" });
    expect(mayAttempt({ attempt: 2, maxAttempts: 3, callsLeft: 4, stopped: false, qualified: false })).toEqual({ ok: false, why: "permission" });
  });

  it("bounds escalations: at most one automatic decision request per message from the person", () => {
    const user = (text: string) => ({ id: text, kind: "user", text });
    expect(autoDecisionAllowed([])).toBe(true);
    expect(autoDecisionAllowed([user("Bygg en sida"), { id: "a", kind: "assistant", text: "plan" }, { id: "t", kind: "team", run: {} }])).toBe(true);
    // The last request was itself automatic (its plan ran into a new blocker): the card shows Re-plan instead.
    expect(autoDecisionAllowed([user("Bygg en sida"), user(`${DECISION_PREFIX} “G”. …`), { id: "a", kind: "assistant", text: "plan" }, { id: "t", kind: "team", run: {} }])).toBe(false);
    // The person writes again: the next decision point may ask.
    expect(autoDecisionAllowed([user(`${DECISION_PREFIX} “G”. …`), { id: "a", kind: "assistant", text: "?" }, user("Lägg till en databasagent")])).toBe(true);
  });

  it("the window never asks while the run works, nor about decisions the runner reported as known", () => {
    const plan = planOf([task("t1", "Database", "s.sql")]);
    let run = newTeamRun("r", plan);
    const decision = { key: "k1", taskId: "t1", title: "Task t1", role: "Database", kind: "agent_missing", blocker: "No agent", detail: "No agent", decision: "Re-plan", waiting: [] };
    run = applyTeamEvent(run, { type: "decision", decision });
    run = applyTeamEvent(run, { type: "decision", decision });
    expect(run.decisions).toHaveLength(1);
    expect(pendingDecisions(run)).toHaveLength(0);
    const finished = (fresh: boolean) => applyTeamEvent(run, { type: "run-finished", status: "failed", summary: "", files: [], calls: 0, usage: null, decisions: [{ ...decision, fresh }] });
    expect(pendingDecisions(finished(true))).toHaveLength(1);
    expect(pendingDecisions(finished(false))).toHaveLength(0);
    expect(pendingDecisions(markDecisionsAsked(finished(true), ["k1"]))).toHaveLength(0);
    // The same blocker in a later run of the project (a new plan that ran into it) does not ask again.
    expect(pendingDecisions(finished(true), ["k1"])).toHaveLength(0);
    // A stopped run asks nothing.
    expect(pendingDecisions(applyTeamEvent(run, { type: "run-finished", status: "stopped", summary: "", files: [], calls: 0, usage: null }))).toHaveLength(0);
  });
});

describe("an answer cut off before its last file", () => {
  it("keeps the files that arrived whole and asks only for the missing one", async () => {
    // Seen in the Commercial padel test: three web files in one answer hit the model's output limit, so style.css never
    // arrived; every retry wrote all three again and was cut off at the same place.
    const plan = parsePlan({ goal: "G", tasks: [{ id: "t1", title: "Web page", role: "Developer", goal: "Build the page.", dependsOn: [], deliverables: ["web/index.html", "web/app.js", "web/style.css"] }] }, ROLES);
    const file = (p: string, c: string) => `<orqestra-file path="${p}">\n${c}\n</orqestra-file>`;
    const codex = new Tool("codex", (p, n) => (n === 1
      ? `Done.\n${file("web/index.html", "<h1>Padel</h1>")}\n${file("web/app.js", "// app")}\n<orqestra-file path="web/style.css">\nbody{`
      : `Here is the stylesheet.\n${file("web/style.css", "body{}")}`));
    const claude = new Tool("claude");
    const h = harness(plan, [MANAGER, dev, rev], { claude, codex });
    await h.run.start();
    expect(h.last("t1").status).toBe("done");
    expect(codex.work()).toHaveLength(2);
    expect(codex.work()[1]!.prompt).toMatch(/Received and kept: web\/index\.html, web\/app\.js/);
    for (const [p, c] of [["web/index.html", "<h1>Padel</h1>"], ["web/app.js", "// app"], ["web/style.css", "body{}"]] as const) {
      expect(fs.readFileSync(path.join(dir, "ws", p), "utf8")).toBe(c);
    }
  });
});

// Philip, 7 December 2026: "writing pytest tests is not the same as running them". The app runs the project's tests
// in a locked container (test-check.ts) once the work passes its checks; here the container is a fake that answers
// from the files it was given.
describe("the project's tests, run by the app", () => {
  const file = (p: string, c: string) => `<orqestra-file path="${p}">\n${c}\n</orqestra-file>`;
  const plan = () => parsePlan({ goal: "G", tasks: [{ id: "t1", title: "Booking API", role: "Developer", goal: "Build the API with tests.", dependsOn: [], deliverables: ["api/main.py", "api/test_main.py", "api/requirements.txt"] }] }, ROLES);
  const all = (main: string) => `Done.\n${file("api/main.py", main)}\n${file("api/test_main.py", "def test_book(): ...")}\n${file("api/requirements.txt", "fastapi")}`;
  // A fake Docker: the install step works; the test step fails while api/main.py (mounted as /work/app/main.py) says "bug".
  const docker = () => {
    const runs: string[][] = [];
    return {
      runs,
      available: () => true,
      async run(args: string[]) {
        runs.push(args);
        if (args.includes("--network") && args[args.indexOf("--network") + 1] === "none") {
          const mount = args[args.indexOf("-v") + 1]!.split(":/work")[0]!;
          const main = fs.readFileSync(path.join(mount, "app", "main.py"), "utf8");
          return main.includes("bug") ? { code: 1, out: "FAILED test_main.py::test_book - main.py:2: AssertionError\n1 failed, 2 passed in 0.1s" } : { code: 0, out: "3 passed in 0.1s" };
        }
        return { code: 0, out: "" };
      },
    };
  };

  it("sends a failing test back to the task that wrote the file, and finishes when the tests pass", async () => {
    const codex = new Tool("codex", (p, n) => (isReview(p) ? APPROVE : n === 1 ? all("x = 'bug'") : `Fixed.\n${file("api/main.py", "x = 'ok'")}\n<orqestra-edit path="api/test_main.py">\n</orqestra-edit>\n<orqestra-edit path="api/requirements.txt">\n</orqestra-edit>`));
    const fake = docker();
    const h = harness(plan(), [MANAGER, dev, rev], { claude: new Tool("claude"), codex }, { tests: { docker: fake } });
    await h.run.start();
    expect(codex.work()).toHaveLength(2);
    expect(codex.work()[1]!.prompt).toMatch(/The project's tests fail when the app runs them/);
    expect(codex.work()[1]!.prompt).toMatch(/AssertionError/);
    expect(h.last("t1").status).toBe("done");
    expect(h.finished().status).toBe("done");
    expect(h.finished().summary).toMatch(/The project's tests pass/);
    // The test step has no network; the install step is the only one with a network.
    const test = fake.runs.find((a) => a.includes("none"))!;
    expect(test).toEqual(expect.arrayContaining(["--cap-drop", "ALL", "--user", "1000:1000"]));
    expect(fs.readFileSync(path.join(dir, "ws", "api", "main.py"), "utf8")).toBe("x = 'ok'");
    const win = h.sync();
    expect((win.run as { tests: { state: string } }).tests.state).toBe("passed");
  });

  it("never reports a run whose tests still fail as done", async () => {
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : all("x = 'bug'")));
    const h = harness(plan(), [MANAGER, dev, rev], { claude: new Tool("claude"), codex }, { tests: { docker: docker() } });
    await h.run.start();
    expect(codex.work()).toHaveLength(2);
    expect(h.last("t1").status).toBe("failed");
    expect(h.last("t1").reason?.kind).toBe("review_rejected");
    expect(h.finished().status).toBe("failed");
    expect(h.finished().summary).toMatch(/The project's tests fail/);
  });

  it("says the tests were not run when Docker is missing", async () => {
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : all("x = 'bug'")));
    const h = harness(plan(), [MANAGER, dev, rev], { claude: new Tool("claude"), codex }, { tests: { docker: null } });
    await h.run.start();
    expect(codex.work()).toHaveLength(1);
    expect(h.finished().summary).toMatch(/The project's tests were not run \(The tests were not run: they run in a locked Docker container/);
  });
});

// Seen in the Commercial padel test: the web page's agent asked the person for the API's status codes while the API,
// written by another agent in an earlier round, was in the project folder.
describe("a question that another agent's file answers", () => {
  it("first gets the project's files and reads the one that answers it, instead of asking the person", async () => {
    const plan = parsePlan({ goal: "G", tasks: [{ id: "t1", title: "Web page", role: "Developer", goal: "Build the booking page on the API.", dependsOn: [], deliverables: ["padel/static/app.js"] }] }, ROLES);
    const asked = '<orqestra-need>[{"kind": "question", "ref": "Which HTTP status does the API return for a double booking?", "why": "error handling"}]</orqestra-need>';
    const read = '<orqestra-need>[{"kind": "file", "ref": "padel/app/main.py", "why": "the API"}]</orqestra-need>';
    const codex = new Tool("codex", (p) => (isReview(p) ? APPROVE : p.includes("status_code=409") ? `Done.\n<orqestra-file path="padel/static/app.js">\n// 409 means taken\n</orqestra-file>` : p.includes("The project folder already has these files") ? read : asked));
    fs.mkdirSync(path.join(dir, "ws", "padel", "app"), { recursive: true });
    fs.writeFileSync(path.join(dir, "ws", "padel", "app", "main.py"), "raise HTTPException(status_code=409)\n");
    fs.mkdirSync(path.join(dir, "ws", "padel", ".deps", "x"), { recursive: true });
    fs.writeFileSync(path.join(dir, "ws", "padel", ".deps", "x", "y.py"), "");
    const h = harness(plan, [MANAGER, dev, rev], { claude: new Tool("claude"), codex }, { decisions: new ProjectDecisions(null), projectId: "p1" });
    await h.run.start();
    expect(h.last("t1").status).toBe("done");
    const second = codex.work()[1]!.prompt;
    expect(second).toMatch(/The project folder already has these files, made by other agents or the person: padel\/app\/main\.py\./);
    expect(second).not.toMatch(/\.deps/);
    expect(h.events.some((e) => e.type === "question")).toBe(false);
  });
});

describe("a delivery in parts", () => {
  it("continues while each answer adds whole files, beyond the attempt limit, and does not count the parts as failures", async () => {
    const files = ["padel/static/index.html", "padel/static/app.js", "padel/static/style.css", "padel/static/admin.js"];
    const plan = parsePlan({ goal: "G", tasks: [{ id: "t1", title: "Web", role: "Developer", goal: "Build it.", dependsOn: [], deliverables: files }] }, ROLES);
    const codex = new Tool("codex", (p, n) => (isReview(p) ? APPROVE : `Part ${n}.\n<orqestra-file path="${files[n - 1]}">\n// ${files[n - 1]}\n</orqestra-file>`));
    const h = harness(plan, [MANAGER, dev, rev], { claude: new Tool("claude"), codex });
    await h.run.start();
    expect(codex.work()).toHaveLength(4);
    expect(codex.work()[0]!.prompt).toMatch(/Long files: never cut a file short/);
    expect(h.last("t1").status).toBe("done");
    expect(h.last("t1").attempt).toBe(1);
  });
});

// Philip, 7 December 2026: the whole chain uses one cost budget, including re-plans and reviews.
describe("the chain's cost budget", () => {
  it("stops before a request once earlier rounds, the work and its reviews have spent the budget", async () => {
    const plan = parsePlan({ goal: "G", tasks: [
      { id: "t1", title: "API", role: "Developer", goal: "Build it.", dependsOn: [], deliverables: ["a.js"] },
      { id: "t2", title: "Page", role: "Developer", goal: "Build it.", dependsOn: ["t1"], deliverables: ["b.js"] },
    ] }, ROLES);
    const claude = new Tool("claude"), codex = new Tool("codex");
    claude.charge = 200_000; codex.charge = 200_000;
    // 0.70 spent by earlier rounds and re-plans; the work (0.20) and its review (0.20) reach the 1.00 budget.
    const h = harness(plan, [MANAGER, dev, rev], { claude, codex }, { budget: { maxMicros: 1_000_000, spentMicros: 700_000 } });
    await h.run.start();
    expect(h.last("t1").status).toBe("done");
    // t2 starts on t1's delivered files while t1 is reviewed, so both requests go out before the budget is reached;
    // nothing starts after it.
    expect(codex.work()).toHaveLength(2);
    expect(h.last("t2").status).toBe("failed");
    expect(h.last("t2").reason?.kind).toBe("limit");
    expect(h.last("t2").note).toMatch(/cost budget of \$1\.00 for this piece of work is used up \(\$1\.\d0 spent/);
    expect(h.finished().status).toBe("failed");
  });

  it("does not limit subscriptions, which report no cost", async () => {
    const plan = parsePlan({ goal: "G", tasks: [{ id: "t1", title: "API", role: "Developer", goal: "Build it.", dependsOn: [], deliverables: ["a.js"] }] }, ROLES);
    const h = harness(plan, [MANAGER, dev, rev], { claude: new Tool("claude"), codex: new Tool("codex") }, { budget: { maxMicros: 1, spentMicros: 0 } });
    await h.run.start();
    expect(h.last("t1").status).toBe("done");
  });
});
