import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AccessService } from "../access/access-service";
import { AccessStore } from "../access/access-store";
import { managerFolderView } from "../manager-context";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter } from "../providers/types";
import { parsePlan } from "../team/plan";
import { TeamRun, type TeamAgent, type TeamEvent } from "../team/runner";
import { readAgentFolder, RoleIndex } from "./agent-folders";
import { Workspaces } from "./index";
import { VirtualResources } from "./virtual-resources";

const agent = (role: string, extra: Partial<TeamAgent> = {}): TeamAgent => ({
  id: role, name: role, role, priority: 1, tool: "codex", model: null, effort: null, ...extra,
});
const view = (actor: TeamAgent) => ({
  actor, task: { id: "own", title: "Work", role: actor.role, status: "working", dependsOn: ["before"] },
  context: { goal: "Keep it working", acceptance: ["Prove the result"], verify: "Check the change" },
  listProject: () => [{ ref: "/project/allowed.ts" }],
  listResources: () => [{ workspaceId: "app" }],
  skills: [{ id: "own-skill", name: "Assigned skill" }],
  tools: [{ id: "check", label: "Approved check" }],
  shared: [{ taskId: "before", topic: "decision" }],
  orchestration: () => ({ taskId: "own" }),
});

describe("agent folder views", () => {
  it("uses coordination metadata for the Manager and rejects the specialist view", () => {
    const folders = managerFolderView([{ name: "Dev", role: "Developer", ready: true }], { runs: [{
      status: "running", tasks: [{ id: "own", title: "Build", role: "Developer", status: "working", files: ["src/main.ts"], findings: ["private source evidence"] }],
    }] });
    expect(Object.keys(folders)).toEqual(["/orchestration/index", "/tasks"]);
    expect(folders["/orchestration/index"]).toContain("Developer");
    expect(JSON.stringify(folders)).not.toContain("private source evidence");
    expect(readAgentFolder("/project", view(agent("Manager")))).toBeNull();
  });

  it.each(["Developer", "Reviewer", "Researcher", "Database"])("derives the %s view from its current grant and task", (role) => {
    const current = view(agent(role));
    expect(readAgentFolder("/project", current)).toEqual([{ ref: "/project/allowed.ts" }]);
    expect(readAgentFolder("/context", current)).toMatchObject({ acceptance: ["Prove the result"] });
    expect(readAgentFolder("/tasks/other", current)).toBeNull();
    expect(readAgentFolder("/skills", current)).toEqual([{ id: "own-skill", name: "Assigned skill" }]);
    expect(readAgentFolder("/tools", current)).toBeNull();
    expect(readAgentFolder("/memory", current)).toBeNull();
  });

  it("honors explicit custom permission overrides and role or permission changes", () => {
    const current = agent("Specialist", { capabilities: ["database"], permissions: ["read", "run"] });
    expect(readAgentFolder("/tools", view(current))).toEqual([{ id: "check", label: "Approved check" }]);
    current.permissions = ["report"];
    current.role = "Developer";
    expect(readAgentFolder("/project", view(current))).toBeNull();
    expect(readAgentFolder("/index", view(current))).toBeNull();
    expect(readAgentFolder("/tools", view(current))).toBeNull();
    expect(readAgentFolder("/context", view(current))).toMatchObject({ resources: expect.not.arrayContaining(["/project", "/index", "/resources", "/tools"]) });
  });

  it("uses the existing qualification and backup rule while projecting availability separately", () => {
    const primary = agent("Developer", { id: "a", backups: ["b"] });
    const reserve = agent("Builder", { id: "b", tool: "claude" });
    const reportOnly = agent("Custom", { id: "c", capabilities: ["code"], permissions: ["report"] });
    const privateProvider = agent("Developer", { id: "d", tool: "conn_private" as TeamAgent["tool"], ready: false });
    let exhausted = false;
    const index = new RoleIndex([primary, reserve, reportOnly, privateProvider], {
      projectId: "local-project", assignment: (id) => id === "a" ? "own" : null,
      unavailable: (member) => exhausted && member.id === "a",
    });
    const needs = { role: "Developer", capabilities: ["code"] as const, permissions: ["write"] as const };
    const requirements = { role: needs.role, capabilities: [...needs.capabilities], permissions: [...needs.permissions] };
    expect(index.candidates({}, requirements).map((member) => member.id)).toEqual(["a", "d"]);
    expect(index.candidates({ agentId: "b" }, requirements).map((member) => member.id)).toContain("b");
    expect(index.read("/orchestration/agents/a", { taskId: "own", eligible: [] })).toMatchObject({ assignment: "own", available: false, projectId: "local-project" });
    expect(JSON.stringify(index.read("/orchestration/agents/d", { taskId: "own", eligible: [] }))).not.toContain("conn_private");
    exhausted = true;
    expect(index.candidates({}, requirements).map((member) => member.id)).toContain("b");
    primary.permissions = ["report"];
    expect(index.candidates({}, requirements).map((member) => member.id)).not.toContain("a");
  });

  it("resolves worker and Reviewer folder needs in a real run without widening the task scope", async () => {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-folders-")));
    try {
      const workspaces = new Workspaces(base, { grantedFolders: () => [], checkoutFor: () => null, repoOf: () => null });
      const workspace = workspaces.dir("p1", "team-run");
      fs.writeFileSync(path.join(workspace, "allowed.txt"), "scoped content");
      fs.writeFileSync(path.join(workspace, "hidden.txt"), "outside the task");
      const access = new AccessService(new AccessStore(base), (id) => workspaces.dir(id, "team-run"));
      const virtualResources = new VirtualResources(workspaces.resolver.resolve("p1", "team-run"), access);
      const plan = parsePlan({ goal: "Write a report", tasks: [{
        id: "own", title: "Write report", goal: "Review allowed material", role: "Builder", dependsOn: [], deliverables: ["report.md"],
        handoff: { deliverable: "report.md", references: [{ file: "allowed.txt", why: "Input", full: true }], acceptance: ["Keep evidence"] },
      }] }, ["Builder", "Code Reviewer"]);
      const user = (refs: string[]) => `<orqestra-need>${JSON.stringify(refs.map((ref) => ({ kind: "file", ref })))}</orqestra-need>`;
      const workerRequests: string[] = [], reviewerRequests: string[] = [];
      const tool = (id: "claude" | "codex", log: string[], replies: string[]): ProviderAdapter => ({
        id, status: async () => { throw new Error("not used"); },
        chat(request: ChatRequest) {
          log.push(request.text);
          const queue = new EventQueue<ChatEvent>();
          queue.push({ type: "completed", text: replies.shift()!, usage: null, limits: [] });
          queue.end();
          return { events: queue, stop() {} };
        },
      });
      const events: TeamEvent[] = [];
      await new TeamRun({ plan, projectId: "p1", agents: [agent("Builder"), agent("Code Reviewer", { tool: "claude" })],
        workspace, cwd: workspace, virtualResources,
        adapters: {
          codex: tool("codex", workerRequests, [user(["/project", "/orchestration/index", "/project/hidden.txt"]), '<orqestra-file path="report.md">Evidence.</orqestra-file>']),
          claude: tool("claude", reviewerRequests, [user(["/project/allowed.txt#L1", "/index/app/allowed.txt#L1", "/tasks/own"]), '<orqestra-review>{"approved":true,"problems":[]}</orqestra-review>']),
        }, emit: (event) => events.push(event),
      }).start();
      expect(workerRequests[1]).toContain("/project/allowed.txt");
      expect(workerRequests[1]).toContain("eligibleAgentIds");
      expect(workerRequests[1]).toContain("requested resource is unavailable");
      expect(workerRequests[1]).not.toContain("outside the task");
      expect(reviewerRequests[0]).toContain("scoped content");
      expect(reviewerRequests[1]?.match(/1: scoped content/g)).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ type: "run-finished", status: "done", totals: { calls: 4 } });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
