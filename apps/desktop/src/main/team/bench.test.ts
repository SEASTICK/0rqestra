// The benchmark's headless entry (bench.ts), with scripted fakes only: no network, no keys, no paid calls. It plans,
// builds the team the window would, runs two builders on different tools with cross-review, re-plans a part that
// failed review, and reports the timeline, reviews and usage per provider.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { runBench, timelineStats, type WindowHelpers } from "./bench.js";
// @ts-expect-error The window's code is plain JavaScript.
import * as ui from "../../ui/live-chat.mjs";

let dir: string;
let cwd: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-")); cwd = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-cwd-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); });

class Scripted implements ProviderAdapter {
  prompts: string[] = [];
  models: (string | null | undefined)[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string) => string | "hang", private readonly ms = 15) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.prompts.push(request.text);
    this.models.push(request.model);
    const queue = new EventQueue<ChatEvent>();
    const text = this.answer(request.text);
    if (text !== "hang") setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 20 }, limits: [] }); queue.end(); }, this.ms);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const status = (provider: "claude" | "codex"): ProviderStatus => ({ provider, name: provider === "claude" ? "Claude Code" : "Codex", installed: true, version: "1", signedIn: true, plan: "max", subscription: true, models: [{ id: "default", label: "Default", efforts: [], isDefault: true }], limits: [], problem: null });

const planText = (tasks: unknown[]) => `A plan.\n<orqestra-plan>\n${JSON.stringify({ goal: "Hello API", team: [{ role: "Developer", name: "Builder", why: "Builds it" }], tasks })}\n</orqestra-plan>`;
const firstPlan = planText([
  { id: "api", title: "API", role: "Developer", requires: ["code"], goal: "The server", dependsOn: [], deliverables: ["src/server.ts"] },
  { id: "page", title: "Page", role: "Developer", requires: ["code"], goal: "The page", dependsOn: [], deliverables: ["public/index.html"] },
]);
const secondPlan = planText([{ id: "api2", title: "API", role: "Developer", requires: ["code"], goal: "The server, fixed", dependsOn: [], deliverables: ["src/server.ts"] }]);
const isPlanner = (p: string) => p.includes("the Planner in a team");
const isReview = (p: string) => p.includes("Review another agent's work");
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const reject = '<orqestra-review>{"approved": false, "problems": ["Validation missing"]}</orqestra-review>';
const file = (p: string) => (p.includes("Deliver exactly these files: src/server.ts") ? `Done.\n<orqestra-file path="src/server.ts">\nexport {};\n</orqestra-file>` : `Done.\n<orqestra-file path="public/index.html">\n<h1>hi</h1>\n</orqestra-file>`);

describe("bench entry (fakes)", () => {
  it("plans, runs two builders on different tools with cross-review, re-plans what failed, and reports it", async () => {
    let plans = 0;
    const answer = (p: string) => {
      if (isPlanner(p)) return ++plans === 1 ? firstPlan : secondPlan;
      if (isReview(p)) return plans === 1 && p.includes("src/server.ts") ? reject : approve;
      return file(p);
    };
    const claude = new Scripted("claude", answer, 30), codex = new Scripted("codex", answer, 30);
    const seen: string[] = [];
    const result = await runBench({ brief: "Build a hello API.", workspace: dir, cwd, adapters: { claude, codex }, statuses: [status("claude"), status("codex")], ui: ui as WindowHelpers, models: { claude: "claude-opus-5-5" }, mode: "team", onEvent: (e) => { seen.push(e.kind); } });
    expect(result.status, result.why).toBe("done");
    expect(result.rounds).toBe(2);
    expect(result.replans).toBe(1);
    expect(fs.existsSync(path.join(dir, "src/server.ts"))).toBe(true);
    // Both tools built something, and every Claude call ran on the chosen model.
    const builders = new Set(result.calls.filter((c) => c.kind === "worker").map((c) => c.tool));
    expect([...builders].sort()).toEqual(["claude", "codex"]);
    // An agent seated on another AI runs on that AI's default model (runner seat()); the bench CLI makes that default the same model.
    expect(claude.models[0]).toBe("claude-opus-5-5");
    expect(claude.models.every((m) => m === "claude-opus-5-5" || m === null)).toBe(true);
    expect(result.team.some((a) => a.role === "Code Reviewer")).toBe(true);
    // The rejected part was caught by review and counted.
    expect(result.reviews.rejected).toBeGreaterThanOrEqual(1);
    expect(result.reviews.problems).toContain("Validation missing");
    // Usage per provider, the planner included, and a timeline where the two builders overlapped.
    expect(result.byTool.claude!.calls + result.byTool.codex!.calls).toBe(result.calls.length);
    expect(result.calls.filter((c) => c.kind === "planner")).toHaveLength(2);
    expect(result.timeline.peak).toBeGreaterThanOrEqual(2);
    expect(result.timeline.savedMs).toBeGreaterThan(0);
    expect(result.firstFileMs).not.toBeNull();
    expect(seen).toContain("replan");
  });

  it("runs Claude only when only Claude is connected", async () => {
    const answer = (p: string) => (isPlanner(p) ? firstPlan : isReview(p) ? approve : file(p));
    const claude = new Scripted("claude", answer), codex = new Scripted("codex", answer);
    const result = await runBench({ brief: "Build a hello API.", workspace: dir, cwd, adapters: { claude, codex }, statuses: [status("claude")], ui: ui as WindowHelpers });
    expect(result.status).toBe("done");
    expect(codex.prompts).toHaveLength(0);
    expect(Object.keys(result.byTool)).toEqual(["claude"]);
  });

  it("stops at a cap and reports the run as stopped", async () => {
    const answer = (p: string) => (isPlanner(p) ? firstPlan : "hang");
    const claude = new Scripted("claude", answer), codex = new Scripted("codex", answer);
    const result = await runBench({ brief: "Build a hello API.", workspace: dir, cwd, adapters: { claude, codex }, statuses: [status("claude"), status("codex")], ui: ui as WindowHelpers, onEvent: (e) => (e.kind === "team" && e.event.type === "task" && e.event.status === "working" ? "time cap" : null) });
    expect(result.status).toBe("stopped");
    expect(result.why).toBe("time cap");
  });
});

describe("timeline", () => {
  it("measures overlap, idle time and the time saved by running side by side", () => {
    const t = timelineStats([{ startMs: 0, endMs: 10 }, { startMs: 5, endMs: 15 }, { startMs: 20, endMs: 30 }], 40);
    expect(t).toEqual({ wallMs: 40, busyMs: 25, idleMs: 15, parallelMs: 5, callMs: 30, savedMs: 5, peak: 2 });
    expect(timelineStats([], 7)).toMatchObject({ busyMs: 0, idleMs: 7, savedMs: 0, peak: 0 });
  });
});

describe("bench entry: the run's mode (step 4)", () => {
  it("records the mode each round ran in, auto by default", async () => {
    const answer = (p: string) => (isPlanner(p) ? firstPlan : isReview(p) ? approve : file(p));
    const claude = new Scripted("claude", answer), codex = new Scripted("codex", answer);
    const result = await runBench({ brief: "Build a hello API.", workspace: dir, cwd, adapters: { claude, codex }, statuses: [status("claude"), status("codex")], ui: ui as WindowHelpers });
    expect(result.modes.length).toBeGreaterThanOrEqual(1);
    expect(["solo", "team"]).toContain(result.modes[0]!.mode);
    expect(result.modes[0]!.source).toBe("auto");
  });
});
