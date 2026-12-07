import { describe, expect, it } from "vitest";
import { ChatService } from "./chat-service.js";
import { compactHistory, detailFor, detailRequest, parseCoordination, RECENT_TURNS, statusSection, teamLines } from "./manager-context.js";
import { APP_RULES, buildPrompt, BUILD_RULE, DOCUMENT_RULES, managerPromptParts, PLAN_NEEDED, WEB_RULES } from "./providers/history.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ChatTurn, type ProviderAdapter, type ProviderId, type ProviderStatus, type TeamMember } from "./providers/types.js";
// @ts-expect-error The window's code is plain JavaScript.
import { coordinationFor, historyFor } from "../ui/live-chat.mjs";

// Lightweight Manager context (phase 4): with an agent team the Manager gets a compact, current picture: the team in
// one line per agent, the project's status built in code from the runs' structured results, a few recent turns, and
// a task's details only when it asks. No code, specialist conversations, raw output or logs; the current status wins
// over old messages; and the role limits of phases 2 and 3 still hold.

const TEAM: TeamMember[] = [
  { name: "Utvecklare", role: "Developer", ready: true, tool: "codex", priority: 1, busy: true },
  { name: "Granskare", role: "Reviewer", ready: true, tool: "claude", priority: 1, skills: [{ id: "a11y", name: "Accessibility", description: "A very long description of how to audit accessibility that only the specialist needs" }] },
  { name: "Databas", role: "Database", ready: false, priority: 1, permissions: ["read", "report"] },
];

const SECRET = "const password = 'hunter2'";
const LOG = "FAIL src/app.test.js ● 1 failing\n    at Object.<anonymous> (src/app.test.js:12:5)";
const run = (secDone: boolean) => ({
  status: secDone ? "done" : "failed", goal: "Tabell och säkerhet", summary: "x",
  // What the agents wrote and the files' contents are kept by the window for the agents' panels; never for the Manager.
  outputs: [{ taskId: "t2", agentId: "a6", text: `${SECRET}\n${LOG}`, done: true }],
  tasks: [
    { id: "t1", title: "Prenumeranttabell", role: "Database", status: "done", agentId: "a5", files: [{ path: "db/schema.sql", bytes: 400 }],
      brief: { summary: "Tabellen subscribers.", decisions: ["email UNIQUE", "created_at DEFAULT CURRENT_TIMESTAMP"], findings: [], verified: [{ text: "Approved", source: "runner" }], unresolved: ["Flytta gamla adresser?"] } },
    { id: "t2", title: "Säkerhetsgranskning", role: "Security Reviewer", status: secDone ? "done" : "blocked", agentId: secDone ? "a6" : null,
      ...(secDone ? { brief: { summary: "Tre fynd.", decisions: [], findings: [{ id: "F1", title: "Lösenord i klartext" }], verified: [], unresolved: [] } } : { reason: { kind: "agent_missing", title: "No agent can do security-review work." } }) },
  ],
});
const GRAPH = { nodes: [{ id: "a5", name: "Databas", role: "Database" }, { id: "a6", name: "Säkerhet", role: "Security Reviewer" }] };
const messages = (secDone: boolean) => [
  { kind: "user", text: "Lägg till en tabell för prenumeranter och granska säkerheten." },
  { kind: "assistant", status: "done", text: `Jag delar upp det.\n\n<orqestra-plan>${JSON.stringify({ goal: "G", tasks: [{ id: "t1", title: "x", role: "Database", goal: "A long goal the Manager wrote earlier", deliverables: ["db/schema.sql"] }] })}</orqestra-plan>` },
  { kind: "team", run: run(false) },
  { kind: "user", text: "Är säkerhetsgranskningen blockerad?" },
  { kind: "assistant", status: "done", text: "Ja, den är blockerad: det saknas en säkerhetsgranskare." },
  ...(secDone ? [{ kind: "team", run: run(true) }] : []),
];

const strictPrompt = (secDone: boolean, text = "Är säkerhetsgranskningen fortfarande blockerad?", extra: Record<string, unknown> = {}) => {
  const msgs = messages(secDone);
  return buildPrompt(historyFor(msgs) as ChatTurn[], text, TEAM, null, "auto", [], undefined, true, { coordination: parseCoordination(coordinationFor(msgs, GRAPH))!, ...extra });
};

describe("what the Manager is given", () => {
  it("keeps code, the agents' answers, raw output, logs and plan JSON out, also when a session is resumed", () => {
    const coordination = coordinationFor(messages(true), GRAPH);
    expect(JSON.stringify(coordination)).not.toContain("hunter2");
    expect(JSON.stringify(coordination)).not.toContain("failing");
    for (const prompt of [strictPrompt(false), strictPrompt(true), strictPrompt(true, "Bygg en sida")]) {
      expect(prompt).not.toContain("hunter2");
      expect(prompt).not.toContain("at Object.<anonymous>");
      expect(prompt).not.toContain("A long goal the Manager wrote earlier");
      expect(prompt).toContain("[a plan for the team with 1 tasks]");
    }
    // Code in an old message is left out too.
    const { recent } = compactHistory([{ role: "assistant", text: "Här:\n```js\nconst a = 1;\n```" }], false);
    expect(recent.join("")).not.toContain("const a");
  });

  it("puts the current project status after the conversation, says it wins, and drops old run reports", () => {
    const prompt = strictPrompt(true);
    const status = prompt.indexOf("Project status now (current; it overrides anything older in the conversation)");
    expect(status).toBeGreaterThan(prompt.indexOf("Recent conversation:"));
    expect(prompt.slice(status)).toMatch(/2\.t2 Säkerhetsgranskning — Security Reviewer, Säkerhet: done/);
    expect(prompt).not.toMatch(/Team run \(/);
    // The old blocked state shows only as an earlier message, before the status that says otherwise.
    expect(prompt.indexOf("den är blockerad")).toBeLessThan(status);
  });

  it("shows the team in one line per agent: role, extra limits and whether it can take work now", () => {
    const lines = teamLines(TEAM);
    expect(lines).toContain("- Utvecklare: Developer, Codex — busy");
    expect(lines).toContain("- Databas: Database, may read/report — unavailable (no tool or signed out)");
    expect(lines).not.toContain("very long description");
    // A busy or unavailable team is still a team: the strict role holds.
    expect(strictPrompt(true)).toContain("You lead an agent team: you only plan, delegate, coordinate and talk");
  });

  it("leaves the specialists' rules and skill instructions out; skill ids appear only when planning", () => {
    const status = strictPrompt(true, "Hur går det?");
    const plan = strictPrompt(true, "Bygg en sida för prenumeranter");
    for (const p of [status, plan]) {
      expect(p).not.toContain(DOCUMENT_RULES);
      expect(p).not.toContain(WEB_RULES);
      expect(p).not.toContain(APP_RULES);
      expect(p).not.toContain("very long description");
    }
    expect(status).not.toContain("a11y");
    expect(plan).toContain("Granskare: a11y");
    expect(plan).toContain('"requires": ["code"]');
  });

  it("keeps the conversation bounded, with the user's earlier requests as one line each", () => {
    const history: ChatTurn[] = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `${i % 2 ? "Svar" : "Krav"} ${i}: ${"x".repeat(900)}` }));
    const parts = managerPromptParts(history, "Hur går det?", TEAM, null, "auto", [], undefined, {});
    const conversation = parts.find((p) => p.name === "history")!.text;
    expect(conversation.match(/^(User|Manager): /gm)!.length).toBeLessThanOrEqual(RECENT_TURNS);
    expect(conversation).toContain("Earlier requests from the user:");
    expect(conversation.length).toBeLessThan(6000);
    // The old path sent up to 24,000 characters of conversation every time.
    expect(buildPrompt(history, "Hur går det?", TEAM, null, "auto", [], undefined, false).length).toBeGreaterThan(20_000);
  });

  it("is measurably smaller than the phase 3 prompt for the same status question", () => {
    const msgs = messages(true);
    const history = historyFor(msgs) as ChatTurn[];
    const before = buildPrompt(history, "Hur går det?", TEAM, null, "auto", [], undefined, false).length;
    const after = strictPrompt(true, "Hur går det?").length;
    expect(after).toBeLessThan(before);
  });

  it("keeps solo mode as it was", () => {
    expect(buildPrompt([], "Bygg en sida", [], null, "auto", [])).toContain(BUILD_RULE);
    expect(buildPrompt([], "Hej", undefined, null, "auto", [])).toContain("This is a conversation in Chats: answer directly");
  });
});

describe("task details on request", () => {
  const coordination = parseCoordination(coordinationFor(messages(true), GRAPH))!;
  it("answers from the runs' structured results, bounded, without file contents", () => {
    expect(detailRequest("<orqestra-detail>2.t1, t2</orqestra-detail>")).toEqual(["2.t1", "t2"]);
    expect(detailRequest("Ja. <orqestra-detail>t1</orqestra-detail>")).toBeNull();
    const detail = detailFor(coordination, ["2.t1"])!;
    expect(detail).toContain("Decisions: email UNIQUE; created_at DEFAULT CURRENT_TIMESTAMP");
    expect(detail).toContain("Open questions: Flytta gamla adresser?");
    expect(detail).toContain("Files: db/schema.sql");
    expect(detail).not.toContain("CREATE TABLE");
    expect(detailFor(coordination, ["9.t9"])).toMatch(/no such task/);
    expect(detailFor(coordination, ["1.t1", "1.t2", "2.t1", "2.t2"])!.match(/^\d\.t\d /gm)).toHaveLength(3);
    expect(statusSection(coordination)).toContain("details: 2 decisions, 1 open questions");
  });

  it("asks the Manager once more with the details, same model, no new kind of call, and never shows the marker", async () => {
    class Fake implements ProviderAdapter {
      requests: ChatRequest[] = [];
      constructor(readonly id: ProviderId, private readonly reply: (r: ChatRequest) => string) {}
      async status(): Promise<ProviderStatus> { return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "plus", subscription: true, models: [], limits: [], problem: null } as ProviderStatus; }
      chat(request: ChatRequest) {
        this.requests.push(request);
        const q = new EventQueue<ChatEvent>();
        const text = this.reply(request);
        setTimeout(() => { q.push({ type: "delta", text }); q.push({ type: "completed", text, usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0 }, limits: [] }); q.end(); }, 1);
        return { events: q, stop: () => { q.end(); } };
      }
    }
    const claude = new Fake("claude", (r) => (r.detail ? "Den beslutade att e-post är unik." : "<orqestra-detail>2.t1</orqestra-detail>"));
    const service = new ChatService({ claude, codex: new Fake("codex", () => "x") } as never, () => "/tmp", Date.now);
    await service.providers(true);
    const events: ChatEvent[] = [];
    await new Promise<void>((resolve) => service.start({ requestId: "req-detail-1", projectId: "p1", provider: "claude", model: "haiku", effort: null, history: [], text: "Vilka beslut tog databasagenten?", team: TEAM, coordination: coordinationFor(messages(true), GRAPH) }, (_id, e) => { events.push(e); if (e.type === "completed") resolve(); }));
    expect(claude.requests).toHaveLength(2);
    expect(claude.requests.map((r) => [r.model, r.coordinatorOnly])).toEqual([["haiku", true], ["haiku", true]]);
    expect(claude.requests[1]!.detail).toContain("email UNIQUE");
    expect(JSON.stringify(events)).not.toContain("orqestra-detail");
    expect(events.at(-1)).toMatchObject({ type: "completed", text: "Den beslutade att e-post är unik.", usage: { inputTokens: 200, outputTokens: 20 } });
  });

  it("does not send the project status in solo mode or Ask anything", async () => {
    const msgs = messages(true);
    expect(buildPrompt(historyFor(msgs) as ChatTurn[], "Hur går det?", [], null, "auto", [], undefined, false, { coordination: parseCoordination(coordinationFor(msgs, GRAPH))! })).not.toContain("Project status now");
    expect(PLAN_NEEDED).toBe("<orqestra-plan-needed/>");
  });
});
