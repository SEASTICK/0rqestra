import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "../team/plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "../team/runner.js";
import type { GraphContext, GraphProvider } from "../team/graph.js";
import { AccessService } from "./access-service.js";
import { AccessStore } from "./access-store.js";

// Discovery agents read the granted checkout read-only: search file names and lines, read numbered line
// ranges, inside the folder only, with the same exclusions as folder outlines, each use checked and recorded.

let dir: string;
let granted: string;
let workspace: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-discover-")));
  granted = path.join(dir, "checkout");
  workspace = path.join(dir, "workspace");
  for (const d of [path.join(granted, "team"), path.join(granted, "node_modules", "dep"), path.join(granted, ".git"), workspace]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(granted, "team", "usage-ledger.ts"), ["// usage", "export function summarize(entries) {", "  let total = 0;", "  for (const e of entries) total += e.inputTokens;", "  return total;", "}", ""].join("\n"));
  fs.writeFileSync(path.join(granted, "team", "usage.test.ts"), 'import { summarize } from "./usage-ledger";\nit("sums", () => {});\n');
  fs.writeFileSync(path.join(granted, "node_modules", "dep", "index.js"), "function summarize() {}");
  fs.writeFileSync(path.join(granted, ".git", "config"), "summarize");
  fs.writeFileSync(path.join(granted, ".env"), "SUMMARIZE_KEY=secret");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(read = true) {
  const store = new AccessStore(path.join(dir, "data"));
  const folder = store.addFolder("p1", granted).folders[0]!;
  if (read) store.setAgent("p1", "rita", { read: true });
  const service = new AccessService(store, () => workspace);
  return { service, gate: service.gateFor("p1", "run1"), folder };
}

describe("read-only search and line ranges in the granted checkout", () => {
  it("finds paths and lines, skipping dependencies, .git and .env, and says so when nothing matches", () => {
    const { gate, folder } = setup();
    const r = gate.search("rita", "Rita", "summarize");
    expect(r.ok).toBe(true);
    const text = r.ok ? r.content : "";
    expect(text).toContain(`${folder.id}/team/usage-ledger.ts#L2: export function summarize(entries) {`);
    expect(text).toContain(`${folder.id}/team/usage.test.ts#L1:`);
    expect(text).not.toMatch(/node_modules|\.git\/|\.env/);
    expect(gate.search("rita", "Rita", "usage-ledger")).toMatchObject({ ok: true, content: expect.stringContaining(`Files whose path matches:\n${folder.id}/team/usage-ledger.ts`) });
    expect(gate.search("rita", "Rita", "nothing-like-this")).toMatchObject({ ok: true, content: expect.stringContaining("Nothing in the readable folders") });
    expect(gate.search("rita", "Rita", "x")).toMatchObject({ ok: false });
  });

  it("reads numbered line ranges and handles missing, outside and too-short files clearly", () => {
    const { gate, folder } = setup();
    expect(gate.read("rita", "Rita", `${folder.id}/team/usage-ledger.ts#L2-4`)).toMatchObject({ ok: true, content: `--- ${folder.id}/team/usage-ledger.ts#L2-4 ---\n2: export function summarize(entries) {\n3:   let total = 0;\n4:   for (const e of entries) total += e.inputTokens;` });
    expect(gate.read("rita", "Rita", `${folder.id}/team/usage-ledger.ts#L99-120`)).toMatchObject({ ok: false, message: expect.stringMatching(/only 7 lines/) });
    expect(gate.read("rita", "Rita", `${folder.id}/team/missing.ts#L1-5`)).toMatchObject({ ok: false, message: expect.stringMatching(/does not exist/) });
    expect(gate.read("rita", "Rita", `${folder.id}/../workspace#L1-5`)).toMatchObject({ ok: false });
  });

  it("an agent without read access can neither search nor read, and every use is recorded", () => {
    const { service, gate, folder } = setup(false);
    expect(gate.search("rita", "Rita", "summarize")).toMatchObject({ ok: false, message: expect.stringMatching(/no read access/) });
    expect(gate.read("rita", "Rita", `${folder.id}/team/usage-ledger.ts#L1-2`)).toMatchObject({ ok: false });
    expect(gate.folders("rita")).toEqual([]);
    expect(service.recent("p1").map((e) => e.allowed)).toEqual([false, false]);
  });
});

describe("a discovery Researcher in a team run", () => {
  class Tool implements ProviderAdapter {
    requests: ChatRequest[] = [];
    constructor(readonly id: ProviderId, private readonly answer: (prompt: string, n: number) => string) {}
    async status(): Promise<ProviderStatus> { throw new Error("not used"); }
    chat(request: ChatRequest) {
      this.requests.push(request);
      const q = new EventQueue<ChatEvent>();
      q.push({ type: "completed", text: this.answer(request.text, this.requests.length), usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
      q.end();
      return { events: q, stop() {} };
    }
  }
  const rita: TeamAgent = { id: "re", name: "Rita", role: "Researcher", priority: 1, tool: "codex", model: null, effort: null, agentKey: "rita", skills: [{ id: "graphify", name: "Graphify", description: "" }] };
  const vera: TeamAgent = { id: "rv", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null, agentKey: "vera" };
  const plan = () => parsePlan({ goal: "Uncached totals", tasks: [
    { id: "t1", title: "Find the totals", role: "Researcher", goal: "Find where run usage totals are added up.", dependsOn: [], deliverables: ["research.md"], handoff: { acceptance: ["Cites path, symbol and lines"] } },
  ] }, ["Researcher", "Code Reviewer"]);

  it("searches, reads a range, and hands off a finding that cites path, symbol and lines; the reviewer gets the same evidence", async () => {
    const { gate, folder } = setup();
    const f = folder.id;
    const codex = new Tool("codex", (_p, n) => n === 1
      ? `<orqestra-need>[{"kind": "search", "ref": "summarize", "why": "find the totals"}]</orqestra-need>`
      : n === 2 ? `<orqestra-need>[{"kind": "computer", "ref": "${f}/team/usage-ledger.ts#L2-5", "why": "read it"}]</orqestra-need>`
      : `<orqestra-file path="research.md">\n${f}/team/usage-ledger.ts#L2-5 summarize adds inputTokens.\n</orqestra-file>\n<orqestra-brief>{"summary": "Found it.", "verified": [], "unresolved": []}</orqestra-brief>`);
    const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: plan(), agents: [rita, vera], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => events.push(e), computer: gate }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    const [first, second, third] = codex.requests.map((r) => r.text);
    expect(first).toContain(`Find the code yourself in the checkout (folder ${f})`);
    expect(first).toContain(`cite each finding as path, symbol and line range`);
    expect(second).toContain(`${f}/team/usage-ledger.ts#L2: export function summarize(entries) {`);
    expect(third).toContain("3:   let total = 0;");
    expect(fs.readFileSync(path.join(workspace, "research.md"), "utf8")).toContain(`${f}/team/usage-ledger.ts#L2-5 summarize`);
    // The reviewer sees what the Researcher was given (the search and the lines), as evidence.
    expect(claude.requests[0]!.text).toContain("3:   let total = 0;");
  });

  it("after its last request round it gets one turn to answer with what it found, instead of blocking", async () => {
    const { gate, folder } = setup();
    const f = folder.id;
    // Asks on every call until told there are no more requests (benchmark task D, round 6).
    const codex = new Tool("codex", (p, n) => p.includes("No more requests: answer now")
      ? '<orqestra-file path="research.md">\nfound\n</orqestra-file>\n<orqestra-brief>{"summary": "ok", "verified": [], "unresolved": ["team/runner.ts not read"]}</orqestra-brief>'
      : `<orqestra-need>[{"kind": "computer", "ref": "${f}/team/usage-ledger.ts#L${n}-${n + 1}", "why": "more"}]</orqestra-need>`);
    const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: plan(), agents: [rita, vera], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => events.push(e), computer: gate }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    // Four answered rounds; the fourth answer says it was the last, so the fifth call delivers.
    expect(codex.requests).toHaveLength(5);
    expect(codex.requests[4]!.text).toContain("That was your last round of requests.");
    expect(fs.readFileSync(path.join(workspace, "research.md"), "utf8")).toContain("found");
  });

  it("asking once more after the last round gets the final turn, and asking again after that blocks", async () => {
    const { gate, folder } = setup();
    const codex = new Tool("codex", (_p, n) => `<orqestra-need>[{"kind": "computer", "ref": "${folder.id}/team/usage-ledger.ts#L${n}", "why": "more"}]</orqestra-need>`);
    const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: plan(), agents: [rita, vera], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => events.push(e), computer: gate }).start();
    expect(codex.requests).toHaveLength(6);
    expect(codex.requests[5]!.text).toContain("No more requests: answer now");
    expect(codex.requests[5]!.text).toContain(`Not given: ${folder.id}/team/usage-ledger.ts#L5.`);
    expect(events.some((e) => e.type === "task" && e.status === "blocked")).toBe(true);
  });

  it("files the approved research names beyond the plan can be read and changed by the Builder after it; others cannot", async () => {
    const { gate, folder } = setup();
    const f = folder.id;
    fs.mkdirSync(path.join(workspace, "team"), { recursive: true });
    for (const name of ["usage-ledger.ts", "usage.test.ts", "runner.ts", "other.ts"]) fs.writeFileSync(path.join(workspace, "team", name), `// ${name}\n`);
    const bob: TeamAgent = { id: "bu", name: "Bob", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, agentKey: "bob" };
    const twoStep = parsePlan({ goal: "Uncached totals", tasks: [
      { id: "t1", title: "Find the totals", role: "Researcher", goal: "Find where run usage totals are added up.", dependsOn: [], deliverables: ["research.md"] },
      { id: "t2", title: "Add uncached", role: "Builder", goal: "Add uncached totals.", dependsOn: ["t1"], deliverables: ["team/usage-ledger.ts"] },
    ] }, ["Researcher", "Builder", "Code Reviewer"]);
    const codex = new Tool("codex", (p) => {
      if (p.includes("Deliver exactly these files: research.md") || p.includes("Find where run usage totals")) {
        if (!p.includes("Your name in the team: Bob.")) return `<orqestra-file path="research.md">\nChange ${f}/team/usage-ledger.ts#L2-5 and ${f}/team/usage.test.ts#L1; see team/runner.ts. Not team/missing.ts.\n</orqestra-file>\n<orqestra-brief>{"summary": "ok", "verified": [], "unresolved": []}</orqestra-brief>`;
      }
      if (!p.includes("You asked for the file team/usage.test.ts")) return '<orqestra-need>[{"kind": "file", "ref": "team/usage.test.ts", "why": "tests"}, {"kind": "file", "ref": "team/other.ts", "why": "x"}]</orqestra-need>';
      return 'Done.\n<orqestra-file path="team/usage-ledger.ts">\n// changed ledger\n</orqestra-file>\n<orqestra-file path="team/usage.test.ts">\n// changed test\n</orqestra-file>\n<orqestra-brief>{"summary": "ok", "verified": [], "unresolved": []}</orqestra-brief>';
    });
    const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: twoStep, agents: [rita, bob, vera], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => events.push(e), computer: gate }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    const builderFirst = codex.requests.find((r) => r.text.includes("Your name in the team: Bob."))!.text;
    expect(builderFirst).toContain("also names these existing files");
    expect(builderFirst).toContain("team/usage.test.ts, team/runner.ts");
    expect(builderFirst).not.toMatch(/existing files[^\n]*team\/missing\.ts/);
    const builderLast = codex.requests.at(-1)!.text;
    expect(builderLast).toContain("You asked for the file team/usage.test.ts");
    // Reading an existing project file is allowed for any task; only the files it may change are limited.
    expect(builderLast).not.toContain("team/other.ts is outside this task's approved scope");
    expect(fs.readFileSync(path.join(workspace, "team", "usage.test.ts"), "utf8")).toContain("changed test");
    expect(fs.readFileSync(path.join(workspace, "team", "runner.ts"), "utf8")).toBe("// runner.ts\n");
  });

  it("with the code graph, the map and its excerpts point into the checkout, read through the gate", async () => {
    const { gate, folder } = setup();
    const graph: GraphProvider = { async context(root): Promise<GraphContext> {
      expect(root).toBe(granted);
      return { status: "used", files: ["team/usage-ledger.ts"], lines: ["- team/usage-ledger.ts: summarize() L2"], spots: [{ file: "team/usage-ledger.ts", line: 2 }], refreshed: false, ms: 1, note: "" };
    } };
    const codex = new Tool("codex", () => '<orqestra-file path="research.md">\nfound\n</orqestra-file>\n<orqestra-brief>{"summary": "ok", "verified": [], "unresolved": []}</orqestra-brief>');
    const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: plan(), agents: [rita, vera], adapters: { claude, codex }, workspace, cwd: workspace, emit: (e) => events.push(e), computer: gate, graph }).start();
    const prompt = codex.requests[0]!.text;
    expect(prompt).toContain(`- ${folder.id}/team/usage-ledger.ts: summarize() L2`);
    expect(prompt).toContain(`- ${folder.id}/team/usage.test.ts: tests that import the files above`);
    expect(prompt).toContain("export function summarize(entries) {");
    expect(claude.requests[0]!.text).toContain("export function summarize(entries) {");
    expect(claude.requests[0]!.text).not.toContain("Code map (Graphify)");
  });
});
