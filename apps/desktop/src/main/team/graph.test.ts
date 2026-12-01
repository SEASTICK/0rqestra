import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { cliGraph, fingerprint, GRAPH_DIR, parseQuery, wantsGraph, type GraphContext, type GraphProvider } from "./graph.js";
import { parsePlan, type PlanTask } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";
import { listFiles } from "./workspace.js";

// Selective Graphify use (checklist item 5): only discovery tasks of an agent with the Graphify skill get
// a bounded code map, the graph is reused while it matches the checkout and refreshed when it does not,
// and anything else falls back to the normal handoff.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-graph-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const GRAPHIFY = { id: "graphify", name: "Graphify", description: "Code graph" };
const task = (over: Partial<PlanTask>): PlanTask => ({ id: "t1", title: "Task", role: "Researcher", goal: "", dependsOn: [], deliverables: ["research.md"], ...over } as PlanTask);

describe("which tasks use the code graph", () => {
  it("discovery by an agent with the Graphify skill: yes; chat-like, known-file edits, open requests and agents without it: no", () => {
    expect(wantsGraph(task({ goal: "Find where usage totals are added up and which tests cover them." }), [GRAPHIFY])).toBe(true);
    expect(wantsGraph(task({ role: "Builder", goal: "Add multiply to math.js.", handoff: { deliverable: "", decisions: [], rules: [], findings: [], references: [], acceptance: [], verify: "", skills: ["graphify"] } }), [GRAPHIFY])).toBe(true);
    // Task C: read a named file and summarise it. Task B: a small edit to a known file.
    expect(wantsGraph(task({ goal: "Read sources.md and write research.md with the facts the build needs." }), [GRAPHIFY])).toBe(false);
    expect(wantsGraph(task({ role: "Builder", goal: "Add multiply(a, b) to math.js and export it." }), [GRAPHIFY])).toBe(false);
    expect(wantsGraph(task({ goal: "Find where usage totals are added up.", open: true }), [GRAPHIFY])).toBe(false);
    expect(wantsGraph(task({ goal: "Find where usage totals are added up." }), [])).toBe(false);
  });
});

describe("graph output in prompts", () => {
  const OUT = [
    "Graph: graphify-out/graph.json (2297 nodes) | Traversal: BFS depth=2",
    "[!] TRUNCATED: showing 9 of 317 nodes",
    "NODE context-request.ts [src=main/team/context-request.ts loc=L1 community=]",
    "NODE resolveNeed() [src=main/team/context-request.ts loc=L27 community=]",
    "NODE readableFiles() [src=main/team/context-request.ts loc=L22 community=]",
    "NODE resolveNeed() [src=main/team/context-request.ts loc=L27 community=]",
    "NODE team() [src=main/team/recovery.test.ts loc=L56 community=]",
    "NODE .answerNeeds() [src=main/team/runner.ts loc=L542 community=]",
    "NODE gone() [src=main/team/deleted.ts loc=L3 community=]",
    ...Array.from({ length: 8 }, (_, i) => `NODE f${i}() [src=main/x${i}.ts loc=L${i + 1} community=]`),
  ].join("\n");
  const exists = (rel: string) => rel !== "main/team/deleted.ts";

  it("is a short, deduplicated list of current files and symbols: no raw lines, no tests unless asked, at most 5 files", () => {
    const { files, lines } = parseQuery(OUT, exists, false);
    expect(files).toEqual(["main/team/context-request.ts", "main/team/runner.ts", "main/x0.ts", "main/x1.ts", "main/x2.ts"]);
    expect(lines[0]).toBe("- main/team/context-request.ts: resolveNeed() L27, readableFiles() L22");
    expect(lines[1]).toBe("- main/team/runner.ts: answerNeeds() L542");
    expect(lines.join("\n")).not.toMatch(/NODE|community=|TRUNCATED/);
    expect(parseQuery(OUT, exists, true).files).toContain("main/team/recovery.test.ts");
  });
});

describe("reuse, refresh and fallback", () => {
  type Call = { bin: string; args: string[] };
  const fake = (answers: Record<string, { code: number; stdout: string }>) => {
    const calls: Call[] = [];
    const run = async (bin: string, args: string[], cwd: string) => {
      calls.push({ bin, args });
      if (bin === "graphify" && args[0] === "update") fs.writeFileSync(path.join(cwd, GRAPH_DIR, "graph.json"), "{}");
      return answers[`${bin} ${args[0]}`] ?? { code: 0, stdout: "" };
    };
    return { calls, provider: cliGraph({ run }) };
  };
  const QUERY = { code: 0, stdout: "NODE summarize() [src=usage.ts loc=L4 community=]" };

  it("absent: nothing is built, the task falls back, and the note says how to build it once", async () => {
    const { calls, provider } = fake({});
    const ctx = await provider.context(dir, "where are totals added", { wantTests: false });
    expect(ctx).toMatchObject({ status: "absent", files: [] });
    expect(ctx.note).toMatch(/graphify extract/);
    expect(calls.filter((c) => c.bin === "graphify")).toEqual([]);
  });

  it("refreshes once when the checkout changed, then reuses the graph until a file changes again", async () => {
    fs.writeFileSync(path.join(dir, "usage.ts"), "export function summarize() {}\n");
    fs.mkdirSync(path.join(dir, GRAPH_DIR));
    fs.writeFileSync(path.join(dir, GRAPH_DIR, "graph.json"), "{}");
    const { calls, provider } = fake({ "git rev-parse": { code: 128, stdout: "" }, "graphify query": QUERY });
    // Built outside 0rqestra (no stamp): refreshed once.
    expect(await provider.context(dir, "q", { wantTests: false })).toMatchObject({ status: "used", refreshed: true, files: ["usage.ts"] });
    // Same checkout: reused, no refresh.
    expect(await provider.context(dir, "q", { wantTests: false })).toMatchObject({ status: "used", refreshed: false });
    expect(calls.filter((c) => c.args[0] === "update")).toHaveLength(1);
    expect(calls.find((c) => c.args[0] === "update")!.args).toContain("--no-cluster");
    // An uncommitted edit makes it stale again.
    fs.writeFileSync(path.join(dir, "usage.ts"), "export function summarize() { return 1; }\n// changed\n");
    expect(await provider.context(dir, "q", { wantTests: false })).toMatchObject({ refreshed: true });
    expect(calls.filter((c) => c.args[0] === "update")).toHaveLength(2);
  });

  it("a failed refresh, no match or no Graphify installed falls back without files", async () => {
    fs.mkdirSync(path.join(dir, GRAPH_DIR));
    fs.writeFileSync(path.join(dir, GRAPH_DIR, "graph.json"), "{}");
    expect(await fake({ "graphify update": { code: 1, stdout: "error" } }).provider.context(dir, "q", { wantTests: false })).toMatchObject({ status: "refresh-failed", files: [] });
    expect(await fake({ "graphify update": { code: -1, stdout: "" } }).provider.context(dir, "q", { wantTests: false })).toMatchObject({ status: "unavailable" });
    expect(await fake({ "graphify query": { code: 4, stdout: "" } }).provider.context(dir, "q", { wantTests: false })).toMatchObject({ status: "no-match", files: [] });
  });

  it("the checkout's fingerprint follows HEAD and file changes, and the graph folder stays out of file lists", () => {
    fs.writeFileSync(path.join(dir, "a.ts"), "a");
    const one = fingerprint(dir, "abc");
    expect(fingerprint(dir, "abc")).toBe(one);
    expect(fingerprint(dir, "def")).not.toBe(one);
    fs.mkdirSync(path.join(dir, GRAPH_DIR));
    fs.writeFileSync(path.join(dir, GRAPH_DIR, "graph.json"), "{}");
    expect(fingerprint(dir, "abc")).toBe(one);
    expect(listFiles(dir)).toEqual(["a.ts"]);
  });
});

describe("in a team run", () => {
  class Tool implements ProviderAdapter {
    requests: ChatRequest[] = [];
    constructor(readonly id: ProviderId, private readonly answer: (prompt: string) => string) {}
    async status(): Promise<ProviderStatus> { throw new Error("not used"); }
    chat(request: ChatRequest) {
      this.requests.push(request);
      const q = new EventQueue<ChatEvent>();
      q.push({ type: "completed", text: this.answer(request.text), usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
      q.end();
      return { events: q, stop() {} };
    }
  }
  const review = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
  const codex = new Tool("codex", (p) => p.includes("Deliver exactly these files: research.md")
    ? '<orqestra-file path="research.md">\nTotals are added in summarize() in usage.ts.\n</orqestra-file>\n<orqestra-brief>{"summary": "Found it.", "findings": [{"title": "Totals", "detail": "summarize() in usage.ts adds them", "for": ["t2"]}], "verified": [], "unresolved": []}</orqestra-brief>'
    : '<orqestra-file path="usage.ts">\nexport function summarize() { return 2; }\n</orqestra-file>\n<orqestra-brief>{"summary": "Done.", "verified": [], "unresolved": []}</orqestra-brief>');
  const claude = new Tool("claude", () => review);
  const rita: TeamAgent = { id: "re", name: "Rita", role: "Researcher", priority: 1, tool: "codex", model: null, effort: null, skills: [GRAPHIFY] };
  const bob: TeamAgent = { id: "bu", name: "Bob", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, skills: [GRAPHIFY] };
  const vera: TeamAgent = { id: "rv", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };

  it("only the discovery task gets the map and the graph's source; the reviewer gets the source as evidence, not the map; the skill's own instructions never load", async () => {
    fs.writeFileSync(path.join(dir, "usage.ts"), "export function summarize() { return 1; } // USAGE-SOURCE\n");
    const asked: string[] = [];
    const graph: GraphProvider = { async context(_ws, question): Promise<GraphContext> { asked.push(question); return { status: "used", files: ["usage.ts"], lines: ["- usage.ts: summarize() L1"], refreshed: false, ms: 5, note: "1 file" }; } };
    const plan = parsePlan({ goal: "Uncached totals", tasks: [
      { id: "t1", title: "Find the totals", role: "Researcher", goal: "Find where run usage totals are added up.", dependsOn: [], deliverables: ["research.md"], handoff: { acceptance: ["Names the file and function"] } },
      { id: "t2", title: "Change the totals", role: "Builder", goal: "Make summarize return 2.", dependsOn: ["t1"], deliverables: ["usage.ts"], handoff: { references: [{ task: "t1", why: "Where" }], acceptance: ["summarize returns 2"] } },
    ] }, ["Researcher", "Builder", "Code Reviewer"]);
    const events: TeamEvent[] = [];
    const loadSkill = () => ({ name: "Graphify", instructions: "FULL-GRAPHIFY-SKILL-MARKER run graphify query in a terminal" });
    await new TeamRun({ plan, agents: [rita, bob, vera], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: (e) => events.push(e), graph, loadSkill }).start();
    expect(events.at(-1)).toMatchObject({ type: "run-finished", status: "done" });
    // One query, for the Researcher only (the Builder's task names a known file and is not discovery).
    expect(asked).toHaveLength(1);
    expect(events.filter((e) => e.type === "graph")).toEqual([expect.objectContaining({ taskId: "t1", status: "used", files: ["usage.ts"] })]);
    const [research, build] = codex.requests.map((r) => r.text);
    expect(research).toContain("Code map (Graphify)");
    expect(research).toContain("- usage.ts: summarize() L1");
    expect(research).toContain("USAGE-SOURCE");
    expect(build).not.toContain("Code map (Graphify)");
    const firstReview = claude.requests[0]!.text;
    expect(firstReview).toContain("USAGE-SOURCE");
    expect(firstReview).not.toContain("Code map (Graphify)");
    expect([...codex.requests, ...claude.requests].some((r) => r.text.includes("FULL-GRAPHIFY-SKILL-MARKER"))).toBe(false);
  });

  it("without a graph the same run works from its handoff, and says why", async () => {
    fs.writeFileSync(path.join(dir, "usage.ts"), "export function summarize() { return 1; }\n");
    const graph: GraphProvider = { async context(): Promise<GraphContext> { return { status: "absent", files: [], lines: [], refreshed: false, ms: 1, note: "No code graph in this project yet." }; } };
    const plan = parsePlan({ goal: "Uncached totals", tasks: [
      { id: "t1", title: "Find the totals", role: "Researcher", goal: "Find where run usage totals are added up.", dependsOn: [], deliverables: ["research.md"], handoff: { acceptance: ["Names the file"] } },
    ] }, ["Researcher", "Code Reviewer"]);
    const events: TeamEvent[] = [];
    const before = codex.requests.length;
    await new TeamRun({ plan, agents: [rita, vera], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: (e) => events.push(e), graph }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    expect(events.find((e) => e.type === "graph")).toMatchObject({ status: "absent" });
    expect(codex.requests[before]!.text).not.toContain("Code map");
  });
});


import { fileReader, graphExcerpts, isDiscovery } from "./graph.js";
import { resolveNeed } from "./context-request.js";
describe("ranking, excerpts and source reads for discovery", () => {
  it("ranks a file the task names, then files sharing the task's words, over files the traversal merely reached first", () => {
    const out = ["NODE a() [src=providers/gemini.ts loc=L1]", "NODE b() [src=providers/gemini.ts loc=L9]", "NODE summarize() [src=team/usage-ledger.ts loc=L80]", "NODE codexUsage() [src=providers/usage.ts loc=L40]"].join("\n");
    const all = () => true;
    expect([...parseQuery(out, all, false, "Add uncached input to usage totals").files.slice(0, 2)].sort()).toEqual(["providers/usage.ts", "team/usage-ledger.ts"]);
    expect(parseQuery(out, all, false, "Start with team/usage-ledger.ts").files[0]).toBe("team/usage-ledger.ts");
    expect(parseQuery(out, all, false, "q").spots).toContainEqual({ file: "providers/usage.ts", line: 40 });
  });

  it("excerpts are the lines around each symbol, merged and capped, never whole large files", () => {
    fs.writeFileSync(path.join(dir, "big.ts"), Array.from({ length: 2000 }, (_, i) => `const line${i + 1} = ${i + 1}; // ${"x".repeat(40)}`).join("\n"));
    const [e] = graphExcerpts(fileReader(dir), ["big.ts"], [{ file: "big.ts", line: 100 }, { file: "big.ts", line: 110 }]);
    expect(e!.content.startsWith("[lines 97-")).toBe(true);
    expect(e!.content).toContain("const line100 = 100;");
    expect(e!.content).not.toContain("const line1 = 1;");
    expect(e!.content.length).toBeLessThanOrEqual(1_500 + 30);
  });

  it("any task may read a file already in the project folder on request", () => {
    fs.writeFileSync(path.join(dir, "usage.ts"), "export const x = 1;");
    const plan = parsePlan({ goal: "g", tasks: [
      { id: "t1", title: "Find the totals", role: "Researcher", goal: "Find where usage totals are added up.", dependsOn: [], deliverables: ["research.md"] },
      { id: "t2", title: "Write", role: "Builder", goal: "Write it.", dependsOn: [], deliverables: ["out.md"] },
    ] }, ["Researcher", "Builder"]);
    const need = { kind: "file" as const, ref: "usage.ts", task: null, why: "" };
    expect(isDiscovery(plan.tasks[0]!)).toBe(true);
    expect(resolveNeed(plan, plan.tasks[0]!, need, dir, new Map(), 1000).kind).toBe("provided");
    plan.tasks[0]!.discovery = true;
    expect(resolveNeed(plan, plan.tasks[0]!, need, dir, new Map(), 1000)).toMatchObject({ kind: "provided", content: expect.stringContaining("export const x = 1;") });
    // Any task may read a file that is already in the project folder (sources, course material); writing keeps its scope.
    expect(resolveNeed(plan, plan.tasks[1]!, need, dir, new Map(), 1000).kind).toBe("provided");
  });
});

import { relatedTests } from "./graph.js";
describe("tests a change affects", () => {
  it("finds test files that import the top files, with their titles only, at most 3", () => {
    fs.mkdirSync(path.join(dir, "team"));
    fs.writeFileSync(path.join(dir, "team", "context-request.ts"), "export const x = 1;");
    fs.writeFileSync(path.join(dir, "team", "chain.test.ts"), 'import { resolveNeed } from "./context-request.js";\ndescribe("chain", () => {\n  it("refuses files outside scope", () => {\n    const body = 1;\n  });\n});\n');
    fs.writeFileSync(path.join(dir, "team", "other.test.ts"), 'import { y } from "./other.js";\nit("other", () => {});\n');
    const found = relatedTests(fileReader(dir), ["team/context-request.ts"], listFiles(dir));
    expect(found.map((t) => t.path)).toEqual(["team/chain.test.ts"]);
    expect(found[0]!.content).toContain('L3: it("refuses files outside scope", () => {');
    expect(found[0]!.content).not.toContain("const body");
  });
});
