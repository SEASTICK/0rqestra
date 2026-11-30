import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamEvent } from "./runner.js";
import { parseAgents } from "./team-service.js";

// A tool whose answer depends on the prompt: the author writes the report, a reviewer approves or not.
class Tool implements ProviderAdapter {
  prompts: string[] = [];
  starts: number[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string, n: number) => string, private readonly delay = 20) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    this.starts.push(Date.now());
    const q = new EventQueue<ChatEvent>();
    const text = this.answer(request.text, this.prompts.length);
    setTimeout(() => { q.push({ type: "completed", text, usage: null, limits: [] }); q.end(); }, this.delay);
    return { events: q, stop: () => { q.push({ type: "cancelled", text: "" }); q.end(); } };
  }
}

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-panel-")); fs.mkdirSync(path.join(dir, "ws")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const isReview = (p: string) => /<orqestra-review>/.test(p) && !/<orqestra-file/.test(p) && /review/i.test(p.slice(0, 400));
const report = (version: string) => `Done.\n<orqestra-file path="rapport.md">\n# Rapport\n${version}\n</orqestra-file>`;
const verdict = (ok: boolean, problem = "") => `<orqestra-review>${JSON.stringify({ approved: ok, problems: ok ? [] : [problem] })}</orqestra-review>`;

describe("panel review: every connected AI reviews at once until all approve", () => {
  it("asks Claude, Codex and Gemini together, sends the author all their points, and finishes when all approve", async () => {
    // Codex writes. Claude approves at once; Gemini wants a source list first; the Codex reviewer approves.
    const codex = new Tool("codex", (p, n) => (isReview(p) ? verdict(true) : report(n > 1 ? "v2 med källor" : "v1")));
    const claude = new Tool("claude", () => verdict(true));
    const gemini = new Tool("gemini", (p) => verdict(/v2 med källor/.test(p), "Källförteckning saknas."));
    const agents = parseAgents([
      { id: "w", name: "Writer", role: "Builder", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ]);
    const plan = parsePlan({ goal: "Rapport", tasks: [{ id: "t1", title: "Skriv rapporten", role: "Builder", goal: "Skriv rapport.md.", dependsOn: [], deliverables: ["rapport.md"], panel: true }] }, ["Builder", "Code Reviewer"]);
    expect(plan.tasks[0]!.panel).toBe(true);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, adapters: { codex, claude, gemini }, workspace: path.join(dir, "ws"), cwd: dir, emit: (e) => void events.push(e), panelTools: ["claude", "codex", "gemini"] }).start();
    const reviews = events.filter((e) => e.type === "review") as Extract<TeamEvent, { type: "review" }>[];
    // Round 1: three reviews, one against. Round 2: three reviews, all for.
    expect(reviews).toHaveLength(6);
    expect(reviews.slice(0, 3).filter((r) => !r.approved).map((r) => r.reviewerId)).toEqual(["panel-gemini"]);
    expect(reviews.slice(3).every((r) => r.approved)).toBe(true);
    // The author's second prompt carries Gemini's point, named.
    const fix = codex.prompts.filter((p) => !isReview(p))[1]!;
    expect(fix).toContain("Gemini reviewer: Källförteckning saknas.");
    // The three reviews of a round started together, not one after another.
    const firstRound = [claude.starts[0]!, gemini.starts[0]!, codex.starts[1]!];
    expect(Math.max(...firstRound) - Math.min(...firstRound)).toBeLessThan(15);
    const done = events.filter((e) => e.type === "task" && (e as { status: string }).status === "done").at(-1) as { note?: string };
    expect(done.note).toMatch(/Approved by all 3 reviewers/);
    expect(fs.readFileSync(path.join(dir, "ws", "rapport.md"), "utf8")).toContain("v2 med källor");
  });

  it("keeps the usual single reviewer for a task without panel", async () => {
    const codex = new Tool("codex", () => "Done.\n<orqestra-file path=\"a.md\">\nx\n</orqestra-file>");
    const claude = new Tool("claude", () => verdict(true));
    const agents = parseAgents([
      { id: "w", name: "Writer", role: "Builder", priority: 1, tool: "codex", model: null, effort: null },
      { id: "r", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null },
    ]);
    const plan = parsePlan({ goal: "x", tasks: [{ id: "t1", title: "x", role: "Builder", goal: "x", dependsOn: [], deliverables: ["a.md"] }] }, ["Builder", "Code Reviewer"]);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, adapters: { codex, claude }, workspace: path.join(dir, "ws"), cwd: dir, emit: (e) => void events.push(e), panelTools: ["claude", "codex", "gemini"] }).start();
    expect(events.filter((e) => e.type === "review")).toHaveLength(1);
  });
});
