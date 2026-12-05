import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { missingProjectFiles, parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { TeamService } from "./team-service.js";
import { writeFiles } from "./workspace.js";

// Stage 1 of task-specific handoffs, checked where it matters: the requests the agent tools
// actually receive (the adapter boundary).

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-handoff-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// Records every request an agent tool gets, and answers from a script.
class Recorder implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, private readonly answer: (prompt: string) => string) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const queue = new EventQueue<ChatEvent>();
    const text = this.answer(request.text);
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 1, outputTokens: 1 }, limits: [] }); queue.end(); }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const builder: TeamAgent = { id: "b1", name: "Code builder", role: "Builder", priority: 1, tool: "codex", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };
const roles = ["Builder", "Code Reviewer"];
const approve = 'Fine.\n<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const deliver = (prompt: string) => {
  const files = /Deliver exactly these files: (.+)/.exec(prompt)![1]!.split(", ");
  return `Made it.\n${files.map((f) => `<orqestra-file path="${f}">\n<p>${f} content</p>\n</orqestra-file>`).join("\n")}`;
};

async function run(planValue: unknown) {
  const codex = new Recorder("codex", deliver);
  const claude = new Recorder("claude", () => approve);
  const events: TeamEvent[] = [];
  const team = new TeamRun({ plan: parsePlan(planValue, roles), agents: [builder, reviewer], adapters: { codex, claude }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) });
  await team.start();
  return { codex, claude, events, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

const handoffPlan = {
  goal: "A workout log",
  rules: ["All interface text in Swedish", "Works offline"],
  tasks: [
    {
      id: "t1", title: "Build the page", role: "Builder", goal: "Write the logging page.", dependsOn: [], deliverables: ["index.html"],
      handoff: {
        deliverable: "One page where sets are logged and listed.",
        decisions: ["Save sets in localStorage, not on a server"],
        rules: ["No frameworks"],
        findings: ["The user logs exercise, sets, reps and weight (confirmed in the chat)"],
        references: [{ file: "notes.md", why: "The user's exercise list", full: true }, { file: "research.md", why: "Background only", full: false }],
        acceptance: ["Adding a set shows it in the list", "The list survives a reload"],
        verify: "Follow the code path for adding a set and for reloading.",
      },
    },
    {
      id: "t2", title: "Style it", role: "Builder", goal: "Style the page.", dependsOn: ["t1"], deliverables: ["style.css"],
      handoff: {
        deliverable: "Styles for the page.",
        decisions: ["Dark theme only"],
        references: [{ task: "t1", why: "What the page contains" }, { file: "index.html", why: "Style its class names", full: true }],
        acceptance: ["Every element of the page is styled"],
        verify: "Compare the selectors with index.html.",
      },
    },
  ],
};

describe("task handoffs at the adapter boundary", () => {
  it("gives the Builder and the Reviewer distinct, relevant handoffs with the rules and acceptance criteria", async () => {
    writeFiles(dir, [
      { path: "notes.md", content: "Exercises: squat, bench, deadlift" },
      { path: "research.md", content: `Research start. ${"r".repeat(4000)} RESEARCH-END-MARKER` },
      { path: "unrelated.txt", content: "UNRELATED-PROJECT-CONTENT" },
    ]);
    const { codex, claude, finished } = await run(handoffPlan);
    expect(finished.status).toBe("done");
    const [build1, build2] = codex.requests.map((r) => r.text);
    const [review1] = claude.requests.map((r) => r.text);
    // Agents get only their own prompt: no chat history, no Manager preamble.
    for (const r of [...codex.requests, ...claude.requests]) {
      expect(r.raw).toBe(true);
      expect(r.history).toEqual([]);
      expect(r.text).not.toContain("UNRELATED-PROJECT-CONTENT");
      expect(r.text).not.toContain("Conversation so far");
    }

    // Builder of t1: implementation decisions, rules, findings, the full file it needs, an excerpt of background.
    expect(build1).toContain("HANDOFF for task t1: Build the page (Builder)");
    expect(build1).toContain("Expected deliverable: One page where sets are logged and listed.");
    expect(build1).toContain("- Save sets in localStorage, not on a server");
    expect(build1).toContain("- [project] All interface text in Swedish");
    expect(build1).toContain("- [task] No frameworks");
    expect(build1).toContain("- The user logs exercise, sets, reps and weight (confirmed in the chat)");
    expect(build1).toContain("- Adding a set shows it in the list");
    expect(build1).toContain("How it will be verified: Follow the code path");
    expect(build1).toContain("--- notes.md (a project file: The user's exercise list) ---\nExercises: squat, bench, deadlift");
    expect(build1).toContain("--- research.md (a project file, excerpt: Background only) ---");
    expect(build1).not.toContain("RESEARCH-END-MARKER");
    expect(build1).not.toContain("Style the page."); // another task's job stays out (only its name, for tagging findings)
    expect(build1).toContain("Tasks that use your result: t2 (Style it)");
    expect(build1).toContain("do not redo research or reopen its decisions");

    // Builder of t2: its own decisions, t1's result, and t1's file in full; not t1's references.
    expect(build2).toContain("HANDOFF for task t2: Style it (Builder)");
    expect(build2).toContain("- Dark theme only");
    expect(build2).not.toContain("Save sets in localStorage");
    expect(build2).toContain("Task t1 (Build the page, Builder) delivered index.html: Made it.");
    expect(build2).toContain("--- index.html (from task t1: Style its class names) ---\n<p>index.html content</p>");
    expect(build2).not.toContain("squat, bench");
    expect(build2).toContain("- [project] Works offline");

    // Reviewer of t1: the same requirements, the submitted changes and the checks; no reference contents.
    expect(review1).toContain("Review another agent's work");
    expect(review1).toContain("HANDOFF for task t1: Build the page (Builder)");
    expect(review1).toContain("- Adding a set shows it in the list");
    expect(review1).toContain("- [project] All interface text in Swedish");
    expect(review1).toContain("- Save sets in localStorage, not on a server");
    expect(review1).toContain("Submitted changes (the latest version):\n--- index.html (new file) ---\n<p>index.html content</p>");
    expect(review1).toContain("Verification results so far:\n- Delivery check passed: index.html delivered");
    expect(review1).toContain("The author read: notes.md, research.md");
    // The reviewer sees what the author worked from (small enough), so it can check facts against
    // their source instead of trying to open a file it cannot open, and it is told it has no tools.
    expect(review1).toContain("What the author worked from:\n--- notes.md (a project file: The user's exercise list) ---\nExercises: squat, bench, deadlift");
    expect(review1).toContain("You have no tools: you cannot open files or run commands, so do not try.");
    expect(review1).not.toContain("do not redo research");
    expect(review1).not.toBe(build1);
  });

  it("stops a task whose reference is missing before asking any agent", async () => {
    // The start check is skipped here on purpose (TeamRun directly), as if the file went away after the start.
    const { codex, events } = await run({ ...handoffPlan, tasks: [handoffPlan.tasks[0]] });
    expect(codex.requests).toHaveLength(0);
    const blocked = events.find((e) => e.type === "task" && e.status === "blocked") as Extract<TeamEvent, { type: "task" }>;
    // Phase 6: the mission is validated before an agent is chosen, with every problem named.
    expect(blocked.note).toContain("The mission is not valid: notes.md is not in the project folder.");
    expect(blocked.reason).toMatchObject({ kind: "needs_context" });
  });

  it("refuses to start a plan that refers to a project file that is not there", () => {
    const service = new TeamService({ codex: new Recorder("codex", deliver), claude: new Recorder("claude", () => approve) }, () => dir, () => dir);
    writeFiles(dir, [{ path: "research.md", content: "x" }]);
    expect(missingProjectFiles(parsePlan(handoffPlan, roles), ["research.md"])).toEqual([{ taskId: "t1", file: "notes.md" }]);
    expect(() => service.start({ runId: "run-1", projectId: "p1", agents: [builder, reviewer], plan: handoffPlan }, () => {})).toThrow(/not in the project folder: notes\.md \(task t1\)/);
  });

  it("makes a task wait for the task whose file it reads, and drops a reference that would make a circle", () => {
    const t1 = handoffPlan.tasks[0]!, t2 = handoffPlan.tasks[1]!;
    const withRefs = (refs: unknown[], extra = {}) => ({ ...handoffPlan, tasks: [{ ...t1, handoff: { ...t1.handoff, references: refs }, ...extra }, { ...t2, dependsOn: [] }] });
    // t1 reads style.css, which t2 delivers: t1 now depends on t2 (t2 does not depend on t1 here).
    const waits = parsePlan(withRefs([{ file: "style.css", why: "x" }], { dependsOn: [] }), roles);
    expect(waits.tasks[0]!.dependsOn).toContain("t2");
    expect(waits.tasks[0]!.handoff!.references).toHaveLength(1);
    // The same reference to a task: same repair.
    expect(parsePlan(withRefs([{ task: "t2", why: "x" }], { dependsOn: [] }), roles).tasks[0]!.dependsOn).toContain("t2");
    // t2 already depends on t1 and t1 reads t2's file: a circle, so the reference is dropped.
    const circle = parsePlan({ ...handoffPlan, tasks: [{ ...t1, dependsOn: [], handoff: { ...t1.handoff, references: [{ file: "style.css", why: "x" }] } }, { ...t2, dependsOn: ["t1"] }] }, roles);
    expect(circle.tasks[0]!.dependsOn).not.toContain("t2");
    expect(circle.tasks[0]!.handoff!.references).toEqual([]);
    // A path that is not inside the project is left out of the plan, which still stands.
    expect(parsePlan(withRefs([{ file: "../secrets.txt", why: "x" }]), roles).tasks[0]!.handoff!.references).toEqual([]);
  });

  it("keeps the plan from the KU2 run: t3 reads a report t4 writes, planned as .docx", () => {
    const plan = parsePlan({ goal: "KU2", tasks: [
      { id: "t3", title: "Granska", role: "Builder", goal: "Kontrollera rapporten.", dependsOn: [], deliverables: ["notes/granskning.md"], handoff: { references: [{ file: "rapport/KU2_Rapport_G9.docx", why: "rapporten" }] } },
      { id: "t4", title: "Skriv rapporten", role: "Builder", goal: "Skriv rapporten.", dependsOn: [], deliverables: ["rapport/KU2_Rapport_G9.docx"], panel: true },
    ] }, roles);
    // The Word name becomes Markdown (agents write text; the app saves it as Word), and t3 waits for t4.
    expect(plan.tasks[1]!.deliverables).toEqual(["rapport/KU2_Rapport_G9.md"]);
    expect(plan.tasks[0]!.handoff!.references).toEqual([{ file: "rapport/KU2_Rapport_G9.md", why: "rapporten", full: false }]);
    expect(plan.tasks[0]!.dependsOn).toEqual(["t4"]);
  });

  it("keeps every file of a big source list, and cuts only what is unreasonable", () => {
    const t1 = handoffPlan.tasks[0]!, t2 = handoffPlan.tasks[1]!;
    const refs = Array.from({ length: 24 }, (_, i) => ({ file: `canvas/Kurs/F${i + 1}.pdf`, why: "källa" }));
    const decisions = Array.from({ length: 15 }, (_, i) => `Beslut ${i + 1}`);
    const plan = parsePlan({ ...handoffPlan, tasks: [{ ...t1, handoff: { ...t1.handoff, references: [...refs, { file: "fc24e1b5862/canvas/x.pdf" }], decisions } }, t2] }, roles);
    const h = plan.tasks[0]!.handoff!;
    // All 24 files and the one written with a folder id in front stay; notes are cut to 10.
    expect(h.references).toHaveLength(25);
    expect(h.references[0]).toMatchObject({ file: "canvas/Kurs/F1.pdf" });
    expect(h.references[24]).toMatchObject({ file: "canvas/x.pdf" });
    expect(h.decisions).toHaveLength(10);
    const many = Array.from({ length: 80 }, (_, i) => ({ file: `canvas/F${i}.pdf` }));
    expect(parsePlan({ ...handoffPlan, tasks: [{ ...t1, handoff: { ...t1.handoff, references: many } }, t2] }, roles).tasks[0]!.handoff!.references).toHaveLength(60);
  });

  it("includes a needed full file even when it is long", async () => {
    const long = `${"line of the spec\n".repeat(400)}SPEC-END-MARKER`;
    writeFiles(dir, [{ path: "notes.md", content: long }, { path: "research.md", content: "short" }]);
    const { codex } = await run({ ...handoffPlan, tasks: [handoffPlan.tasks[0]] });
    expect(codex.requests[0]!.text).toContain("SPEC-END-MARKER");
  });

  it("builds a handoff for an older plan without handoff fields, from what it already says", async () => {
    writeFiles(dir, [{ path: "notes.txt", content: "keep tabs" }]);
    const { codex, claude, finished } = await run({
      goal: "Old plan",
      tasks: [
        { id: "a", title: "Page", role: "Builder", goal: "Write the page using notes.txt", dependsOn: [], deliverables: ["index.html"] },
        { id: "b", title: "Styles", role: "Builder", goal: "Style it", dependsOn: ["a"], deliverables: ["style.css"] },
      ],
    });
    expect(finished.status).toBe("done");
    const [first, second] = codex.requests.map((r) => r.text);
    expect(first).toContain("HANDOFF for task a: Page (Builder)");
    expect(first).toContain("--- notes.txt (a project file) ---\nkeep tabs");
    expect(first).toContain("Every file listed (index.html) is delivered and complete");
    expect(second).toContain("--- index.html (from task a) ---\n<p>index.html content</p>");
    expect(second).toContain("Task a (Page, Builder) delivered index.html: Made it.");
    expect(claude.requests[0]!.text).toContain("Submitted changes (the latest version):");
  });
});

describe("the plan format the Manager and the Planner are shown", () => {
  it("is itself a valid plan with handoffs", async () => {
    const { PLAN_FORMAT } = await import("../providers/history.js");
    const json = /<orqestra-plan>\s*([\s\S]*?)\s*<\/orqestra-plan>/.exec(PLAN_FORMAT)![1]!;
    // Phase 3: the format names the standard roles (Developer, Reviewer); a Builder is the same as a Developer.
    const plan = parsePlan(JSON.parse(json), ["Builder", "Developer"]);
    expect(plan.rules).toEqual(["Swedish interface text"]);
    expect(plan.tasks[0]!.handoff!.acceptance).toContain("A new set shows in the list");
    expect(plan.tasks[1]!.handoff!.references).toEqual([{ file: "workout-log/index.html", why: "Its class names", full: false }]);
  });

});

describe("reading project files in a run", () => {
  it("gives a file that is in the project folder even when the plan does not name it, but not a later task's file", async () => {
    const { resolveNeed } = await import("./context-request.js");
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "orq-scope-"));
    fs.mkdirSync(path.join(ws, "sources/mallar"), { recursive: true });
    fs.writeFileSync(path.join(ws, "sources/mallar/mall.md"), "Mallens text");
    const plan = parsePlan({ goal: "g", tasks: [
      { id: "t1", title: "a", role: "Builder", goal: "g", dependsOn: [], deliverables: ["a.md"] },
      { id: "t2", title: "b", role: "Builder", goal: "g", dependsOn: ["t1"], deliverables: ["b.md"] },
    ] }, ["Builder"]);
    const need = (ref: string) => ({ kind: "file" as const, ref, task: null, why: "" });
    const given = resolveNeed(plan, plan.tasks[0]!, need("sources/mallar/mall.md"), ws, new Map(), 5000);
    expect(given).toMatchObject({ kind: "provided" });
    expect((given as { content: string }).content).toContain("Mallens text");
    expect(resolveNeed(plan, plan.tasks[0]!, need("b.md"), ws, new Map(), 5000)).toMatchObject({ kind: "refused" });
    expect(resolveNeed(plan, plan.tasks[0]!, need("saknas.md"), ws, new Map(), 5000)).toMatchObject({ kind: "refused" });
    fs.rmSync(ws, { recursive: true, force: true });
  });
});
