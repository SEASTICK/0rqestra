// Prompt order for the providers' prompt cache (engine speed-up, fix 2): what is the same on every request of one role
// (fixed rules, answer format, project goal) goes first, and only what this request is about comes after it. Scripted
// fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { claudeArgs } from "../providers/claude-code.js";
import { parsePlan } from "./plan.js";
import { plannerPromptParts } from "./planner.js";
import { TeamRun, type TeamAgent } from "./runner.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-cache-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Recorder implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, readonly takesStable: boolean) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const all = `${request.stable ?? ""}\n${request.text}`;
    const queue = new EventQueue<ChatEvent>();
    const deliverable = /Deliver exactly these files: ([^\s,]+)/.exec(request.text)?.[1] ?? "x.js";
    const text = all.includes("Review another agent's work") ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : `Done.\n<orqestra-file path="${deliverable}">\nexport const x = 1;\n</orqestra-file>`;
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 5);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Planner", "Builder", "Code Reviewer"];
const plan = parsePlan({ goal: "A padel booking site", tasks: [
  { id: "api", title: "Booking API", role: "Builder", goal: "Book and cancel a slot.", dependsOn: [], deliverables: ["api.js"] },
  { id: "rules", title: "Booking rules", role: "Builder", goal: "No double booking.", dependsOn: [], deliverables: ["rules.js"] },
] }, roles);
const builderA: TeamAgent = { id: "b1", name: "Builder A", role: "Builder", priority: 1, tool: "claude", model: null, effort: null };
const builderB: TeamAgent = { id: "b2", name: "Builder B", role: "Builder", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null };

describe("prompt order for the cache", () => {
  it("sends the same fixed part on every request of one role, apart from what the request is about", async () => {
    const claude = new Recorder("claude", true), codex = new Recorder("codex", false);
    await new TeamRun({ plan, agents: [builderA, builderB, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: () => {} }).start();
    const work = claude.requests.filter((r) => !(r.stable ?? "").includes("Review another agent's work"));
    expect(work).toHaveLength(2);
    // Two different tasks on two different agents with the same role: an identical fixed part (a shared cache prefix).
    expect(work[0]!.stable).toBeTruthy();
    expect(work[0]!.stable).toBe(work[1]!.stable);
    // Nothing that changes per request is in it: no agent name, task, mission or file.
    for (const changing of ["Builder A", "Builder B", "Booking API", "Booking rules", "api.js", "rules.js"]) expect(work[0]!.stable).not.toContain(changing);
    expect(work[0]!.stable).toContain("<orqestra-file path=");
    expect(work[0]!.stable).toContain("Project goal: A padel booking site");
    // What the request is about is all in the text, and nothing of the fixed part is sent twice.
    expect(work.map((r) => /Your name in the team: (.+?)\./.exec(r.text)?.[1]).sort()).toEqual(["Builder A", "Builder B"]);
    expect(work.some((r) => r.text.includes("Booking API")) && work.some((r) => r.text.includes("Booking rules"))).toBe(true);
    expect(work[0]!.text).not.toContain(work[0]!.stable!.slice(0, 200));
  });

  it("gives an adapter that does not take the fixed part apart the whole prompt, the fixed part first", async () => {
    const claude = new Recorder("claude", true), codex = new Recorder("codex", false);
    await new TeamRun({ plan, agents: [builderA, builderB, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: () => {} }).start();
    const reviews = codex.requests;
    expect(reviews).toHaveLength(2);
    expect(reviews.every((r) => r.stable === undefined)).toBe(true);
    // The two reviews start with the same text (the reviewer's fixed rules), so a prefix cache reuses it.
    const common = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i += 1; return i; };
    const shared = common(reviews[0]!.text, reviews[1]!.text);
    expect(shared).toBeGreaterThan(800);
    expect(reviews[0]!.text.slice(0, shared)).toContain("Review another agent's work");
    expect(reviews[0]!.text.slice(0, shared)).toContain("<orqestra-review>");
    expect(reviews[0]!.text.indexOf("Your name in the team")).toBeGreaterThan(reviews[0]!.text.indexOf("<orqestra-review>"));
  });

  it("gives workers on different kinds of files (a page, a script) the same fixed part", async () => {
    const mixed = parsePlan({ goal: "A padel booking site", tasks: [
      { id: "page", title: "Page", role: "Builder", goal: "The page.", dependsOn: [], deliverables: ["index.html"] },
      { id: "logic", title: "Logic", role: "Builder", goal: "The rules.", dependsOn: [], deliverables: ["rules.js"] },
    ] }, roles);
    const claude = new Recorder("claude", true), codex = new Recorder("codex", false);
    await new TeamRun({ plan: mixed, agents: [builderA, builderB, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: () => {} }).start();
    const work = claude.requests.filter((r) => !(r.stable ?? "").includes("Review another agent's work"));
    expect(work).toHaveLength(2);
    expect(work[0]!.stable).toBe(work[1]!.stable);
    // The web rules still reach the page's agent, with its task.
    expect(work.find((r) => r.text.includes("index.html"))!.text).toContain("preview in the app");
  });

  it("puts the Planner's fixed rules first, and the brief, files and team after them", () => {
    const a = plannerPromptParts("Build a padel site.", { id: "p", name: "The architect", role: "Planner" }, [], []);
    const b = plannerPromptParts("Fix the booking page.", { id: "p2", name: "Planner 2", role: "Planner" }, [], ["index.html"]);
    expect(a.stable).toBe(b.stable);
    expect(a.stable).toContain("<orqestra-plan>");
    expect(a.stable).not.toContain("padel");
    expect(a.text).toContain("Build a padel site.");
  });

  it("hands Claude Code the fixed part as its system prompt, without the per-machine sections", () => {
    const args = claudeArgs("s.json", "claude-opus-5-5", false, false, false, "C:/x/stable.txt");
    expect(args).toEqual(expect.arrayContaining(["--append-system-prompt-file", "C:/x/stable.txt", "--exclude-dynamic-system-prompt-sections"]));
    expect(claudeArgs("s.json", null)).not.toContain("--append-system-prompt-file");
    // Working directly (its own tools and folder) never gets it.
    expect(claudeArgs("s.json", null, true)).not.toContain("--append-system-prompt-file");
  });
});
