import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "../access/access-service";
import { AccessStore } from "../access/access-store";
import { buildPrompt } from "../providers/history";
import { EventQueue, type ChatEvent, type ProviderAdapter } from "../providers/types";
import { Workspaces } from "../workspace";
import { VirtualResources } from "../workspace/virtual-resources";
import { qualifies, taskNeeds } from "./assignment";
import { ProjectDecisions, questionKey } from "./communication";
import { applyPlaybook, assessmentOf, managerProtocol, memoryRef, taskAssessment } from "./orchestration-context";
import { parsePlan } from "./plan";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner";

let temp: string;
beforeEach(() => { temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-orchestration-"))); });
afterEach(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));

const agent = (id: string, role: string, more: Partial<TeamAgent> = {}): TeamAgent => ({
  id, name: id, role, priority: 1, tool: "codex", model: null, effort: null, ...more,
});
const qa = agent("review", "Reviewer", { tool: "claude" });
const manager = agent("manager", "Manager");
const approved = '<orqestra-review>{"approved":true,"problems":[]}</orqestra-review>';
const need = (ref: string) => '<orqestra-need>' + JSON.stringify({ kind: "file", ref }) + '</orqestra-need>';
const deliver = (file: string, text: string) => '<orqestra-file path="' + file + '">\n' + text + '\n</orqestra-file>';
const task = (id: string, role: string, file: string, more: Record<string, unknown> = {}) => ({
  id, title: id, role, goal: "Complete " + id, dependsOn: [], deliverables: [file],
  handoff: { deliverable: file, acceptance: ["Conform to the mission."] }, ...more,
});

function adapter(id: "codex" | "claude", respond: (prompt: string) => string): ProviderAdapter {
  return {
    id, status: async () => { throw new Error("Status is not used"); },
    chat(request) {
      const events = new EventQueue<ChatEvent>();
      events.push({ type: "completed", text: respond(request.text), usage: null, limits: [] });
      events.end();
      return { events, stop() {} };
    },
  };
}

function fixture(projectId = "project") {
  const store = new AccessStore(temp);
  const workspaces = new Workspaces(temp, { checkoutFor: () => null, grantedFolders: () => [], repoOf: () => null });
  const dir = workspaces.dir(projectId, "team-run");
  const access = new AccessService(store, (id) => workspaces.dir(id, "team-run"));
  const virtual = new VirtualResources(workspaces.resolver.resolve(projectId, "team-run"), access);
  return { dir, access, virtual };
}

describe("project orchestration resources", () => {
  it("persists versioned rules alongside legacy decisions and applies only additive requirements", () => {
    const dir = path.join(temp, "decisions");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "project.json"), "[]");
    const decisions = new ProjectDecisions(dir);
    const book = decisions.updatePlaybook("project", 1, [{ role: "Builder", capabilities: ["test"], permissions: ["run"], review: ["security-review"] }]);
    expect(new ProjectDecisions(dir).playbook("project")).toEqual(book);
    expect(new ProjectDecisions(dir).playbook("other").version).toBe(1);
    expect(() => decisions.updatePlaybook("project", 1, [])).toThrow(/changed/);
    expect(() => decisions.updatePlaybook("project", 2, [{ role: "Manager" }])).toThrow(/specialist/);
    expect(() => decisions.updatePlaybook("project", 2, [{ role: "Builder", permissions: ["admin"] }])).toThrow(/permissions/);
    const original = parsePlan({ goal: "build", tasks: [task("code", "Builder", "app.js")] }, ["Builder"]).tasks[0]!;
    const changed = applyPlaybook(original, book);
    expect(changed).toMatchObject({ requires: ["code", "test"], review: ["review", "security-review"] });
    expect(taskNeeds(changed).permissions).toEqual(["run", "write"]);
    expect(qualifies(agent("no-write", "Builder", { capabilities: ["test"], permissions: ["read", "run"] }), taskNeeds(changed))).toBe(false);
    expect(applyPlaybook({ ...original, open: true }, book)).not.toHaveProperty("playbookPermissions");
    expect(taskAssessment(changed)).toMatchObject({ acceptance: ["Conform to the mission."], status: "not_run" });
    expect(assessmentOf({ ...changed, role: "UI Developer" }).id).toBe("ui");
    expect(assessmentOf({ ...changed, role: "Release Auditor", requires: [] }, agent("auditor", "Release Auditor")).id).toBe("custom");
  });

  it("routes specialist work, a backup and a blocked task with independent review and scoped handoffs", async () => {
    const { dir, virtual } = fixture();
    fs.writeFileSync(path.join(dir, "api-contract.ts"), "export const API_SENTINEL = true;\n");
    fs.writeFileSync(path.join(dir, "private-unrelated.ts"), "export const PRIVATE_SENTINEL = true;\n");
    const decisions = new ProjectDecisions(null);
    const book = decisions.updatePlaybook("project", 1, [
      { role: "Builder", capabilities: ["test"], instructions: "Cover the form contract explicitly." },
      { role: "Database", permissions: ["run"], instructions: "Keep migrations reversible." },
    ]);
    const agents = [manager, agent("first", "Builder"), agent("form", "Builder", { capabilities: ["test"], priority: 2 }),
      qa, agent("db", "Database", { backups: ["backup"], backupMode: "auto" }),
      agent("backup", "Database", { permissions: ["read", "write", "run"] }),
      agent("custom", "Release Auditor", { permissions: ["read", "report"] }),
      agent("research", "Researcher")];
    const plan = parsePlan({ goal: "Update the form and data", tasks: [
      task("research", "Researcher", "research.md", { title: "Find API contract" }),
      task("form", "Builder", "form.mjs", { dependsOn: ["research"], handoff: {
        deliverable: "form.mjs", acceptance: ["Return the requested form."],
        references: [{ file: "api-contract.ts", full: true, why: "Interface" }, { task: "research", why: "Source discovery" }],
      } }),
      task("db", "Database", "data.sql"),
      task("release", "Release Auditor", "release.md", { dependsOn: ["form"] }),
      task("blocked", "Builder", "blocked.mjs", { handoff: { requiredSkills: ["not-installed"] } }),
    ] }, agents.map(({ role }) => role));
    const files: Record<string, [string, string]> = {
      research: ["research.md", "Contract located."], form: ["form.mjs", "export const form = true;"],
      db: ["data.sql", "CREATE TABLE demo (id integer);"], release: ["release.md", "Release notes."],
    };
    const prompts: string[] = [];
    let formReviews = 0;
    const events: TeamEvent[] = [];
    const start = performance.now();
    await new TeamRun({ runId: "team", plan, agents, workspace: dir, cwd: dir, projectId: "project", virtualResources: virtual, playbook: book,
      emit: (event) => events.push(event), adapters: {
        codex: adapter("codex", (prompt) => {
          prompts.push(prompt);
          const id = /HANDOFF for task (\w+)/.exec(prompt)![1]!;
          if (id === "release" && !prompt.includes("/tasks/release/assessment\n")) return need("/tasks/release/assessment");
          return deliver(...files[id]!);
        }),
        claude: adapter("claude", (prompt) => {
          prompts.push(prompt);
          if (!prompt.includes("Return the requested form.")) return approved;
          expect(prompt).toContain("API_SENTINEL");
          expect(prompt).toContain("/orchestration/assessments/reviewer");
          return ++formReviews === 1 ? '<orqestra-review>{"approved":false,"problems":["Check the API contract again."]}</orqestra-review>' : approved;
        }),
      },
    }).start();
    const assignments = Object.fromEntries(events.flatMap((e) => e.type === "task" && e.status === "working" ? [[e.taskId, e.agentId]] : []));
    expect(assignments).toEqual({ research: "research", form: "form", db: "backup", release: "custom" });
    const successful = events.filter((e) => e.type === "result" && e.result.status === "done");
    expect(new Set(successful.flatMap((e) => e.type === "result" ? [e.result.taskId] : []))).toEqual(new Set(Object.keys(assignments)));
    expect(events.some((e) => e.type === "task" && e.taskId === "blocked" && e.status === "blocked")).toBe(true);
    expect(formReviews).toBe(2);
    expect(prompts[0]).toBeDefined();
    expect(prompts.some((prompt) => prompt.includes("Relevant file references: /index/app/api-contract.ts"))).toBe(true);
    expect(prompts.some((prompt) => prompt.includes("Cover the form contract explicitly."))).toBe(true);
    expect(prompts.some((prompt) => prompt.includes('"/orchestration/assessments/custom"') && prompt.includes('"status":"not_run"'))).toBe(true);
    expect(prompts.join("\n")).not.toContain("PRIVATE_SENTINEL");
    expect(events.at(-1)).toMatchObject({ type: "run-finished", totals: { calls: 11, contextRequests: 1 } });
    console.info("phase6-team", { assignments, completed: 4, blocked: 1, formReviews, calls: prompts.length, elapsedMs: Math.round(performance.now() - start) });
  });

  it("keeps four discovery references for a small mission and expands a relevant larger one", async () => {
    const { dir, virtual } = fixture();
    const references = Array.from({ length: 6 }, (_, index) => "policy-" + index + ".md");
    for (const file of references) fs.writeFileSync(path.join(dir, file), "Approved task context.");
    for (let index = 0; index < 9; index++) fs.writeFileSync(path.join(dir, "api-endpoint-" + index + ".mjs"), "export const endpoint = 1;");
    const researchers = [agent("research", "Researcher"), qa];
    for (const [size, files] of [[4, []], [8, references]] as const) {
      const plan = parsePlan({ goal: "Find API endpoint", tasks: [task("research", "Researcher", "report.md", {
        title: "Find API endpoint", handoff: { deliverable: "report.md", references: files.map((file) => ({ file })) },
      })] }, ["Researcher", "Reviewer"]);
      let first = "";
      await new TeamRun({ plan, agents: researchers, workspace: dir, cwd: dir, virtualResources: virtual, emit() {},
        adapters: { codex: adapter("codex", (prompt) => { first ||= prompt; return deliver("report.md", "Endpoint metadata."); }),
          claude: adapter("claude", () => approved) } }).start();
      expect(first.match(/\/index\/app\/api-endpoint-\d\.mjs/g)).toHaveLength(size);
      expect(first).not.toContain("export const endpoint");
    }
  });

  it("reuses scoped verified results across runs and rejects outdated, revoked and private project knowledge", async () => {
    const { dir, access, virtual } = fixture();
    const decisions = new ProjectDecisions(null);
    const book = decisions.playbook("project");
    fs.writeFileSync(path.join(dir, "contract.mjs"), "export const contract = 1;\n");
    const key = questionKey("Form architecture convention");
    decisions.ask({ key, projectId: "project", runId: "setup", question: "Form architecture convention", options: [], why: "", blocker: "",
      route: "simple", basis: {}, asker: { taskId: "form", missionId: "setup:form", agentId: "dev", agentName: "dev" } });
    decisions.answer("project", key, "Use the narrow adapter boundary.", {});
    expect(managerProtocol(book, decisions.decided("project"), "Form architecture", ["Builder"])).toBe("");
    decisions.share("project", key, true);
    const compact = managerProtocol(book, decisions.decided("project"), "Form architecture", ["Builder"]);
    const managerPrompt = buildPrompt([], "Implement the form", [{ name: "Builder", role: "Builder", ready: true }],
      null, "plan", [], undefined, true, { projectProtocol: compact });
    expect(managerPrompt).toContain("Use the narrow adapter boundary.");
    expect(managerPrompt).not.toContain("contract.mjs");

    async function run(id: string, observeMemory: boolean, noRead = false) {
      const plan = parsePlan({ goal: "Form architecture", tasks: [task("form", "Builder", "form.mjs", {
        title: "Form architecture", handoff: { deliverable: "form.mjs", references: [{ file: "contract.mjs", full: true }] },
      })] }, ["Builder", "Reviewer"]);
      const events: TeamEvent[] = [];
      const worker: string[] = [];
      const review: string[] = [];
      const start = performance.now();
      await new TeamRun({ plan, runId: id, workspace: dir, cwd: dir, projectId: "project", decisions, playbook: book, virtualResources: virtual,
        memory: (projectId) => observeMemory ? access.missionMemory(projectId) : [],
        agents: [manager, agent("dev", "Builder", noRead ? { permissions: ["write"] } : {}), qa],
        adapters: {
          codex: adapter("codex", (prompt) => {
            worker.push(prompt);
            if (worker.length === 1 && !prompt.includes("Previously reviewed project work")) return need("/memory");
            return deliver("form.mjs", "export const form = true;\n");
          }),
          claude: adapter("claude", (prompt) => { review.push(prompt); return approved; }),
        },
        emit: (event) => { events.push(event); access.runEvent("project", id, event); },
      }).start();
      const last = events.at(-1);
      return { worker, review, last, elapsedMs: Math.round(performance.now() - start) };
    }

    const seed = await run("seed", false);
    const original = access.missionMemory("project")[0]!;
    expect(original.memory?.sources.map(({ path }) => path).sort()).toEqual(["contract.mjs", "form.mjs"]);
    const repeated = await run("repeated", true);
    expect(seed.last).toMatchObject({ status: "done", totals: { calls: 3, contextRequests: 1 } });
    expect(repeated.last).toMatchObject({ status: "done", totals: { calls: 2, contextRequests: 0 } });
    expect(repeated.worker[0]).toContain(memoryRef(original));
    expect(repeated.worker[0]).toContain("Use the narrow adapter boundary.");
    expect(repeated.review[0]).toContain("export const contract");
    expect(repeated.review[0]).not.toContain("Previously reviewed project work");
    expect(access.missionMemory("other")).toEqual([]);
    const denied = await run("denied", true, true);
    expect(denied.worker).toEqual([]);
    const recent = access.missionMemory("project")[0]!;
    expect(access.revokeMemory("project", memoryRef(recent))).toBe(true);
    expect(access.memoryOverview("project", () => true)[0]?.status).toBe("revoked");
    decisions.replace("project", key, "Use a different boundary.", {});
    expect(access.memoryOverview("project", () => false).some(({ status }) => status === "outdated")).toBe(true);
    fs.writeFileSync(path.join(dir, "contract.mjs"), "export const contract = 2;\n");
    const changed = await run("changed", true);
    expect(changed.worker[0]).not.toContain("Previously reviewed project work");
    expect(changed.worker[0]).toContain("Use a different boundary.");

    const metrics = (result: typeof seed) => ({
      workerChars: result.worker.reduce((total, prompt) => total + prompt.length, 0), reviewerChars: result.review[0]?.length,
      elapsedMs: result.elapsedMs,
    });
    console.info("phase6-replay", { seed: metrics(seed), repeated: metrics(repeated), memoryRecordsRetrieved: 1 });
  });
});
