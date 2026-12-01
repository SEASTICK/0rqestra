import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { parseFiles } from "./prompts.js";
import { parseBrief, parseNeeds, splitAnswer } from "./return-brief.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// Requests for context and the brief are read only from an answer's control text, never from inside a
// delivered file: a Builder that writes this parser's own tests delivers literal <orqestra-need> examples
// (found in the item 5 benchmark, task D, 2026-11-29: the run blocked on "Which colour?").

const LITERAL_FILE = [
  '<orqestra-file path="team/return-brief.test.ts">',
  'it("parses a question", () => {',
  '  expect(parseNeeds(\'<orqestra-need>[{"kind": "question", "ref": "Which colour?", "why": "x"}]</orqestra-need>\')).toHaveLength(1);',
  '  const brief = \'<orqestra-brief>{"summary": "FAKE-BRIEF"}</orqestra-brief>\';',
  "});",
  "</orqestra-file>",
].join("\n");
const REAL_NEED = '<orqestra-need>[{"kind": "file", "ref": "team/plan.ts", "why": "the plan types"}]</orqestra-need>';

describe("control text and delivered files", () => {
  it("a literal request inside a delivered file is not a request, and the file stays verbatim", () => {
    const answer = `Wrote the tests.\n${LITERAL_FILE}\n<orqestra-brief>{"summary": "Tests added.", "verified": [], "unresolved": []}</orqestra-brief>`;
    expect(parseNeeds(answer)).toEqual([]);
    const { files } = parseFiles(answer);
    expect(files).toHaveLength(1);
    expect(files[0]!.content).toContain('<orqestra-need>[{"kind": "question", "ref": "Which colour?", "why": "x"}]</orqestra-need>');
    expect(files[0]!.content).toBe(LITERAL_FILE.split("\n").slice(1, -1).join("\n"));
    expect(parseBrief(answer, "t2", ["t1", "t2"])?.summary).toBe("Tests added.");
  });

  it("a real request outside a file block is read", () => {
    expect(parseNeeds(`I need one more file.\n${REAL_NEED}`)).toEqual([{ kind: "file", ref: "team/plan.ts", task: null, why: "the plan types" }]);
  });

  it("a file that quotes the closing tag inside a line stays whole, and a request after that quote is still file content", () => {
    // As team/usage.test.ts does (benchmark task D, round 5): a fixture builds a file block in a template string.
    const content = [
      'const file = (p: string, c: string) => `Done.\\n<orqestra-file path="${p}">\\n${c}\\n</orqestra-file>`;',
      'const ask = \'<orqestra-need>[{"kind": "question", "task": "a", "ref": "Which colour?", "why": "x"}]</orqestra-need>\';',
    ].join("\n");
    const answer = `Done.\n<orqestra-file path="team/usage.test.ts">\n${content}\n</orqestra-file>\n<orqestra-brief>{"summary": "ok", "verified": [], "unresolved": []}</orqestra-brief>`;
    expect(parseNeeds(answer)).toEqual([]);
    expect(parseFiles(answer).files).toEqual([{ path: "team/usage.test.ts", content }]);
    expect(parseBrief(answer, "t1", ["t1"])?.summary).toBe("ok");
    // An answer in the older inline form still parses.
    expect(parseFiles('<orqestra-file path="a.js">x</orqestra-file>').files).toEqual([{ path: "a.js", content: "x" }]);
  });

  it("a reply with both reads only the real request", () => {
    for (const answer of [`${LITERAL_FILE}\n${REAL_NEED}`, `${REAL_NEED}\n${LITERAL_FILE}`]) {
      expect(parseNeeds(answer).map((n) => n.ref)).toEqual(["team/plan.ts"]);
      expect(splitAnswer(answer).files[0]!.content).toContain("Which colour?");
    }
  });
});

describe("in a team run", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-answer-")); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  class Tool implements ProviderAdapter {
    requests: ChatRequest[] = [];
    constructor(readonly id: ProviderId, private readonly answer: () => string) {}
    async status(): Promise<ProviderStatus> { throw new Error("not used"); }
    chat(request: ChatRequest) {
      this.requests.push(request);
      const q = new EventQueue<ChatEvent>();
      q.push({ type: "completed", text: this.answer(), usage: { inputTokens: 1, outputTokens: 1 }, limits: [] });
      q.end();
      return { events: q, stop() {} };
    }
  }

  it("a Builder that delivers a file quoting a request finishes in one call and the file is written verbatim", async () => {
    const codex = new Tool("codex", () => `Done.\n${LITERAL_FILE}\n<orqestra-brief>{"summary": "Tests added.", "verified": [], "unresolved": []}</orqestra-brief>`);
    const claude = new Tool("claude", () => '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>');
    const bob: TeamAgent = { id: "bu", name: "Bob", role: "Builder", priority: 1, tool: "codex", model: null, effort: null };
    const vera: TeamAgent = { id: "rv", name: "Vera", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };
    const plan = parsePlan({ goal: "Tests", tasks: [{ id: "t1", title: "Write tests", role: "Builder", goal: "Add the parser tests.", dependsOn: [], deliverables: ["team/return-brief.test.ts"] }] }, ["Builder", "Code Reviewer"]);
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents: [bob, vera], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: (e) => events.push(e) }).start();
    expect(events.at(-1)).toMatchObject({ status: "done" });
    expect(codex.requests).toHaveLength(1);
    expect(events.some((e) => e.type === "task" && e.status === "waiting_context")).toBe(false);
    expect(fs.readFileSync(path.join(dir, "team", "return-brief.test.ts"), "utf8")).toContain("Which colour?");
  });
});
