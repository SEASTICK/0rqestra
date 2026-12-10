// Tests start at the beginning, from the spec (engine speed-up, fix 3): the Planner is told that work the brief already
// pins down gets no dependency on the code it uses, so a test task runs next to the builders; when the real names then
// differ, the integration check gives it one follow-up to line them up, and none when they match. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { PLAN_SIZE_RULE, plannerPromptParts, SPEC_FIRST_RULE } from "./planner.js";
import { COMPACT_PLAN_FORMAT, PLAN_FORMAT } from "../providers/history.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-spec-first-"));
  fs.writeFileSync(path.join(dir, "SPEC.md"), "# Booking\nsrc/rules.js exports book(slot) and cancel(slot).\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Scripted implements ProviderAdapter {
  prompts: string[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string) => string) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    this.prompts.push(all);
    const queue = new EventQueue<ChatEvent>();
    const text = this.answer(all);
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 30);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Planner", "Builder", "Tester", "Code Reviewer"];
// The plan as the Planner writes it under the rule: the tests depend on nothing, and reference the spec.
const plan = parsePlan({ goal: "Booking rules", tasks: [
  { id: "rules", title: "Booking rules", role: "Builder", goal: "src/rules.js exports book(slot) and cancel(slot).", dependsOn: [], deliverables: ["src/rules.js"] },
  { id: "tests", title: "Rule tests", role: "Tester", goal: "Tests of book and cancel from src/rules.js, written from the spec.", dependsOn: [], deliverables: ["test/rules.test.js"], handoff: { references: [{ file: "SPEC.md", why: "The API and rules", full: true }], acceptance: ["Covers book and cancel"] } },
] }, roles);
const builder: TeamAgent = { id: "b1", name: "Builder", role: "Builder", priority: 1, tool: "codex", model: null, effort: null };
const tester: TeamAgent = { id: "t1", name: "Tester", role: "Tester", priority: 1, tool: "claude", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };
const isReview = (p: string) => p.includes("Review another agent's work");
const approve = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const file = (p: string, c: string) => `Done.\n<orqestra-file path="${p}">\n${c}\n</orqestra-file>`;
const rules = file("src/rules.js", "export function book(slot) { return { ...slot, booked: true }; }\nexport function cancel(slot) { return { ...slot, booked: false }; }");
const testFile = (name: string) => file("test/rules.test.js", `import { ${name}, cancel } from "../src/rules.js";\nexport const ok = typeof ${name} === "function" && typeof cancel === "function";`);

async function run(testsAnswer: (prompt: string) => string) {
  const events: TeamEvent[] = [];
  const codex = new Scripted("codex", (p) => (isReview(p) ? approve : rules));
  const claude = new Scripted("claude", (p) => (isReview(p) ? approve : testsAnswer(p)));
  await new TeamRun({ plan, agents: [builder, tester, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) }).start();
  const testWork = claude.prompts.filter((p) => !isReview(p));
  return { events, testWork, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("tests start from the spec", () => {
  it("tells the Planner that work the brief pins down depends on nothing and starts at once", () => {
    const { stable } = plannerPromptParts("Build it.", { id: "p", name: "Planner", role: "Planner" }, [], ["SPEC.md"]);
    expect(stable).toContain(SPEC_FIRST_RULE);
    expect(SPEC_FIRST_RULE).toMatch(/gets no dependsOn on the code behind that interface/);
    expect(SPEC_FIRST_RULE).toMatch(/Code that imports or calls another task.s module depends on that task unless the brief states that module.s exported functions with their parameters and what each returns/);
    expect(SPEC_FIRST_RULE).toMatch(/one follow-up to line them up/);
  });

  it("asks the Planner for a short plan in the compact format that references the spec instead of copying it (fix 4)", () => {
    const { stable } = plannerPromptParts("Build it.", { id: "p", name: "Planner", role: "Planner" }, [], ["SPEC.md"]);
    expect(stable).toContain(COMPACT_PLAN_FORMAT);
    expect(stable).toContain(PLAN_SIZE_RULE);
    expect(PLAN_SIZE_RULE).toMatch(/at most 4 acceptance items/);
    expect(PLAN_SIZE_RULE).toMatch(/do not copy them into the plan/);
    // The long format's example and team rules are gone from the Planner's prompt.
    expect(stable).not.toContain(PLAN_FORMAT);
    // No per-task model choice (every agent keeps its model), and each skill goes to the role that has it.
    expect(stable).not.toMatch(/"model" may only be/);
    expect(stable).toContain("test a Tester");
  });

  it("starts the test task right after the plan, next to the code, with the spec in its first prompt", async () => {
    const { events, testWork, finished } = await run(() => testFile("book"));
    const working = events.filter((e) => e.type === "task" && e.status === "working").map((e) => (e as { taskId: string }).taskId);
    expect(working.slice(0, 2).sort()).toEqual(["rules", "tests"]);
    expect(testWork[0]).toContain("src/rules.js exports book(slot) and cancel(slot).");
    // The names matched: no follow-up.
    expect(testWork).toHaveLength(1);
    expect(finished.status).toBe("done");
  });

  it("gives the test task one short follow-up to line up the names when the code differs, and passes then", async () => {
    const { testWork, finished, events } = await run((p) => (p.includes("integration check") ? testFile("book") : testFile("bookSlot")));
    expect(testWork).toHaveLength(2);
    expect(testWork[1]).toMatch(/integration check[\s\S]*bookSlot/);
    expect(events.some((e) => e.type === "integration" && e.result.state === "passed")).toBe(true);
    expect(finished.status).toBe("done");
  });
});
