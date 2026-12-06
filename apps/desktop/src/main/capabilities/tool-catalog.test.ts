import { AccessService } from "../access/access-service";
import { AccessStore } from "../access/access-store";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogFor, FIXED_CHECK_SCHEMA, searchCapabilities, type SpecialistIntegration } from "./tool-catalog";
import { SkillStore } from "./skill-store";
import { useSkillStore } from "./registry";
import { buildPrompt } from "../providers/history";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter } from "../providers/types";
import { parsePlan } from "../team/plan";
import { TeamRun, type TeamAgent, type TeamEvent } from "../team/runner";

let root: string;
let store: SkillStore;
beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-capabilities-")));
  store = new SkillStore(root);
  useSkillStore(store);
});
afterEach(() => {
  useSkillStore(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const install = (name: string, marker: string) => store.install(store.stageText("SKILL.md",
  `---\nname: ${name}\ndescription: Approved prototype skill\n---\n${marker}\n`).selectionId);

function agent(id: string, role: string, tool: "codex" | "claude", extra: Partial<TeamAgent> = {}): TeamAgent {
  return { id, agentKey: id, name: id, role, tool, priority: 1, model: null, effort: null, ...extra };
}

function tool(id: "codex" | "claude", respond: (prompt: string) => string, integration?: SpecialistIntegration): ProviderAdapter {
  return { id, ...(integration ? { specialistIntegration: integration } : {}),
    status: async () => { throw new Error("Status is not used"); },
    chat(request: ChatRequest) {
      const events = new EventQueue<ChatEvent>();
      events.push({ type: "completed", text: respond(request.text), usage: null, limits: [] });
      events.end();
      return { events, stop() {} };
    },
  };
}

const review = '<orqestra-review>{"approved":true,"problems":[]}</orqestra-review>';
const need = (kind: string, ref: string) => `<orqestra-need>${JSON.stringify({ kind, ref })}</orqestra-need>`;
const output = (file: string, content: string) => `<orqestra-file path="${file}">\n${content}\n</orqestra-file>`;

describe("specialist capability discovery", () => {
  it("separates installed, project, agent and revoked skills and invalidates a loaded version", () => {
    const coding = install("Careful Coding", "VERSION_ONE");
    const notes = install("Research Notes", "RESEARCH");
    store.assign("builder", coding.id, "Builder");
    expect(store.allowedFor("builder", [notes.id]).map(({ id }) => id)).toEqual([coding.id, notes.id]);
    expect(store.allowedFor("other")).toEqual([]);
    expect(store.get(coding.id)?.instructions).toBe("VERSION_ONE");
    const updated = install("Careful Coding", "VERSION_TWO");
    expect(updated.id).toBe(coding.id);
    expect(updated.version).not.toBe(coding.version);
    expect(store.get(coding.id)?.instructions).toBe("VERSION_TWO");
    fs.unlinkSync(path.join(root, "skills", coding.id, "SKILL.md"));
    expect(store.hasInstructions(coding.id)).toBe(false);
    expect(store.get(coding.id)).toBeNull();
    store.setEnabled("builder", coding.id, false);
    expect(store.allowedFor("builder", [coding.id]).map(({ id }) => id)).toEqual([]);
  });

  it("reads only imported textual skill resources through their relative references", () => {
    const dir = path.join(root, "import");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "SKILL.md"), "# Notes\nUse the attached note.");
    fs.writeFileSync(path.join(dir, "note.md"), "Approved reference");
    fs.writeFileSync(path.join(dir, "example.js"), "private");
    const record = store.install(store.stagePath(dir).selectionId);
    expect(store.resources(record.id)).toEqual(["note.md"]);
    expect(store.resource(record.id, "note.md")).toBe("Approved reference");
    expect(store.resource(record.id, "../skills.json")).toBeNull();
    expect(store.resource(record.id, "example.js")).toBeNull();
  });

  it("filters by permissions and reports unavailable connectors without loading a schema", () => {
    const schema = vi.fn();
    const integration: SpecialistIntegration = {
      catalog: () => [
        { id: "schema-check", name: "Schema check", description: "SQL", origin: "plugin", kind: "tool", available: true },
        { id: "handbook", name: "Handbook", description: "Guide", origin: "mcp", kind: "resource", available: false },
      ],
      schema, use: async () => ({ ok: false, text: "" }),
    };
    const scope = { projectId: "p1", taskId: "t", agentKey: "dev", provider: "codex" } as const;
    const entries = catalogFor({ mayRead: true, mayRun: false, integration, scope });
    expect(searchCapabilities(entries, "guide")).toMatchObject([{ ref: "/resources/connectors/handbook", available: false }]);
    expect(schema).not.toHaveBeenCalled();
    expect(FIXED_CHECK_SCHEMA.additionalProperties).toBe(false);
  });

  it("keeps full skill text out of strict Manager prompts and preserves solo invocation", () => {
    const manager = { skills: [{ id: "research", name: "Research", description: "Private details" }],
      invoked: [{ id: "research", name: "Research", instructions: "SECRET_SKILL_BODY" }] };
    const strict = buildPrompt([], "Plan research", [{ name: "Researcher", role: "Researcher", ready: true }], null, "plan", [], manager, true);
    expect(strict).not.toContain("SECRET_SKILL_BODY");
    expect(buildPrompt([], "/research hello", [], null, "auto", [], manager)).toContain("SECRET_SKILL_BODY");
  });

  it("runs a four-role scripted demo with selective skills, one lazy plugin schema and one MCP resource", async () => {
    const [coding, database, research, qa] = [install("Careful Coding", "ONLY_CODING"), install("Schema Work", "ONLY_DATABASE"),
      install("Research Notes", "ONLY_RESEARCH"), install("Independent QA", "ONLY_REVIEW")];
    install("Long Unused", "UNUSED_MARKER".repeat(900));
    install("Extra Unused", "UNUSED_TOOL_HINT".repeat(500));
    store.assign("dev", coding.id, "Developer");
    store.assign("db", database.id, "Database");
    store.assign("qa", qa.id, "Reviewer");
    const schema = vi.fn(() => FIXED_CHECK_SCHEMA);
    const use = vi.fn(async (_scope, id: string) => ({ ok: true, text: id === "schema-check" ? "Scripted tool: validated" : "Scripted MCP resource" }));
    const provider: SpecialistIntegration = {
      catalog: ({ agentKey, projectId }) => projectId !== "p1" ? [] : agentKey === "db" ? [
        { id: "schema-check", name: "Schema check", description: "Inspect schema", origin: "plugin", kind: "tool", available: true },
        ...Array.from({ length: 10 }, (_, n) => ({ id: `unused-${n}`, name: `Unused ${n}`, description: "Other approved check", origin: "plugin" as const, kind: "tool" as const, available: true })),
      ] : agentKey === "res" ? [{ id: "handbook", name: "Handbook", description: "Project handbook", origin: "mcp", kind: "resource", available: true }] : [],
      schema, use,
    };
    const plan = parsePlan({ goal: "Prototype capabilities", tasks: [
      { id: "dev", title: "Careful Coding", goal: "Write developer note", role: "Developer", dependsOn: [], deliverables: ["dev.md"],
        handoff: { deliverable: "dev.md", reviewSkills: [qa.id] } },
      { id: "db", title: "Database schema", goal: "Define a table", role: "Database", dependsOn: ["dev"], deliverables: ["data.sql"],
        handoff: { deliverable: "data.sql", skills: [database.id, database.id], requiredSkills: [database.id], tools: ["/tools/schema-check"] } },
      { id: "res", title: "Research handbook", goal: "Find the approved note", role: "Researcher", dependsOn: ["db"], deliverables: ["research.md"],
        handoff: { deliverable: "research.md", skills: [research.id], tools: ["/resources/connectors/handbook"] } },
    ] }, ["Developer", "Database", "Researcher", "Code Reviewer"]);
    const agents = [agent("dev", "Developer", "codex"), agent("db", "Database", "codex", { permissions: ["read", "write", "run"] }),
      agent("res", "Researcher", "codex", { projectSkills: [research.id] }), agent("qa", "Code Reviewer", "claude")];
    const record: Record<string, string[]> = { dev: [], db: [], res: [], qa: [] };
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, workspace: root, cwd: root, projectId: "p1", emit: (e) => events.push(e),
      adapters: {
        codex: tool("codex", (prompt) => {
          const id = /HANDOFF for task (dev|db|res)/.exec(prompt)![1]!;
          const count = record[id]!.push(prompt);
          if (id === "dev") return output("dev.md", "Dev note");
          if (id === "res") return count === 1 ? need("file", "/resources/connectors/handbook") : output("research.md", "Read the approved note");
          if (count === 1) return need("file", "/tools/schema-check/schema");
          if (count === 2) return need("check", "/tools/schema-check");
          return output("data.sql", "CREATE TABLE example (id INTEGER);");
        }, provider),
        claude: tool("claude", (prompt) => { record.qa!.push(prompt); return review; }),
      },
    }).start();
    expect(record.dev![0]).toContain("ONLY_CODING");
    expect(record.db![0]?.match(/ONLY_DATABASE/g)).toHaveLength(1);
    expect(record.res![0]).toContain("ONLY_RESEARCH");
    expect(record.db![0]).not.toContain("unused-0");
    expect(record.db![0]).toContain("Assigned capabilities: /tools/schema-check");
    expect(record.db![0]).not.toContain('"additionalProperties":false');
    expect(record.db![1]).toContain('"additionalProperties":false');
    expect(record.db![2]).toContain("Scripted tool: validated");
    expect(record.res![1]).toContain("Scripted MCP resource");
    expect(record.qa![0]).toContain("ONLY_REVIEW");
    expect(record.qa!.join("\n")).not.toMatch(/ONLY_DATABASE|ONLY_RESEARCH|Scripted MCP resource|UNUSED_MARKER/);
    expect(schema).toHaveBeenCalledTimes(1);
    expect(use.mock.calls.map((call) => call[1])).toEqual(["schema-check", "handbook"]);
    expect(events.at(-1)).toMatchObject({ type: "run-finished", status: "done", totals: { calls: 9, contextRequests: 3 } });
    const promptChars = Object.fromEntries(Object.entries(record).map(([id, prompts]) => [id, prompts.reduce((n, prompt) => n + prompt.length, 0)]));
    console.info("capability-demo", { installedSkills: store.list().length, assignedSkills: 4, selectedSkillChars: [coding, database, research, qa].reduce((n, skill) => n + (store.get(skill.id)?.instructions.length ?? 0), 0),
      availableDbTools: 11, loadedSchemas: schema.mock.calls.length, schemaChars: JSON.stringify(FIXED_CHECK_SCHEMA).length, promptChars });
  });

  it("rechecks a revoked scoped tool before execution and does not send its output", async () => {
    let active = true;
    const use = vi.fn(async () => ({ ok: true, text: "SHOULD NOT RUN" }));
    const provider: SpecialistIntegration = {
      catalog: () => [{ id: "fixed", name: "Fixed check", description: "", origin: "mcp", kind: "tool", available: active }],
      schema: () => FIXED_CHECK_SCHEMA, use,
    };
    const plan = parsePlan({ goal: "Check", tasks: [{ id: "t", title: "Check", goal: "Write note", role: "Developer", dependsOn: [], deliverables: ["note.md"],
      handoff: { tools: ["/tools/fixed"] } }] }, ["Developer", "Code Reviewer"]);
    let calls = 0;
    await new TeamRun({ plan, projectId: "p1", agents: [agent("dev", "Developer", "codex", { permissions: ["read", "report", "run"] }), agent("qa", "Code Reviewer", "claude")],
      workspace: root, cwd: root, emit() {},
      adapters: { codex: tool("codex", (prompt) => {
        calls++;
        if (calls === 1) return need("file", "/tools/fixed/schema");
        if (calls === 2) {
          expect(prompt).toContain(JSON.stringify(FIXED_CHECK_SCHEMA));
          active = false;
          return need("check", "/tools/fixed");
        }
        expect(prompt).not.toContain("SHOULD NOT RUN");
        expect(prompt).not.toContain(JSON.stringify(FIXED_CHECK_SCHEMA));
        expect(prompt).toContain("unavailable or not permitted");
        return output("note.md", "Revoked");
      }, provider), claude: tool("claude", () => review) },
    }).start();
    expect(use).not.toHaveBeenCalled();
    expect(calls).toBe(3);
  });

  it("uses the real AccessService for a permitted fixed check without exposing its command in discovery", async () => {
    const accessStore = new AccessStore(root);
    const folder = accessStore.addFolder("p1", root).folders[0]!;
    accessStore.setAgent("p1", "dev", { commands: true });
    const label = "Approved local check";
    const command = `${JSON.stringify(process.execPath)} -e "console.log('phase-five-check')"`;
    accessStore.addCommand("p1", { label, command, folderId: folder.id, cwd: "" });
    const ref = `/tools/${accessStore.project("p1").commands[0]!.id}`;
    const access = new AccessService(accessStore, () => root);
    const plan = parsePlan({ goal: "Report the approved check", tasks: [
      { id: "local", title: "Check", goal: "Run the approved check", role: "Developer", dependsOn: [], deliverables: ["approved.md"], handoff: { tools: [ref] } },
    ] }, ["Developer", "Code Reviewer"]);
    const prompts: string[] = [];
    await new TeamRun({ plan, projectId: "p1",
      agents: [agent("dev", "Developer", "codex", { permissions: ["read", "report", "run"] }), agent("qa", "Code Reviewer", "claude")],
      workspace: root, cwd: root, computer: access.gateFor("p1"), emit() {},
      adapters: { codex: tool("codex", (prompt) => {
        prompts.push(prompt);
        if (prompts.length === 1) return need("file", "/tools/search/Approved");
        if (prompts.length === 2) return need("file", `${ref}/schema`);
        if (prompts.length === 3) return need("check", ref);
        return output("approved.md", "Checked");
      }), claude: tool("claude", () => review) },
    }).start();
    expect(prompts[1]).toContain(label);
    expect(prompts[1]).not.toContain("phase-five-check");
    expect(prompts[2]).toContain('"additionalProperties":false');
    expect(prompts[3]).toContain("phase-five-check");
    expect(access.recent("p1")).toContainEqual(expect.objectContaining({ action: "check", allowed: true }));
  });
});

describe("public MCP transport via TeamRun", () => {
  it.skipIf(process.env.ORQESTRA_VERIFY_PUBLIC_MCP !== "1")("uses a single scoped documentation tool through the real MCP server", async () => {
    const headers = new Headers({ accept: "application/json, text/event-stream", "content-type": "application/json" });
    let seq = 0;
    async function rpc(method: string, params = {}, notification = false) {
      const response = await fetch("https://developers.openai.com/mcp", {
        method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(notification ? {} : { id: ++seq }) }),
      });
      if (!response.ok) throw new Error(method + " returned HTTP " + response.status);
      const session = response.headers.get("mcp-session-id");
      if (session) headers.set("mcp-session-id", session);
      if (notification) return undefined;
      const body = await response.text();
      const json = response.headers.get("content-type")?.includes("text/event-stream")
        ? body.split(/\r?\n/).find((line) => line.startsWith("data: "))?.slice(6) : body;
      const reply = JSON.parse(json ?? "null");
      if (!reply?.result) throw new Error(method + " did not return a result");
      return reply.result;
    }
    const initialized = await rpc("initialize", {
      protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "0rqestra-phase45-test", version: "1" },
    });
    headers.set("mcp-protocol-version", initialized.protocolVersion);
    await rpc("notifications/initialized", {}, true);
    const { tools } = await rpc("tools/list") as { tools: { name: string; description: string; inputSchema: unknown }[] };
    const catalogued = tools.find(({ name }) => name === "list_openai_docs")!;
    expect(catalogued).toBeDefined();
    const ref = "/tools/" + catalogued.name;
    const permitted = ({ projectId, taskId, agentKey }: Parameters<SpecialistIntegration["catalog"]>[0]) =>
      projectId === "public-docs-test" && taskId === "docs" && agentKey === "research";
    const schema = vi.fn<SpecialistIntegration["schema"]>((scope, id) => permitted(scope) && id === catalogued.name ? catalogued.inputSchema : undefined);
    const use = vi.fn<SpecialistIntegration["use"]>(async (scope, id) => {
      if (!permitted(scope) || id !== catalogued.name) return { ok: false, text: "" };
      const result = await rpc("tools/call", { name: id, arguments: { limit: 1 } });
      const text = JSON.stringify(result.content ?? []).slice(0, 1000);
      return { ok: !result.isError && text.length > 10, text };
    });
    const adapter: SpecialistIntegration = {
      catalog: (scope) => permitted(scope) ? [{ id: catalogued.name, name: catalogued.name, description: catalogued.description,
        origin: "mcp", kind: "tool", available: true }] : [],
      schema, use,
    };
    const plan = parsePlan({ goal: "Check specialist tool routing", tasks: [
      { id: "docs", title: "Read docs", goal: "Read public documentation metadata", role: "Researcher", dependsOn: [], deliverables: ["docs.md"],
        handoff: { tools: [ref] } },
      { id: "other", title: "Other", goal: "Write unrelated report", role: "Developer", dependsOn: ["docs"], deliverables: ["other.md"] },
    ] }, ["Researcher", "Developer", "Code Reviewer"]);
    const agents = [agent("research", "Researcher", "codex", { permissions: ["read", "report", "run"] }),
      agent("other", "Developer", "codex", { permissions: ["read", "report", "run"] }), agent("qa", "Code Reviewer", "claude")];
    const events: TeamEvent[] = [];
    let authorizedPrompts = 0;
    let unrelatedPrompts = 0;
    const start = performance.now();
    await new TeamRun({ plan, agents, workspace: root, cwd: root, projectId: "public-docs-test", emit: (e) => events.push(e),
      adapters: { codex: tool("codex", (prompt) => {
        if (prompt.includes("HANDOFF for task docs")) {
          authorizedPrompts++;
          if (authorizedPrompts === 1) {
            expect(prompt).toContain("Assigned capabilities: " + ref);
            expect(prompt).not.toContain("maximum");
            return need("file", ref + "/schema");
          }
          if (authorizedPrompts === 2) {
            expect(prompt).toContain(JSON.stringify(catalogued.inputSchema));
            return need("check", ref);
          }
          expect(prompt).toMatch(/https?:/);
          expect(prompt).not.toContain("reported a failure");
          return output("docs.md", "Public docs metadata received.");
        }
        unrelatedPrompts++;
        expect(prompt).not.toContain(JSON.stringify(catalogued.inputSchema));
        if (unrelatedPrompts === 1) return "<orqestra-need>" + JSON.stringify([{ kind: "file", ref: ref + "/schema" }, { kind: "check", ref }]) + "</orqestra-need>";
        expect(prompt).toContain("unavailable or not permitted");
        return output("other.md", "Unrelated report.");
      }, adapter), claude: tool("claude", (prompt) => {
        expect(prompt).not.toContain(JSON.stringify(catalogued.inputSchema));
        return review;
      }) },
    }).start();
    expect(events.at(-1)).toMatchObject({ type: "run-finished", status: "done", totals: { calls: 7, contextRequests: 4 } });
    expect(schema).toHaveBeenCalledTimes(1);
    expect(use).toHaveBeenCalledTimes(1);
    console.info("public-mcp-demo", { server: initialized.serverInfo.name, advertised: tools.length, exposed: 1,
      schemaChars: JSON.stringify(catalogued.inputSchema).length, toolCalls: use.mock.calls.length, durationMs: Math.round(performance.now() - start) });
  });
});