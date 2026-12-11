// Step 4: the team size fits the task. One tested function decides solo or team from the plan's shape; in solo mode one
// builder does the tasks in order and one review of the whole job decides. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { chainInOrder, chooseMode, jobShape } from "./team-mode.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-mode-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const roles = ["Developer", "Tester", "Code Reviewer"];
const t = (id: string, deliverables: string[], dependsOn: string[] = [], role = "Developer") => ({ id, title: id, role, goal: `Build ${id}.`, dependsOn, deliverables });
// The padel shape: setup, storage, server on storage, page, tests, README tying them together.
const padel = parsePlan({ goal: "Padel booking", tasks: [
  t("setup", ["package.json", "tsconfig.json"]), t("db", ["src/db.ts", "src/bookings.ts"]), t("server", ["src/app.ts", "src/server.ts"], ["db"]),
  t("page", ["public/index.html", "public/app.js"], ["server"]), t("tests", ["test/api.test.ts"], ["server"], "Tester"), t("readme", ["README.md"], ["server", "page"]),
] }, roles);
// The library shape: four parts that share only a written API contract.
const library = parsePlan({ goal: "Library", tasks: [
  t("setup", ["package.json", "README.md"]), t("api", ["src/api/server.ts", "src/api/store.ts"]), t("admin", ["admin/index.html", "admin/admin.js"]),
  t("job", ["src/job/reminders.ts"]), t("cli", ["src/cli/import.ts"]),
] }, roles);

describe("solo or team, from the plan's shape", () => {
  it("chooses one builder for a small, connected job", () => {
    expect(jobShape(padel)).toEqual({ tasks: 6, parts: 1, crossDependencies: 2, files: 10 });
    expect(chooseMode(padel)).toMatchObject({ mode: "solo", why: "Small, connected job: one builder.", source: "auto" });
  });

  it("does not count a test task or a page that only follow the spec as parts of their own beyond the page", () => {
    // Spec-first: the page and the tests start at once next to the server (no dependencies). Still one builder.
    const specFirst = parsePlan({ goal: "Padel booking", tasks: [t("server", ["src/server.ts", "src/db.ts"]), t("page", ["public/index.html", "public/app.js"]), t("tests", ["test/api.test.ts"], [], "Tester"), t("readme", ["README.md", "package.json"])] }, roles);
    expect(jobShape(specFirst).parts).toBe(2);
    expect(chooseMode(specFirst).mode).toBe("solo");
  });

  it("chooses a team for three or more largely independent parts, leaving docs and config out of the count", () => {
    expect(jobShape(library)).toMatchObject({ parts: 4, crossDependencies: 0 });
    expect(chooseMode(library)).toMatchObject({ mode: "team", why: "4 largely independent parts: a team, side by side.", source: "auto" });
  });

  it("follows the person's choice for the run", () => {
    expect(chooseMode(library, "solo")).toMatchObject({ mode: "solo", source: "you" });
    expect(chooseMode(padel, "team")).toMatchObject({ mode: "team", source: "you" });
    expect(chooseMode(padel, "auto").mode).toBe("solo");
  });

  it("runs solo tasks one after another in the plan's order", () => {
    const plan = parsePlan({ goal: "g", tasks: [t("a", ["a.ts"]), t("b", ["b.ts"]), t("c", ["c.ts"], ["a"])] }, roles);
    chainInOrder(plan);
    expect(plan.tasks.map((x) => x.dependsOn)).toEqual([[], ["a"], ["a", "b"]]);
  });
});

// ---- in a run ----

const builderA: TeamAgent = { id: "b1", name: "Builder A", role: "Developer", priority: 1, tool: "claude", model: null, effort: null };
const builderB: TeamAgent = { id: "b2", name: "Builder B", role: "Developer", priority: 1, tool: "codex", model: null, effort: null };
const reviewer: TeamAgent = { id: "r1", name: "Reviewer", role: "Code Reviewer", priority: 1, tool: "codex", model: null, effort: null };

class Fake implements ProviderAdapter {
  calls: { who: string; review: boolean; text: string }[] = [];
  constructor(readonly id: ProviderId, private readonly reviewAnswer: (n: number, text: string) => string = () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>') {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work");
    const who = /Your name in the team: (.+?)\./.exec(request.text)?.[1] ?? "?";
    this.calls.push({ who, review, text: request.text });
    const files = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim()) ?? [];
    const fixed = request.text.includes("did not approve it");
    const text = review ? this.reviewAnswer(this.calls.filter((c) => c.review).length, request.text)
      : `Done.\n${files.map((f) => `<orqestra-file path="${f}">\nexport const x = ${fixed ? 2 : 1};\n</orqestra-file>`).join("\n")}`;
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 5);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const small = () => parsePlan({ goal: "Padel", tasks: [t("db", ["src/db.js"]), t("server", ["src/server.js"], ["db"]), t("format", ["src/format.js"])] }, roles);

async function run(mode: "auto" | "solo" | "team", reviewAnswer?: (n: number, text: string) => string) {
  const claude = new Fake("claude"), codex = new Fake("codex", reviewAnswer);
  const events: TeamEvent[] = [];
  await new TeamRun({ plan: small(), agents: [builderA, builderB, reviewer], adapters: { claude, codex }, workspace: dir, cwd: dir, mode, reviewByRisk: true, emit: (e) => void events.push(e) }).start();
  const calls = [...claude.calls, ...codex.calls];
  return { events, calls, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("solo mode in a run", () => {
  it("one builder does every task in order, and one review of the whole job approves it", async () => {
    const { events, calls, finished } = await run("auto");
    expect(events).toContainEqual(expect.objectContaining({ type: "mode", mode: "solo", why: expect.stringMatching(/one builder/i) }));
    const builders = new Set(calls.filter((c) => !c.review).map((c) => c.who));
    expect([...builders]).toEqual(["Builder A"]);
    const reviews = calls.filter((c) => c.review);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.text).toContain("src/db.js");
    expect(reviews[0]!.text).toContain("src/server.js");
    // No task is done before the one review approved the whole job.
    const reviewAt = events.findIndex((e) => e.type === "review");
    expect(events.findIndex((e) => e.type === "task" && e.status === "done")).toBeGreaterThan(reviewAt);
    expect(finished.status).toBe("done");
  });

  it("a rejected whole job goes back to the task whose file the problem names, and is re-checked from the diff", async () => {
    const { events, calls, finished } = await run("solo", (n) => (n === 1 ? '<orqestra-review>{"approved": false, "problems": ["src/server.js must export 2."]}</orqestra-review>' : '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>'));
    const work = calls.filter((c) => !c.review);
    expect(work.filter((c) => c.text.includes("Deliver exactly these files: src/server.js"))).toHaveLength(2);
    expect(work.filter((c) => c.text.includes("Deliver exactly these files: src/db.js"))).toHaveLength(1);
    const reviews = calls.filter((c) => c.review);
    expect(reviews).toHaveLength(2);
    expect(reviews[1]!.text).toContain("This is a re-check of a fix");
    expect(reviews[1]!.text).toContain("+export const x = 2;");
    expect(events.some((e) => e.type === "task" && e.status === "done" && events.indexOf(e) < events.findIndex((x) => x.type === "review" && x.approved))).toBe(false);
    expect(finished.status).toBe("done");
  });

  it("never reports a whole job that keeps being rejected as done", async () => {
    const { finished, events } = await run("solo", () => '<orqestra-review>{"approved": false, "problems": ["src/server.js is wrong."]}</orqestra-review>');
    expect(finished.status).toBe("failed");
    expect(events.some((e) => e.type === "task" && e.status === "done")).toBe(false);
  });

  it("the person's choice of a team keeps each part reviewed by itself", async () => {
    const { events, calls } = await run("team");
    expect(events).toContainEqual(expect.objectContaining({ type: "mode", mode: "team", source: "you" }));
    expect(calls.filter((c) => c.review).length).toBeGreaterThanOrEqual(3);
  });
});

describe("the project's file list ignores installed packages", () => {
  it("lists the project's own files even when node_modules holds thousands", async () => {
    const { listFiles } = await import("./workspace.js");
    fs.mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
    for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(dir, "node_modules", "pkg", `f${i}.js`), "x");
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "SPEC.md"), "spec");
    fs.writeFileSync(path.join(dir, "src", "server.ts"), "x");
    expect(listFiles(dir, 200).sort()).toEqual(["SPEC.md", "src/server.ts"]);
  });
});
