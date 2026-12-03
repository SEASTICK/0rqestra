import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ProviderAdapter, type ProviderStatus } from "../providers/types.js";
import { parseAgents, TeamService } from "./team-service.js";

const agent = { id: "b1", name: "Code builder", role: "Builder", priority: 1, tool: "codex", model: "gpt-6.1-sol", effort: "high" };
const plan = { goal: "g", tasks: [{ id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["a.txt"] }] };

class Hanging implements ProviderAdapter {
  readonly id = "codex" as const;
  async status(): Promise<ProviderStatus> { throw new Error("unused"); }
  chat() { const q = new EventQueue<ChatEvent>(); return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } }; }
}

describe("team service", () => {
  it("validates agents from the window", () => {
    expect(parseAgents([{ ...agent, model: "default" }])[0]).toMatchObject({ model: null, effort: "high" });
    for (const bad of [[], "x", [{ ...agent, tool: "bash" }], [{ ...agent, role: "Manager" }], [{ ...agent, model: "--yolo" }], [{ ...agent, id: "../x" }], [{ ...agent, priority: -1 }], [{ ...agent, effort: "MAX!" }]]) {
      expect(() => parseAgents(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it("validates the plan against the agents' roles and runs one team per project", () => {
    const service = new TeamService({ codex: new Hanging(), claude: new Hanging() as unknown as ProviderAdapter }, () => "/tmp/orq-never-written", () => "/tmp");
    const emit = () => {};
    expect(() => service.start({ runId: "run-1", projectId: "p1", agents: [agent], plan: { ...plan, tasks: [{ ...plan.tasks[0], role: "Tester" }] } }, emit)).toThrow(/Tester/);
    expect(() => service.start({ runId: "../x", projectId: "p1", agents: [agent], plan }, emit)).toThrow(/run id/);
    expect(service.start({ runId: "run-1", projectId: "p1", agents: [agent], plan }, emit)).toBe("run-1");
    expect(() => service.start({ runId: "run-2", projectId: "p1", agents: [agent], plan }, emit)).toThrow(/already working/);
    expect(service.stop("nope")).toBe(false);
    expect(service.stop("run-1")).toBe(true);
  });

  it("lets an observer see each run's events with its project and plan, and never a rejected start", async () => {
    const seen: { runId: string; localProjectId: string; goal: string; type: string }[] = [];
    const service = new TeamService({ codex: new Hanging(), claude: new Hanging() as unknown as ProviderAdapter }, () => "/tmp/orq-never-written", () => "/tmp", (info, event) => {
      seen.push({ runId: info.runId, localProjectId: info.localProjectId, goal: info.plan.goal, type: event.type });
      throw new Error("an observer failure never affects the run");
    });
    expect(() => service.start({ runId: "bad", projectId: "p1", agents: [agent], plan: { ...plan, tasks: [] } }, () => {})).toThrow();
    expect(seen).toEqual([]);
    service.start({ runId: "run-9", projectId: "p9", agents: [agent], plan }, () => {});
    await new Promise((r) => setTimeout(r, 20));
    expect(seen[0]).toEqual({ runId: "run-9", localProjectId: "p9", goal: "g", type: "run-started" });
    service.stop("run-9");
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.at(-1)?.type).toBe("run-finished");
  });
});

describe("planning by the Planner", () => {
  const planner = { ...agent, id: "p1", name: "The architect", role: "Planner", tool: "claude", model: "opus", effort: null };
  const answer = (text: string): ProviderAdapter => ({
    id: "claude", status: async () => { throw new Error("unused"); },
    chat: (request) => {
      expect(request.raw).toBe(true);
      expect(request.text).toContain("The Manager's brief:\nBuild a log");
      const q = new EventQueue<ChatEvent>();
      setTimeout(() => { q.push({ type: "completed", text, usage: null, limits: [] }); q.end(); }, 1);
      return { events: q, stop: () => {} };
    },
  });
  const service = (adapter: ProviderAdapter) => new TeamService({ codex: new Hanging(), claude: adapter }, () => fs.mkdtempSync(path.join(os.tmpdir(), "orq-plan-")), () => os.tmpdir());
  const request = { requestId: "plan-1", projectId: "p1", brief: "Build a log", planner, agents: [planner, agent], team: [{ name: "Code builder", role: "Builder", ready: true }] };

  it("returns the Planner's plan after validating it", async () => {
    const text = `Two steps.\n<orqestra-plan>\n${JSON.stringify(plan)}\n</orqestra-plan>`;
    await expect(service(answer(text)).plan(request)).resolves.toMatchObject({ summary: "Two steps.", plan: { goal: "g", tasks: [{ id: "t1", role: "Builder" }] } });
  });

  it("refuses a plan for roles nobody has, a non-Planner, and a bad brief", async () => {
    const bad = `<orqestra-plan>${JSON.stringify({ ...plan, tasks: [{ ...plan.tasks[0], role: "Designer" }] })}</orqestra-plan>`;
    await expect(service(answer(bad)).plan(request)).rejects.toThrow(/Designer/);
    await expect(service(answer("")).plan({ ...request, planner: agent })).rejects.toThrow(/only be made by a Planner/);
    await expect(service(answer("")).plan({ ...request, brief: "  " })).rejects.toThrow(/brief/);
  });
});

describe("a direct request to one agent", () => {
  const service = () => new TeamService({ codex: new Hanging(), claude: new Hanging() as unknown as ProviderAdapter }, () => "/tmp/orq-never-written", () => "/tmp");
  it("builds the plan for that agent and checks the request", () => {
    const prepared = service().prepareDirect({ runId: "r1", projectId: "p1", agentId: "b1", request: "Gör rubriken större", agents: [agent] });
    expect(prepared.plan.tasks[0]).toMatchObject({ open: true, agentId: "b1", role: "Builder", goal: "Gör rubriken större" });
    expect(() => service().prepareDirect({ runId: "r1", projectId: "p1", agentId: "nobody", request: "x", agents: [agent] })).toThrow(/does not run on Claude Code, Codex, Gemini, Copilot or Kimi/);
    expect(() => service().prepareDirect({ runId: "r1", projectId: "p1", agentId: "b1", request: "", agents: [agent] })).toThrow(/Write what/);
    expect(() => service().prepareDirect({ runId: "../x", projectId: "p1", agentId: "b1", request: "x", agents: [agent] })).toThrow(/run id/);
  });
});

describe("the Manager chooses the agent for each task", () => {
  it("keeps a named agent with the task's role, and drops other names", async () => {
    const { assignAgents } = await import("./team-service.js");
    const { parsePlan } = await import("./plan.js");
    const claudeBuilder = { ...agent, id: "b2", name: "Claude builder", tool: "claude" as const, model: null };
    const plan = parsePlan({ goal: "g", tasks: [
      { id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["a.txt"], agent: "claude BUILDER", why: "UI work" },
      { id: "t2", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["b.txt"], agent: "Nobody", why: "?" },
    ] }, ["Builder"]);
    const out = assignAgents(plan, [agent as never, claudeBuilder as never]);
    expect(out.tasks[0]).toMatchObject({ agent: "Claude builder", agentId: "b2", why: "UI work" });
    expect(out.tasks[1]!.agent).toBeUndefined();
    // The dropped name does not matter: the task goes to the builder that has no task yet.
    expect(out.tasks[1]!.agentId).toBe(agent.id);
    expect(out.tasks[1]!.why).toBeUndefined();
  });

  it("spreads the tasks of a role over its agents, so several AIs work at the same time", async () => {
    const { assignAgents } = await import("./team-service.js");
    const { parsePlan } = await import("./plan.js");
    const claudeBuilder = { ...agent, id: "b2", name: "Claude builder", tool: "claude" as const, priority: 2, model: null };
    const offline = { ...agent, id: "b3", name: "Offline builder", tool: "gemini" as const, priority: 0, ready: false };
    const task = (id: string) => ({ id, title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: [`${id}.txt`] });
    const plan = parsePlan({ goal: "g", tasks: [task("t1"), task("t2"), task("t3"), task("t4")] }, ["Builder"]);
    const out = assignAgents(plan, [agent as never, claudeBuilder as never, offline as never]);
    expect(out.tasks.map((t) => t.agentId)).toEqual([agent.id, "b2", agent.id, "b2"]);
    expect(out.tasks.every((t) => t.agent === undefined)).toBe(true);
  });

  it("tells the Manager which tool each agent runs on, and to use both", async () => {
    const { teamSection } = await import("../providers/history.js");
    const text = teamSection([
      { name: "Code builder", role: "Builder", ready: true, tool: "codex", model: "gpt-6.2-sol" },
      { name: "Fresh eyes", role: "Code Reviewer", ready: true, tool: "claude", model: "opus" },
    ]);
    expect(text).toContain("- Builder: Code builder — Codex (gpt-6.2-sol) (can work)");
    expect(text).toContain("Claude Code (Claude): planning");
    expect(text).toContain("make them work together");
    expect(teamSection([{ name: "A", role: "Builder", ready: true, tool: "claude", model: null }])).not.toContain("work together");
  });
});

describe("the Manager chooses the model for each task", () => {
  it("keeps a model the task's agent can use, and drops one it cannot", async () => {
    const { assignAgents } = await import("./team-service.js");
    const { parsePlan } = await import("./plan.js");
    const builder = { ...agent, models: ["gpt-6.2-sol", "gpt-6.2-mini"] };
    const plan = parsePlan({ goal: "g", tasks: [
      { id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["a.txt"], model: "gpt-6.2-mini" },
      { id: "t2", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["b.txt"], model: "opus" },
      { id: "t3", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["c.txt"], model: "bad model!" },
    ] }, ["Builder"]);
    expect(plan.tasks[2]!.model).toBeUndefined();
    const out = assignAgents(plan, [builder as never]);
    expect(out.tasks[0]!.model).toBe("gpt-6.2-mini");
    expect(out.tasks[1]!.model).toBeUndefined();
  });

  it("lists the models the Manager can choose", async () => {
    const { teamSection } = await import("../providers/history.js");
    const text = teamSection([{ name: "B", role: "Builder", ready: true, tool: "codex", model: "gpt-6.2-sol", models: ["gpt-6.2-sol", "gpt-6.2-mini"] }]);
    expect(text).toContain("Models you can choose per task: Codex: gpt-6.2-sol, gpt-6.2-mini.");
  });
});
