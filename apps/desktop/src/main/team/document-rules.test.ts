import { describe, expect, it } from "vitest";
import os from "node:os";
import { documentProblems, deliveryProblems, workerPrompt } from "./prompts";
import { resolveHandoff } from "./handoff";
import { COMPACT_PLAN_RULES, PLAN_RULES } from "../providers/history";
import type { Plan, PlanTask } from "./plan";

describe("documents written by the team", () => {
  it("scales document collaboration to the work and integrates independent sections", () => {
    expect(PLAN_RULES).toMatch(/substantial document with genuinely independent sections/);
    expect(PLAN_RULES).toMatch(/dependsOn all of them, puts the parts together/);
    expect(PLAN_RULES).toMatch(/A short document is one writer and a review when warranted/);
    expect(PLAN_RULES).toMatch(/Only use panel for explicitly requested or exceptional high-stakes independent review/);
    expect(COMPACT_PLAN_RULES).toMatch(/one writer for a short document, or several Developers only for truly independent sections/);
    expect(COMPACT_PLAN_RULES).toMatch(/one task joins and checks them/);
    expect(PLAN_RULES).toMatch(/no HTML comments/);
  });

  it("does not approve a report with writer notes or template markers", () => {
    expect(documentProblems("rapport/rapport.md", "# KU2\n\n<!-- json:titel -->PPU210<!-- /json -->")).toHaveLength(1);
    expect(documentProblems("rapport/rapport.md", "Text med [fyll i] här")).toHaveLength(1);
    expect(documentProblems("rapport/rapport.md", "# KU2\n\n![Figur 1. Nav](figurer/nav.png)\n\n$F = 2$")).toEqual([]);
    expect(documentProblems("rapport/rapport.md", "```html\n<!-- ok in code -->\n```")).toEqual([]);
    expect(documentProblems("index.html", "<!-- fine in a page -->")).toEqual([]);
  });

  it("sends the problem back to the writer and gives writers the document rules", () => {
    const task = { id: "t1", title: "Skriv", role: "Builder", goal: "Skriv rapporten", dependsOn: [], deliverables: ["rapport/rapport.md"] } as unknown as PlanTask;
    expect(deliveryProblems(task, [{ path: "rapport/rapport.md", content: "Hej <!-- tabell:x -->" }])[0]).toMatch(/HTML comments/);
    const plan = { goal: "KU2", rules: [], tasks: [task] } as unknown as Plan;
    const prompt = workerPrompt(plan, task, { id: "a", name: "Skribent", role: "Builder" }, resolveHandoff(plan, task, os.tmpdir(), new Map(), 10_000), []);
    expect(prompt).toMatch(/no HTML comments/);
  });
});
