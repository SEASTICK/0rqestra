// Give tasks the files they name up front (engine speed-up, fix 6): before a worker's first request, the files of the
// tasks it depends on and the project files its mission names (such as the spec), so it does not stop to ask for them.
// Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { namedFiles, resolveHandoff } from "./handoff.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-up-front-"));
  fs.writeFileSync(path.join(dir, "SPEC.md"), "# Padel\nSPEC-MARKER: slots are 08:00 to 22:00.\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Scripted implements ProviderAdapter {
  work: string[] = [];
  constructor(readonly id: ProviderId, private readonly files: Record<string, string>) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work");
    if (!review) this.work.push(request.text);
    const d = /Deliver exactly these files: ([^\s,]+)/.exec(request.text)?.[1] ?? "x.js";
    const queue = new EventQueue<ChatEvent>();
    const text = review ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : `Done.\n<orqestra-file path="${d}">\n${this.files[d] ?? "x"}\n</orqestra-file>`;
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 10);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Developer", "Code Reviewer"];
const plan = parsePlan({ goal: "Padel booking (see SPEC.md)", tasks: [
  { id: "db", title: "Store", role: "Developer", goal: "src/db.js with the slot store, as SPEC.md says.", dependsOn: [], deliverables: ["src/db.js"] },
  { id: "api", title: "API", role: "Developer", goal: "src/api.js on top of the store.", dependsOn: ["db"], deliverables: ["src/api.js"] },
] }, roles);
const dev: TeamAgent = { id: "d1", name: "Dev", role: "Developer", priority: 1, tool: "codex", model: null, effort: null };
const rev: TeamAgent = { id: "r1", name: "Rev", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };

describe("files a task names, up front", () => {
  it("finds the project files a mission names", () => {
    expect(namedFiles(plan, plan.tasks[0]!)).toEqual(["SPEC.md"]);
    // Its own deliverable is not a file to give it; the plan's goal names the spec for every task.
    expect(namedFiles(plan, plan.tasks[1]!)).toEqual(["SPEC.md"]);
  });

  it("puts the spec its mission names and the code of the task it depends on in the first prompt, with no round trip", async () => {
    const codex = new Scripted("codex", { "src/db.js": "export const DB_MARKER = 'store';", "src/api.js": "import { DB_MARKER } from './db.js';" });
    const claude = new Scripted("claude", {});
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents: [dev, rev], adapters: { claude, codex }, workspace: dir, cwd: dir, emit: (e) => void events.push(e) }).start();
    const [dbFirst, apiFirst] = codex.work;
    expect(dbFirst).toContain("SPEC-MARKER");
    expect(apiFirst).toContain("--- src/db.js (from task db");
    expect(apiFirst).toContain("export const DB_MARKER = 'store';");
    expect(apiFirst).toContain("SPEC-MARKER");
    expect(events.some((e) => e.type === "task" && e.status === "waiting_context")).toBe(false);
    expect((events.at(-1) as { status: string }).status).toBe("done");
  });

  it("stays within the size limit and lists what does not fit, to ask for", () => {
    fs.writeFileSync(path.join(dir, "SPEC.md"), "x".repeat(5000));
    const r = resolveHandoff(plan, plan.tasks[0]!, dir, new Map(), 1000);
    const spec = r.attachments.find((a) => a.path === "SPEC.md")!;
    expect(spec.content.length).toBeLessThanOrEqual(1100);
    const tiny = resolveHandoff(plan, plan.tasks[0]!, dir, new Map(), 0);
    expect(tiny.attachments.find((a) => a.path === "SPEC.md")!.content).toMatch(/Not included yet/);
  });
});
