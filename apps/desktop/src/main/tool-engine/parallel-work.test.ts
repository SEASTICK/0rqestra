// Parallel work in the Tool Engine (the chat with Orqestra AI, working directly, and the cloud worker): how many models
// actually work at the same time on a website job. Local only:
// a scripted fake AI with fixed delays, a temporary folder, no network, no keys, no cost.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assessTask } from "../intelligent-routing";
import { ToolEngine } from "./engine";
import type { OfferedModel } from "./router";
import type { ModelClient, ModelTurn, ToolCall, TurnRequest } from "./standard";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-par-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ABLE = { tools: true, vision: true, pdf: true, reasoning: true };
// Synthetic equal prices let the router spread work across comparable models without raising the cost.
const MODELS: OfferedModel[] = [
  { id: "claude-opus-5-5", abilities: ABLE, inputPrice: 3, outputPrice: 15 },
  { id: "gpt-6.2-astra", abilities: ABLE, inputPrice: 3, outputPrice: 15 },
  { id: "gemini-3.1-pro-preview", abilities: ABLE, inputPrice: 3, outputPrice: 15 },
];
let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `c${++n}`, name, arguments: JSON.stringify(args) });
const turn = (calls: ToolCall[]): ModelTurn => ({ text: "", toolCalls: calls, finish: calls.length ? "tool_calls" : "stop", usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0, chargedMicros: 2000, estimated: false } });

const WEBSITE = "Bygg en webbplats för en padelhall: backend med bokningar, design, frontend, undersidor, villkor och tester.";
const PARTS = [
  { title: "Backend", role: "Builder", areas: ["server"] },
  { title: "Design", role: "Designer", areas: ["styles"] },
  { title: "Frontend", role: "Builder", areas: ["web"] },
  { title: "Pages", role: "Builder", areas: ["pages"] },
  { title: "Terms and docs", role: "Writer", areas: ["docs"] },
] as const;
const STEP_MS = 40;

// A fake AI where every model turn takes STEP_MS; it records when each turn ran, per agent.
type Interval = { agent: string; model: string; start: number; end: number };
function website(intervals: Interval[], replies: string[]): ModelClient {
  const planned = [PARTS[0], { title: "Duplicate", role: "Builder", areas: ["server/api"] as const }, ...PARTS.slice(1)];
  const lead = [
    // The second request conflicts with Backend. Its rejection must leave room for the other parts.
    () => turn(planned.map((p) => call("delegate", { title: p.title, role: p.role, areas: [...p.areas], instructions: `Build ${p.title}.`, need: "standard" }))),
    () => turn([call("wait_for_agents", {})]),
    () => turn([call("finish", { status: "done", summary: "Website done." })]),
  ];
  let at = 0;
  const workerSteps = new Map<string, number>();
  return {
    name: "fake",
    async turn(r: TurnRequest) {
      const agent = r.metadata.agent ?? "?";
      const start = performance.now();
      await new Promise((d) => setTimeout(d, STEP_MS));
      intervals.push({ agent, model: r.model, start, end: performance.now() });
      for (let i = r.messages.length - 1; i >= 0 && r.messages[i]?.role === "tool"; i--) {
        const m = r.messages[i];
        if (m?.role === "tool") replies.push(m.content);
      }
      if (r.system.includes("lead engineer")) return (lead[at++] ?? (() => turn([call("finish", { status: "done", summary: "done" })])))();
      const step = workerSteps.get(agent) ?? 0;
      workerSteps.set(agent, step + 1);
      // More than one worker is a Builder. Use the actual assignment, not the first matching role.
      const part = PARTS.find((p) => r.messages.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes(`Build ${p.title}.`)));
      if (!part) throw new Error(`Missing assignment for ${agent}`);
      if (step === 0) {
        const own = call("write_file", { path: `${part.areas[0]}/output.txt`, content: part.title });
        return turn(part.title === "Backend" ? [call("write_file", { path: "styles/intrude.txt", content: "no" }), own] : [own]);
      }
      return turn([call("finish", { status: "done", summary: `${agent} done` })]);
    },
  };
}

function peak(intervals: { start: number; end: number }[]): number {
  const edges = intervals.flatMap((i) => [[i.start, 1], [i.end, -1]] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0, max = 0;
  for (const [, d] of edges) { now += d; max = Math.max(max, now); }
  return max;
}

async function measure(qualityFirst: boolean) {
  const intervals: Interval[] = [];
  const replies: string[] = [];
  const t0 = performance.now();
  const r = await new ToolEngine({ folder: dir, goal: WEBSITE, ...(qualityFirst ? { currentRequest: WEBSITE, qualityFirst: true } : {}), client: website(intervals, replies), models: MODELS, commands: false, browse: false, approve: async () => true }).run();
  // Exclude the lead. Its own wait call does not count as a concurrent specialist.
  const work = intervals.filter((i) => i.agent !== "Lead");
  const workers = new Set(work.map((i) => i.agent));
  for (const p of PARTS.slice(0, workers.size)) {
    expect(fs.readFileSync(path.join(dir, p.areas[0], "output.txt"), "utf8")).toBe(p.title);
  }
  expect(fs.existsSync(path.join(dir, "styles", "intrude.txt"))).toBe(false);
  expect(work.some((a) => work.some((b) => a.model !== b.model && a.start < b.end && b.start < a.end))).toBe(true);
  expect(replies.filter((c) => c.includes("overlaps the area"))).toHaveLength(1);
  expect(replies.filter((c) => c.includes("is outside your area"))).toHaveLength(1);
  return { status: r.status, wallMs: Math.round(performance.now() - t0), calls: intervals.length, workers: workers.size, models: new Set(work.map((i) => i.model)).size, peak: peak(work), refused: replies.filter((c) => /No more agents/.test(c)).length };
}

describe("parallel work on a website job", () => {
  it("sizes a website build that also asks for tests as a build, not as test work", () => {
    const a = assessTask({ surface: "tool-engine", text: WEBSITE, message: WEBSITE, agentic: true, qualityFirst: true });
    expect(a.reasons).toContain("substantial implementation");
    expect(a.need).toBe("strong");
  });

  for (const qualityFirst of [true, false]) {
    it(`writes independent files concurrently and rejects overlapping areas (${qualityFirst ? "quality first" : "own connection"})`, async () => {
      const m = await measure(qualityFirst);
      console.log("PARALLEL", qualityFirst ? "quality-first" : "own", JSON.stringify(m));
      expect(m.status).toBe("done");
      expect(m.workers).toBeGreaterThanOrEqual(3);
      expect(m.models).toBeGreaterThanOrEqual(2);
      expect(m.peak).toBeGreaterThanOrEqual(3);
      // The run's own limit of agents at the same time (maxParallel 4) still holds.
      expect(m.peak).toBeLessThanOrEqual(4);
    });
  }

  it("answers a simple question with one model and no other agents", async () => {
    const intervals: { agent: string; start: number; end: number }[] = [];
    const client: ModelClient = { name: "fake", async turn(r) { intervals.push({ agent: r.metadata.agent ?? "?", start: 0, end: 0 }); return turn([call("finish", { status: "done", summary: "4" })]); } };
    const r = await new ToolEngine({ folder: dir, goal: "Vad är 2+2?", currentRequest: "Vad är 2+2?", qualityFirst: true, client, models: MODELS, commands: false, browse: false }).run();
    expect(r.status).toBe("done");
    expect(new Set(intervals.map((i) => i.agent))).toEqual(new Set(["Lead"]));
    expect(r.summary).not.toMatch(/at most \d+ agents/);
  });
  for (const plainText of [false, true]) {
    it(`requires collecting a blocked worker before reporting success (${plainText ? "text" : "finish"})`, async () => {
      let leadTurns = 0;
      const client: ModelClient = { name: "fake", async turn(r) {
        if (r.metadata.agent !== "Lead") return turn([call("finish", { status: "blocked", summary: "Backend blocked." })]);
        leadTurns++;
        if (leadTurns === 1) return turn([call("delegate", { title: "Backend", role: "Builder", areas: ["server"], instructions: "Build backend.", need: "standard" })]);
        if (leadTurns === 2) return plainText ? { ...turn([]), text: "Website done." } : turn([call("finish", { status: "done", summary: "Website done." })]);
        if (leadTurns === 3) return turn([call("wait_for_agents", {})]);
        const sawFailure = r.messages.some(m => m.role === "tool" && m.content.includes("Backend blocked."));
        expect(sawFailure).toBe(true);
        return turn([call("finish", { status: "blocked", summary: "Backend still blocked." })]);
      } };
      const r = await new ToolEngine({ folder: dir, goal: WEBSITE, currentRequest: WEBSITE, qualityFirst: true, client, models: MODELS, commands: false, browse: false, approve: async () => true }).run();
      expect(r.status).toBe("blocked");
      expect(r.summary).toBe("Backend still blocked.");
      expect(leadTurns).toBe(4);
    });
  }

  for (const plainText of [false, true]) {
    it(`bounds repeated uncollected completion attempts (${plainText ? "text" : "finish"})`, async () => {
      let leadTurns = 0;
      const client: ModelClient = { name: "fake", async turn(r) {
        if (r.metadata.agent !== "Lead") return turn([call("finish", { status: "blocked", summary: "Backend blocked." })]);
        if (++leadTurns === 1) return turn([call("delegate", { title: "Backend", role: "Builder", areas: ["server"], instructions: "Build backend.", need: "standard" })]);
        return plainText ? { ...turn([]), text: "Website done." } : turn([call("finish", { status: "done", summary: "Website done." })]);
      } };
      const r = await new ToolEngine({ folder: dir, goal: WEBSITE, client, models: MODELS, commands: false, browse: false }).run();
      expect(r.status).toBe("blocked");
      expect(r.summary).toContain("Subtask results were not collected");
      expect(leadTurns).toBe(5);
    });
  }

  it("keeps cancellation effective after an uncollected finish", async () => {
    let leadTurns = 0;
    const client: ModelClient = { name: "fake", async turn(r) {
      if (r.metadata.agent !== "Lead") return turn([call("finish", { status: "done", summary: "Backend ready." })]);
      leadTurns++;
      if (leadTurns === 1) return turn([call("delegate", { title: "Backend", role: "Builder", areas: ["server"], instructions: "Build backend.", need: "standard" })]);
      engine.stop();
      return turn([call("finish", { status: "done", summary: "Website done." })]);
    } };
    const engine = new ToolEngine({ folder: dir, goal: WEBSITE, client, models: MODELS, commands: false, browse: false });
    expect((await engine.run()).status).toBe("stopped");
    expect(leadTurns).toBe(2);
  });

  it("keeps the run turn limit effective after an uncollected finish", async () => {
    let leadTurns = 0;
    const client: ModelClient = { name: "fake", async turn(r) {
      if (r.metadata.agent !== "Lead") return turn([call("finish", { status: "done", summary: "Backend ready." })]);
      if (++leadTurns === 1) return turn([call("delegate", { title: "Backend", role: "Builder", areas: ["server"], instructions: "Build backend.", need: "standard" })]);
      return turn([call("finish", { status: "done", summary: "Website done." })]);
    } };
    const r = await new ToolEngine({ folder: dir, goal: WEBSITE, client, models: MODELS, commands: false, browse: false, limits: { maxTurns: 3 } }).run();
    expect(r.status).toBe("limit");
    expect(leadTurns).toBe(2);
  });

});
