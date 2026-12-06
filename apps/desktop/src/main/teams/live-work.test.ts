import { describe, expect, it } from "vitest";
import type { Plan } from "../team/plan";
import type { TeamEvent } from "../team/runner";
import { DIRECT_TITLE, LiveWorkPublisher, LiveWorkStore, parseAgentStatus, stableId, taskAction } from "./live-work";
import type { ReceivedWorkEvent } from "./live-sync";

const SHARED = "11111111-1111-4111-8111-111111111111";
const ME = "a0000000-0000-4000-8000-000000000001";
const SAM = "b0000000-0000-4000-8000-000000000002";

const plan: Plan = {
  goal: "Add login to C:\\Users\\Me\\secret\\app",
  tasks: [
    { id: "t1", title: "Build the login form", role: "Builder", goal: "Form in /Users/me/app/src/login.tsx with session", dependsOn: [], deliverables: ["src/login.tsx"] },
    { id: "t2", title: "Review it", role: "Code Reviewer", goal: "Check the form", dependsOn: ["t1"], deliverables: [] },
  ],
};
const started: TeamEvent = {
  type: "run-started",
  tasks: [
    { id: "t1", title: "Build the login form", role: "Builder", agentId: "builder-1", agentName: "Builder", deliverables: ["src/login.tsx"] },
    { id: "t2", title: "Review it", role: "Code Reviewer", agentId: "reviewer-1", agentName: "Reviewer", deliverables: [] },
  ],
};

function harness(opts: { live?: boolean; linked?: boolean; model?: boolean } = {}) {
  const sent: { projectId: string; kind: string; payload: Record<string, unknown>; id: string }[] = [];
  const local: ReceivedWorkEvent[] = [];
  let live = opts.live ?? true;
  let clock = 1_700_000_000_000;
  const timers: (() => void)[] = [];
  const pub = new LiveWorkPublisher({
    linkFor: () => (opts.linked === false ? null : { sharedProjectId: SHARED, userId: ME }),
    isLive: () => live,
    publish: async (projectId, kind, payload, id) => {
      if (!live) throw new Error("not_connected");
      sent.push({ projectId, kind, payload, id });
      return { seq: sent.length };
    },
    onLocal: (_p, e) => local.push(e),
    ...(opts.model !== undefined ? { sendsModel: () => opts.model === true } : {}),
    now: () => clock,
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
  });
  const flush = async () => {
    for (const fn of timers.splice(0)) fn();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { pub, sent, local, flush, setLive: (v: boolean) => (live = v), tick: (ms: number) => (clock += ms) };
}

const info = { runId: "run_1", localProjectId: "local-1", plan };

describe("LiveWorkPublisher", () => {
  it("publishes each agent's task and status with only the allowed fields", async () => {
    const h = harness();
    h.pub.onRunEvent(info, started);
    h.pub.onRunEvent(info, { type: "task", taskId: "t1", status: "working", agentId: "builder-1", attempt: 1 });
    await h.flush();
    const statuses = h.sent.filter((s) => s.kind === "agent.status");
    // Waiting then working within one moment: one event per task, with the latest status.
    expect(statuses).toHaveLength(2);
    const t1 = statuses.find((s) => s.payload.taskId === "t1")!;
    expect(Object.keys(t1.payload).sort()).toEqual(["agentId", "agentName", "attempt", "rev", "role", "runId", "status", "summary", "taskId", "title"]);
    expect(t1.payload).toMatchObject({ runId: "run_1", agentId: "builder-1", agentName: "Builder", role: "Builder", status: "working", title: "Build the login form", attempt: 1 });
    // Local paths never leave the computer.
    expect(JSON.stringify(h.sent)).not.toMatch(/Users[\\/]+me|C:\\/i);
    expect(t1.payload.summary).toContain("[local path]");
    expect(h.sent.find((s) => s.kind === "activity" && s.payload.action === "run_started")!.payload.title).toBe("Add login to [local path]");
  });

  it("never sends engine output, briefs, files or usage", async () => {
    const h = harness();
    h.pub.onRunEvent(info, started);
    await h.flush();
    const before = h.sent.length;
    h.pub.onRunEvent(info, { type: "output", taskId: "t1", agentId: "builder-1", kind: "work", attempt: 1, text: "SECRET MODEL ANSWER", done: true });
    h.pub.onRunEvent(info, { type: "files", taskId: "t1", files: [{ path: "src/login.tsx", bytes: 10 }] });
    h.pub.onRunEvent(info, { type: "review", taskId: "t1", reviewerId: "reviewer-1", approved: false, problems: ["SECRET PROBLEM"] });
    await h.flush();
    expect(h.sent.length).toBe(before);
    expect(JSON.stringify(h.sent)).not.toContain("SECRET");
  });

  it("shows a task the user gave one agent directly only as a direct request", async () => {
    const h = harness();
    const direct: Plan = { goal: "fix my private thing", tasks: [{ id: "t1", title: "fix my private thing", role: "Builder", goal: "fix my private thing please", dependsOn: [], deliverables: [], open: true, agentId: "builder-1" }] };
    h.pub.onRunEvent({ ...info, plan: direct }, { type: "run-started", tasks: [{ id: "t1", title: "fix my private thing", role: "Builder", agentId: "builder-1", agentName: "Builder", deliverables: [] }] });
    await h.flush();
    expect(JSON.stringify(h.sent)).not.toContain("private");
    expect(h.sent.find((s) => s.kind === "agent.status")!.payload).toMatchObject({ title: DIRECT_TITLE, summary: "" });
  });

  it("publishes nothing for a solo project", async () => {
    const h = harness({ linked: false });
    h.pub.onRunEvent(info, started);
    h.pub.onRunEvent(info, { type: "task", taskId: "t1", status: "working", agentId: "builder-1", attempt: 1 });
    await h.flush();
    expect(h.sent).toEqual([]);
    expect(h.local).toEqual([]);
  });

  it("adds feed lines with stable ids for starts, finishes and failures, and keeps its own copy", async () => {
    const h = harness();
    h.pub.onRunEvent(info, started);
    h.pub.onRunEvent(info, { type: "task", taskId: "t1", status: "working", agentId: "builder-1", attempt: 1 });
    h.pub.onRunEvent(info, { type: "task", taskId: "t1", status: "done", agentId: "builder-1", attempt: 1 });
    h.pub.onRunEvent(info, { type: "task", taskId: "t2", status: "working", agentId: "reviewer-1", attempt: 1 });
    h.pub.onRunEvent(info, { type: "task", taskId: "t2", status: "failed", agentId: "reviewer-1", attempt: 1 });
    h.pub.onRunEvent(info, { type: "run-finished", status: "failed", summary: "SECRET SUMMARY", files: [], calls: 3, usage: { inputTokens: 1, outputTokens: 1 } });
    await h.flush();
    const feed = h.sent.filter((s) => s.kind === "activity").map((s) => s.payload.action);
    expect(feed).toEqual(["run_started", "task_started", "task_done", "task_started", "task_failed", "run_failed"]);
    expect(h.local.map((e) => e.payload.action)).toEqual(feed);
    expect(h.sent.find((s) => s.payload.action === "task_done")!.id).toBe(stableId(ME, "run_1", "t1", "task_done", 1));
    expect(JSON.stringify(h.sent)).not.toContain("SECRET");
  });

  it("keeps changes while disconnected and sends the current state once on rejoin, with stable ids", async () => {
    const h = harness({ live: false });
    h.pub.onRunEvent(info, started);
    h.pub.onRunEvent(info, { type: "task", taskId: "t1", status: "working", agentId: "builder-1", attempt: 1 });
    h.pub.onRunEvent(info, { type: "task", taskId: "t1", status: "done", agentId: "builder-1", attempt: 1 });
    await h.flush();
    expect(h.sent).toEqual([]);
    h.setLive(true);
    h.pub.rejoined(SHARED);
    await h.flush();
    const t1 = h.sent.filter((s) => s.kind === "agent.status" && s.payload.taskId === "t1");
    expect(t1).toHaveLength(1);
    expect(t1[0]!.payload.status).toBe("done");
    expect(h.sent.filter((s) => s.kind === "activity").map((s) => s.payload.action)).toEqual(["run_started", "task_started", "task_done"]);
    // A second rejoin sends the same status again under the same id (the server and apps keep it once).
    const firstId = t1[0]!.id;
    h.pub.rejoined(SHARED);
    await h.flush();
    expect(h.sent.filter((s) => s.kind === "agent.status" && s.payload.taskId === "t1").map((s) => s.id)).toEqual([firstId, firstId]);
    // Accepted activity is not sent again.
    expect(h.sent.filter((s) => s.kind === "activity")).toHaveLength(3);
  });

  it("publishes checklist changes as item id and version only", async () => {
    const h = harness();
    const item = "12345678-1234-4234-8234-123456789012";
    h.pub.checklistChanged(SHARED, item, 3);
    await h.flush();
    expect(h.sent).toEqual([{ projectId: SHARED, kind: "checklist.changed", payload: { itemId: item, version: 3 }, id: stableId(SHARED, item, 3) }]);
  });

  it("names the feed line for each status change", () => {
    expect(taskAction("waiting", 0, "working", 1)).toBe("task_started");
    expect(taskAction("working", 1, "reviewing", 1)).toBeNull();
    expect(taskAction("reviewing", 1, "working", 2)).toBe("task_started");
    expect(taskAction("reviewing", 1, "unverified", 1)).toBe("task_done");
    expect(taskAction("working", 1, "blocked", 1)).toBe("task_blocked");
    expect(taskAction("done", 1, "done", 1)).toBeNull();
  });
});

describe("LiveWorkPublisher: the model of an agent", () => {
  const output = (over: Partial<Extract<TeamEvent, { type: "output" }>> = {}): TeamEvent => ({ type: "output", taskId: "t1", agentId: "builder-1", kind: "work", attempt: 1, text: "", done: false, tool: "claude", model: "claude-sonnet-5-5", ...over });

  it("sends the model and tool an agent really runs on when the server accepts them", async () => {
    const h = harness({ model: true });
    h.pub.onRunEvent(info, started);
    h.pub.onRunEvent(info, { type: "task", taskId: "t1", status: "working", agentId: "builder-1", attempt: 1, tool: "claude" });
    h.pub.onRunEvent(info, output());
    // Streamed parts of the same call change nothing.
    h.pub.onRunEvent(info, output({ text: "more" }));
    await h.flush();
    const t1 = h.sent.filter((s) => s.kind === "agent.status" && s.payload.taskId === "t1");
    expect(t1).toHaveLength(1);
    expect(t1[0]!.payload).toMatchObject({ model: "claude-sonnet-5-5", provider: "claude", status: "working" });
    // A review call's model belongs to the reviewer, not to the task's agent.
    h.pub.onRunEvent(info, output({ kind: "review", model: "gpt-6" }));
    await h.flush();
    expect(h.sent.filter((s) => s.kind === "agent.status" && s.payload.taskId === "t1")).toHaveLength(1);
  });

  it("leaves them out for an older server, which refuses unknown fields", async () => {
    for (const model of [false, undefined]) {
      const h = harness(model === undefined ? {} : { model });
      h.pub.onRunEvent(info, started);
      h.pub.onRunEvent(info, output());
      await h.flush();
      for (const s of h.sent.filter((x) => x.kind === "agent.status")) {
        expect(Object.keys(s.payload).sort()).toEqual(["agentId", "agentName", "attempt", "rev", "role", "runId", "status", "summary", "taskId", "title"]);
      }
    }
  });

  it("forgets the model when a backup agent on another tool takes over", async () => {
    const h = harness({ model: true });
    h.pub.onRunEvent(info, started);
    h.pub.onRunEvent(info, output());
    h.pub.onRunEvent(info, { type: "switch", taskId: "t1", fromId: "builder-1", fromName: "Builder", fromTool: "claude", toId: "builder-2", toName: "Builder 2", toTool: "codex", reason: "limit", resetsAt: null, step: "started" });
    await h.flush();
    const last = h.sent.filter((s) => s.kind === "agent.status" && s.payload.taskId === "t1").at(-1)!;
    expect(last.payload.model).toBeUndefined();
    expect(last.payload).toMatchObject({ agentId: "builder-2", provider: "codex" });
  });
});

describe("parseAgentStatus: optional fields", () => {
  const base = { runId: "r1", taskId: "t1", agentId: "a1", agentName: "Builder", role: "Builder", status: "working", title: "T", summary: "", attempt: 1, rev: 3 };
  it("keeps a valid model, tool and family, and drops malformed ones without losing the status", () => {
    expect(parseAgentStatus({ ...base, model: "gemini-3.8-flash", provider: "orqestra-ai", family: "gemini" })).toMatchObject({ model: "gemini-3.8-flash", provider: "orqestra-ai", family: "gemini" });
    const bad = parseAgentStatus({ ...base, model: "x".repeat(121), provider: "Bad Tool", family: "others" });
    expect(bad).toEqual(base);
  });
});

describe("LiveWorkStore", () => {
  const ev = (kind: "agent.status" | "activity", payload: Record<string, unknown>, over: Partial<ReceivedWorkEvent> = {}): ReceivedWorkEvent => ({
    projectId: SHARED,
    seq: 1,
    kind,
    id: stableId(JSON.stringify(payload), kind),
    payload,
    senderId: SAM,
    sentAt: "2026-12-02T18:00:00.000Z",
    ...over,
  });
  // A fixed clock just after the events, so the test does not depend on today's date.
  const NOW = Date.parse("2026-12-02T18:10:00.000Z");
  const st = (over: Record<string, unknown> = {}) => ({ runId: "run_9", taskId: "t1", agentId: "sam-builder", agentName: "Builder", role: "Builder", status: "working", title: "Fix tests", summary: "", attempt: 1, rev: 10, ...over });

  it("shows each teammate agent with its current task, and newer status always wins", () => {
    const changes: string[] = [];
    const store = new LiveWorkStore({ selfId: () => ME, now: () => NOW, onChange: (p) => changes.push(p) });
    store.setLive(SHARED, true);
    expect(store.apply(ev("agent.status", st({ rev: 20, status: "done" })))).toBe(true);
    // An older status arriving late (replay or slow delivery) does not overwrite the newer one.
    expect(store.apply(ev("agent.status", st({ rev: 10, status: "working" })))).toBe(false);
    expect(store.view(SHARED).agents).toEqual([expect.objectContaining({ userId: SAM, agentId: "sam-builder", status: "done", title: "Fix tests" })]);
    // The task an agent works on now is shown over one it finished.
    store.apply(ev("agent.status", st({ taskId: "t2", rev: 15, status: "working", title: "Next task" })));
    expect(store.view(SHARED).agents[0]).toMatchObject({ status: "working", title: "Next task" });
    expect(changes.length).toBeGreaterThan(0);
  });

  it("carries a teammate agent's model, tool and family to the view", () => {
    const store = new LiveWorkStore({ selfId: () => ME, now: () => NOW });
    store.apply(ev("agent.status", st({ model: "claude-sonnet-5-5", provider: "orqestra-ai", family: "claude" })));
    expect(store.view(SHARED).agents[0]).toMatchObject({ model: "claude-sonnet-5-5", provider: "orqestra-ai", family: "claude" });
    store.apply(ev("agent.status", st({ agentId: "sam-old", rev: 11 })));
    expect(store.view(SHARED).agents.find((a) => a.agentId === "sam-old")).not.toHaveProperty("model");
  });

  it("does not list this user's own agents as teammates'", () => {
    const store = new LiveWorkStore({ selfId: () => ME, now: () => NOW });
    store.apply(ev("agent.status", st(), { senderId: ME }));
    expect(store.view(SHARED).agents).toEqual([]);
  });

  it("keeps each feed line once, in time order, however often it arrives", () => {
    const store = new LiveWorkStore({ selfId: () => ME, now: () => NOW });
    const started = ev("activity", { action: "task_started", runId: "run_9", taskId: "t1", agentName: "Builder", title: "Fix tests" }, { sentAt: "2026-12-02T18:00:00.000Z" });
    const done = ev("activity", { action: "task_done", runId: "run_9", taskId: "t1", agentName: "Builder", title: "Fix tests" }, { sentAt: "2026-12-02T18:05:00.000Z" });
    store.apply(done);
    store.apply(started);
    store.apply(done);
    store.snapshot({ projectId: SHARED, agents: [], activity: [started, done] });
    expect(store.view(SHARED).activity.map((a) => a.action)).toEqual(["task_started", "task_done"]);
  });

  it("refuses payloads with unexpected values", () => {
    const store = new LiveWorkStore({ selfId: () => ME, now: () => NOW });
    expect(store.apply(ev("agent.status", st({ status: "pwned" })))).toBe(false);
    expect(store.apply(ev("agent.status", st({ title: "x".repeat(500) })))).toBe(false);
    expect(store.apply(ev("activity", { action: "rm_rf", runId: "r", title: "t" }))).toBe(false);
    expect(store.view(SHARED)).toMatchObject({ agents: [], activity: [] });
  });

  it("marks the information stale while disconnected and forgets a project whose access ended", () => {
    const store = new LiveWorkStore({ selfId: () => ME, now: () => NOW });
    store.snapshot({ projectId: SHARED, agents: [ev("agent.status", st())], activity: [] });
    expect(store.view(SHARED).stale).toBe(false);
    store.setLive(SHARED, false);
    expect(store.view(SHARED)).toMatchObject({ stale: true, agents: [expect.objectContaining({ status: "working" })] });
    store.forget(SHARED);
    expect(store.view(SHARED).agents).toEqual([]);
  });
});
