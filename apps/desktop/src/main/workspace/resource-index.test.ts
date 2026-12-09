import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessService } from "../access/access-service";
import { AccessStore } from "../access/access-store";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter } from "../providers/types";
import { parsePlan } from "../team/plan";
import { TeamRun, type TeamAgent, type TeamEvent } from "../team/runner";
import { Workspaces } from "./index";
import { indexableWorkspaceFiles, ResourceIndex, type IndexSource } from "./resource-index";
import { VirtualResources } from "./virtual-resources";

let temp: string;
let workspaces: Workspaces;
let access: AccessService;
let root: string;
const put = (base: string, file: string, content: string) => {
  const full = path.join(base, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

beforeEach(() => {
  temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-index-")));
  const store = new AccessStore(temp);
  workspaces = new Workspaces(temp, {
    checkoutFor: () => null, grantedFolders: (id) => store.project(id).folders, repoOf: () => null,
  });
  access = new AccessService(store, (id) => workspaces.dir(id, "team-run"));
  root = workspaces.dir("one", "team-run");
  put(root, "src/main.ts", 'import { normalize } from "./helper.js";\nexport function submitForm() { return normalize("sentinel"); }\n');
  put(root, "src/helper.ts", 'export class Formatter {}\nexport const normalize = (s: string) => s.trim();\n');
  put(root, "test/main.test.ts", 'import { submitForm } from "../src/main.js";\n');
  put(root, "db/schema.sql", "CREATE TABLE widgets (id integer);\n");
  put(root, "api/routes.ts", 'router.get("/widgets", handler);\n');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(temp, { recursive: true, force: true });
});

function app(projectId = "one"): IndexSource {
  const scope = workspaces.resolver.resolve(projectId, "team-run");
  return { id: "app", resources: new VirtualResources(scope, access), paths: new Set(indexableWorkspaceFiles(scope.dir)) };
}

describe("workspace resource index", () => {
  it("finds file metadata without opening content and extracts numbered lines only when needed", () => {
    const index = new ResourceIndex();
    const read = vi.spyOn(access, "readWorkspaceFile");
    expect(index.search([app()], "path:src/main.ts")).toMatchObject([{
      ref: "/index/app/src/main.ts", fileType: "ts", resource: { projectId: "one", stamp: expect.any(String) },
    }]);
    expect(read).not.toHaveBeenCalled();
    const [hit] = index.search([app()], "text:sentinel");
    expect(hit?.ref).toBe("/index/app/src/main.ts#L2-10");
    expect(index.read([app()], hit!.ref, 200)?.content).toContain("2: export function submitForm");
    expect(index.search([app()], "text:sentinel")).toEqual([hit]);
  });

  it("ranks mission filename matches without reading source or matching every extension", () => {
    put(root, "docs/update.ts", "irrelevant");
    put(root, "src/form-settings.ts", "weaker filename match");
    put(root, "src/form-submit.ts", "relevant");
    const read = vi.spyOn(access, "readWorkspaceFile");
    expect(new ResourceIndex().search([app()], "path:Update formSubmit source file .ts").map(({ ref }) => ref))
      .toEqual(["/index/app/src/form-submit.ts"]);
    expect(read).not.toHaveBeenCalled();
  });

  it("finds lexical symbols, dependencies, tests, SQL definitions and API routes", () => {
    const index = new ResourceIndex();
    expect(index.search([app()], "symbol:formatter")[0]).toMatchObject({ symbols: [{ name: "Formatter", line: 1 }] });
    expect(index.search([app()], "deps:src/main.ts").map((hit) => hit.ref)).toEqual([
      "/index/app/src/main.ts", "/index/app/src/helper.ts",
    ]);
    expect(index.search([app()], "tests:src/main.ts").map((hit) => hit.ref)).toEqual([
      "/index/app/src/main.ts", "/index/app/test/main.test.ts",
    ]);
    expect(index.search([app()], "symbol:widgets").map((hit) => hit.kind).sort()).toEqual(["api", "schema"]);
  });

  it("reuses unchanged metadata and refreshes only edited or newly named files", () => {
    const index = new ResourceIndex();
    const read = vi.spyOn(access, "readWorkspaceFile");
    const [old] = index.search([app()], "symbol:normalize");
    expect(old?.version).toBeTruthy();
    read.mockClear();
    expect(index.search([app()], "symbol:normalize")[0]?.version).toBe(old?.version);
    expect(read).not.toHaveBeenCalled();
    put(root, "src/helper.ts", "export function replaced() {}\n");
    expect(index.search([app()], "symbol:normalize")).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(index.search([app()], "symbol:replaced")[0]?.version).not.toBe(old?.version);
    fs.renameSync(path.join(root, "src/helper.ts"), path.join(root, "src/renamed.ts"));
    expect(index.read([app()], "/index/app/src/helper.ts", 100)).toBeNull();
    expect(index.search([app()], "deps:src/main.ts")[0]?.dependencies).toEqual([]);
    expect(index.search([app()], "symbol:replaced")[0]?.ref).toContain("src/renamed.ts");
    fs.rmSync(path.join(root, "src/renamed.ts"));
    expect(index.search([app()], "symbol:replaced")).toEqual([]);
  });

  it("finds symbols, text and tests in a project with hundreds of files, whatever the file names", () => {
    for (let i = 0; i < 300; i++) put(root, `src/mod${String(i).padStart(3, "0")}.ts`, `export const value${i} = ${i};\n`);
    put(root, "src/zz/payments.ts", "export function chargeCustomerCard() { return 1; }\n// uniqueneedle\n");
    put(root, "test/zz/billing.test.ts", 'import { chargeCustomerCard } from "../../src/zz/payments.js";\n');
    const index = new ResourceIndex();
    expect(index.search([app()], "symbol:chargeCustomerCard").map((hit) => hit.ref)).toEqual(["/index/app/src/zz/payments.ts#L1-9"]);
    expect(index.search([app()], "chargeCustomerCard")[0]?.ref).toBe("/index/app/src/zz/payments.ts#L1-9");
    expect(index.search([app()], "text:uniqueneedle").map((hit) => hit.ref)).toEqual(["/index/app/src/zz/payments.ts#L2-10"]);
    expect(index.search([app()], "tests:src/zz/payments.ts").map((hit) => hit.ref)).toEqual([
      "/index/app/src/zz/payments.ts", "/index/app/test/zz/billing.test.ts",
    ]);
    // Indexed metadata is reused: a second symbol search opens no file again.
    const read = vi.spyOn(access, "readWorkspaceFile");
    expect(index.search([app()], "symbol:value299")[0]?.ref).toBe("/index/app/src/mod299.ts#L1-9");
    expect(read).not.toHaveBeenCalled();
  });

  it("indexes declarations anywhere in a long file", () => {
    // About 90,000 characters before the declaration (the index used to stop reading at 32,000).
    const filler = Array.from({ length: 3000 }, (_, i) => `// filler line ${i} ${"x".repeat(12)}`).join("\n");
    put(root, "src/long.ts", `${filler}\nexport function lateSymbolHere() {}\n`);
    const [hit] = new ResourceIndex().search([app()], "symbol:lateSymbolHere");
    expect(hit).toMatchObject({ ref: "/index/app/src/long.ts#L3001-3009", symbols: [{ name: "lateSymbolHere", line: 3001 }] });
  });

  it("isolates projects and filters dependencies and reads to current scope", () => {
    const index = new ResourceIndex();
    index.search([app()], "symbol:normalize");
    const restricted = { ...app(), paths: new Set(["src/main.ts"]) };
    expect(index.search([restricted], "deps:src/main.ts")[0]?.dependencies).toEqual([]);
    expect(index.search([restricted], "symbol:normalize")).toEqual([]);
    expect(index.read([restricted], "/index/app/src/helper.ts", 200)).toBeNull();
    expect(index.read([app()], "/index/app/../src/helper.ts", 200)).toBeNull();
    put(workspaces.dir("two", "team-run"), "src/helper.ts", "export function otherProject() {}\n");
    expect(index.search([app("two")], "symbol:normalize")).toEqual([]);
    expect(index.search([app("two")], "symbol:otherProject")[0]?.resource.projectId).toBe("two");
  });

  it("distinguishes multiple registered roots and checks live grants even for indexed content", () => {
    const index = new ResourceIndex();
    const locations = ["first", "second"].map((name) => {
      const folder = path.join(temp, name);
      put(folder, "shared.ts", "export function external() {}\n");
      const grantFolder = access.store.addFolder("one", folder).folders.find((item) => item.path === folder)!;
      workspaces.recordFolder("one", folder, false, () => null);
      const location = workspaces.resolver.config("one").locations.find((item) => item.kind === "local" && item.path === folder)!;
      const grant = { folderId: grantFolder.id, agentKey: "dev" };
      return { id: location.id, paths: new Set(["shared.ts"]),
        resources: new VirtualResources({ ...workspaces.resolver.resolve("one", "team-run"),
          location, source: "granted-folder", purpose: "access", dir: folder }, access, grant) };
    });
    access.store.setAgent("one", "dev", { read: true });
    const hits = index.search(locations, "symbol:external");
    expect(hits).toHaveLength(2);
    expect(hits[0]?.resource.workspaceId).not.toBe(hits[1]?.resource.workspaceId);
    expect(index.read(locations, hits[0]!.ref, 100)?.content).toContain("external");
    access.store.setAgent("one", "dev", { read: false });
    expect(index.search(locations, "symbol:external")).toEqual([]);
    expect(index.read(locations, hits[0]!.ref, 100)).toBeNull();
  });

  it("checks a batch of files exactly as it checks one file", () => {
    const names = ["src/main.ts", "src/helper.ts", "../outside.ts", "src/../src/main.ts", "/abs.ts", "missing.ts", "src", ""];
    const single = (relative: string) => { try { return access.inspectWorkspaceFile("one", root, relative).stamp; } catch { return undefined; } };
    const batch = access.inspectWorkspaceFiles("one", root, names);
    expect(Object.fromEntries(batch)).toEqual(Object.fromEntries(names.flatMap((name) => single(name) ? [[name, single(name)]] : [])));
    expect([...batch.keys()].sort()).toEqual(["src/helper.ts", "src/main.ts"]);
    // Another project's folder, or a folder that is not the project's workspace, gives nothing.
    expect(access.inspectWorkspaceFiles("two", root, names).size).toBe(0);
    expect(access.inspectWorkspaceFiles("one", path.join(root, "src"), ["main.ts"]).size).toBe(0);
  });

  it("answers specialist search and line needs through the existing runner without introducing a model role", async () => {
    const plan = parsePlan({ goal: "Discover form source", tasks: [
      { id: "build", title: "src/main.ts", goal: "Find the form handler", role: "Researcher",
        dependsOn: [], deliverables: ["answer.md"] },
      { id: "later", title: "Later", goal: "Update owned code", role: "Builder", dependsOn: ["build"], deliverables: ["src/helper.ts"] },
    ] }, ["Researcher", "Builder", "Code Reviewer"]);
    const agents: TeamAgent[] = [
      { id: "research", name: "Researcher", role: "Researcher", tool: "codex", priority: 1, model: null, effort: null },
      { id: "builder", name: "Builder", role: "Builder", tool: "codex", priority: 1, model: null, effort: null },
      { id: "review", name: "Reviewer", role: "Code Reviewer", tool: "claude", priority: 1, model: null, effort: null },
    ];
    const prompts: string[] = [];
    const need = (kind: string, ref: string) => `<orqestra-need>${JSON.stringify({ kind, ref })}</orqestra-need>`;
    const replies = [
      need("search", "/index/symbol:submitForm"), need("file", "/index/app/src/main.ts#L2"),
      need("search", "/index/symbol:normalize"), '<orqestra-file path="answer.md">Found the form handler.</orqestra-file>',
      '<orqestra-file path="src/helper.ts">export const normalize = (s: string) => s.trim();</orqestra-file>',
    ];
    const adapter = (id: "claude" | "codex"): ProviderAdapter => ({
      id, status: async () => { throw new Error("Status is not used"); },
      chat(request: ChatRequest) {
        if (id === "codex") prompts.push(request.text);
        const queue = new EventQueue<ChatEvent>();
        queue.push({ type: "completed", text: id === "codex" ? replies.shift()! : '<orqestra-review>{"approved":true,"problems":[]}</orqestra-review>', usage: null, limits: [] });
        queue.end();
        return { events: queue, stop() {} };
      },
    });
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, workspace: root, cwd: root, virtualResources: app().resources,
      adapters: { codex: adapter("codex"), claude: adapter("claude") }, emit: (event) => events.push(event) }).start();
    expect(prompts[0]).toContain("Local Resource Index");
    expect(prompts[0]).toContain("Relevant file references: /index/app/src/main.ts");
    expect(prompts[0]).not.toContain("/index/app/src/helper.ts");
    expect(prompts[0]).not.toContain("sentinel");
    expect(prompts[1]).toContain("/index/app/src/main.ts#L2");
    expect(prompts[2]).toContain('2: export function submitForm() { return normalize("sentinel"); }');
    expect(prompts[3]).toContain("No available resource matched.");
    expect(events.at(-1)).toMatchObject({ type: "run-finished", status: "done", totals: { calls: 7, contextRequests: 3 } });
  });

  it("does not pass private indexed evidence to a reviewer without the workspace grant", async () => {
    const folder = path.join(temp, "grant");
    put(folder, "article.txt", "private corpus");
    const grantFolder = access.store.addFolder("one", folder).folders.find((item) => item.path === folder)!;
    workspaces.recordFolder("one", folder, false, () => null);
    const location = workspaces.resolver.config("one").locations.find((item) => item.kind === "local" && item.path === folder)!;
    access.store.setAgent("one", "research", { read: true });
    const plan = parsePlan({ goal: "Locate the article", tasks: [
      { id: "research", title: "Locate article", goal: "Find the article", role: "Researcher", dependsOn: [], deliverables: ["answer.md"] },
    ] }, ["Researcher", "Code Reviewer"]);
    const agents: TeamAgent[] = [
      { id: "research", agentKey: "research", name: "Researcher", role: "Researcher", tool: "codex", priority: 1, model: null, effort: null },
      { id: "review", agentKey: "review", name: "Reviewer", role: "Code Reviewer", tool: "claude", priority: 1, model: null, effort: null },
    ];
    const prompts: string[] = [];
    const codex: ProviderAdapter = {
      id: "codex", status: async () => { throw new Error("Status is not used"); },
      chat(request) {
        prompts.push(request.text);
        const queue = new EventQueue<ChatEvent>();
        const text = prompts.length === 1
          ? `<orqestra-need>{"kind":"file","ref":"/index/${location.id}/article.txt"}</orqestra-need>`
          : '<orqestra-file path="answer.md">Found the article.</orqestra-file>';
        queue.push({ type: "completed", text, usage: null, limits: [] });
        queue.end();
        return { events: queue, stop() {} };
      },
    };
    const review = vi.fn(() => { throw new Error("Private material should not reach this adapter"); });
    const events: TeamEvent[] = [];
    await new TeamRun({ plan, agents, workspace: root, cwd: root, virtualResources: app().resources,
      adapters: { codex, claude: { ...codex, id: "claude", chat: review } },
      indexSources: (agent) => access.store.agent("one", agent.agentKey).read ? [{
        id: location.id, paths: new Set(["article.txt"]),
        resources: new VirtualResources({ ...workspaces.resolver.resolve("one", "team-run"), location,
          source: "granted-folder", purpose: "access", dir: folder }, access, { folderId: grantFolder.id, agentKey: agent.agentKey }),
      }] : [],
      emit: (event) => events.push(event) }).start();
    expect(prompts[1]).toContain("private corpus");
    expect(review).not.toHaveBeenCalled();
    expect(events).toContainEqual(expect.objectContaining({ type: "task", status: "unverified" }));
  });
});
