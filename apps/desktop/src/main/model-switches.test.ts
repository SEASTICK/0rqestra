import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useProfileStore, useSkillStore } from "./capabilities/registry.js";
import { ChatService } from "./chat-service.js";
import { agentWithModelsOff, allModelsOff, isModelOff, parseModelsOff, statusesWithModelsOff, switchModel } from "./model-switches.js";
import { buildPrompt } from "./providers/history.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "./providers/types.js";
import { parsePlan } from "./team/plan.js";
import { instructionsText } from "./team/prompts.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./team/runner.js";
import { TeamService } from "./team/team-service.js";

// Models turned off per project, and saved agents answering in the chat. Scripted fake providers stand in for the AIs
// (as in padel-acceptance.test.ts): each records the model it was asked with and the prompt.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-switch-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); useProfileStore(null); useSkillStore(null); });

type Answer = string | { limit: true };
class Tool implements ProviderAdapter {
  asked: { model: string | null; effort: string | null; text: string; request: ChatRequest }[] = [];
  constructor(readonly id: ProviderId, private readonly models: string[], public script: (prompt: string) => Answer = () => "Hi") {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id === "claude" ? "Claude Code" : this.id, installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: this.models.map((id) => ({ id, label: id, isDefault: false, efforts: ["low", "high"] })), limits: [], problem: null } as ProviderStatus;
  }
  chat(request: ChatRequest) {
    this.asked.push({ model: request.model, effort: request.effort, text: request.text, request });
    const queue = new EventQueue<ChatEvent>();
    const answer = this.script(request.text);
    setTimeout(() => {
      if (typeof answer === "string") queue.push({ type: "completed", text: answer, usage: null, limits: [] });
      else queue.push({ type: "failed", reason: "usage_limit", message: "You've hit your usage limit.", text: "" });
      queue.end();
    }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

describe("the setting", () => {
  it("is checked, never turns off Auto or Default, and switches one model at a time", () => {
    expect(parseModelsOff({ claude: ["haiku", "auto", "default", "haiku", "../x y"], bash: ["x"], codex: [] })).toEqual({ claude: ["haiku"] });
    expect(parseModelsOff("x")).toEqual({});
    const off = switchModel({}, "claude", "haiku", false);
    expect(off).toEqual({ claude: ["haiku"] });
    expect(isModelOff(off, "claude", "haiku")).toBe(true);
    expect(isModelOff(off, "claude", "auto")).toBe(false);
    expect(switchModel(off, "claude", "haiku", true)).toEqual({});
    expect(allModelsOff({ claude: ["opus", "haiku"] }, "claude", [{ id: "default" }, { id: "opus" }, { id: "haiku" }])).toBe(true);
    expect(allModelsOff({ claude: ["haiku"] }, "claude", [{ id: "default" }, { id: "opus" }, { id: "haiku" }])).toBe(false);
  });
  it("keeps a model that is off out of Auto, and an AI with every model off out entirely", () => {
    const statuses = [{ provider: "claude", models: [{ id: "opus" }, { id: "haiku" }] }, { provider: "codex", models: [{ id: "gpt-x" }] }];
    expect(statusesWithModelsOff(statuses, { claude: ["haiku"] }).map((s) => [s.provider, s.models.map((m) => m.id)])).toEqual([["claude", ["opus"]], ["codex", ["gpt-x"]]]);
    expect(statusesWithModelsOff(statuses, { claude: ["haiku", "opus"] }).map((s) => s.provider)).toEqual(["codex"]);
  });
});

describe("the team engine", () => {
  const plan = { goal: "A page", tasks: [{ id: "t1", title: "Page", role: "Builder", goal: "Write the page", dependsOn: [], deliverables: ["index.html"] }] };
  const bea = { id: "b1", name: "Bea", role: "Builder", priority: 1, tool: "claude", model: "haiku", effort: null, models: ["opus", "sonnet", "haiku"] };
  const service = () => new TeamService({ claude: new Tool("claude", []), codex: new Tool("codex", []) } as never, () => dir, () => dir);
  const toolModels = { claude: [{ id: "opus", efforts: [] }, { id: "sonnet", efforts: [] }, { id: "haiku", efforts: [] }] };

  it("routing and the per-request model choice skip a model that is off; the setting is per project", () => {
    const s = service();
    const a = s.prepare({ runId: "run-1", projectId: "pa", plan, agents: [bea], routing: "automatic", toolModels, modelsOff: { claude: ["haiku"] } });
    expect(a.agents[0]).toMatchObject({ model: null, models: ["opus", "sonnet"] });
    expect(a.toolModels?.claude?.map((m) => m.id)).toEqual(["opus", "sonnet"]);
    // Another project has Haiku on.
    const b = s.prepare({ runId: "run-2", projectId: "pb", plan, agents: [bea], routing: "automatic", toolModels });
    expect(b.agents[0]).toMatchObject({ model: "haiku", models: ["opus", "sonnet", "haiku"] });
    expect(b.toolModels?.claude?.map((m) => m.id)).toEqual(["opus", "sonnet", "haiku"]);
    // A later message from the window without the setting keeps the project's last one.
    expect(s.prepare({ runId: "run-3", projectId: "pa", plan, agents: [bea], routing: "automatic", toolModels }).agents[0]!.model).toBeNull();
  });

  it("a run never sends a model that is off, also when the Manager named it for the task", async () => {
    const off = { claude: ["haiku"] };
    const claude = new Tool("claude", [], (p) => (p.includes("<orqestra-review>") || /review/i.test(p.slice(0, 200)) ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : 'Done.\n<orqestra-file path="index.html">\n<h1>x</h1>\n</orqestra-file>'));
    const named = parsePlan({ ...plan, tasks: [{ ...plan.tasks[0], model: "haiku" }] }, ["Builder", "Reviewer"]);
    const agents = [agentWithModelsOff(bea as TeamAgent, off), agentWithModelsOff({ id: "r1", name: "Rae", role: "Reviewer", priority: 1, tool: "claude", model: "haiku", effort: null, models: ["opus", "haiku"] } as TeamAgent, off)];
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: named, agents, adapters: { claude } as never, workspace: dir, cwd: dir, emit: (e) => void events.push(e), limits: { maxParallel: 1 }, routing: "automatic", toolModels: { claude: toolModels.claude.filter((m) => m.id !== "haiku") } }).start();
    expect(claude.asked.length).toBeGreaterThan(0);
    expect(claude.asked.map((a) => a.model)).not.toContain("haiku");
  });

  it("a backup whose AI has every model off is skipped", async () => {
    const off = { claude: ["opus", "sonnet", "haiku"] };
    const codex = new Tool("codex", [], () => ({ limit: true }));
    const claude = new Tool("claude", [], () => 'Done.\n<orqestra-file path="index.html">\n<h1>x</h1>\n</orqestra-file>');
    const primary: TeamAgent = { id: "b1", name: "Bea", role: "Builder", priority: 1, tool: "codex", model: "gpt-x", effort: null, backups: ["b2"], backupMode: "auto" };
    const cleo = agentWithModelsOff({ id: "b2", name: "Cleo", role: "Builder", priority: 2, tool: "claude", model: "opus", effort: null, models: ["opus", "sonnet", "haiku"] } as TeamAgent, off);
    expect(cleo.ready).toBe(false);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: parsePlan(plan, ["Builder"]), agents: [primary, cleo], adapters: { codex, claude } as never, workspace: dir, cwd: dir, emit: (e) => void events.push(e), limits: { maxParallel: 1 } }).start();
    expect(claude.asked).toHaveLength(0);
    const last = events.filter((e): e is Extract<TeamEvent, { type: "task" }> => e.type === "task" && e.taskId === "t1").at(-1)!;
    expect(last.status).toBe("failed");
    expect(last.reason?.detail).toMatch(/Cleo is not ready/);
  });
});

const valid = { requestId: "req-00001", projectId: "p1", provider: "claude", model: "haiku", effort: null, history: [], text: "Hej" };
async function chat(tools: Tool[], payload: Record<string, unknown>) {
  const service = new ChatService(Object.fromEntries(tools.map((t) => [t.id, t])) as never, () => dir);
  await service.providers(true);
  await new Promise<void>((resolve) => service.start({ ...valid, ...payload }, (_id, e) => { if (e.type === "completed" || e.type === "failed") resolve(); }));
}

describe("the chat", () => {
  it("never answers with a model that is off: a pick falls back to that AI's Auto, and Auto skips it", async () => {
    const claude = new Tool("claude", ["sonnet", "haiku"]);
    await chat([claude, new Tool("codex", ["gpt-x"])], { modelsOff: { claude: ["haiku"] } });
    expect(claude.asked[0]!.model).toBe("sonnet");
    await chat([claude, new Tool("codex", ["gpt-x"])], { requestId: "req-00002", model: "auto", modelsOff: { claude: ["haiku"] } });
    expect(claude.asked[1]!.model).toBe("sonnet");
    // The same model is used in a project where it is on.
    await chat([claude, new Tool("codex", ["gpt-x"])], { requestId: "req-00003", projectId: "p2" });
    expect(claude.asked[2]!.model).toBe("haiku");
  });

  it("the top Auto never picks an AI whose models are all off", async () => {
    const claude = new Tool("claude", ["sonnet", "haiku"]);
    const codex = new Tool("codex", ["gpt-x"]);
    await chat([claude, codex], { provider: "auto", model: "auto", text: "Write an essay about the sea", modelsOff: { claude: ["sonnet", "haiku"] } });
    expect(claude.asked).toHaveLength(0);
    expect(codex.asked).toHaveLength(1);
  });
});

describe("a saved agent in the chat", () => {
  const profile = { id: "agent-fe1", name: "Font End Builder", role: "Developer", agent: { tool: "claude", model: "opus", effort: "high" }, instructions: "Use plain CSS. Keep pages small.", createdAt: "", updatedAt: "" };
  const skill = { id: "landing-page", name: "Landing page", description: "How we build landing pages" };
  function stores() {
    useProfileStore({ get: (key: string | undefined) => (key === profile.id ? profile : null) } as never);
    useSkillStore({ allowedFor: (key: string | undefined) => (key === profile.id ? [skill] : []), hasInstructions: () => true, get: (id: string) => (id === skill.id ? { record: { name: skill.name }, instructions: "Hero first, then three features." } : null) } as never);
  }

  it("answers with its model and effort, and its role, instructions and skill list are in the prompt, as in a team run", async () => {
    stores();
    const claude = new Tool("claude", ["opus", "sonnet"]);
    await chat([claude, new Tool("codex", ["gpt-x"])], { model: "opus", effort: "high", agent: { key: profile.id }, team: [{ name: "Lead", role: "Developer", ready: true }], text: "Hej" });
    const asked = claude.asked[0]!;
    expect(asked).toMatchObject({ model: "opus", effort: "high" });
    const agentPart = asked.request.agent!;
    expect(agentPart).toContain("You are Font End Builder, the Developer");
    // The same standing-instructions text the engine gives the agent in a team run.
    expect(agentPart).toContain(instructionsText({ id: profile.id, name: profile.name, role: profile.role, instructions: profile.instructions })[0]);
    expect(agentPart).toContain("- Landing page (/landing-page): How we build landing pages");
    // The skill's full text only when the message needs it.
    expect(agentPart).not.toContain("Hero first");
    // It answers itself: no Manager team for this message, and the prompt opens with the agent.
    expect(asked.request.team).toBeUndefined();
    const prompt = buildPrompt(asked.request.history, asked.request.text, asked.request.team, null, "auto", [], undefined, false, asked.request);
    expect(prompt.startsWith("You are Font End Builder")).toBe(true);
    expect(prompt).not.toContain("You are the Manager in 0rqestra");
  });

  it("loads a skill's full text when the message needs it, and keeps the earlier messages after a switch", async () => {
    stores();
    const claude = new Tool("claude", ["opus"]);
    const history = [{ role: "user", text: "Plan a site" }, { role: "assistant", text: "Here is a plan from the Manager." }];
    await chat([claude, new Tool("codex", ["gpt-x"])], { model: "opus", agent: { key: profile.id }, history, text: "Now build the landing page" });
    const asked = claude.asked[0]!;
    expect(asked.request.agent).toContain("Skills for this task (follow them):\n### Skill: Landing page\nHero first, then three features.");
    expect(asked.request.history).toEqual(history);
    expect(buildPrompt(asked.request.history, asked.request.text, undefined, null, "auto", [], undefined, false, asked.request)).toContain("Here is a plan from the Manager.");
  });

  it("a deleted agent adds nothing to the prompt", async () => {
    useProfileStore({ get: () => null } as never);
    const claude = new Tool("claude", ["opus"]);
    await chat([claude, new Tool("codex", ["gpt-x"])], { model: "auto", agent: { key: "agent-gone" } });
    expect(claude.asked[0]!.request.agent).toBeUndefined();
  });
});
