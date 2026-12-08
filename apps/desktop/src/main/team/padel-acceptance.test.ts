// Release acceptance (issue #111), with scripted fakes only: no network, no keys, no paid calls. A padel booking
// site is built by two builders on different tools at the same time, each part is reviewed by another tool, a
// rejected part is fixed, a part that cannot be finished is never reported as done, the window re-plans the missing
// part within the same chain, and Pause and Stop hold.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
// The window's own bookkeeping: the same code turns the run's events into the card and decides on a re-plan.
// @ts-expect-error The window's code is plain JavaScript.
import { applyTeamEvent, autoRecovery, newTeamRun } from "../../ui/live-chat.mjs";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-padel-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Scripted implements ProviderAdapter {
  prompts: string[] = [];
  live = 0;
  maxLive = 0;
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string, n: number) => string | "hang", private readonly ms = 15) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    const n = this.prompts.length;
    const queue = new EventQueue<ChatEvent>();
    const text = this.answer(request.text, n);
    this.live += 1;
    this.maxLive = Math.max(this.maxLive, this.live);
    const done = () => { this.live -= 1; };
    if (text !== "hang") setTimeout(() => { done(); queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, this.ms);
    return { events: queue, stop: () => { done(); queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Planner", "Builder", "Code Reviewer"];
const padel = parsePlan({
  goal: "En bokningssida för padelbanor",
  tasks: [
    { id: "page", title: "Bokningssida", role: "Builder", goal: "Sidan med banor och tider", dependsOn: [], deliverables: ["index.html"] },
    { id: "logic", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka en tid", dependsOn: [], deliverables: ["booking.js"] },
    { id: "docs", title: "Instruktioner", role: "Builder", goal: "Hur man bokar", dependsOn: ["page", "logic"], deliverables: ["README.md"] },
  ],
}, roles);

const codexBuilder: TeamAgent = { id: "b1", name: "Builder A", role: "Builder", priority: 1, tool: "codex", model: null, effort: null };
const claudeBuilder: TeamAgent = { id: "b2", name: "Builder B", role: "Builder", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };

const file = (p: string, c: string) => `Klart.\n<orqestra-file path="${p}">\n${c}\n</orqestra-file>`;
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = (why: string) => `<orqestra-review>{"approved": false, "problems": ["${why}"]}</orqestra-review>`;
const isReview = (p: string) => p.includes("Review another agent's work");
const deliver = (p: string) => p.includes("Deliver exactly these files: index.html") ? file("index.html", "<h1>Padel</h1>")
  : p.includes("Deliver exactly these files: booking.js") ? file("booking.js", "export const book = (slot) => ({ ...slot, booked: true });")
  : file("README.md", "# Boka en bana");

async function runTeam(plan: typeof padel, codex: Scripted, claude: Scripted, control?: (team: TeamRun, events: TeamEvent[]) => Promise<void>) {
  const events: TeamEvent[] = [];
  const team = new TeamRun({ plan, agents: [codexBuilder, claudeBuilder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) });
  const done = team.start();
  if (control) await control(team, events);
  await done;
  // The window's card, built from the same events.
  let card = newTeamRun("run-1", plan, 0);
  for (const e of events) card = applyTeamEvent(card, e, 1);
  return { events, card, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("padel acceptance (fakes)", () => {
  it("builds the site with two AIs at once, reviews each part with the other tool, and finishes verified", async () => {
    const builderAnswer = (p: string) => (isReview(p) ? approve : deliver(p));
    const codex = new Scripted("codex", builderAnswer, 30);
    const claude = new Scripted("claude", builderAnswer, 30);
    const { events, card, finished } = await runTeam(padel, codex, claude);
    expect(finished.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "booking.js"), "utf8")).toContain("booked: true");
    expect(fs.existsSync(path.join(dir, "README.md"))).toBe(true);
    // The two independent parts ran at the same time, on different tools.
    const working = events.filter((e) => e.type === "task" && e.status === "working").map((e) => (e as { taskId: string }).taskId);
    expect(working.slice(0, 2).sort()).toEqual(["logic", "page"]);
    expect(codex.prompts.some((p) => !isReview(p))).toBe(true);
    expect(claude.prompts.some((p) => !isReview(p))).toBe(true);
    // Every part was reviewed, and the window has nothing left to re-plan.
    expect(card.tasks.every((t: { status: string }) => t.status === "done")).toBe(true);
    expect(autoRecovery(card)).toMatchObject({ replan: false, why: "done" });
  });

  it("sends a rejected part back, fixes it, and only then calls it done", async () => {
    let logicReviews = 0;
    const answer = (p: string) => {
      if (!isReview(p)) return deliver(p);
      if (p.includes("Bokningslogik")) { logicReviews += 1; return logicReviews === 1 ? reject("Avbokning saknas") : approve; }
      return approve;
    };
    const codex = new Scripted("codex", answer), claude = new Scripted("claude", answer);
    const { finished } = await runTeam(padel, codex, claude);
    expect([...codex.prompts, ...claude.prompts].some((p) => p.includes("Fix these problems:\n- Avbokning saknas"))).toBe(true);
    expect(finished.status).toBe("done");
    expect(logicReviews).toBeGreaterThanOrEqual(2);
  });

  it("never reports a part it could not finish as done, and the window re-plans just that part within the chain", async () => {
    const answer = (p: string) => (isReview(p) ? (p.includes("Bokningslogik") ? reject("Dubbelbokning är möjlig") : approve) : deliver(p));
    const first = await runTeam(padel, new Scripted("codex", answer), new Scripted("claude", answer));
    expect(first.finished.status).toBe("failed");
    expect(first.card.tasks.find((t: { id: string }) => t.id === "logic").status).toBe("failed");
    expect(first.card.tasks.find((t: { id: string }) => t.id === "docs").status).toBe("blocked");
    expect(first.finished.summary).not.toMatch(/^All /);
    const next = autoRecovery(first.card);
    expect(next.replan).toBe(true);
    expect(next.requirements.map((r: { title: string }) => r.title)).toContain("Bokningslogik");
    expect(next.chain).toMatchObject({ replans: 1 });
    // The re-plan (here written by hand, as the Planner would) builds only what is missing, and is reviewed again.
    const fixed = parsePlan({ goal: padel.goal, tasks: [
      { id: "logic2", title: "Bokningslogik", role: "Builder", goal: "Boka och avboka utan dubbelbokning", dependsOn: [], deliverables: ["booking.js"] },
      { id: "docs2", title: "Instruktioner", role: "Builder", goal: "Hur man bokar", dependsOn: ["logic2"], deliverables: ["README.md"] },
    ] }, roles);
    const good = (p: string) => (isReview(p) ? approve : deliver(p));
    const second = await runTeam(fixed, new Scripted("codex", good), new Scripted("claude", good));
    expect(second.finished.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "index.html"), "utf8")).toBe("<h1>Padel</h1>");
  });

  it("starts nothing new while paused, continues on Resume, and Stop ends it without success", async () => {
    const answer = (p: string) => (isReview(p) ? approve : deliver(p));
    const codex = new Scripted("codex", answer, 40), claude = new Scripted("claude", answer, 40);
    const { finished } = await runTeam(padel, codex, claude, async (team) => {
      await new Promise((r) => setTimeout(r, 5));
      expect(team.pause()).toBe(true);
      const before = codex.prompts.length + claude.prompts.length;
      await new Promise((r) => setTimeout(r, 150));
      expect(codex.prompts.length + claude.prompts.length).toBe(before);
      expect(team.resume()).toBe(true);
    });
    expect(finished.status).toBe("done");

    const hang = new Scripted("codex", () => "hang"), hang2 = new Scripted("claude", () => "hang");
    const stopped = await runTeam(padel, hang, hang2, async (team) => {
      await new Promise((r) => setTimeout(r, 20));
      team.stop();
    });
    expect(stopped.finished.status).toBe("stopped");
    expect(autoRecovery(stopped.card)).toMatchObject({ replan: false, why: "stopped" });
  });
});
