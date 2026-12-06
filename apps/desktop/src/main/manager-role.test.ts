import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ChatService } from "./chat-service.js";
import { sharedLimits } from "./providers/limits-store.js";
import { CODE_LEFT_OUT, CoordinatorFilter, directSpecialists, isSpecialistWork, isTeamConfigured, withoutSpecialistOutput } from "./manager-role.js";
import { ClaudeCodeAdapter, claudeArgs } from "./providers/claude-code.js";
import { CodexAdapter } from "./providers/codex.js";
import { BUILD_RULE, buildPrompt, PLAN_NEEDED, STRICT_RULE } from "./providers/history.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus, type TeamMember } from "./providers/types.js";
import { parsePlan } from "./team/plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./team/runner.js";

// Strict Manager role (Lightweight Manager, phase 2): with an agent team, the model chosen as Manager only plans,
// delegates, coordinates and talks. These tests hold every path that could let it do specialist work: the ordinary
// chat, working directly, Ask anything, the usage-limit fallback, the re-ask with planning instructions, a tool the
// model asks for anyway, and the team runner's retries, backups and resumes. Solo mode keeps its own path.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-strict-"));
// On Windows a folder cannot be removed while a fake tool that just answered is still closing in it.
afterAll(() => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* removed with the temp folder later */ } });
// Usage limits are remembered app-wide; each test starts with every tool available.
afterEach(() => { for (const t of ["claude", "codex", "kimi"] as const) sharedLimits.record(t, []); });

// A team whose agents are all unavailable is still a team.
const TEAM: TeamMember[] = [
  { name: "Sidbyggare", role: "Builder", ready: true, tool: "codex", model: "gpt-builder" },
  { name: "Reserv", role: "Builder", ready: true, tool: "claude", model: "sonnet" },
  { name: "Granskare", role: "Code Reviewer", ready: true, tool: "claude", model: null },
];
const OFFLINE: TeamMember[] = [
  { name: "Sidbyggare", role: "Builder", ready: false },
  { name: "Granskare", role: "Code Reviewer", ready: false },
];

type Reply = (request: ChatRequest) => ChatEvent[];
class Fake implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: ProviderId, private readonly reply: Reply = () => [{ type: "completed", text: "Okej.", usage: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0 }, limits: [] }], private readonly signedIn = true) {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: this.signedIn, plan: "plus", subscription: this.signedIn, models: [{ id: "haiku", label: "Haiku", efforts: [], isDefault: false }, { id: "sonnet", label: "Sonnet", efforts: [], isDefault: true }], limits: [], problem: null } as ProviderStatus;
  }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const queue = new EventQueue<ChatEvent>();
    const events = this.reply(request);
    setTimeout(() => { for (const e of events) queue.push(e); queue.end(); }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const base = { requestId: "req-strict-1", projectId: "p1", provider: "claude", model: "haiku", effort: null, history: [] as { role: "user" | "assistant"; text: string }[] };

async function send(adapters: Record<string, Fake>, payload: Record<string, unknown>, folder: string | null = null) {
  const service = new ChatService(adapters as never, () => tmp, Date.now, () => null, () => null, () => folder);
  await service.providers(true);
  const events: ChatEvent[] = [];
  await new Promise<void>((resolve) => {
    service.start({ ...base, requestId: `req-${Math.random().toString(36).slice(2, 12)}`, ...payload }, (_id, e) => {
      // How the model was chosen is reported apart (reply details); not checked here.
      if (e.type !== "route") events.push(e);
      if (e.type === "completed" || e.type === "failed" || e.type === "cancelled") resolve();
    });
  });
  await new Promise((r) => setTimeout(r, 20));
  return events;
}

const workCalls = (...fakes: Fake[]) => fakes.flatMap((f) => f.requests.filter((r) => r.workFolder));

describe("when a team is configured", () => {
  it("counts busy, offline, signed-out and limited agents as a team; only no agents at all is solo", () => {
    expect(isTeamConfigured(TEAM)).toBe(true);
    expect(isTeamConfigured(OFFLINE)).toBe(true);
    expect(isTeamConfigured([])).toBe(false);
    expect(isTeamConfigured([{ name: "M", role: "Manager", ready: true }])).toBe(false);
    // Ask anything has no tree: the window says whether the person has a team.
    expect(isTeamConfigured(undefined, true)).toBe(true);
    expect(isTeamConfigured(undefined, false)).toBe(false);
  });
});

describe("specialist work, from the words (no model call)", () => {
  it("finds code changes, deep analysis, research, reviews and code asked for only as text", () => {
    for (const text of [
      "Fixa så att knappen i index.html visar ett tack",
      "Ändra färgen på knappen i index.html",
      "Analysera hur autentiseringen fungerar i hela kodbasen",
      "Förklara koden i auth.js",
      "Gör en research om vilka diagrambibliotek som passar oss",
      "Undersök varför bygget är långsamt",
      "Granska koden i auth.js",
      "Can you review this code?",
      "Ge mig koden för en debounce-funktion, bara som text",
      "Skriv en SQL-fråga som listar alla användare",
      "Vad är fel här?\n```js\nconst a = b +\n```",
      "Felsök inloggningen",
    ]) expect(isSpecialistWork(text), text).toBe(true);
  });

  it("leaves status questions, results and plain conversation to the Manager", () => {
    for (const text of [
      "Hur går det med projektet?",
      "Vad hittade granskaren?",
      "Vilka agenter arbetar just nu?",
      "Sammanfatta vad teamet har gjort",
      "Tack, bra jobbat!",
      "Vad betyder unverified?",
    ]) expect(isSpecialistWork(text), text).toBe(false);
  });
});

describe("the strict Manager prompt", () => {
  it("holds the Manager to coordination with a team, and plans specialist work even when it is asked as text", () => {
    const analysis = buildPrompt([], "Förklara koden i auth.js", TEAM, null, "auto", [], undefined, true);
    expect(analysis).toContain(STRICT_RULE);
    expect(analysis).not.toContain("Short code examples that explain an answer are fine");
    expect(analysis).toContain("<orqestra-plan>");
    expect(analysis).toContain("notes/<task id>.md");
    // A status question stays light: no plan rules, and specialist work is sent back as the marker.
    const status = buildPrompt([], "Hur går det med projektet?", TEAM, null, "auto", [], undefined, true);
    expect(status).not.toContain("<orqestra-plan>");
    expect(status).toContain(PLAN_NEEDED);
    expect(status).toMatch(/analysis or\nexplanation of code, a review, debugging or research/);
    // Ask anything with a team elsewhere: no specialist work here either.
    expect(buildPrompt([], "Hej", undefined, null, "auto", [], undefined, true)).toMatch(/do not write code, analyse or review code, debug or research/);
  });

  it("keeps solo mode as it was", () => {
    expect(buildPrompt([], "Bygg en sida", [], null, "auto", [])).toContain(BUILD_RULE);
    expect(buildPrompt([], "Hej", undefined, null, "auto", [])).toContain("This is Ask anything: answer directly.");
    expect(buildPrompt([], "Förklara koden i auth.js", [], null, "auto", [])).not.toContain("<orqestra-plan>");
  });

  it("is not made longer for a status question than the prompt it replaces", () => {
    const strict = buildPrompt([], "Hur går det?", TEAM, null, "auto", [], undefined, true).length;
    const before = buildPrompt([], "Hur går det?", TEAM, null, "auto", [], undefined, false).length;
    expect(strict).toBeLessThanOrEqual(before + 400);
  });
});

describe("code the Manager writes anyway is never shown", () => {
  it("leaves out fenced code and file markup, also when a fence is split over deltas", () => {
    const cleaned = withoutSpecialistOutput("Här:\n```js\nalert(1)\n```\nKlart");
    expect(cleaned).not.toContain("alert");
    expect(cleaned).toContain(CODE_LEFT_OUT.trim());
    expect(cleaned.startsWith("Här:") && cleaned.endsWith("Klart")).toBe(true);
    expect(withoutSpecialistOutput('A <orqestra-file path="a.js">x</orqestra-file> B')).not.toContain(">x<");
    const f = new CoordinatorFilter();
    const shown = ["Så här ", "`", "``js\nconst se", "cret = 1;\n`", "``\nSlut"].map((d) => f.push(d)).join("");
    expect(shown).not.toContain("secret");
    expect(shown).toContain("Slut");
  });

  it("keeps visual blocks, which the window draws as data, also when split over deltas", () => {
    const reply = 'Graf:\n```chart\n{"type":"line","x":[1,2],"series":[{"name":"y","y":[1,4]}]}\n```\nKod:\n```js\nconst secret = 1;\n```\n```plot3d\n{"z":"sin(x)*cos(y)"}\n```\nSlut';
    const cleaned = withoutSpecialistOutput(reply);
    expect(cleaned).toContain('```chart\n{"type":"line"');
    expect(cleaned).toContain('```plot3d\n{"z":"sin(x)*cos(y)"}\n```');
    expect(cleaned).not.toContain("secret");
    const f = new CoordinatorFilter();
    const deltas = ["Graf:\n``", "`ch", "art\n{\"type\":\"line\"", ",\"x\":[1,2]}\n`", "``\nKod:\n```", "js\nconst sec", "ret = 1;\n```\nSlut"];
    const shown = deltas.map((d) => f.push(d)).join("");
    expect(shown).toContain('```chart\n{"type":"line","x":[1,2]}\n```');
    expect(shown).not.toContain("secret");
    expect(shown).toContain(CODE_LEFT_OUT.trim());
    expect(shown.endsWith("Slut")).toBe(true);
  });
});

describe("ChatService with a team", () => {
  it("marks the Manager's request coordinator-only and shows no code from it (ordinary path)", async () => {
    const claude = new Fake("claude", () => [{ type: "delta", text: "Jag ber teamet.\n```js\nconst x = 1;\n```" }, { type: "completed", text: "Jag ber teamet.\n```js\nconst x = 1;\n```", usage: null, limits: [] }]);
    const events = await send({ claude, codex: new Fake("codex") }, { text: "Hur går det?", team: TEAM });
    expect(claude.requests[0]!.coordinatorOnly).toBe(true);
    expect(claude.requests[0]!.workFolder).toBeUndefined();
    const text = events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");
    expect(text).not.toContain("const x");
    expect((events.at(-1) as { text: string }).text).not.toContain("const x");
  });

  it("works directly through a Builder with the Builder's own tool and model, never the Manager's (direct mode)", async () => {
    const claude = new Fake("claude");
    const codex = new Fake("codex", () => [{ type: "completed", text: "› Edited index.html\nKlart.", usage: null, limits: [] }]);
    const events = await send({ claude, codex }, { provider: "claude", model: "haiku", text: "Fixa knappen", team: TEAM, direct: true, directCommands: true }, tmp);
    expect(codex.requests).toHaveLength(1);
    expect(codex.requests[0]).toMatchObject({ workFolder: tmp, model: "gpt-builder", workCommands: true });
    expect(codex.requests[0]!.coordinatorOnly).toBeUndefined();
    expect(claude.requests).toHaveLength(0);
    expect(events[0]).toMatchObject({ type: "routed", provider: "codex", reason: expect.stringContaining("Sidbyggare (Builder) works directly") });
  });

  it("goes on with the next Builder after a usage limit, and shows a blocker instead of falling back to the Manager", async () => {
    const limit: ChatEvent = { type: "failed", reason: "usage_limit", message: "Usage limit reached.", text: "" };
    const claude = new Fake("claude", (r) => (r.workFolder ? [limit] : [{ type: "completed", text: "x", usage: null, limits: [] }]));
    const codex = new Fake("codex", () => [limit]);
    const events = await send({ claude, codex }, { provider: "claude", model: "haiku", text: "Fixa knappen", team: TEAM, direct: true, directCommands: true }, tmp);
    // Sidbyggare (Codex), then Reserv (Claude, the Builder's model), then the reason: nothing on the Manager's model.
    expect(workCalls(codex, claude).map((r) => `${r.provider}:${r.model}`)).toEqual(["codex:gpt-builder", "claude:sonnet"]);
    expect(claude.requests.every((r) => r.workFolder)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "failed", reason: "usage_limit", message: expect.stringContaining("not by the Manager") });
  });

  it("shows a blocker when no Builder can work (offline, signed out, or none), and runs nothing", async () => {
    const claude = new Fake("claude");
    const codex = new Fake("codex");
    const offline = await send({ claude, codex }, { text: "Fixa knappen", team: OFFLINE, direct: true }, tmp);
    expect(offline.at(-1)).toMatchObject({ type: "failed", reason: "manager_role" });
    const reviewersOnly = await send({ claude, codex }, { text: "Fixa knappen", team: [{ name: "G", role: "Code Reviewer", ready: true, tool: "claude" }], direct: true }, tmp);
    expect(reviewersOnly.at(-1)).toMatchObject({ type: "failed", reason: "manager_role" });
    // A Builder on Codex without Run commands cannot work directly; the Manager does not step in.
    const noCommands = await send({ claude, codex }, { text: "Fixa knappen", team: [TEAM[0]!], direct: true }, tmp);
    expect(noCommands.at(-1)).toMatchObject({ type: "failed", reason: "manager_role" });
    expect(claude.requests).toHaveLength(0);
    expect(codex.requests).toHaveLength(0);
  });

  it("keeps the Manager's model for the re-ask with planning instructions (no upgrade for a harder task)", async () => {
    const claude = new Fake("claude", (r) => (r.planMode ? [{ type: "completed", text: "Plan.", usage: null, limits: [] }] : [{ type: "completed", text: PLAN_NEEDED, usage: null, limits: [] }]));
    await send({ claude, codex: new Fake("codex") }, { model: "auto", text: "Hur ser det ut?", team: TEAM });
    // A simple question goes to the cheapest model that is enough; the plan it asks for is the Lead's work (leading
    // needs at least ordinary quality, so not the small model).
    expect(claude.requests.map((r) => [r.model, Boolean(r.planMode), r.coordinatorOnly])).toEqual([["haiku", false, true], ["sonnet", true, true]]);
  });

  it("keeps the role after a usage limit moves the Manager to another tool (fallback path)", async () => {
    const claude = new Fake("claude", () => [{ type: "failed", reason: "usage_limit", message: "limit", text: "" }]);
    const codex = new Fake("codex");
    await send({ claude, codex }, { provider: "auto", model: "auto", text: "Hur går det?", team: TEAM });
    expect(codex.requests[0]!.coordinatorOnly).toBe(true);
    expect(workCalls(claude, codex)).toHaveLength(0);
  });

  it("refuses Kimi as Manager with a team (its tools cannot be turned off)", async () => {
    const kimi = new Fake("kimi");
    const events = await send({ claude: new Fake("claude"), codex: new Fake("codex"), kimi }, { provider: "kimi", model: null, text: "Hur går det?", team: TEAM });
    expect(events.at(-1)).toMatchObject({ type: "failed", reason: "manager_role", message: expect.stringContaining("Kimi") });
    expect(kimi.requests).toHaveLength(0);
  });
});

describe("Ask anything", () => {
  it("with a team elsewhere: specialist work is refused before any model call; other questions are coordinator-only", async () => {
    const claude = new Fake("claude");
    const blocked = await send({ claude, codex: new Fake("codex") }, { text: "Granska koden i auth.js", teamConfigured: true });
    expect(blocked.at(-1)).toMatchObject({ type: "failed", reason: "manager_role" });
    expect(claude.requests).toHaveLength(0);
    const textOnly = await send({ claude, codex: new Fake("codex") }, { text: "Ge mig koden för en debounce-funktion, bara som text", teamConfigured: true });
    expect(textOnly.at(-1)).toMatchObject({ type: "failed", reason: "manager_role" });
    await send({ claude, codex: new Fake("codex") }, { text: "Vad är huvudstaden i Norge?", teamConfigured: true });
    expect(claude.requests[0]!.coordinatorOnly).toBe(true);
  });

  it("without any team (genuine solo): answers as before, code included", async () => {
    const claude = new Fake("claude", () => [{ type: "completed", text: "```js\nconst x = 1;\n```", usage: null, limits: [] }]);
    const events = await send({ claude, codex: new Fake("codex") }, { text: "Ge mig koden för en debounce-funktion" });
    expect(claude.requests[0]!.coordinatorOnly).toBeUndefined();
    expect((events.at(-1) as { text: string }).text).toContain("const x = 1;");
  });
});

describe("solo project (no agents)", () => {
  it("still works directly with the chosen tool, as before", async () => {
    const claude = new Fake("claude", () => [{ type: "completed", text: "Klart.", usage: null, limits: [] }]);
    await send({ claude, codex: new Fake("codex") }, { text: "Fixa knappen", team: [], direct: true }, tmp);
    expect(claude.requests[0]).toMatchObject({ workFolder: tmp });
    expect(claude.requests[0]!.coordinatorOnly).toBeUndefined();
  });
});

describe("a tool the Manager asks for anyway is refused at the runtime boundary", () => {
  const fixtures = path.join(__dirname, "providers", "test-fixtures");
  const node = { path: process.execPath, viaCmd: false };
  const env = (mode: string) => ({ ...process.env, FAKE_MODE: mode, FAKE_LOG: path.join(tmp, "log.jsonl") });
  const request = (over: Partial<ChatRequest>): ChatRequest => ({ provider: "claude", model: null, effort: null, history: [], text: "Hur går det?", cwd: tmp, team: TEAM, ...over });
  const collect = async (handle: { events: AsyncIterable<ChatEvent> }) => { const out: ChatEvent[] = []; for await (const e of handle.events) out.push(e); return out; };

  it("Claude Code: the Manager runs with no tools at all, and a tool step ends the reply", async () => {
    const args = claudeArgs(path.join(tmp, "s.json"), null);
    expect(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2)).toEqual(["--tools", ""]);
    expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--max-turns", "1"]));
    const claude = new ClaudeCodeAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-claude-chat.mjs")], env: env("tool-use"), settingsDir: tmp });
    const strict = await collect(claude.chat(request({ coordinatorOnly: true })));
    expect(strict.at(-1)).toMatchObject({ type: "failed", reason: "manager_role", message: expect.stringContaining("Read") });
    expect(JSON.stringify(strict)).not.toContain("I read it.");
  });

  it("Codex: a command the Manager starts in its read-only sandbox ends the turn", async () => {
    const codex = new CodexAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-codex-chat.mjs")], env: env("tool-use") });
    const strict = await collect(codex.chat(request({ provider: "codex", coordinatorOnly: true })));
    expect(strict.at(-1)).toMatchObject({ type: "failed", reason: "manager_role", message: expect.stringContaining("commandExecution") });
    expect(JSON.stringify(strict)).not.toContain("I read it.");
    // A specialist's or a solo chat is not touched by the Manager's rule.
    const solo = await collect(new CodexAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-codex-chat.mjs")], env: env("tool-use") }).chat(request({ provider: "codex" })));
    expect(solo.at(-1)).toMatchObject({ type: "completed" });
  });
});

describe("the team runner never gives the Manager specialist work", () => {
  const ws = () => fs.mkdtempSync(path.join(tmp, "ws-"));
  const manager: TeamAgent = { id: "mgr", name: "Manager", role: "Manager", priority: 0, tool: "claude", model: "haiku", effort: null };
  const builder: TeamAgent = { id: "b1", name: "Bob", role: "Builder", priority: 1, tool: "codex", model: null, effort: null, backups: ["mgr"], backupMode: "auto" };
  const plan = { goal: "G", tasks: [{ id: "t1", title: "Build", role: "Builder", goal: "Write a.txt", dependsOn: [], deliverables: ["a.txt"] }] };

  it("refuses a plan that gives the Manager a task", () => {
    expect(() => parsePlan({ goal: "G", tasks: [{ ...plan.tasks[0], role: "Manager" }] }, ["Builder", "Manager"])).toThrow(/Manager, which only plans/);
  });

  it("never asks the Manager, as worker, backup, retry or resumed agent, even when it is in the agent list", async () => {
    const claude = new Fake("claude", () => [{ type: "completed", text: 'Done.\n<orqestra-file path="a.txt">\nx\n</orqestra-file>', usage: null, limits: [] }]);
    const codex = new Fake("codex", () => [{ type: "failed", reason: "usage_limit", message: "limit", text: "" }]);
    const events: TeamEvent[] = [];
    const run = new TeamRun({ plan: parsePlan(plan, ["Builder"]), agents: [manager, builder], adapters: { claude, codex }, workspace: ws(), cwd: tmp, emit: (e) => void events.push(e) });
    await run.start();
    // The Builder's backup is the Manager: it is not used, the task stops for the person to decide.
    expect(claude.requests).toHaveLength(0);
    expect(run.statusOf("t1")).toMatch(/failed|blocked/);
    // Retry, also with the Manager offered as the agent to switch to.
    await expect(run.retry("t1", [manager, builder], undefined, { switchTo: "mgr" })).rejects.toThrow(/backup agent/);
    await run.retry("t1", [manager, builder]);
    expect(claude.requests).toHaveLength(0);
    // A run resumed from saved state gets the same agent list check.
    const resumed = new TeamRun({ plan: parsePlan(plan, ["Builder"]), agents: [manager, builder], adapters: { claude, codex }, workspace: ws(), cwd: tmp, emit: () => {} });
    await resumed.start();
    expect(claude.requests).toHaveLength(0);
  });

  it("lets specialists keep their own tools: a Builder working directly still gets its work tools", () => {
    const args = claudeArgs(path.join(tmp, "s.json"), null, true, true);
    expect(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2)).toEqual(["--tools", "Read,Edit,Write,Glob,Grep,Bash"]);
    expect(directSpecialists(TEAM, () => true, true).map((s) => s.name)).toEqual(["Sidbyggare", "Reserv"]);
  });
});
