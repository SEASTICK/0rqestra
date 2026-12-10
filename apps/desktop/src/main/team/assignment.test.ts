import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { buildPrompt } from "../providers/history.js";
import { directSpecialists } from "../manager-role.js";
import { AgentLocks, missingText, qualified, taskNeeds } from "./assignment.js";
import { parsePlan, requiredCapabilities } from "./plan.js";
import { splitForTeam, reviewerFor, TeamRun, unassignable, type TeamAgent, type TeamEvent } from "./runner.js";

// Mandatory role-based delegation (Lightweight Manager, phase 3): the Manager says what a task needs; plain code
// matches capabilities and permissions, follows the team's priority, queues a task whose qualified agents are busy,
// uses a configured backup that meets the same requirements, and asks the person when no agent qualifies. The
// Manager is never a worker (phase 2), also through retries and resumes.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-assign-")); });
afterEach(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp */ } });

const agent = (id: string, role: string, priority: number, tool: ProviderId, more: Partial<TeamAgent> = {}): TeamAgent => ({ id, name: id, role, priority, tool, model: null, effort: null, ...more });
const MANAGER = agent("mgr", "Manager", 0, "claude");
const ALL_ROLES = ["Developer", "Researcher", "Reviewer", "Database", "Builder", "Tester", "Debugger", "Code Reviewer", "Security Reviewer", "Data Analyst"];

// A tool that delivers the file named in the task's handoff and approves reviews; it records who was asked for what.
const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
class Tool implements ProviderAdapter {
  calls: { prompt: string; at: number; review: boolean }[] = [];
  constructor(readonly id: ProviderId, private readonly delay = 15, private readonly fail?: (prompt: string) => ChatEvent | null) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const review = request.text.includes("Review another agent's work");
    this.calls.push({ prompt: request.text, at: Date.now(), review });
    const queue = new EventQueue<ChatEvent>();
    const failed = this.fail?.(request.text) ?? null;
    const file = /delivers? ([\w./-]+\.(?:js|md|sql|html|txt))/i.exec(request.text)?.[1] ?? /"(\w[\w./-]*\.(?:js|md|sql|html|txt))"/.exec(request.text)?.[1] ?? "notes/x.md";
    setTimeout(() => {
      queue.push(failed ?? { type: "completed", text: review ? APPROVE : `Done.\n<orqestra-file path="${file}">\n${/\.js$/.test(file) ? `// ${file}` : `content of ${file}`}\n</orqestra-file>`, usage: null, limits: [] });
      queue.end();
    }, this.delay);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const task = (id: string, role: string, file: string, more: Record<string, unknown> = {}) => ({ id, title: `Task ${id}`, role, goal: `Deliver ${file}.`, dependsOn: [], deliverables: [file], handoff: { deliverable: `delivers ${file}`, acceptance: ["done"] }, ...more });

async function run(tasks: Record<string, unknown>[], agents: TeamAgent[], tools: { claude: Tool; codex: Tool }, more: Record<string, unknown> = {}) {
  const events: TeamEvent[] = [];
  fs.mkdirSync(path.join(dir, "ws"), { recursive: true });
  const team = new TeamRun({ plan: parsePlan({ goal: "G", tasks }, ALL_ROLES), agents, adapters: tools, workspace: path.join(dir, "ws"), cwd: dir, emit: (e) => void events.push(e), ...more });
  await team.start();
  if (process.env.DUMP) console.error(JSON.stringify(events.filter((e) => e.type === "task").map((e) => { const t = e as Extract<TeamEvent, { type: "task" }>; return [t.taskId, t.status, t.agentId, (t.note ?? "").slice(0, 90), t.reason?.kind]; })));
  const statuses = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === id);
  return { team, events, statuses, last: (id: string) => statuses(id).at(-1)!, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}
// The agents that worked on a task, in order (a status note repeated for the same agent counts once).
const whoDid = (r: Awaited<ReturnType<typeof run>>, id: string) => r.statuses(id).filter((s) => s.status === "working").map((s) => s.agentId).filter((a, i, all) => i === 0 || all[i - 1] !== a);

describe("task requirements, from the Manager's plan and the files", () => {
  it("maps the four kinds of work to Developer, Researcher, Reviewer and Database, whatever their size", () => {
    expect(requiredCapabilities("Developer", undefined, ["index.html"])).toEqual(["code"]);
    expect(requiredCapabilities("Researcher", undefined, ["notes/r.md"])).toEqual(["research"]);
    expect(requiredCapabilities("Reviewer", undefined, ["notes/review.md"])).toEqual(["review"]);
    expect(requiredCapabilities("Database", undefined, ["db/schema.sql"])).toEqual(["database"]);
    // A one-line SQL change named for a Developer is still database work; code a Researcher was given is code work.
    expect(requiredCapabilities("Developer", undefined, ["migrations/001.sql"])).toEqual(["database"]);
    expect(requiredCapabilities("Researcher", ["research"], ["app.js"])).toEqual(["research", "code"]);
    // What the Manager asks for wins over the role's default; unknown words are dropped.
    expect(requiredCapabilities("Builder", ["test", "magic"], ["app.test.js"])).toEqual(["test"]);
  });

  it("a Database task that also writes the code for its models needs database work only (the padel booking run)", () => {
    // Before: ["database", "code"], which no standard role has, so the task (and everything after it) never started.
    expect(requiredCapabilities("Database", undefined, ["app/models.py", "app/db.py", "schema.sql"])).toEqual(["database"]);
    expect(requiredCapabilities("Tester", undefined, ["tests/test_bookings.py"])).toEqual(["test"]);
    const plan = parsePlan({ goal: "Padel bookings", tasks: [task("db", "Database", "app/db.py", { deliverables: ["app/db.py", "schema.sql"] })] }, ALL_ROLES);
    const team = [MANAGER, agent("dev", "Developer", 1, "codex"), agent("data", "Database", 1, "claude"), agent("tst", "Tester", 1, "codex")];
    expect(unassignable(plan, team)).toEqual([]);
  });

  it("splits a task no single agent may do into parts the team can do, and never relaxes a limit", () => {
    const team = [MANAGER, agent("dev", "Developer", 1, "codex"), agent("db", "Database", 1, "claude"), agent("rev", "Reviewer", 1, "claude")];
    const plan = parsePlan({ goal: "G", tasks: [
      task("api", "Developer", "app/main.py", { deliverables: ["app/main.py", "migrations/001.sql", "README.md"] }),
      task("ui", "Developer", "web/index.html", { dependsOn: ["api"] }),
      task("notes", "Researcher", "notes/market.md"),
    ] }, ALL_ROLES);
    expect(plan.tasks[0]!.requires).toEqual(["code", "database"]);
    const split = splitForTeam(plan, team);
    const ids = split.plan.tasks.map((t) => t.id);
    expect(ids).toEqual(["api-data", "api-code", "ui", "notes"]);
    const [dbPart, codePart] = split.plan.tasks;
    // Each part needs one capability, with its own files; nothing the task asked for is lost.
    expect(dbPart).toMatchObject({ requires: ["database"], deliverables: ["migrations/001.sql", "README.md"], dependsOn: [] });
    expect(codePart).toMatchObject({ requires: ["code"], deliverables: ["app/main.py"], dependsOn: ["api-data"] });
    expect(split.plan.tasks[2]!.dependsOn).toEqual(["api-code"]);
    expect(split.adjusted).toEqual([expect.stringContaining("split into database (db), then code (dev)")]);
    // Every part goes to an agent that qualifies as configured; research no agent here may do stays blocked.
    expect(unassignable(split.plan, team).map((u) => u.task.id)).toEqual(["notes"]);
  });

  it("does not split, and leaves the task blocked, when a part has no agent that may do it", () => {
    const team = [MANAGER, agent("dev", "Developer", 1, "codex")];
    const plan = parsePlan({ goal: "G", tasks: [task("api", "Developer", "app/main.py", { deliverables: ["app/main.py", "migrations/001.sql"] })] }, ALL_ROLES);
    const split = splitForTeam(plan, team);
    expect(split.plan).toBe(plan);
    expect(unassignable(split.plan, team).map((u) => u.task.id)).toEqual(["api"]);
  });

  it("reads the plan's requires and review fields, and the Manager is asked for them in its plan format", () => {
    const plan = parsePlan({ goal: "G", tasks: [task("t1", "Developer", "a.js", { requires: ["code"], review: ["review", "security-review", "nonsense"] })] }, ALL_ROLES);
    expect(plan.tasks[0]).toMatchObject({ requires: ["code"], review: ["review", "security-review"] });
    const prompt = buildPrompt([], "Bygg en sida", [{ name: "D", role: "Developer", ready: true, tool: "codex" }], null, "plan", [], undefined, true);
    expect(prompt).toContain('"requires": ["code"]');
    expect(prompt).toMatch(/research, review, security-review, test, database or debug/);
  });

  it("needs write to change project files, and only report for a written report", () => {
    expect(taskNeeds({ role: "Developer", deliverables: ["a.js"] }).permissions).toEqual(["write"]);
    expect(taskNeeds({ role: "Researcher", deliverables: ["notes/r.md"] }).permissions).toEqual(["report"]);
    expect(taskNeeds({ role: "Reviewer", deliverables: ["notes/r.md"], handoff: { references: [{}] } }).permissions).toEqual(["report", "read"]);
  });
});

describe("choosing a qualified agent", () => {
  const needsCode = taskNeeds({ role: "Developer", deliverables: ["a.js"] });
  it("checks capability and permission, then follows the configured priority (standard role first)", () => {
    const team = [
      agent("dev2", "Developer", 2, "codex"),
      agent("dev1", "Developer", 1, "codex", { permissions: ["read", "report"] }), // high priority, may not write
      agent("res", "Researcher", 1, "claude"),
      agent("bld", "Builder", 3, "claude"),
    ];
    expect(qualified(team, needsCode).map((a) => a.id)).toEqual(["dev2", "bld"]);
    expect(missingText([team[1]!], needsCode)).toMatch(/dev1 can do code work but may not change project files/);
    expect(missingText([team[2]!], needsCode)).toMatch(/No agent in the team can do code work/);
  });

  it("lets a custom role qualify through declared capabilities and permissions", () => {
    const analyst = agent("ana", "Data Analyst", 1, "claude", { capabilities: ["database", "research"], permissions: ["read", "write", "report"] });
    const plain = agent("writer", "Writer", 1, "claude");
    expect(qualified([plain, analyst], taskNeeds({ role: "Database", deliverables: ["q.sql"] })).map((a) => a.id)).toEqual(["ana"]);
    // A task for a custom role that names no capability goes to that role.
    expect(qualified([plain, analyst], taskNeeds({ role: "Writer", deliverables: ["notes/text.md"] })).map((a) => a.id)).toEqual(["writer"]);
    // The Manager never qualifies, even with every capability declared.
    expect(qualified([{ ...MANAGER, capabilities: ["code"] }], needsCode)).toEqual([]);
  });

  it("picks the reviewer by review capability before tool: no security reviewer for a code review, no code reviewer for a security review", () => {
    const author = agent("dev", "Developer", 1, "codex");
    const code = agent("cr", "Code Reviewer", 1, "codex");
    const sec = agent("sr", "Security Reviewer", 1, "claude");
    expect(reviewerFor(author, [author, code, sec], "review")?.id).toBe("cr");
    expect(reviewerFor(author, [author, code, sec], "security-review")?.id).toBe("sr");
    expect(reviewerFor(author, [author, sec], "review")).toBeNull();
    // An agent may have several review capabilities.
    const both = agent("both", "Reviewer", 1, "claude", { capabilities: ["security-review"] });
    expect(reviewerFor(author, [author, both], "security-review")?.id).toBe("both");
  });

  it("works directly through a qualified Developer by priority, skipping one that may not change files", () => {
    const team = [
      { name: "Hög", role: "Developer", ready: true, tool: "claude" as const, priority: 1, permissions: ["read", "report"] },
      { name: "Låg", role: "Developer", ready: true, tool: "claude" as const, priority: 2 },
      { name: "Forskare", role: "Researcher", ready: true, tool: "claude" as const, priority: 1 },
    ];
    expect(directSpecialists(team, () => true, false).map((s) => s.name)).toEqual(["Låg"]);
  });
});

describe("agent locks", () => {
  it("give an agent to one task at a time, first come first served, and never twice", async () => {
    const locks = new AgentLocks();
    expect(locks.claim("a", "t1")).toBe(true);
    expect(locks.claim("a", "t2")).toBe(false);
    const order: string[] = [];
    const t2 = locks.acquire("a", "t2").then(() => order.push("t2"));
    const t3 = locks.acquire("a", "t3").then(() => order.push("t3"));
    locks.release("a", "t1");
    await t2;
    expect(locks.owner("a")).toBe("t2");
    locks.release("a", "t2");
    await t3;
    expect(order).toEqual(["t2", "t3"]);
    locks.release("a", "t1"); // not the owner: nothing happens
    expect(locks.owner("a")).toBe("t3");
  });
});

describe("the team run", () => {
  it("gives each of the four kinds of work to its specialist, and every task, tests too, is reviewed", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const team = [MANAGER, agent("dev", "Developer", 1, "codex"), agent("res", "Researcher", 1, "claude"), agent("rev", "Reviewer", 1, "claude"), agent("db", "Database", 1, "codex"), agent("tst", "Tester", 1, "codex"), agent("rev2", "Reviewer", 2, "codex")];
    const r = await run([
      task("code", "Developer", "app.js"),
      task("research", "Researcher", "notes/research.md"),
      task("review", "Reviewer", "notes/review.md"),
      task("db", "Database", "db/schema.sql"),
      task("test", "Tester", "app.test.js"),
    ], team, { claude, codex });
    expect(Object.fromEntries(["code", "research", "review", "db", "test"].map((id) => [id, whoDid(r, id)[0]]))).toEqual({ code: "dev", research: "res", review: "rev", db: "db", test: "tst" });
    for (const id of ["code", "research", "db", "test"]) expect(r.last(id).status).toBe("done");
    // The review task is reviewed by another reviewer, never by its own author.
    expect(r.last("review")).toMatchObject({ status: "done", note: expect.stringContaining("rev2") });
    expect(r.last("test").note).toMatch(/Approved by rev/);
    // No agent choice costs a model call: only work and reviews were asked.
    expect(claude.calls.length + codex.calls.length).toBe(10);
    expect(r.finished.calls).toBe(10);
  });

  it("routes specialist missions across eight configured agents while an independent capability stays blocked", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const team = [MANAGER, agent("frontend", "Developer", 1, "codex", { capabilities: ["code"] }),
      agent("tests", "Developer", 2, "codex", { capabilities: ["code", "test"] }),
      agent("rev", "Reviewer", 1, "claude"), agent("db", "Database", 1, "codex", { ready: false, backups: ["backup"], backupMode: "auto" }),
      agent("research", "Researcher", 1, "codex"), agent("custom", "Data Analyst", 1, "codex", {
        capabilities: ["debug"], permissions: ["read", "report"],
      }), agent("backup", "Database", 2, "codex", { skills: [{ id: "db-check", name: "DB check", description: "Approved check" }] })];
    const start = performance.now();
    const r = await run([
      task("frontend", "Developer", "app.js", { requires: ["code"] }),
      task("tests", "Developer", "app.test.js", { requires: ["test"], dependsOn: ["frontend"] }),
      task("research", "Researcher", "notes/research.md"),
      task("custom", "Data Analyst", "notes/custom.md", { requires: ["debug"] }),
      task("db", "Database", "schema.sql", { handoff: { deliverable: "delivers schema.sql", requiredSkills: ["db-check"] } }),
      task("blocked", "Database", "missing.sql", { handoff: { requiredSkills: ["unavailable-skill"], tools: ["/tools/absent"] } }),
    ], team, { claude, codex });
    const assignments = Object.fromEntries(["frontend", "tests", "research", "custom", "db"].map((id) => [id, whoDid(r, id)]));
    expect(assignments).toEqual({ frontend: ["frontend"], tests: ["tests"], research: ["research"], custom: ["custom"], db: ["backup"] });
    expect(whoDid(r, "blocked")).toEqual([]);
    expect(Object.keys(assignments).map((id) => r.last(id).status)).toEqual(Array(5).fill("done"));
    expect(claude.calls.every(({ review }) => review)).toBe(true);
    expect(r.finished.calls).toBe(10);
    console.info("assignment-demo", { assignments, completed: 5, blocked: 1, calls: r.finished.calls,
      durationMs: Math.round(performance.now() - start) });
  });

  it("chooses the higher-priority qualified agent, and skips a higher-priority agent without the permission", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const team = [agent("dev0", "Developer", 0, "codex", { permissions: ["read", "report"] }), agent("dev2", "Developer", 2, "claude"), agent("dev1", "Developer", 1, "codex"), agent("rev", "Reviewer", 1, "claude")];
    const r = await run([task("t1", "Developer", "a.js")], team, { claude, codex });
    expect(whoDid(r, "t1")).toEqual(["dev1"]);
  });

  it("gives work to a custom role through its declared capability", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const team = [agent("ana", "Data Analyst", 1, "codex", { capabilities: ["database"], permissions: ["read", "write", "report"] }), agent("rev", "Reviewer", 1, "claude")];
    const r = await run([task("t1", "Database", "q.sql")], team, { claude, codex });
    expect(whoDid(r, "t1")).toEqual(["ana"]);
    expect(r.last("t1").status).toBe("done");
  });

  it("queues a task while its only qualified agent is busy, and starts it once when the agent is free", async () => {
    const claude = new Tool("claude", 5), codex = new Tool("codex", 40);
    const team = [agent("dev", "Developer", 1, "codex"), agent("rev", "Reviewer", 1, "claude")];
    const r = await run([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")], team, { claude, codex });
    const t2 = r.statuses("t2").map((s) => s.status);
    expect(t2.indexOf("queued")).toBeGreaterThan(-1);
    expect(t2.indexOf("queued")).toBeLessThan(t2.indexOf("working"));
    // One work request per task: the queued task started exactly once, after the first one's work.
    const work = codex.calls.filter((c) => !c.review);
    expect(work).toHaveLength(2);
    expect(work[1]!.at - work[0]!.at).toBeGreaterThanOrEqual(30);
    expect([r.last("t1").status, r.last("t2").status]).toEqual(["done", "done"]);
  });

  it("runs tasks side by side on two qualified agents, and never starts a task twice", async () => {
    const claude = new Tool("claude", 30), codex = new Tool("codex", 30);
    const team = [agent("d1", "Developer", 1, "codex"), agent("d2", "Developer", 2, "claude"), agent("rev", "Reviewer", 1, "claude", { capabilities: [] })];
    const r = await run([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")], team, { claude, codex });
    expect(new Set([whoDid(r, "t1")[0], whoDid(r, "t2")[0]])).toEqual(new Set(["d1", "d2"]));
    for (const id of ["t1", "t2"]) expect(whoDid(r, id)).toHaveLength(1);
    // A retry of a finished task is refused, and a retry while the run works is refused too.
    await expect(r.team.retry("t1", team)).rejects.toThrow(/failed or is blocked/);
  });

  it("uses a configured backup that meets the same requirements after a usage limit, and skips one that does not", async () => {
    const limit = (p: string): ChatEvent | null => (p.includes("Review another") ? null : { type: "failed", reason: "usage_limit", message: "limit", text: "" });
    const claude = new Tool("claude"), codex = new Tool("codex", 15, limit);
    const team = [
      agent("dev", "Developer", 1, "codex", { backups: ["noWrite", "ok"], backupMode: "auto" }),
      agent("noWrite", "Developer", 2, "claude", { permissions: ["read", "report"] }),
      agent("ok", "Developer", 3, "claude"),
      agent("rev", "Reviewer", 1, "claude"),
    ];
    const r = await run([task("t1", "Developer", "a.js")], team, { claude, codex });
    expect(whoDid(r, "t1")).toEqual(["dev", "ok"]);
    expect(r.last("t1").status).toBe("done");
  });

  it("does not start a queued task on an agent whose permission was taken away while it waited", async () => {
    const claude = new Tool("claude", 5), codex = new Tool("codex", 40);
    let now: TeamAgent[] = [agent("dev", "Developer", 1, "codex"), agent("rev", "Reviewer", 1, "claude")];
    const pending = run([task("t1", "Developer", "a.js"), task("t2", "Developer", "b.js")], now, { claude, codex }, { agentsNow: () => now });
    await new Promise((r) => setTimeout(r, 15));
    now = [agent("dev", "Developer", 1, "codex", { permissions: ["read", "report"] }), agent("rev", "Reviewer", 1, "claude")];
    const r = await pending;
    expect(r.statuses("t2").map((s) => s.status)).toContain("queued");
    expect(r.last("t2")).toMatchObject({ status: "blocked", reason: { kind: "agent_missing", detail: expect.stringContaining("may not change project files") } });
    expect(codex.calls.filter((c) => !c.review)).toHaveLength(1);
  });

  it("asks the person when no agent qualifies, tells queued and missing apart, and the Manager never takes over", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const team = [MANAGER, agent("dev", "Developer", 1, "codex"), agent("rev", "Reviewer", 1, "claude")];
    const r = await run([task("db", "Database", "schema.sql")], team, { claude, codex });
    expect(r.last("db")).toMatchObject({ status: "blocked", reason: { kind: "agent_missing", detail: expect.stringContaining("database") } });
    expect(r.finished.status).toBe("failed");
    expect(claude.calls.length + codex.calls.length).toBe(0);
    // Retry, with the Manager offered as the agent to switch to: refused, nothing runs on the Manager.
    await expect(r.team.retry("db", team)).rejects.toThrow(/database/);
    await expect(r.team.retry("db", team, undefined, { switchTo: "mgr" })).rejects.toThrow();
    // Resumed later with the same team: still blocked, still nobody asked.
    const again = await run([task("db", "Database", "schema.sql")], team, { claude, codex });
    expect(again.last("db").status).toBe("blocked");
    expect(claude.calls.length + codex.calls.length).toBe(0);
  });

  it("shows qualified agents that cannot work as unavailable (not as missing), and waits for the person", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const team = [agent("dev", "Developer", 1, "codex", { ready: false }), agent("rev", "Reviewer", 1, "claude")];
    const r = await run([task("t1", "Developer", "a.js")], team, { claude, codex });
    expect(r.last("t1")).toMatchObject({ status: "blocked", reason: { kind: "signed_out" } });
    expect(codex.calls).toHaveLength(0);
  });

  it("asks for a security review only from an agent that can do one", async () => {
    const claude = new Tool("claude"), codex = new Tool("codex");
    const team = [agent("dev", "Developer", 1, "codex"), agent("cr", "Code Reviewer", 1, "claude"), agent("sr", "Security Reviewer", 1, "codex")];
    const r = await run([task("t1", "Developer", "login.js", { review: ["review", "security-review"] })], team, { claude, codex });
    const reviews = [...claude.calls, ...codex.calls].filter((c) => c.review);
    expect(reviews).toHaveLength(2);
    expect(reviews.some((c) => c.prompt.includes("Your name in the team: sr.") && c.prompt.includes("security only"))).toBe(true);
    expect(r.last("t1").status).toBe("done");
    // Without a security reviewer the task is not called done.
    const r2 = await run([task("t1", "Developer", "login.js", { review: ["review", "security-review"] })], team.filter((a) => a.id !== "sr"), { claude: new Tool("claude"), codex: new Tool("codex") });
    expect(r2.last("t1")).toMatchObject({ status: "unverified", note: expect.stringContaining("security review") });
  });
});
