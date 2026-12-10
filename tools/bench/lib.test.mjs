import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BUSY_BODY, MICROS, canStart, committedMicros, emptyLedger, endRun, faultyFetch, loadTasks, recordingRunner,
  recoveries, runHidden, score, startRun, summarize, tapCounts,
} from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("spend ledger", () => {
  it("counts a started run at its cap and an ended run at its charge", () => {
    const l = emptyLedger(15);
    startRun(l, { id: "a", capMicros: 1.5 * MICROS });
    expect(committedMicros(l)).toBe(1.5 * MICROS);
    endRun(l, "a", 400_000);
    expect(committedMicros(l)).toBe(400_000);
  });

  it("refuses a run that would take the total over the approved amount", () => {
    const l = emptyLedger(3);
    startRun(l, { id: "a", capMicros: 2 * MICROS });
    expect(canStart(l, 1.5 * MICROS).ok).toBe(false);
    expect(() => startRun(l, { id: "b", capMicros: 1.5 * MICROS })).toThrow(/Not enough/);
    expect(canStart(l, 1 * MICROS).ok).toBe(true);
  });

  it("keeps a run that never reported back at its cap", () => {
    const l = emptyLedger(15);
    startRun(l, { id: "lost", capMicros: MICROS });
    startRun(l, { id: "done", capMicros: MICROS });
    endRun(l, "done", 100);
    expect(committedMicros(l)).toBe(MICROS + 100);
  });

  it("refuses a zero cap and an unknown run", () => {
    expect(canStart(emptyLedger(15), 0).ok).toBe(false);
    expect(() => endRun(emptyLedger(15), "x", 1)).toThrow();
  });
});

describe("fault injection", () => {
  it("answers the chosen model request with provider_busy without calling the gateway", async () => {
    const calls = [];
    const inner = async (url) => { calls.push(String(url)); return new Response("{}", { status: 200 }); };
    const f = faultyFetch(inner, { failAt: [2] });
    expect((await f.fetch("https://g/chat/completions")).status).toBe(200);
    const busy = await f.fetch("https://g/chat/completions");
    expect(busy.status).toBe(503);
    expect(await busy.text()).toBe(BUSY_BODY);
    await f.fetch("https://g/models");
    expect((await f.fetch("https://g/chat/completions")).status).toBe(200);
    expect(calls).toEqual(["https://g/chat/completions", "https://g/models", "https://g/chat/completions"]);
    expect(f.requests()).toBe(3);
    expect(f.injected()).toEqual([2]);
  });
});

describe("test commands", () => {
  it("records test runs and counts a fail followed by a pass as a recovery", async () => {
    const codes = [1, 0, 0, 1, 0];
    const rec = recordingRunner(async () => ({ code: codes.shift(), timedOut: false }));
    await rec.runner("npm", { args: ["test"] });
    await rec.runner("npm", { args: ["test"] });
    await rec.runner("ls", { args: [] });
    await rec.runner("node --test a.test.mjs");
    await rec.runner("npx vitest run");
    expect(rec.testRuns().map((t) => t.passed)).toEqual([false, true, false, true]);
    expect(recoveries(rec.testRuns())).toBe(2);
    expect(recoveries([{ passed: false }])).toBe(0);
  });
});

describe("scoring", () => {
  it("reads node --test counts", () => {
    expect(tapCounts("# tests 8\n# pass 6\n# fail 2\n")).toEqual({ pass: 6, fail: 2 });
    expect(tapCounts("✔ ok\nℹ tests 3\nℹ pass 3\nℹ fail 0\n")).toEqual({ pass: 3, fail: 0 });
    expect(tapCounts("crash")).toBeNull();
  });

  it("is correct only when everything holds, and lowers quality per miss", () => {
    expect(score({ hidden: { pass: 8, fail: 0 }, ownTestsPassed: true })).toEqual({ correct: true, quality: 1 });
    expect(score({ hidden: { pass: 8, fail: 0 }, ownTestsPassed: false })).toEqual({ correct: false, quality: 0.9 });
    expect(score({ hidden: { pass: 6, fail: 2 }, extraChecks: [{ ok: false }] })).toEqual({ correct: false, quality: 0.65 });
    expect(score({ hidden: null })).toEqual({ correct: false, quality: 0 });
  });

  it("summarizes per configuration", () => {
    const base = { inputTokens: 10, outputTokens: 5, ms: 100, approvals: 1, humanNeeded: false, faultsInjected: 1, testRecoveries: 0, chargedMicros: 50 };
    const s = summarize([
      { ...base, config: "orqestra", correct: true, quality: 1, status: "done" },
      { ...base, config: "orqestra", correct: false, quality: 0.5, status: "failed", humanNeeded: true },
      { ...base, config: "solo", correct: true, quality: 1, status: "done" },
    ]);
    const o = s.find((x) => x.config === "orqestra");
    expect(o).toMatchObject({ runs: 2, correct: 1, quality: 0.75, tokens: 30, humanNeeded: 1, faults: 2, faultsSurvived: 1, chargedMicros: 100 });
  });
});

describe("tasks", () => {
  const tasks = loadTasks(path.join(here, "tasks"));

  it("has the four tasks", () => {
    expect(tasks.map((t) => t.id).sort()).toEqual(["longdoc", "refactor", "shop", "todo"]);
  });

  for (const t of tasks) {
    it(`${t.id}: hidden tests fail on the start and pass on the reference`, () => {
      const start = runHidden(t.dir, false);
      const ref = runHidden(t.dir, true);
      expect(ref).not.toBeNull();
      expect(ref.fail).toBe(0);
      expect(ref.pass).toBeGreaterThan(0);
      if (start) expect(start.fail).toBeGreaterThan(0);
    }, 60_000);
  }
});
