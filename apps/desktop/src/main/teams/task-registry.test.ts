import { describe, expect, it } from "vitest";
import { TaskRegistryClient, folderArea, registryTasks, type PlanCheck } from "./task-registry";

const plan = {
  goal: "Rework sign-in",
  products: [{ id: "web", name: "Web app" }],
  tasks: [
    { id: "t1", title: "Login form", deliverables: ["src/auth/login.ts", "C:\\Users\\me\\secret.ts", "src\\auth\\form.css"], product: "web" },
    { id: "t2", title: "Docs", deliverables: ["README.md"] },
    { id: "t2", title: "duplicate id", deliverables: ["x.ts"] },
    { id: "bad id!", title: "x", deliverables: ["y.ts"] },
    { id: "t3", title: "Private ask", deliverables: [], open: true },
  ],
};

describe("register entries from a plan", () => {
  it("keeps only coordination metadata: ids, short titles, repository paths and derived work areas", () => {
    expect(registryTasks(plan)).toEqual([
      { id: "t1", title: "Login form", paths: ["src/auth/login.ts", "src/auth/form.css"], areas: ["product:web app", "folder:src/auth"] },
      { id: "t2", title: "Docs", paths: ["README.md"], areas: [] },
      { id: "t3", title: "Direct request", paths: [], areas: [] },
    ]);
  });

  it("derives a folder area only when it is specific (two segments or more)", () => {
    expect(folderArea("src/auth/session.ts")).toBe("folder:src/auth");
    expect(folderArea("src/auth/")).toBe("folder:src/auth");
    expect(folderArea("src/main.ts")).toBeNull();
    expect(folderArea("README.md")).toBeNull();
  });

  it("ignores anything that is not a plan", () => {
    expect(registryTasks(null)).toEqual([]);
    expect(registryTasks({ tasks: "x" })).toEqual([]);
  });
});

function client(answer: (fn: string, args: Record<string, unknown>) => unknown, linked = true) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const c = new TaskRegistryClient({
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      const a = answer(fn, args);
      if (a instanceof Error) throw a;
      return a;
    },
    linkFor: (id) => (linked && id === "local" ? { sharedProjectId: "shared", userId: "me" } : null),
    now: () => Date.parse("2026-12-03T12:00:00Z"),
  });
  return { c, calls };
}
const check = (c: TaskRegistryClient, runId = "plan-1") => c.checkPlan({ runId, localProjectId: "local", plan });

describe("checking a plan before it is assigned", () => {
  it("does nothing in a solo project", async () => {
    const { c, calls } = client(() => ({}), false);
    expect(await check(c)).toEqual({ kind: "solo" });
    expect(calls).toEqual([]);
  });

  it("registers the plan and reports clear when nothing overlaps", async () => {
    const { c, calls } = client(() => ({ status: "registered", blocking: [], warnings: [], server_now: "2026-12-03T12:00:01Z" }));
    expect(await check(c)).toEqual({ kind: "clear", advice: ["start"], checkedAt: "2026-12-03T12:00:01Z" });
    expect(calls[0]).toMatchObject({ fn: "register_planned_work", args: { p_project_id: "shared", p_run_id: "plan-1" } });
    expect(JSON.stringify(calls[0]!.args)).not.toMatch(/secret|Users/);
  });

  it("blocks with the teammate, their task, the file and which of my tasks needs it", async () => {
    const { c } = client(() => ({
      status: "registered",
      blocking: [{ name: "seastick", task: "Session refactor", branch: "main", overlaps: [{ yours: "src/auth/login.ts", theirs: "src/auth/" }] }],
      warnings: [],
    }));
    const r = (await check(c)) as Extract<PlanCheck, { kind: "blocked" }>;
    expect(r.kind).toBe("blocked");
    expect(r.advice).toEqual(["wait", "replan"]);
    expect(r.blocking[0]).toMatchObject({ name: "seastick", task: "Session refactor", tasks: [{ id: "t1", title: "Login form" }] });
    expect(r.message).toBe("Assignment waits: src/auth/ is reserved by seastick for “Session refactor” (branch main), needed by “Login form”. Start when the files are free, or ask the Manager to plan around them.");
  });

  it("warns about a shared work area or a planned file, naming the other task and its owner", async () => {
    const { c } = client(() => ({
      status: "registered",
      blocking: [],
      warnings: [
        { kind: "area", task_id: "t1", other: { name: "seastick", title: "Auth tests", status: "planned", run_id: "planB", task_id: "t2", yours: false }, overlaps: [{ yours: "folder:src/auth", theirs: "folder:src/auth" }] },
        { kind: "file", task_id: "t2", other: { name: "edwin", title: "Old plan", status: "active", run_id: "planA", task_id: "t1", yours: true }, overlaps: [{ yours: "README.md", theirs: "README.md" }] },
      ],
    }));
    const r = (await check(c)) as Extract<PlanCheck, { kind: "warn" }>;
    expect(r.kind).toBe("warn");
    expect(r.advice).toEqual(["review", "replan"]);
    expect(r.message).toContain("“Login form” shares the work area src/auth with seastick's planned task “Auth tests”.");
    expect(r.message).toContain("“Docs” shares the file README.md with your own working task “Old plan”.");
  });

  it("says the start will wait when coordination is unreachable, and refuses a viewer plainly", async () => {
    const down = client(() => new Error("Could not reach the Teams server."));
    const r = await check(down.c);
    expect(r).toMatchObject({ kind: "unavailable", advice: ["wait"] });
    expect(r.kind === "unavailable" && r.message).toMatch(/Start waits until your team's server confirms/);
    const viewer = client(() => new Error("You can view this project but not change it. Ask the owner for editor access."));
    expect(await check(viewer.c)).toMatchObject({ kind: "not_allowed" });
  });

  it("withdraws an older plan that never started when the Manager makes a new one, but not a started one", async () => {
    const { c, calls } = client((fn) => (fn === "register_planned_work" ? { status: "registered", blocking: [], warnings: [] } : { status: "updated", count: 1 }));
    await check(c, "plan-1");
    await check(c, "plan-2");
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((x) => x.fn === "set_registry_status").map((x) => x.args)).toEqual([{ p_project_id: "shared", p_run_id: "plan-1", p_status: "stopped", p_task_ids: null }]);
    c.markStarted("plan-2");
    await check(c, "plan-3");
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((x) => x.fn === "set_registry_status")).toHaveLength(1);
  });

  it("records outcomes for the owner's run, and only for linked projects", async () => {
    const { c, calls } = client(() => ({ status: "updated", count: 2 }));
    expect(await c.setStatusFor("local", "plan-1", "done")).toBe(true);
    expect(await c.setStatusFor("elsewhere", "plan-1", "done")).toBe(false);
    expect(calls).toEqual([{ fn: "set_registry_status", args: { p_project_id: "shared", p_run_id: "plan-1", p_status: "done", p_task_ids: null } }]);
  });
});
