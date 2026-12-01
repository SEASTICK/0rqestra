import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { applyAnswerEdits, applyEdits } from "./edits.js";
import { parsePlan } from "./plan.js";
import { parseNeeds, splitAnswer } from "./return-brief.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// Patch edits: a worker gives SEARCH/REPLACE pairs for an existing file and the app applies them, so the
// rest of the file stays byte for byte (item 5 benchmark, task D, round 8).

const pair = (search: string, replace: string) => `<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;
const BASE = ["export function end() {", "  if (this.ended) return;", "  this.ended = true;", "}", "", "export const total = 1;", ""].join("\n");

describe("applying edits", () => {
  it("changes only the matched lines, in order, and keeps CRLF files CRLF", () => {
    const body = [pair("export const total = 1;", "export const total = 2;"), pair("export const total = 2;", "export const total = 3;\nexport const uncached = 0;")].join("\n");
    expect(applyEdits("a.ts", BASE, body)).toEqual({ content: BASE.replace("export const total = 1;", "export const total = 3;\nexport const uncached = 0;") });
    const crlf = BASE.replace(/\n/g, "\r\n");
    expect(applyEdits("a.ts", crlf, pair("export const total = 1;", "export const total = 2;"))).toEqual({ content: crlf.replace("total = 1", "total = 2") });
  });

  it("says clearly when a SEARCH is missing, ambiguous, empty or the block is malformed", () => {
    expect(applyEdits("a.ts", BASE, pair("export const total = 9;", "x"))).toMatchObject({ problem: expect.stringMatching(/Edit 1 for a\.ts: its SEARCH text is not in the file \(it starts "export const total = 9;"\)/) });
    expect(applyEdits("a.ts", "x\nx\n", pair("x", "y"))).toMatchObject({ problem: expect.stringMatching(/matches 2 places/) });
    expect(applyEdits("a.ts", BASE, pair("", "y"))).toMatchObject({ problem: expect.stringMatching(/empty SEARCH/) });
    expect(applyEdits("a.ts", BASE, "export const total = 2;")).toMatchObject({ problem: expect.stringMatching(/text outside its SEARCH\/REPLACE pairs/) });
    expect(applyEdits("a.ts", BASE, "<<<<<<< SEARCH\nx\n=======\ny")).toMatchObject({ problem: expect.stringMatching(/REPLACE" line/) });
    expect(applyEdits("a.ts", BASE, "")).toEqual({ content: BASE });
  });

  it("an edit to a file that does not exist asks for the whole file", () => {
    expect(applyAnswerEdits([{ path: "new.ts", body: pair("a", "b") }], () => null)).toMatchObject({ files: [], problems: [expect.stringMatching(/new\.ts does not exist yet/)] });
  });
});

describe("edit blocks in an answer", () => {
  it("are payload like files: a request inside one is not read, an empty one is a file left unchanged", () => {
    const answer = [
      "Done.",
      '<orqestra-edit path="team/a.test.ts">',
      pair("it(\"x\")", "it(\"x\", () => parseNeeds('<orqestra-need>[{\"kind\": \"question\", \"ref\": \"Which colour?\"}]</orqestra-need>'))"),
      "</orqestra-edit>",
      '<orqestra-edit path="team/b.ts">',
      "</orqestra-edit>",
      '<orqestra-file path="team/c.ts">',
      "const c = 1;",
      "</orqestra-file>",
      '<orqestra-brief>{"summary": "ok"}</orqestra-brief>',
    ].join("\n");
    const { edits, files, control } = splitAnswer(answer);
    expect(edits.map((e) => e.path)).toEqual(["team/a.test.ts", "team/b.ts"]);
    expect(edits[0]!.body).toContain("Which colour?");
    expect(edits[1]!.body).toBe("");
    expect(files).toEqual([{ path: "team/c.ts", content: "const c = 1;" }]);
    expect(parseNeeds(answer)).toEqual([]);
    expect(control).toContain("<orqestra-brief>");
  });
});

describe("in a team run", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-edits-"));
    fs.mkdirSync(path.join(dir, "team"));
    fs.writeFileSync(path.join(dir, "team", "ledger.ts"), BASE);
    fs.writeFileSync(path.join(dir, "team", "types.ts"), "export type A = 1;\n");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  class Tool implements ProviderAdapter {
    requests: ChatRequest[] = [];
    constructor(readonly id: ProviderId, private readonly answer: (n: number) => string) {}
    async status(): Promise<ProviderStatus> { throw new Error("not used"); }
    chat(request: ChatRequest) {
      this.requests.push(request);
      const q = new EventQueue<ChatEvent>();
      q.push({ type: "completed", text: this.answer(this.requests.length), usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
      q.end();
      return { events: q, stop() {} };
    }
  }
  const bob: TeamAgent = { id: "bu", name: "Bob", role: "Builder", priority: 1, tool: "codex", model: null, effort: null };
  const vera: TeamAgent = { id: "rv", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };
  const plan = () => parsePlan({ goal: "Totals", tasks: [{ id: "t1", title: "Totals", role: "Builder", goal: "Set total to 2.", dependsOn: [], deliverables: ["team/ledger.ts", "team/types.ts"] }] }, ["Builder", "Code Reviewer"]);

  it("a Builder's edit is applied with the rest of the file unchanged, a failed SEARCH comes back as a problem to fix", async () => {
    const codex = new Tool("codex", (n) => [
      "Changed the total.",
      '<orqestra-edit path="team/ledger.ts">',
      pair(n === 1 ? "export const total = 7;" : "export const total = 1;", "export const total = 2;"),
      "</orqestra-edit>",
      '<orqestra-edit path="team/types.ts">',
      "</orqestra-edit>",
      '<orqestra-brief>{"summary": "ok", "verified": [], "unresolved": []}</orqestra-brief>',
    ].join("\n"));
    const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const events: TeamEvent[] = [];
    await new TeamRun({ plan: plan(), agents: [bob, vera], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: (e) => events.push(e) }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    expect(codex.requests[0]!.text).toContain('<orqestra-edit path="the/file.name">');
    expect(codex.requests[1]!.text).toContain("Edit 1 for team/ledger.ts: its SEARCH text is not in the file");
    expect(fs.readFileSync(path.join(dir, "team", "ledger.ts"), "utf8")).toBe(BASE.replace("total = 1", "total = 2"));
    expect(fs.readFileSync(path.join(dir, "team", "types.ts"), "utf8")).toBe("export type A = 1;\n");
    const review = claude.requests[0]!.text;
    expect(review).toContain("Edits applied by the app to team/ledger.ts, team/types.ts");
    expect(review).toContain("+export const total = 2;");
  });
});
