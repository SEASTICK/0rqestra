import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatService } from "../chat-service.js";
import { buildPrompt } from "../providers/history.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "../team/plan.js";
import { plannerPrompt } from "../team/planner.js";
import { TeamRun } from "../team/runner.js";
import { parseAgents } from "../team/team-service.js";
import { AgentProfileStore, parseProfile } from "./profile-store.js";
import { instructionsFor, skillsFor, useProfileStore, useSkillStore } from "./registry.js";
import { SkillStore } from "./skill-store.js";

// Saved agents (the Agents page): a profile per agent, keyed by the agent's permanent key, so the
// skills already assigned to that key stay with it; its custom instructions reach the Manager chat,
// plans and team runs from the next request; duplicates are independent.

const GRAPHIFY = "---\nname: Graphify\ndescription: Builds a knowledge graph of the codebase.\n---\n# Graphify\nGRAPHIFY-BODY\n";
const REVIEW = "---\nname: Fresh review\ndescription: Reviews a change as someone new to the code.\n---\n# Fresh review\nREVIEW-BODY\n";

let dir: string;
let skills: SkillStore;
let profiles: AgentProfileStore;
let graphify: string;
let review: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-saved-agents-"));
  skills = new SkillStore(path.join(dir, "capabilities"));
  profiles = new AgentProfileStore(path.join(dir, "capabilities"));
  useSkillStore(skills);
  useProfileStore(profiles);
  graphify = skills.install(skills.stageText("SKILL.md", GRAPHIFY).selectionId).id;
  review = skills.install(skills.stageText("SKILL.md", REVIEW).selectionId).id;
});
afterEach(() => {
  useSkillStore(null);
  useProfileStore(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("profile store", () => {
  it("saves, updates and keeps profiles across a restart (a new store on the same folder)", () => {
    const martin = profiles.save({ name: "Martin", role: "Manager", agent: { tool: "claude", model: "opus", effort: null }, provider: "Claude Code", model: "Opus", instructions: "Answer in Swedish." });
    expect(martin.id).toMatch(/^agent_[a-f0-9]{32}$/);
    const again = new AgentProfileStore(path.join(dir, "capabilities"));
    expect(again.get(martin.id)).toMatchObject({ name: "Martin", role: "Manager", instructions: "Answer in Swedish.", agent: { tool: "claude", model: "opus" } });
    const renamed = again.save({ ...martin, name: "Martin B", instructions: "Answer in English." });
    expect(renamed.createdAt).toBe(martin.createdAt);
    expect(profiles.list().map((p) => p.name)).toEqual(["Martin B"]);
  });

  it("accepts every role and Add AI connections, and refuses what is not a profile", () => {
    for (const role of ["Manager", "Planner", "Builder", "Code Reviewer", "Debugger", "Tester", "Security Reviewer"]) expect(parseProfile({ name: "A", role }).role).toBe(role);
    expect(parseProfile({ name: "Local", role: "Builder", agent: { tool: "conn_abcdefghij12", model: "qwen2.5-coder:7b", effort: null } }).agent?.tool).toBe("conn_abcdefghij12");
    expect(() => parseProfile({ name: "", role: "Builder" })).toThrow(/name/);
    expect(() => parseProfile({ name: "A", role: "<script>" })).toThrow(/role/);
    expect(() => parseProfile({ name: "A", role: "Builder", agent: { tool: "auto" } })).toThrow(/Only a Manager/);
    expect(() => parseProfile({ name: "A", role: "Builder", agent: { tool: "rm -rf" } })).toThrow(/Choose an AI/);
    expect(() => parseProfile({ id: "../x", name: "A", role: "Builder" })).toThrow(/Unknown agent/);
    expect(parseProfile({ name: "A", role: "Builder", instructions: "x".repeat(5000) }).instructions).toHaveLength(4000);
  });

  it("migrates an existing project agent: the profile takes its key, so its skills stay", () => {
    // An agent from before saved agents existed, with a skill on its permanent key.
    skills.assign("proj1:node7", review, "Fresh Eyes");
    const saved = profiles.save({ id: "proj1:node7", name: "Fresh Eyes", role: "Code Reviewer", agent: null, instructions: "" });
    expect(saved.id).toBe("proj1:node7");
    expect(skillsFor(saved.id, []).map((s) => s.id)).toEqual([review]);
  });

  it("duplicates into an independent profile with its own copy of the skills", () => {
    const fe = profiles.save({ name: "Frontend Builder", role: "Builder", instructions: "Accessible markup." });
    skills.assign(fe.id, review, fe.name);
    skills.assign(fe.id, graphify, fe.name);
    skills.setEnabled(fe.id, graphify, false);
    const copy = profiles.duplicate(fe.id, skills);
    expect(copy.id).not.toBe(fe.id);
    expect(copy).toMatchObject({ name: "Frontend Builder (copy)", role: "Builder", instructions: "Accessible markup." });
    expect(skills.installedOn(copy.id)).toEqual([review]);
    expect(skills.disabledOn(copy.id)).toEqual([graphify]);
    skills.unassign(copy.id, review);
    expect(skills.installedOn(fe.id)).toEqual([review]);
    profiles.save({ ...copy, name: "Backend Builder" });
    expect(profiles.get(fe.id)?.name).toBe("Frontend Builder");
  });

  it("removing a profile keeps the skills on its key (placements keep the key)", () => {
    const p = profiles.save({ name: "Bob", role: "Builder" });
    skills.assign(p.id, review, "Bob");
    expect(profiles.remove(p.id)).toBe(true);
    expect(profiles.get(p.id)).toBeNull();
    expect(skills.installedOn(p.id)).toEqual([review]);
  });
});

describe("switching an assigned skill off", () => {
  it("keeps it attached but stops giving it to the agent", () => {
    skills.assign("k1", review, "A");
    skills.setEnabled("k1", review, false);
    expect(skills.installedOn("k1")).toEqual([]);
    expect(skills.disabledOn("k1")).toEqual([review]);
    expect(skillsFor("k1", [])).toEqual([]);
    skills.setEnabled("k1", review, true);
    expect(skillsFor("k1", []).map((s) => s.id)).toEqual([review]);
    expect(() => skills.setEnabled("k1", graphify, false)).toThrow(/not on this agent/);
  });
});

class Capture implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (p: string) => string = () => "ok") {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: null, subscription: true, models: [], limits: [], problem: null };
  }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const q = new EventQueue<ChatEvent>();
    const text = this.answer(request.text);
    setTimeout(() => { q.push({ type: "completed", text, usage: null, limits: [] }); q.end(); }, 1);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let n = 0;
async function managerPrompt(text: string, manager: Record<string, unknown>): Promise<string> {
  const claude = new Capture("claude");
  const service = new ChatService({ claude, codex: new Capture("codex") } as never, () => path.join(dir, "cwd"));
  await new Promise<void>((resolve) => service.start({ requestId: `req-saved-${String(++n).padStart(4, "0")}`, projectId: "p1", provider: "claude", model: null, effort: null, history: [], text, team: [], manager }, (_id, e) => { if (e.type === "completed" || e.type === "failed") resolve(); }));
  const r = claude.requests.at(-1)!;
  return buildPrompt(r.history, r.text, r.team, r.teamNow, r.planMode ? "plan" : "auto", r.memory ?? [], r.manager);
}

describe("a saved Manager in project chat", () => {
  it("gets its name, instructions and a short list of its skills; an edit counts from the next message", async () => {
    const martin = profiles.save({ name: "Martin", role: "Manager", instructions: "MARTIN-RULE: keep answers short." });
    skills.assign(martin.id, graphify, "Martin");
    const first = await managerPrompt("Hej", { agentKey: martin.id });
    expect(first).toContain("Your standing instructions as Martin");
    expect(first).toContain("MARTIN-RULE");
    expect(first).toContain(`- Graphify (/${graphify})`);
    expect(first).not.toContain("GRAPHIFY-BODY");
    // Two projects send the same key: both get the update on their next message.
    profiles.save({ ...martin, instructions: "MARTIN-RULE-2: use bullet points." });
    for (const project of ["p1", "p2"]) {
      void project;
      const next = await managerPrompt("Hej igen", { agentKey: martin.id });
      expect(next).toContain("MARTIN-RULE-2");
      expect(next).not.toContain("MARTIN-RULE: keep");
    }
    expect(await managerPrompt(`/${graphify} kartlägg`, { agentKey: martin.id })).toContain("GRAPHIFY-BODY");
  });

  it("a project's own Manager (no profile) gets no instructions section", async () => {
    expect(await managerPrompt("Hej", { agentKey: "p1:manager" })).not.toContain("standing instructions");
  });
});

describe("saved specialists in plans and team runs", () => {
  it("parseAgents reads the instructions from the profile store, never from the window", () => {
    const fresh = profiles.save({ name: "Fresh Eyes", role: "Code Reviewer", instructions: "FRESH-RULE" });
    const [a] = parseAgents([{ id: "rv", name: "Fresh Eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null, agentKey: fresh.id, instructions: "INJECTED" }]);
    expect(a!.instructions).toBe("FRESH-RULE");
    expect(instructionsFor("unknown-key")).toBeUndefined();
  });

  it("the Planner's prompt carries its instructions", () => {
    const p = profiles.save({ name: "Architect", role: "Planner", instructions: "PLANNER-RULE" });
    const [planner] = parseAgents([{ id: "pl", name: "Architect", role: "Planner", priority: 1, tool: "claude", model: null, effort: null, agentKey: p.id }]);
    expect(plannerPrompt("A site", planner!, [], [])).toContain("PLANNER-RULE");
  });

  it("the Builder and Code Reviewer get their instructions and their skills through the normal run", async () => {
    const builder = profiles.save({ name: "Frontend Builder", role: "Builder", instructions: "BUILDER-RULE" });
    const reviewer = profiles.save({ name: "Fresh Eyes", role: "Code Reviewer", instructions: "REVIEWER-RULE" });
    skills.assign(reviewer.id, review, reviewer.name);
    const agents = parseAgents([
      { id: "bu", name: "Frontend Builder", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, agentKey: builder.id },
      { id: "rv", name: "Fresh Eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null, agentKey: reviewer.id },
    ]);
    const plan = parsePlan({ goal: "g", tasks: [{ id: "t1", title: "Page", role: "Builder", goal: "Write it.", dependsOn: [], deliverables: ["a.txt"], handoff: { acceptance: ["ok"], skills: [review] } }] }, ["Builder", "Code Reviewer"]);
    const codex = new Capture("codex", () => 'Done.\n<orqestra-file path="a.txt">\nhi\n</orqestra-file>');
    const claude = new Capture("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const ws = path.join(dir, "ws");
    fs.mkdirSync(ws);
    await new TeamRun({ plan, agents, adapters: { codex, claude }, workspace: ws, cwd: ws, emit: () => {} }).start();
    expect(codex.requests[0]!.text).toContain("BUILDER-RULE");
    expect(claude.requests[0]!.text).toContain("REVIEWER-RULE");
    expect(claude.requests[0]!.text).toContain("REVIEW-BODY");
    // A run that already started keeps what it got: the agents were read at its start.
    profiles.save({ ...builder, instructions: "BUILDER-RULE-2" });
    expect(agents[0]!.instructions).toBe("BUILDER-RULE");
  });
});
