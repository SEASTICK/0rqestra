import { describe, expect, it } from "vitest";
import { ChatService, MAX_RUNNING, parseSend } from "./chat-service.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus } from "./providers/types.js";

const valid = { requestId: "req-00001", projectId: "p1", provider: "claude", model: "opus", effort: null, history: [{ role: "user", text: "hi" }], text: "Hej" };

describe("parseSend", () => {
  it("accepts a valid request and normalises empty model and effort", () => {
    // No team sent: Ask anything. An empty team: a project without agents yet.
    expect(parseSend(valid)).toEqual({ ...valid, history: [{ role: "user", text: "hi" }] });
    expect(parseSend({ ...valid, team: [] }).team).toEqual([]);
    expect(parseSend({ ...valid, team: [{ name: " Code builder ", role: "Builder", ready: true }] }).team).toEqual([{ name: "Code builder", role: "Builder", ready: true }]);
    expect(parseSend({ ...valid, model: "", effort: undefined })).toMatchObject({ model: null, effort: null });
  });

  it("rejects anything that could become an argument or a path, or is malformed", () => {
    for (const bad of [
      null, "x", { ...valid, requestId: "short" }, { ...valid, requestId: "../../etc/x" }, { ...valid, projectId: "a b" },
      { ...valid, provider: "bash" }, { ...valid, model: "opus; rm -rf" }, { ...valid, model: "--dangerously-skip-permissions" },
      { ...valid, effort: "HIGH!" }, { ...valid, text: "   " }, { ...valid, text: "x".repeat(20_001) },
      { ...valid, history: "nope" }, { ...valid, team: [{ name: "x", role: "Builder; rm" }] }, { ...valid, team: "x" }, { ...valid, history: [{ role: "system", text: "x" }] }, { ...valid, history: Array(201).fill({ role: "user", text: "x" }) },
    ]) {
      expect(() => parseSend(bad), JSON.stringify(bad)?.slice(0, 60)).toThrow();
    }
  });
});

class FakeAdapter implements ProviderAdapter {
  requests: ChatRequest[] = [];
  queues: EventQueue<ChatEvent>[] = [];
  stopped = 0;
  statusCalls = 0;
  constructor(readonly id: ProviderId) {}
  async status(): Promise<ProviderStatus> {
    this.statusCalls += 1;
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: "plus", subscription: true, models: [], limits: [], problem: null };
  }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const queue = new EventQueue<ChatEvent>();
    this.queues.push(queue);
    return { events: queue, stop: () => { this.stopped += 1; queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const claude = new FakeAdapter("claude");
  const codex = new FakeAdapter("codex");
  let now = 0;
  const service = new ChatService({ claude, codex }, () => "/tmp/chat", () => now);
  const emitted: [string, ChatEvent][] = [];
  // How the model was chosen and the calls behind a reply (for its details) are kept apart, so the reply's own events
  // read as before; they have their own tests.
  const details: [string, ChatEvent][] = [];
  const emit = (id: string, event: ChatEvent) => void (event.type === "route" || event.type === "working" ? details : emitted).push([id, event]);
  return { claude, codex, service, emitted, details, emit, advance: (ms: number) => (now += ms) };
}

describe("ChatService", () => {
  it("passes a validated request to the right tool, in the chat folder, and forwards its events", async () => {
    const { claude, codex, service, emitted, details, emit } = setup();
    service.start(valid, emit);
    expect(codex.requests).toEqual([]);
    expect(claude.requests[0]).toMatchObject({ model: "opus", text: "Hej", cwd: "/tmp/chat" });
    claude.queues[0]!.push({ type: "delta", text: "Hi" });
    claude.queues[0]!.push({ type: "completed", text: "Hi", usage: null, limits: [] });
    claude.queues[0]!.end();
    await tick();
    expect(emitted.map(([id, e]) => [id, e.type])).toEqual([["req-00001", "delta"], ["req-00001", "completed"]]);
    // The person chose the model: the label names it, and the one call behind the reply is reported as it happened.
    expect(details[0]?.[1]).toMatchObject({ type: "route", route: { provider: "claude", model: "opus", chosenBy: "you", complexity: null, check: null } });
    // The status line learns who works now from a real event when the call starts.
    expect(details[1]?.[1]).toEqual({ type: "working", activity: "answering", provider: "claude", model: "opus", effort: null });
    expect(emitted.at(-1)?.[1]).toMatchObject({ type: "completed", calls: [{ purpose: "answer", provider: "claude", model: "opus", outcome: "completed", costMicros: null, inputTokens: null }] });
    expect(service.runningCount).toBe(0);
  });

  it("allows one reply per project and a few at once", async () => {
    const { service, emit } = setup();
    service.start(valid, emit);
    expect(() => service.start({ ...valid, requestId: "req-00002" }, emit)).toThrow(/already being written/);
    expect(() => service.start(valid, emit)).toThrow(/already running/);
    for (let i = 2; i <= MAX_RUNNING; i += 1) service.start({ ...valid, requestId: `req-0000${i}`, projectId: `p${i}` }, emit);
    expect(() => service.start({ ...valid, requestId: "req-00099", projectId: "p99" }, emit)).toThrow(/Too many/);
  });

  it("stops a running reply and ignores unknown ids", async () => {
    const { claude, service, emitted, emit } = setup();
    service.start(valid, emit);
    expect(service.stop("unknown-id")).toBe(false);
    expect(service.stop(42)).toBe(false);
    expect(service.stop("req-00001")).toBe(true);
    await tick();
    expect(claude.stopped).toBe(1);
    expect(emitted.at(-1)?.[1].type).toBe("cancelled");
    expect(service.runningCount).toBe(0);
  });

  it("caches the tool status for 30 seconds unless asked to refresh", async () => {
    const { claude, service, advance } = setup();
    await service.providers(false);
    await service.providers(false);
    expect(claude.statusCalls).toBe(1);
    await service.providers(true);
    expect(claude.statusCalls).toBe(2);
    advance(30_001);
    await service.providers(false);
    expect(claude.statusCalls).toBe(3);
  });
});

describe("light chat and the plan-needed fallback (Stage 3)", () => {
  it("sends plain questions without the planning instructions, and work requests with them", async () => {
    const { buildPrompt, wantsTeamWork, PLAN_NEEDED } = await import("./providers/history.js");
    const team = [{ name: "Bob", role: "Builder", ready: true }];
    const question = buildPrompt([], "What will the reviewer do? Do not make a plan.", team);
    expect(question).not.toContain("<orqestra-plan>");
    expect(question).toContain(PLAN_NEEDED);
    expect(question).toContain("- Builder: Bob (can work)");
    expect(buildPrompt([], "Add multiply to math.js", team)).toContain("<orqestra-plan>");
    expect(buildPrompt([], "What is this?", team, null, "plan")).toContain("<orqestra-plan>");
    expect(wantsTeamWork("Bygg en inloggningssida")).toBe(true);
    expect(wantsTeamWork("Vad gör granskaren?")).toBe(false);
    expect(wantsTeamWork("Option A", [{ role: "assistant", text: "Which?\n<orqestra-question>{}</orqestra-question>" }])).toBe(true);
    // Without a team there is nothing to plan for, so nothing about plans is sent.
    expect(buildPrompt([], "Add a page", [])).not.toContain(PLAN_NEEDED);
  });

  it("asks again with the planning instructions when the Manager needs them, shows only the second reply, and adds both usages", async () => {
    const { claude, service, emitted, emit } = setup();
    service.start({ ...valid, team: [{ name: "Bob", role: "Builder", ready: true }], text: "Hmm, the page" }, emit);
    claude.queues[0]!.push({ type: "started", model: "m" });
    claude.queues[0]!.push({ type: "delta", text: "<orqestra-plan" });
    claude.queues[0]!.push({ type: "delta", text: "-needed/>" });
    claude.queues[0]!.push({ type: "completed", text: "<orqestra-plan-needed/>", usage: { inputTokens: 100, outputTokens: 5, cachedInputTokens: 80 }, limits: [] });
    claude.queues[0]!.end();
    await tick(); await tick();
    expect(claude.requests).toHaveLength(2);
    expect(claude.requests[1]!.planMode).toBe(true);
    claude.queues[1]!.push({ type: "started", model: "m" });
    claude.queues[1]!.push({ type: "delta", text: "Here is a plan." });
    claude.queues[1]!.push({ type: "completed", text: "Here is a plan.", usage: { inputTokens: 900, outputTokens: 60, cachedInputTokens: 700 }, limits: [] });
    claude.queues[1]!.end();
    await tick(); await tick();
    const events = emitted.map(([, e]) => e);
    expect(events.some((e) => e.type === "delta" && e.text.includes("plan-needed"))).toBe(false);
    expect(events.at(-1)).toEqual({ type: "completed", text: "Here is a plan.", usage: { inputTokens: 1000, outputTokens: 65, cachedInputTokens: 780 }, limits: [], elapsedMs: 0,
      calls: [expect.objectContaining({ purpose: "answer", outcome: "completed", inputTokens: 100 }), expect.objectContaining({ purpose: "plan", outcome: "completed", inputTokens: 900 })] });
  });

  it("passes an ordinary reply straight through, even one that starts like the marker", async () => {
    const { claude, service, emitted, emit } = setup();
    service.start(valid, emit);
    claude.queues[0]!.push({ type: "delta", text: "<orq" });
    claude.queues[0]!.push({ type: "delta", text: "estra is the app" });
    claude.queues[0]!.push({ type: "completed", text: "<orqestra is the app", usage: null, limits: [] });
    claude.queues[0]!.end();
    await tick(); await tick();
    expect(claude.requests).toHaveLength(1);
    expect(emitted.map(([, e]) => (e.type === "delta" ? e.text : e.type))).toEqual(["<orq", "estra is the app", "completed"]);
  });
});

describe("Auto picks the model", () => {
  it("uses a light model for quick questions and a stronger one for work, files and long questions", async () => {
    const { autoModel, isQuick } = await import("./chat-service.js");
    const claude = [{ provider: "claude", models: [{ id: "default", isDefault: true }, { id: "opus" }, { id: "sonnet" }, { id: "haiku" }] }] as never;
    const codex = [{ provider: "codex", models: [{ id: "gpt-6.2-sol", isDefault: true }, { id: "gpt-6.2-mini" }] }] as never;
    expect(isQuick("Vad är huvudstaden i Norge?", [], false)).toBe(true);
    expect(isQuick("Bygg en träningslogg", [], false)).toBe(false);
    expect(isQuick("Vad ser du här?", [], true)).toBe(false);
    expect(isQuick("x".repeat(500), [], false)).toBe(false);
    expect(autoModel("claude", { text: "Vad är 2+2?", history: [] }, false, claude)).toBe("haiku");
    expect(autoModel("claude", { text: "Skriv en uppsats om Rom", history: [] }, false, claude)).toBe("sonnet");
    expect(autoModel("codex", { text: "Vad är 2+2?", history: [] }, false, codex)).toBe("gpt-6.2-mini");
    expect(autoModel("codex", { text: "Fixa buggen", history: [] }, false, codex)).toBe("gpt-6.2-sol");
    expect(autoModel("codex", { text: "Hej", history: [] }, false, [{ provider: "codex", models: [{ id: "gpt-6.2-sol", isDefault: true }] }] as never)).toBe("gpt-6.2-sol");
  });

  it("asks the tool with the chosen model, and with the stronger one when it then has to plan", async () => {
    const asked: { model: string | null; effort: string | null }[] = [];
    const replies = ["<orqestra-plan-needed/>", "Plan."];
    const adapter = { id: "claude", status: async () => ({ provider: "claude", name: "Claude Code", installed: true, version: "1", signedIn: true, plan: null, subscription: true, models: [{ id: "sonnet", efforts: ["low", "medium", "high"] }, { id: "haiku", efforts: ["low", "medium"] }], limits: [], problem: null }), chat: (r: { model: string | null; effort: string | null }) => {
      asked.push({ model: r.model, effort: r.effort });
      const text = replies.shift()!;
      return { events: (async function* () { yield { type: "completed", text, usage: null, limits: [] }; })(), stop() {} };
    } };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: adapter, codex: adapter } as never, () => "/tmp");
    await service.providers(true);
    const done = new Promise<void>((resolve) => service.start({ ...valid, model: "auto", text: "Hej då" }, (_id, e) => { if (e.type === "completed") resolve(); }));
    await done;
    // Planning needs more than Haiku; on Sonnet the lowest level expected to be enough is used (the cheapest).
    expect(asked).toEqual([{ model: "haiku", effort: "low" }, { model: "sonnet", effort: "low" }]);
  });

  it("passes the project's memory on, within limits", async () => {
    const { parseSend } = await import("./chat-service.js");
    expect(parseSend({ ...valid, memory: ["Appen ska vara på svenska"] }).memory).toEqual(["Appen ska vara på svenska"]);
    expect(() => parseSend({ ...valid, memory: ["x".repeat(301)] })).toThrow(/memory/);
    expect(() => parseSend({ ...valid, memory: Array(41).fill("x") })).toThrow(/memory/);
    const { buildPrompt } = await import("./providers/history.js");
    const prompt = buildPrompt([], "Hej", undefined, null, "auto", ["Appen ska vara på svenska"]);
    expect(prompt).toContain("What you remember about this project");
    expect(prompt).toContain("- Appen ska vara på svenska");
    expect(prompt).toContain("<orqestra-remember>");
  });
});

describe("the Manager builds with its team, not in the chat", () => {
  it("tells a project's Manager to plan and to choose the team when there is none", async () => {
    const { buildPrompt } = await import("./providers/history.js");
    const empty = buildPrompt([], "Bygg en matlogg", []);
    expect(empty).toContain("Never write a whole program");
    expect(empty).toContain("No agents yet");
    expect(empty).toContain("\"team\"");
    const general = buildPrompt([], "Vad är en loop?");
    expect(general).toContain("This is a conversation in Chats");
    expect(general).not.toContain("No agents yet");
  });
});

describe("Auto picks the tool", () => {
  it("sends code to Codex, writing and PDFs to Claude, and only to connected tools", async () => {
    const { pickTool } = await import("./chat-service.js");
    const both = ["claude", "codex"] as const;
    expect(pickTool("Varför får jag TypeError i min funktion?", [], [...both]).provider).toBe("codex");
    expect(pickTool("Fixa buggen:\n```js\nx()\n```", [], [...both]).provider).toBe("codex");
    expect(pickTool("Skriv ett mejl till min lärare", [], [...both]).provider).toBe("claude");
    expect(pickTool("Sammanfatta kapitlet", [{ kind: "pdf" }], [...both]).provider).toBe("claude");
    expect(pickTool("Debug this code", [], ["claude"]).provider).toBe("claude");
    expect(pickTool("Skriv en dikt", [], ["codex"]).provider).toBe("codex");
  });

  it("routes quick questions with the shared model ranker and preserves project/tool constraints", async () => {
    const { pickTool, LONG_TEXT_CHARS } = await import("./chat-service.js");
    const all = ["claude", "codex", "gemini"] as const;
    expect(pickTool("Vad heter Frankrikes huvudstad?", [], [...all])).toMatchObject({ provider: "gemini", reason: expect.stringContaining("Orqestra chose gemini") });
    expect(pickTool("Hur långt är det till månen?", [], [...all]).provider).toBe("gemini");
    // Writing, code and planning keep their tools.
    expect(pickTool("Skriv ett mejl till min lärare", [], [...all]).provider).toBe("claude");
    expect(pickTool("Varför får jag TypeError i min funktion?", [], [...all]).provider).toBe("codex");
    expect(pickTool("Planera min studievecka", [], [...all]).provider).toBe("claude");
    // Prompt size alone does not force the most capable model or provider.
    expect(pickTool("Sammanfatta detta: " + "x".repeat(LONG_TEXT_CHARS + 1), [], [...all]).provider).toBe("claude");
    // Gemini reads text only here, so PDFs always go to Claude.
    expect(pickTool("Sammanfatta kapitlet", [{ kind: "pdf" }], [...all]).provider).toBe("claude");
    expect(pickTool("Sammanfatta kapitlet", [{ kind: "pdf" }], ["claude", "codex"]).provider).toBe("claude");
    // In a project the Manager hands work to a team with its own markup: Gemini is not chosen by Auto there.
    expect(pickTool("Vad heter Frankrikes huvudstad?", [], [...all], true).provider).toBe("claude");
    expect(pickTool("Sammanfatta kapitlet", [{ kind: "pdf" }], [...all], true).provider).toBe("claude");
    // Gemini alone answers everything; two tools without Claude pick the other one for writing.
    expect(pickTool("Skriv en dikt", [], ["gemini"]).provider).toBe("gemini");
    expect(pickTool("Skriv en dikt", [], ["codex", "gemini"]).provider).toBe("codex");
  });

  it("spreads Auto over the subscriptions by what is left, and leaves pictures and PDFs alone", async () => {
    const { pickTool, usageLeft } = await import("./chat-service.js");
    const all = ["claude", "codex", "gemini"] as const;
    // Nothing known: the task decides.
    expect(pickTool("Skriv ett mejl", [], [...all]).provider).toBe("claude");
    // Claude is out: writing goes to a tool that has usage left.
    expect(pickTool("Skriv ett mejl", [], [...all], false, [], { claude: 2, codex: 70, gemini: 90 }).provider).toBe("codex");
    // Claude is low and Codex has much more: plain work moves over, with the reason.
    expect(pickTool("Skriv ett mejl", [], [...all], false, [], { claude: 15, codex: 80 })).toMatchObject({ provider: "codex", reason: expect.stringContaining("Orqestra chose codex") });
    // Not much better elsewhere: stay with the task's choice.
    expect(pickTool("Skriv ett mejl", [], [...all], false, [], { claude: 15, codex: 30 }).provider).toBe("claude");
    // Gemini is never used by Auto inside a project, whatever is left.
    expect(pickTool("Skriv ett mejl", [], [...all], true, [], { claude: 15, codex: 20, gemini: 100 }).provider).toBe("claude");
    // PDF preference stays while Claude is available; exhausted tools are never selected by Auto.
    expect(pickTool("Sammanfatta", [{ kind: "pdf" }], [...all], false, [], { claude: 10, codex: 90 }).provider).toBe("claude");
    expect(() => pickTool("Skriv ett mejl", [], [...all], false, [], { claude: 1, codex: 1, gemini: 1 })).toThrow(/No connected AI/);
    expect(pickTool("Sammanfatta", [{ kind: "pdf" }], [...all], false, [], { claude: 0, codex: 90 }).provider).toBe("codex");
    expect(pickTool("Skriv ett mejl", [], [...all], true, [], { claude: 0, codex: 0, gemini: 80 }).provider).toBe("gemini");
    // Windows that have started over do not count; the tightest open window does.
    const st = (provider: string, limits: object[]) => ({ provider, limits }) as never;
    expect(usageLeft([st("claude", [{ label: "5h", usedPercent: 98, windowMinutes: 300, resetsAt: 100 }, { label: "week", usedPercent: 40, windowMinutes: 10080, resetsAt: 9999999999 }]), st("codex", [])], 200_000)).toEqual({ claude: 60 });
  });

  it("picks Gemini's Flash model for quick questions and leaves the rest to agy's default", async () => {
    const { autoModel } = await import("./chat-service.js");
    const statuses = [{ provider: "gemini", models: [{ id: "default", label: "Default" }, { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }, { id: "gemini-3-8-flash", label: "Gemini 3.8 Flash" }] }] as never;
    expect(autoModel("gemini", { text: "Hur många är 12 gånger 12?", history: [] }, false, statuses)).toBe("gemini-3-8-flash");
    expect(autoModel("gemini", { text: "Bygg en app åt mig med inloggning och en databas", history: [] }, false, statuses)).toBe("gemini-4-neon-high");
    expect(autoModel("gemini", { text: "Hur många är 12 gånger 12?", history: [] }, false, [{ provider: "gemini", models: [{ id: "default", label: "Default" }] }] as never)).toBeNull();
  });

  it("works directly in the project's folder with Claude Code, and lists the files that changed", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "orq-direct-"));
    execFileSync("git", ["init", "-q", repo]);
    const seen: { workFolder?: string; text: string }[] = [];
    const claude = { id: "claude", status: async () => ({ provider: "claude", name: "Claude Code", installed: true, version: "1", signedIn: true, plan: null, subscription: true, models: [], limits: [], problem: null }), chat: (r: { workFolder?: string; text: string }) => {
      seen.push(r);
      fs.writeFileSync(path.join(repo, "fix.txt"), "fixed");
      return { events: (async function* () { yield { type: "delta", text: "› Edited fix.txt\n" }; yield { type: "completed", text: "› Edited fix.txt\nKlart.", usage: null, limits: [] }; })(), stop() {} };
    } };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude, codex: claude } as never, () => "/tmp", Date.now, () => null, () => null, (id) => (id === valid.projectId ? repo : null));
    await service.providers(true);
    const events: { type: string; text?: string; reason?: string }[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, provider: "auto", model: "auto", text: "fixa detta i appen", direct: true }, (_id, e) => { events.push(e as never); if (e.type === "completed") resolve(); }));
    expect(seen[0]!.workFolder).toBe(repo);
    expect(events[0]).toMatchObject({ type: "routed", provider: "claude", reason: expect.stringContaining("works directly") });
    expect(events.at(-1)!.text).toMatch(/Klart\.\n\nChanged in .+ \(not committed\):\n- fix\.txt \(new\)/);
    // A native visual is drawn in the chat: Work directly neither needs nor gets a folder (p2 has none).
    seen.length = 0;
    await new Promise<void>((resolve) => service.start({ ...valid, requestId: "req-vis-0001", projectId: "p2", provider: "auto", model: "auto", text: "Skapa en roterbar 3D-yta för z = sin(x) · cos(y)", direct: true }, (_id, e) => { if (e.type === "completed" || e.type === "failed") resolve(); }));
    expect(seen[0]?.workFolder).toBeUndefined();
    // No folder that allows changes: refused before anything runs.
    const none = new ChatService({ claude, codex: claude } as never, () => "/tmp", Date.now, () => null, () => null, () => null);
    expect(() => none.start({ ...valid, requestId: "r-none-1", text: "x", direct: true }, () => {})).toThrow(/allows changes/);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("tells the window which tool and model it chose, then answers with that tool", async () => {
    const used: string[] = [];
    const make = (id: "claude" | "codex") => ({ id, status: async () => ({ provider: id, name: id, installed: true, version: "1", signedIn: true, plan: null, subscription: true, models: id === "claude" ? [{ id: "sonnet" }, { id: "haiku" }] : [{ id: "gpt-6.2-sol", isDefault: true }, { id: "gpt-6.2-mini" }], limits: [], problem: null }), chat: (r: { model: string | null }) => {
      used.push(`${id}:${r.model}`);
      return { events: (async function* () { yield { type: "completed", text: "ok", usage: null, limits: [] }; })(), stop() {} };
    } });
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: make("claude"), codex: make("codex") } as never, () => "/tmp");
    await service.providers(true);
    const events: unknown[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, provider: "auto", model: "auto", text: "Varför kraschar min python-funktion?" }, (_id, e) => { events.push(e); if (e.type === "completed") resolve(); }));
    // A diagnostic question: Codex, with the strongest model this subscription offers.
    expect(events[0]).toMatchObject({ type: "routed", provider: "codex", model: "gpt-6.2-sol", reason: expect.stringContaining("code work") });
    expect(used).toEqual(["codex:gpt-6.2-sol"]);
  });

  it("uses Orqestra AI for Auto in the customer app when no subscription tool is connected", async () => {
    const used: string[] = [];
    const off = (id: "claude" | "codex") => ({ id, status: async () => ({ provider: id, name: id, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: [], limits: [], problem: "not offered" }), chat: () => { throw new Error("must not start"); } });
    const builtIn = { id: "conn_orqestraai", status: async () => ({ provider: "conn_orqestraai", name: "Orqestra AI", installed: true, version: null, signedIn: true, plan: null, subscription: true, billing: "orqestra", models: [{ id: "claude-sonnet-x", isDefault: true }, { id: "claude-haiku-x" }], limits: [], problem: null }), chat: (r: { model: string | null }) => {
      used.push(`orqestra:${r.model}`);
      return { events: (async function* () { yield { type: "completed", text: "ok", usage: null, limits: [] }; })(), stop() {} };
    } };
    const connections = { adapter: (id: string) => (id === "conn_orqestraai" ? builtIn : null), statuses: async () => [await builtIn.status()] };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections } as never, () => "/tmp");
    await service.providers(true);
    const events: unknown[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, provider: "auto", model: "auto", text: "Vad är 2+2?" }, (_id, e) => { events.push(e); if (e.type === "completed") resolve(); }));
    // A quick question: its light model.
    expect(events[0]).toEqual({ type: "routed", provider: "conn_orqestraai", model: "claude-haiku-x", reason: "Orqestra AI answers." });
    expect(used).toEqual(["orqestra:claude-haiku-x"]);
  });

  describe("hybrid assessment: a quick check for uncertain messages", () => {
    const priced = [
      { id: "claude-haiku-5-5", inputPrice: 1, outputPrice: 5 },
      { id: "claude-sonnet-5-5", inputPrice: 3, outputPrice: 15, isDefault: true },
      { id: "claude-opus-5-5", inputPrice: 5, outputPrice: 25 },
    ];
    async function run(text: string, advisor: ((m: string) => Promise<unknown>) | null, models: { id: string; inputPrice: number; outputPrice: number; isDefault?: boolean; efforts?: string[]; retentionDays?: number }[] = priced) {
      const used: string[] = [];
      const asked: string[] = [];
      const off = (id: "claude" | "codex") => ({ id, status: async () => ({ provider: id, name: id, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: [], limits: [], problem: "not offered" }), chat: () => { throw new Error("must not start"); } });
      const builtIn = { id: "conn_orqestraai", status: async () => ({ provider: "conn_orqestraai", name: "Orqestra AI", installed: true, version: null, signedIn: true, plan: null, subscription: true, billing: "orqestra", models, limits: [], problem: null }), chat: (r: { model: string | null }) => {
        used.push(r.model ?? "");
        return { events: (async function* () { yield { type: "completed", text: "ok", usage: { inputTokens: 10, outputTokens: 20, chargedMicros: 1000 }, limits: [] }; })(), stop() {} };
      } };
      const connections = { adapter: (id: string) => (id === "conn_orqestraai" ? builtIn : null), statuses: async () => [await builtIn.status()] };
      const { ChatService } = await import("./chat-service.js");
      const { IntelligentRouter } = await import("./intelligent-routing.js");
      let clock = 1000;
      const wrapped = advisor ? async (m: string) => { asked.push(m); clock += 700; return advisor(m); } : null;
      const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections } as never, () => "/tmp", () => clock, undefined, undefined, undefined, new IntelligentRouter(), wrapped as never);
      await service.providers(true);
      const events: ChatEvent[] = [];
      await new Promise<void>((resolve) => service.start({ ...valid, provider: "auto", model: "auto", text }, (_id, e) => { events.push(e); if (e.type === "completed" || e.type === "failed") resolve(); }));
      return { used, asked, events, route: events.find((e) => e.type === "route") as Extract<ChatEvent, { type: "route" }> | undefined, done: events.at(-1) as Extract<ChatEvent, { type: "completed" }> };
    }

    it("asks only when the rules are unsure, follows a higher rating, and adds the check's cost to the reply", async () => {
      const r = await run("Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?", async () => ({ level: 4, why: "data structure internals", model: "claude-haiku-5-5", costMicros: 150 }));
      expect(r.asked).toEqual(["Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?"]);
      expect(r.used).not.toEqual(["claude-haiku-5-5"]);
      expect(r.route?.route).toMatchObject({ provider: "conn_orqestraai", model: r.used[0], check: { level: 4, why: "data structure internals", model: "claude-haiku-5-5", costMicros: 150 } });
      expect(r.route?.route.reasons.join(" ")).toMatch(/quick check/);
      expect(r.done.usage?.chargedMicros).toBe(1150);
      expect(r.done.elapsedMs).toBe(700);
    });

    it("does not ask about an obviously simple message or an obviously hard one", async () => {
      const easy = await run("Hej.", async () => { throw new Error("must not be asked"); });
      expect(easy.asked).toEqual([]);
      expect(easy.used).toEqual(["claude-haiku-5-5"]);
      expect(easy.route?.route).toMatchObject({ check: null, complexity: 1 });
      const hard = await run("Härled Eulers knäckningsformel från differentialekvationen för en balk. Förklara varje steg och samtliga variabler.", async () => { throw new Error("must not be asked"); });
      expect(hard.asked).toEqual([]);
      expect(hard.used).not.toEqual(["claude-haiku-5-5"]);
      expect(hard.route?.route.complexity).toBeGreaterThanOrEqual(4);
    });

    it("with Claude Fable offered, asks about clearly hard work and uses Fable only when it is judged very hard", async () => {
      const fable = { id: "claude-fable-5-2", inputPrice: 8, outputPrice: 40, efforts: ["low", "medium", "high", "xhigh", "max"], retentionDays: 30 };
      const text = "Härled Eulers knäckningsformel från differentialekvationen för en balk. Förklara varje steg och samtliga variabler.";
      const veryHard = await run(text, async () => ({ level: 5, why: "very hard", model: "claude-haiku-5-5", costMicros: 100 }), [...priced, fable]);
      expect(veryHard.asked).toEqual([text]);
      expect(veryHard.used[0]).toBe("claude-fable-5-2");
      const hard = await run(text, async () => ({ level: 4, why: "hard", model: "claude-haiku-5-5", costMicros: 100 }), [...priced, fable]);
      expect(hard.asked).toEqual([text]);
      expect(hard.used).not.toContain("claude-fable-5-2");
      // The check's verdict below 5 leaves the rules' own level as it was.
      const without = await run(text, async () => { throw new Error("must not be asked"); });
      expect(hard.route?.route.complexity).toBe(without.route?.route.complexity);
      // Simple questions are never sent to it, and are not asked about.
      const easy = await run("Hej.", async () => { throw new Error("must not be asked"); }, [...priced, fable]);
      expect(easy.asked).toEqual([]);
      expect(easy.used).toEqual(["claude-haiku-5-5"]);
    });

    it("answers with the rules' choice when the check fails or gives nothing", async () => {
      const failed = await run("Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?", async () => { throw new Error("timeout"); });
      const none = await run("Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?", async () => null);
      const unusable = await run("Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?", async () => ({ level: Number.NaN, why: "", model: "claude-haiku-5-5", costMicros: 90 }));
      const rulesOnly = await run("Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?", null);
      expect(failed.used).toEqual(rulesOnly.used);
      expect(none.used).toEqual(rulesOnly.used);
      expect(failed.route?.route.check).toBeNull();
      expect(failed.done.usage?.chargedMicros).toBe(1000);
      // A charged check without a usable rating: the rules decide, and its cost is still in the reply's cost.
      expect(unusable.used).toEqual(rulesOnly.used);
      expect(unusable.route?.route.check).toBeNull();
      expect(unusable.done.usage?.chargedMicros).toBe(1090);
    });
  });

  it("Work directly with Auto and no subscription tool: Orqestra AI works in the folder with the Tool Engine", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "orq-engine-direct-"));
    execFileSync("git", ["init", "-q", repo]);
    const seen: { workFolder?: string; workCommands?: boolean; model: string | null }[] = [];
    const off = (id: "claude" | "codex") => ({ id, status: async () => ({ provider: id, name: id, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: [], limits: [], problem: "not offered" }), chat: () => { throw new Error("must not start"); } });
    const builtIn = { id: "conn_orqestraai", status: async () => ({ provider: "conn_orqestraai", name: "Orqestra AI", installed: true, version: null, signedIn: true, plan: null, subscription: true, billing: "orqestra", models: [{ id: "claude-sonnet-x", isDefault: true }], limits: [], problem: null }), chat: (r: { workFolder?: string; workCommands?: boolean; model: string | null }) => {
      seen.push(r);
      fs.writeFileSync(path.join(repo, "app.js"), "ok");
      return { events: (async function* () { yield { type: "delta", text: "› Wrote `app.js`\n" }; yield { type: "completed", text: "Built it.", usage: null, limits: [] }; })(), stop() {} };
    } };
    const connections = { adapter: (id: string) => (id === "conn_orqestraai" ? builtIn : null), statuses: async () => [await builtIn.status()] };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections } as never, () => "/tmp", Date.now, () => null, () => null, (id) => (id === valid.projectId ? repo : null));
    await service.providers(true);
    const events: { type: string; text?: string; provider?: string; reason?: string }[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, provider: "auto", model: "auto", text: "Bygg en app", direct: true, directCommands: true }, (_id, e) => { events.push(e as never); if (e.type === "completed") resolve(); }));
    expect(events[0]).toMatchObject({ type: "routed", provider: "conn_orqestraai", reason: expect.stringContaining("with Orqestra's tools and runs commands there") });
    expect(seen).toEqual([expect.objectContaining({ workFolder: repo, workCommands: true, model: null })]);
    expect(events.at(-1)!.text).toMatch(/Built it\.\n\nChanged in .+ \(not committed\):\n- app\.js \(new\)/);
    fs.rmSync(repo, { recursive: true, force: true });
  });
});


describe("Kommandon och Chrome kräver ett ja som main håller", () => {
  it("vägrar utan ja, kör efter ett ja och stoppar när det tas tillbaka", async () => {
    const { DirectApprovals } = await import("./access/direct-approvals.js");
    const claude = new FakeAdapter("claude"), codex = new FakeAdapter("codex");
    const service = new ChatService({ claude, codex }, () => "/tmp", Date.now, () => null, () => null, () => "/tmp");
    const approvals = new DirectApprovals();
    service.useDirectApprovals(approvals);
    await service.providers(true);
    const ask = { ...valid, provider: "auto", model: "auto", direct: true, directCommands: true };
    expect(() => service.start(ask, () => {})).toThrow(/Running commands needs your approval/);
    expect(claude.requests.length + codex.requests.length).toBe(0);
    // A yes given for another message cannot be used by this one.
    approvals.allow(valid.projectId, { commands: true, browser: false }, "once", "req-another-0009");
    expect(() => service.start(ask, () => {})).toThrow(/needs your approval/);
    approvals.allow(valid.projectId, { commands: true, browser: false }, "once", valid.requestId);
    service.start(ask, () => {});
    await tick();
    expect(claude.requests[0]).toMatchObject({ workFolder: "/tmp", workCommands: true });
    approvals.revoke(valid.projectId);
    expect(claude.stopped).toBe(1);
    expect(service.stop(valid.requestId)).toBe(true);
    await tick();
  });
});

describe("Auto byter AI när kvoten är slut", () => {
  it("fortsätter direktarbetet på Codex i samma mapp efter Claudes kvotfel", async () => {
    const { sharedLimits } = await import("./providers/limits-store.js");
    const claude = new FakeAdapter("claude"), codex = new FakeAdapter("codex");
    const service = new ChatService({ claude, codex }, () => "/tmp", Date.now, () => null, () => null, () => "/tmp");
    const events: ChatEvent[] = [];
    await service.providers(true);
    service.start({ ...valid, provider: "auto", model: "auto", direct: true, directCommands: true }, (_id,e) => events.push(e));
    claude.queues[0]!.push({ type: "failed", reason: "usage_limit", text: "Edited report.md before reaching limit", message: "limit" }); claude.queues[0]!.end();
    await tick();
    expect(codex.requests[0]).toMatchObject({ provider: "codex", workFolder: "/tmp", workCommands: true, workBrowser: false });
    expect(codex.requests[0]?.text).toContain("Inspect the current files first");
    expect(codex.requests[0]?.text).toContain("Edited report.md");
    expect(events).toContainEqual(expect.objectContaining({ type: "routed", provider: "codex", restart: true }));
    expect(events.some(e => e.type === "failed")).toBe(false);
    expect(service.stop(valid.requestId)).toBe(true);
    expect(codex.stopped).toBe(1);
    await tick();
    sharedLimits.record("claude", []);
  });
  it("fortsätter på Codex efter Claudes kvotfel och återställer den strömmade feltexten", async () => {
    const { sharedLimits } = await import("./providers/limits-store.js");
    const { service, claude, codex, emitted, emit } = setup();
    await service.providers(true);
    service.start({ ...valid, provider: "auto", model: "auto", text: "Skriv ett brev" }, emit);
    claude.queues[0]!.push({ type: "delta", text: "You've hit your limit" });
    claude.queues[0]!.push({ type: "failed", reason: "usage_limit", message: "limit", text: "limit" }); claude.queues[0]!.end();
    await tick();
    expect(codex.requests).toHaveLength(1);
    codex.queues[0]!.push({ type: "completed", text: "Ett färdigt brev", usage: null, limits: [] }); codex.queues[0]!.end(); await tick();
    expect(emitted.map(([,e]) => e)).toContainEqual(expect.objectContaining({ type: "routed", provider: "codex", restart: true }));
    expect(emitted.some(([,e]) => e.type === "failed")).toBe(false);
    expect(emitted.at(-1)?.[1]).toMatchObject({ type: "completed", text: "Ett färdigt brev" });
    // The details show both AIs: Claude stopped at its limit, Codex wrote the reply.
    const done = emitted.find(([, e]) => e.type === "completed")?.[1];
    expect(done).toMatchObject({ type: "completed", calls: [{ provider: "claude", outcome: "limit", switchedBecause: "Usage limit reached" }, { provider: "codex", outcome: "completed" }] });
    expect(sharedLimits.left().claude).toBe(0);
    sharedLimits.record("claude", []);
  });
  it("byter aldrig bort ett manuellt val av Codex vid arbete direkt", async () => {
    const claude = new FakeAdapter("claude"), codex = new FakeAdapter("codex");
    const service = new ChatService({ claude, codex }, () => "/tmp", Date.now, () => null, () => null, () => "/tmp");
    await service.providers(true);
    service.start({ ...valid, provider: "codex", direct: true, directCommands: false }, () => {});
    expect(claude.requests).toHaveLength(0); expect(codex.requests).toHaveLength(1);
    expect(codex.requests[0]?.workFolder).toBeUndefined();
    codex.queues[0]!.end(); await tick();
    const events: unknown[] = [];
    await service.providers(true);
    service.start({ ...valid, provider: "codex", direct: true, directCommands: true, directBrowser: true }, (_id,e) => events.push(e));
    expect(codex.requests).toHaveLength(2); expect(claude.requests).toHaveLength(0);
    expect(codex.requests[1]).toMatchObject({ provider: "codex", workCommands: true });
    expect(codex.requests[1]?.workBrowser).toBeUndefined();
    codex.queues[1]!.end(); await tick();
  });
});

 describe("requested inline visualization",()=>{
  it("repairs a plan-needed response with a visual reply instead of starting a plan",async()=>{
    const {claude,service,emitted,emit}=setup();
    service.start({...valid,team:[{name:"Bob",role:"Builder",ready:true}],text:"använd visualisering också"},emit);
    claude.queues[0]!.push({type:"completed",text:"<orqestra-plan-needed/>",usage:null,limits:[]});
    claude.queues[0]!.end();await tick();await tick();
    expect(claude.requests).toHaveLength(2);
    expect(claude.requests[1]!.planMode).not.toBe(true);
    expect(claude.requests[1]!.text).toContain("directly in this chat");
    const answer="```figure\n<svg viewBox=\"0 0 20 20\"><rect width=\"10\" height=\"10\"/></svg>\n```";
    claude.queues[1]!.push({type:"completed",text:answer,usage:null,limits:[]});
    claude.queues[1]!.end();await tick();await tick();
    expect(emitted.map(([,e])=>e).at(-1)).toMatchObject({type:"completed",text:answer});
    expect(claude.requests).toHaveLength(2);
  });
});

 describe("Orqestra AI upstream fallback",()=>{
  async function gatewayReply(failure: "busy" | "budget" | "no_balance" | "config", models=["claude-sonnet-5-5","claude-haiku-5-5","gpt-6.2-sol","gpt-6-luna"], plan=false, model="auto"){
    const used: string[]=[];
    const off=(id:string)=>({id,status:async()=>({provider:id,installed:false,subscription:false,models:[],limits:[]}),chat:()=>{throw Error("No subscription tool available");}});
    const builtIn={id:"conn_orqestraai",status:async()=>({provider:"conn_orqestraai",name:"Orqestra AI",installed:true,signedIn:true,subscription:true,billing:"orqestra",models:models.map(id=>({id,abilities:["pdf","vision"],efforts:["medium"]})),limits:[],problem:null}),chat:(r:{model:string;planMode?:boolean})=>{
      used.push(r.model);
      return {events:(async function*(){
        if(failure==="budget"||used.length===1)yield failure==="busy"?{type:"failed",reason:"provider_error",failureCode:"provider_busy",message:"The AI company is busy.",text:""}
          :failure==="no_balance"?{type:"failed",reason:"provider_error",failureCode:"provider_no_balance",message:"Moonshot's account behind Orqestra AI is out of credit. This is not your Orqestra balance.",text:""}
          :failure==="config"?{type:"failed",reason:"provider_error",failureCode:"provider_config",message:"Orqestra AI's connection to Moonshot is set up wrong (its key, model name or address).",text:""}
          :{type:"failed",reason:"usage_limit",message:"Your own monthly AI budget is used up.",text:""};
        else yield {type:"completed",text:plan&&!r.planMode?"<orqestra-plan-needed/>":"Answer from another AI",usage:null,limits:[]};
      })(),stop(){}};
    }};
    const connections={adapter:(id:string)=>id===builtIn.id?builtIn:null,statuses:async()=>[await builtIn.status()]};
    const {ChatService}=await import("./chat-service.js");
    const service=new ChatService({claude:off("claude"),codex:off("codex"),connections} as never,()=>"/tmp");
    await service.providers(true);
    const events: import("./providers/types").ChatEvent[]=[];
    await new Promise<void>(resolve=>service.start({...valid,provider:"conn_orqestraai",model,text:"Bevisa satsen steg för steg"},(_id,e)=>{events.push(e);if(e.type==="completed"||e.type==="failed")resolve();}));
    return {used,events};
  }
  const family=(m:string)=>m.split("-")[0];
  it("with Auto, switches from a busy model to another company's on the same connection",async()=>{
    const r=await gatewayReply("busy");
    expect(r.used.length).toBeGreaterThanOrEqual(2);expect(family(r.used[1]!)).not.toBe(family(r.used[0]!));
    expect(r.events).toContainEqual(expect.objectContaining({type:"routed",provider:"conn_orqestraai",restart:true}));
    expect(r.events.at(-1)).toMatchObject({type:"completed",text:"Answer from another AI"});
  });
  for(const alt of ["gemini-3.8-flash","deepseek-v4-pro","openrouter-free","grok-4.7","groq-gpt-oss-120b","cloudflare-gemma-4-26b","kimi-k3.1-pro"]){
    it(`with Auto, can fall back between Claude and ${alt}`,async()=>{
      const r=await gatewayReply("busy",["claude-sonnet-5-5",alt]);
      expect(r.used.slice(0,2).sort()).toEqual(["claude-sonnet-5-5",alt].sort());
      expect(r.events.at(-1)).toMatchObject({type:"completed",text:"Answer from another AI"});
    });
  }
  it("never swaps a model the person chose for another one",async()=>{
    const r=await gatewayReply("busy",["kimi-k3.1-pro","deepseek-v4-pro","gpt-6.2-sol"],false,"kimi-k3.1-pro");
    expect(r.used).toEqual(["kimi-k3.1-pro"]);
    expect(r.events.some(e=>e.type==="routed")).toBe(false);
    expect(r.events.at(-1)).toMatchObject({type:"failed",reason:"provider_error",message:expect.stringContaining("choose another model or Auto")});
  });
  it("with Auto, also moves on from a company that is out of credit or set up wrong",async()=>{
    for(const failure of ["no_balance","config"] as const){
      const r=await gatewayReply(failure,["kimi-k3.1-pro","claude-sonnet-5-5"]);
      expect(r.used).toHaveLength(2);expect(family(r.used[1]!)).not.toBe(family(r.used[0]!));
      expect(r.events.at(-1)).toMatchObject({type:"completed",text:"Answer from another AI"});
    }
  });
  it("tells a person who chose the model why it failed, not that it is temporarily unavailable",async()=>{
    const broke=await gatewayReply("no_balance",["kimi-k3.1-pro","claude-sonnet-5-5"],false,"kimi-k3.1-pro");
    expect(broke.used).toEqual(["kimi-k3.1-pro"]);
    const last=broke.events.at(-1) as {type:string;message:string;failureCode?:string};
    expect(last).toMatchObject({type:"failed",failureCode:"provider_no_balance",message:expect.stringContaining("out of credit")});
    expect(last.message).not.toContain("temporarily");
    const wrong=await gatewayReply("config",["kimi-k3.1-pro","claude-sonnet-5-5"],false,"kimi-k3.1-pro");
    expect(wrong.events.at(-1)).toMatchObject({type:"failed",failureCode:"provider_config",message:expect.stringContaining("set up wrong")});
  });
  it("does not bypass an account budget with another model",async()=>{
    const r=await gatewayReply("budget",undefined,false,"claude-sonnet-5-5");expect(r.used).toEqual(["claude-sonnet-5-5"]);expect(r.events.at(-1)).toMatchObject({type:"failed",reason:"usage_limit"});
  });
  it("reports upstream unavailability without retrying the same exhausted company",async()=>{
    const r=await gatewayReply("busy",["claude-sonnet-5-5","claude-haiku-5-5"]);expect(r.used).toHaveLength(1);expect(r.events.at(-1)).toMatchObject({type:"failed",reason:"provider_error",message:expect.stringContaining("No other compatible AI model")});
  });
});

// Regression (Philip's tests, 2026-12): DeepSeek V4 Pro on the damped pendulum and GPT-OSS 120B on supply and demand
// answered with nothing (DeepSeek's reasoning used the whole output limit), and the reply stopped there.
describe("Orqestra AI empty answers",()=>{
  const PENDULUM="Härled differentialekvationen för en dämpad pendel och förklara skillnaden mellan underkritisk, kritisk och överkritisk dämpning. Visualisera samtliga tre fall.";
  const MARKET="Visa hur utbud och efterfrågan påverkar jämviktspriset på en marknad. Lägg till interaktiva reglage för efterfrågan, utbud och skatt.";
  const FIGURE="Svar.\n\n```figure\n<svg viewBox=\"0 0 20 20\"><rect width=\"10\" height=\"10\"/></svg>\n```";
  async function reply(text:string, models:string[], empty:(model:string,call:number)=>boolean, model="auto"){
    const used: string[]=[];
    const off=(id:string)=>({id,status:async()=>({provider:id,installed:false,subscription:false,models:[],limits:[]}),chat:()=>{throw Error("No subscription tool available");}});
    const builtIn={id:"conn_orqestraai",status:async()=>({provider:"conn_orqestraai",name:"Orqestra AI",installed:true,signedIn:true,subscription:true,billing:"orqestra",models:models.map(id=>({id,abilities:["pdf","vision"],efforts:["medium"]})),limits:[],problem:null}),chat:(r:{model:string})=>{
      used.push(r.model);
      const call=used.length;
      return {events:(async function*(){
        if(empty(r.model,call))yield {type:"failed",reason:"provider_error",failureCode:"empty_answer",message:`${r.model} used its whole output limit on reasoning and wrote no answer.`,text:""};
        else yield {type:"completed",text:FIGURE,usage:{inputTokens:1,outputTokens:1,chargedMicros:5},limits:[]};
      })(),stop(){}};
    }};
    const connections={adapter:(id:string)=>id===builtIn.id?builtIn:null,statuses:async()=>[await builtIn.status()]};
    const {ChatService}=await import("./chat-service.js");
    const service=new ChatService({claude:off("claude"),codex:off("codex"),connections} as never,()=>"/tmp");
    await service.providers(true);
    const events: import("./providers/types").ChatEvent[]=[];
    await new Promise<void>(resolve=>service.start({...valid,provider:"conn_orqestraai",model,text},(_id,e)=>{events.push(e);if(e.type==="completed"||e.type==="failed")resolve();}));
    return {used,events};
  }
  const family=(m:string)=>m.split("-")[0];
  it("the damped pendulum: an empty answer from one model is finished by another company's model",async()=>{
    const r=await reply(PENDULUM,["deepseek-v4-pro","deepseek-flash","gpt-6.2-sol","claude-sonnet-5-5"],(_m,call)=>call===1);
    // Several models work on it (chat-ensemble.ts); the part whose model answered with nothing is taken over.
    const explainers=r.events.flatMap(e=>e.type==="agent"&&e.agent.name==="Explainer"?[e.agent]:[]);
    const failed=explainers.find(a=>a.status==="failed");
    const done=explainers.find(a=>a.status==="done");
    expect(failed&&done).toBeTruthy();
    expect(family(done!.model)).not.toBe(family(failed!.model));
    expect(r.events.at(-1)).toMatchObject({type:"completed",text:expect.stringContaining("```figure")});
  });
  it("supply and demand with sliders: an empty answer from GPT-OSS 120B does not end the reply",async()=>{
    const r=await reply(MARKET,["groq-gpt-oss-120b","gpt-6.2-sol"],(_m,call)=>call===1);
    expect(r.used).toHaveLength(2);
    expect(new Set(r.used).size).toBe(2);
    expect(r.events.at(-1)).toMatchObject({type:"completed"});
  });
  it("tries at most two other models after empty answers, since each was charged",async()=>{
    const r=await reply(PENDULUM,["deepseek-v4-pro","gpt-6.2-sol","claude-sonnet-5-5","grok-4.7","gemini-3.8-flash"],()=>true);
    // Two parts at once, each tried by two models: four calls, and no fifth after them.
    expect(r.used).toHaveLength(4);
    expect(r.events.at(-1)).toMatchObject({type:"failed",failureCode:"empty_answer",message:expect.stringContaining("none could finish it")});
  });
  it("never swaps a model the person chose: they are told and choose",async()=>{
    const r=await reply(PENDULUM,["deepseek-v4-pro","gpt-6.2-sol"],()=>true,"deepseek-v4-pro");
    expect(r.used).toEqual(["deepseek-v4-pro"]);
    expect(r.events.at(-1)).toMatchObject({type:"failed",message:expect.stringContaining("choose another model or Auto")});
  });
});

describe("commercial quality workflow", () => {
  it("adds the real charge of each model call", async () => {
    const { addUsage } = await import("./chat-service.js");
    expect(addUsage({ inputTokens: 10, outputTokens: 20, chargedMicros: 10 }, { inputTokens: 30, outputTokens: 40, chargedMicros: 20 })).toMatchObject({ inputTokens: 40, outputTokens: 60, chargedMicros: 30 });
  });
  it("holds the draft and returns a different upstream's checked answer only for complex Auto chat", async () => {
    const used: string[] = [];
    const models = [
      {id:"gpt-6.2-sol",efforts:["low","medium","high"],abilities:[],inputPrice:2,outputPrice:10},
      {id:"claude-sonnet-5-5",efforts:[],abilities:[],inputPrice:3,outputPrice:15},
    ];
    const off=(id:string)=>({id,status:async()=>({provider:id,installed:false,subscription:false,models:[],limits:[]}),chat:()=>{throw Error("No subscription tool available");}});
    const builtIn={id:"conn_orqestraai",status:async()=>({provider:"conn_orqestraai",name:"Orqestra AI",installed:true,signedIn:true,subscription:true,billing:"orqestra",models,limits:[],problem:null}),chat:(r:{model:string;text:string})=>{
      used.push(r.model);
      const text=r.text.includes("Candidate answer:")?"Checked complete answer":"Initial draft";
      return {events:(async function*(){yield {type:"delta",text};yield {type:"completed",text,usage:{inputTokens:10,outputTokens:20,chargedMicros:100},limits:[]};})(),stop(){}};
    }};
    const connections={adapter:(id:string)=>id===builtIn.id?builtIn:null,statuses:async()=>[await builtIn.status()]};
    const {ChatService}=await import("./chat-service.js");
    const service=new ChatService({claude:off("claude"),codex:off("codex"),connections} as never,()=>"/tmp");
    await service.providers(true);
    const events: ChatEvent[]=[];
    await new Promise<void>(resolve=>service.start({...valid,provider:"auto",model:"auto",text:"Härled Eulers knäckningsformel från differentialekvationen och bevisa varje steg."},(_id,e)=>{events.push(e);if(e.type==="completed"||e.type==="failed")resolve();}));
    expect(new Set(used).size).toBe(2);
    expect(events.filter(e=>e.type==="delta").map(e=>e.text)).toEqual(["Checked complete answer"]);
    expect(events.at(-1)).toMatchObject({type:"completed",text:"Checked complete answer",usage:{chargedMicros:200}});
  });
});

describe("Auto within one AI company", () => {
  it("narrows Orqestra AI's models to the company, and keeps them all when it has none", async () => {
    const { familyStatuses, parseSend } = await import("./chat-service.js");
    const s = [{ provider: "conn_orqestraai", billing: "orqestra", models: [{ id: "claude-sonnet-5-5" }, { id: "gpt-6.2-sol" }] }, { provider: "claude", models: [{ id: "opus" }] }] as never;
    expect((familyStatuses(s, "anthropic") as { models: { id: string }[] }[]).map((x) => x.models.map((m) => m.id))).toEqual([["claude-sonnet-5-5"], ["opus"]]);
    expect((familyStatuses(s, "mistral") as { models: unknown[] }[])[0]!.models).toHaveLength(2);
    expect(parseSend({ requestId: "abcdefgh", projectId: "p1", provider: "auto", model: "auto", effort: null, text: "hej", family: "anthropic" }).family).toBe("anthropic");
    expect(parseSend({ requestId: "abcdefgh", projectId: "p1", provider: "auto", model: "auto", effort: null, text: "hej", family: "../x" }).family).toBeUndefined();
  });
});

describe("no question card for small talk", () => {
  it("knows a greeting from a request, and drops the question block", async () => {
    const { smallTalk, withoutQuestion } = await import("./chat-service.js");
    for (const t of ["hej", "Hej!", "hejsan, hur mår du?", "tack så mycket", "ok", "hello there"]) expect(smallTalk(t)).toBe(true);
    for (const t of ["Bygg en padelplattform med bokning", "Hej, bygg en bokningsapp för min padelhall med konton och admin", "Fixa felet i login-sidan"]) expect(smallTalk(t)).toBe(false);
    expect(withoutQuestion('Hej! Vad kan jag hjälpa dig med?\n\n<orqestra-question>{"questions":[]}</orqestra-question>')).toBe("Hej! Vad kan jag hjälpa dig med?");
    expect(withoutQuestion("Bara text")).toBe("Bara text");
  });
});

describe("a requested visual that the first model could not draw", () => {
  const PROMPT = "Visa hur 100 000 kr växer med ränta på ränta under 30 år. Lägg till interaktiva reglage för avkastning och månadssparande.";
  const BAD = "Interaktiva grafer stöds inte i chatten.\n<escape><orqestra-plan>{\"goal\": \"app\", }</orqestra-plan></escape>";
  const GOOD = "Så här växer pengarna.\n\n```plot\n{\"x\": [0, 30], \"functions\": [{\"expr\": \"100000*(1+r/100)^x + m*12*((1+r/100)^x-1)/(r/100)\"}], \"params\": [{\"name\": \"r\", \"min\": 1, \"max\": 15}, {\"name\": \"m\", \"min\": 0, \"max\": 10000}]}\n```";
  async function run(model: string, second = GOOD) {
    const used: string[] = []; const texts: string[] = [];
    const off = (id: string) => ({ id, status: async () => ({ provider: id, installed: false, subscription: false, models: [], limits: [] }), chat: () => { throw Error("No subscription tool available"); } });
    const builtIn = { id: "conn_orqestraai", status: async () => ({ provider: "conn_orqestraai", name: "Orqestra AI", installed: true, signedIn: true, subscription: true, billing: "orqestra", models: ["cloudflare-llama-3.3-70b", "gpt-6.2-sol"].map((id) => ({ id, abilities: [], efforts: [] })), limits: [], problem: null }), chat: (r: { model: string; text: string }) => {
      used.push(r.model); texts.push(r.text);
      const reply = used.length === 1 ? BAD : second;
      return { events: (async function* () { yield { type: "delta", text: reply }; yield { type: "completed", text: reply, usage: null, limits: [] }; })(), stop() {} };
    } };
    const connections = { adapter: (id: string) => id === builtIn.id ? builtIn : null, statuses: async () => [await builtIn.status()] };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections } as never, () => "/tmp");
    await service.providers(true);
    const events: import("./providers/types").ChatEvent[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, provider: "conn_orqestraai", model, text: PROMPT }, (_id, e) => { events.push(e); if (e.type === "completed" || e.type === "failed") resolve(); }));
    return { used, texts, events };
  }
  it("with Auto, asks a more capable model and shows its drawable graph", async () => {
    const r = await run("auto");
    expect(r.used).toHaveLength(2);
    expect(r.used[1]).not.toBe(r.used[0]);
    expect(r.texts[1]).toMatch(/Sliders and interactive graphs are supported/);
    expect(r.events.at(-1)).toMatchObject({ type: "completed", text: GOOD });
  });
  it("with a chosen model, asks the same model again and never shows the plan block", async () => {
    const r = await run("cloudflare-llama-3.3-70b", BAD);
    expect(r.used).toEqual(["cloudflare-llama-3.3-70b", "cloudflare-llama-3.3-70b"]);
    const shown = r.events.filter((e) => e.type === "delta" || e.type === "completed").map((e) => (e as { text: string }).text).join("\n");
    expect(shown).not.toMatch(/orqestra-plan|<escape>/);
    expect(r.events.at(-1)).toMatchObject({ type: "completed" });
    expect((r.events.at(-1) as { text: string }).text).toMatch(/could not be completed/);
  });
});

describe("central web search before the answer", () => {
  const ENITY = "Analysera Enity Holding utifrån den senaste kvartalsrapporten.";
  async function run(search: ((q: string, c: string) => Promise<unknown>) | null, text = ENITY) {
    const requests: { model: string; webContext?: string }[] = [];
    const off = (id: string) => ({ id, status: async () => ({ provider: id, installed: false, subscription: false, models: [], limits: [] }), chat: () => { throw Error("No subscription tool available"); } });
    const builtIn = { id: "conn_orqestraai", status: async () => ({ provider: "conn_orqestraai", name: "Orqestra AI", installed: true, signedIn: true, subscription: true, billing: "orqestra", models: [{ id: "cloudflare-llama-3.3-70b", abilities: [], efforts: [] }], limits: [], problem: null }), chat: (r: { model: string; webContext?: string }) => {
      requests.push(r);
      return { events: (async function* () { yield { type: "completed", text: "Svar.", usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, chargedMicros: 100 }, limits: [] }; })(), stop() {} };
    } };
    const connections = { adapter: (id: string) => id === builtIn.id ? builtIn : null, statuses: async () => [await builtIn.status()] };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections } as never, () => "/tmp");
    if (search) service.webSearch = search as never;
    await service.providers(true);
    const events: import("./providers/types").ChatEvent[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, provider: "conn_orqestraai", model: "cloudflare-llama-3.3-70b", text }, (_id, e) => { events.push(e); if (e.type === "completed" || e.type === "failed") resolve(); }));
    return { requests, events };
  }
  it("searches first and gives even a model without tools the real sources, and counts the search's cost", async () => {
    const queries: string[] = [];
    const r = await run(async (q) => { queries.push(q); return { found: true, notes: "Q3 report [1].", sources: [{ url: "https://ir.example-enity.se/q3", title: "Enity Holding Q3", age: "2026-11-05" }], queries: ["Enity Holding kvartalsrapport"], costMicros: 21000, model: "claude-haiku-5-5" }; });
    expect(queries).toEqual([ENITY]);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "working", activity: "searching" }));
    expect(r.requests[0]!.webContext).toContain("https://ir.example-enity.se/q3");
    expect(r.requests[0]!.webContext).toMatch(/similar name/);
    expect(r.events.at(-1)).toMatchObject({ type: "completed", usage: { chargedMicros: 21100 } });
  });
  it("without a working search, tells the model not to guess or swap the company", async () => {
    const r = await run(async () => ({ error: "Web search is not switched on in Orqestra AI yet.", code: "search_not_enabled" }));
    expect(r.requests[0]!.webContext).toMatch(/no web search could be made/);
  });
  it("does not search for a question that needs no current facts", async () => {
    let called = false;
    const r = await run(async () => { called = true; return null; }, "Förklara vad alternativkostnad är");
    expect(called).toBe(false);
    expect(r.requests[0]!.webContext).toBeUndefined();
  });
});

// Regression (Enity, 2026-12): a question needing current facts asks before anything leaves the computer, shows why
// and what is sent, and continues the same reply after the answer, without the person sending it again.
describe("web search asks first, in the chat", () => {
  const ENITY = "Analysera Enity Holding utifrån den senaste publicerade kvartalsrapporten. Beräkna vinsttillväxt, RoTE, P/E och CET1. Använd aktuella och verifierbara källor.";
  const FOUND = { found: true, notes: "Q3 [1].", sources: [{ url: "https://ir.example-enity.se/q3", title: "Enity Q3", age: null }], queries: ["Enity Holding Q3"], costMicros: 1000, model: "m" };
  async function run(answer: "once" | "standing" | "deny" | null, approvals?: import("./access/direct-approvals").DirectApprovals, requestId = valid.requestId) {
    const { DirectApprovals } = await import("./access/direct-approvals.js");
    const a = approvals ?? new DirectApprovals();
    const requests: { webContext?: string }[] = [];
    const agentSearch: boolean[] = [];
    const searched: string[] = [];
    const builtIn = { id: "conn_orqestraai", status: async () => ({ provider: "conn_orqestraai", name: "Orqestra AI", installed: true, signedIn: true, subscription: true, billing: "orqestra", models: [{ id: "cloudflare-llama-3.3-70b", abilities: [], efforts: [] }], limits: [], problem: null }), chat: (r: { webContext?: string; webPermit?: (q: string) => Promise<boolean> }) => {
      requests.push(r);
      return { events: (async function* () {
        // An agent the Manager delegated to searches again in the same reply: the same answer holds, no second card.
        if (r.webPermit) agentSearch.push(await r.webPermit("Enity Holding CET1"));
        yield { type: "completed", text: "Svar [1](https://ir.example-enity.se/q3).", usage: null, limits: [] };
      })(), stop() {} };
    } };
    const off = (id: string) => ({ id, status: async () => ({ provider: id, installed: false, subscription: false, models: [], limits: [] }), chat: () => { throw Error("off"); } });
    const connections = { adapter: (id: string) => id === builtIn.id ? builtIn : null, statuses: async () => [await builtIn.status()] };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections } as never, () => "/tmp");
    service.useDirectApprovals(a);
    service.webSearch = (async (q: string) => { searched.push(q); return FOUND; }) as never;
    await service.providers(true);
    const events: import("./providers/types").ChatEvent[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, requestId, provider: "conn_orqestraai", model: "cloudflare-llama-3.3-70b", text: ENITY }, (id, e) => {
      events.push(e);
      if (e.type === "permission") {
        if (answer) a.answer(valid.projectId, id, answer);
        else service.stop(id);
      }
      if (e.type === "completed" || e.type === "failed" || e.type === "cancelled") resolve();
    }));
    return { events, requests, searched, agentSearch, approvals: a };
  }

  it("shows why and exactly what would be sent before searching", async () => {
    const r = await run("once");
    const ask = r.events.find((e) => e.type === "permission") as Extract<import("./providers/types").ChatEvent, { type: "permission" }>;
    expect(ask).toMatchObject({ need: "web" });
    expect(ask.reason).toMatch(/current/);
    expect(ask.sends[0]).toContain("Enity Holding");
    expect(ask.to).toMatch(/web search/i);
    // Nothing was searched before the question.
    expect(r.events.findIndex((e) => e.type === "permission")).toBeLessThan(r.events.findIndex((e) => e.type === "working" && e.activity === "searching"));
  });
  it("Allow: continues the same reply with the sources, and an agent's later search needs no new question", async () => {
    const r = await run("once");
    expect(r.searched).toHaveLength(1);
    expect(r.requests[0]!.webContext).toContain("https://ir.example-enity.se/q3");
    expect(r.agentSearch).toEqual([true]);
    expect(r.events.filter((e) => e.type === "permission")).toHaveLength(1);
    expect(r.events.at(-1)).toMatchObject({ type: "completed" });
    // The Allow was for that reply only: the next one asks again.
    const next = await run("deny", r.approvals, "req-next-000002");
    expect(next.events.some((e) => e.type === "permission")).toBe(true);
  });
  it("Deny: nothing is sent, the reply still finishes and says sources were not checked", async () => {
    const r = await run("deny");
    expect(r.searched).toEqual([]);
    expect(r.requests[0]!.webContext).toMatch(/chose not to allow a web search/);
    expect(r.agentSearch).toEqual([false]);
    expect(r.events.filter((e) => e.type === "permission")).toHaveLength(1);
    expect(r.events.at(-1)).toMatchObject({ type: "completed" });
  });
  it("Always allow: later replies in the project search without asking, until it is revoked", async () => {
    const first = await run("standing");
    expect(first.searched).toHaveLength(1);
    const second = await run(null, first.approvals, "req-second-00002");
    expect(second.events.some((e) => e.type === "permission")).toBe(false);
    expect(second.searched).toHaveLength(1);
    first.approvals.revoke(valid.projectId, { web: true });
    const third = await run("deny", first.approvals, "req-third-000003");
    expect(third.events.some((e) => e.type === "permission")).toBe(true);
    expect(third.searched).toEqual([]);
  });
  it("stopping while the question is open ends the reply without searching", async () => {
    const r = await run(null);
    expect(r.searched).toEqual([]);
    expect(r.events.at(-1)).toMatchObject({ type: "cancelled" });
  });
});

// Acceptance (damped pendulum, 2026-12): a complex question with a visual is shared by several models at once, each
// on its part, a part whose model fails is taken over, and a simple question still costs one call.
describe("several models on one complex answer", () => {
  const PENDULUM = "Härled differentialekvationen för en dämpad pendel och förklara skillnaden mellan underkritisk, kritisk och överkritisk dämpning. Visualisera samtliga tre fall.";
  const DERIVATION = "Härledning: θ'' + 2γθ' + ω₀²θ = 0. Underkritisk γ < ω₀, kritisk γ = ω₀, överkritisk γ > ω₀.";
  const PLOT = "```plot\n{\"x\": [0, 10], \"functions\": [{\"expr\": \"exp(-0.2*x)*cos(2*x)\", \"label\": \"Underkritisk\"}, {\"expr\": \"(1+x)*exp(-x)\", \"label\": \"Kritisk\"}, {\"expr\": \"exp(-0.3*x)\", \"label\": \"Överkritisk\"}]}\n```\nKurvorna visar θ(t).";
  type Ask = { model: string; text: string; visual?: unknown[] };
  async function run(text: string, answer: (part: "explain" | "visualize" | "verify" | "single", model: string, n: number) => string | null, opts: { model?: string; stopAt?: number } = {}) {
    const asks: Ask[] = [];
    const models = ["claude-sonnet-5-5", "gpt-6.2-sol", "gemini-3.8-flash", "deepseek-v4-pro"];
    const off = (id: string) => ({ id, status: async () => ({ provider: id, installed: false, subscription: false, models: [], limits: [] }), chat: () => { throw Error("off"); } });
    const stopper: { stop?: (id: string) => void } = {};
    const builtIn = { id: "conn_orqestraai", status: async () => ({ provider: "conn_orqestraai", name: "Orqestra AI", installed: true, signedIn: true, subscription: true, billing: "orqestra", models: models.map((id) => ({ id, abilities: ["pdf", "vision"], efforts: ["medium"] })), limits: [], problem: null }), chat: (r: Ask) => {
      asks.push(r);
      const n = asks.length;
      const part = /Your part of a joint answer: the derivation/.test(r.text) ? "explain" : /Your part of a joint answer: only the requested visualization/.test(r.text) ? "visualize" : /Check this joint answer/.test(r.text) ? "verify" : "single";
      if (opts.stopAt === n) stopper.stop?.(valid.requestId);
      const out = answer(part, r.model, n);
      return { events: (async function* () {
        if (out === null) yield { type: "failed", reason: "provider_error", failureCode: "empty_answer", message: `${r.model} wrote no answer.`, text: "" };
        else yield { type: "completed", text: out, usage: { inputTokens: 10, outputTokens: 10, chargedMicros: 100 }, limits: [] };
      })(), stop() {} };
    } };
    const connections = { adapter: (id: string) => id === builtIn.id ? builtIn : null, statuses: async () => [await builtIn.status()] };
    const { ChatService } = await import("./chat-service.js");
    const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections } as never, () => "/tmp");
    stopper.stop = (id) => service.stop(id);
    await service.providers(true);
    const events: import("./providers/types").ChatEvent[] = [];
    await new Promise<void>((resolve) => service.start({ ...valid, provider: "conn_orqestraai", model: opts.model ?? "auto", text }, (_id, e) => { events.push(e); if (e.type === "completed" || e.type === "failed" || e.type === "cancelled") resolve(); }));
    const agents = events.flatMap((e) => (e.type === "agent" ? [e.agent] : []));
    return { asks, events, agents, last: events.at(-1)! };
  }
  const company = (m: string) => m.split("-")[0];
  const good = (part: string) => (part === "explain" ? DERIVATION : part === "visualize" ? PLOT : part === "verify" ? "VERIFIED" : `${DERIVATION}\n\n${PLOT}`);

  it("the damped pendulum: derivation, visual and an independent check by three models, the answer whole", async () => {
    const r = await run(PENDULUM, (part) => good(part));
    const byPart = (name: string) => r.agents.filter((a) => a.name === name);
    for (const name of ["Explainer", "Visualizer", "Verifier"]) {
      expect(byPart(name).map((a) => a.status)).toEqual(["working", "done"]);
    }
    const [explainer, visualizer, verifier] = ["Explainer", "Visualizer", "Verifier"].map((n) => byPart(n)[0]!.model);
    expect(new Set([explainer, visualizer, verifier].map((m) => company(m!))).size).toBe(3);
    // Derivation and visual run at the same time: both were asked before either finished.
    expect(r.events.findIndex((e) => e.type === "agent" && e.agent.name === "Visualizer" && e.agent.status === "working")).toBeLessThan(r.events.findIndex((e) => e.type === "agent" && e.agent.status === "done"));
    // The Explainer is not told to draw; the Visualizer is.
    expect(r.asks.find((a) => /the derivation/.test(a.text))!.visual).toEqual([]);
    expect(r.last).toMatchObject({ type: "completed" });
    const text = (r.last as { text: string }).text;
    expect(text).toContain("θ'' + 2γθ'");
    expect(text).toContain("```plot");
    expect(text).not.toMatch(/could not be completed|VERIFIED/);
    // Every call is in the reply's details and its cost.
    expect((r.last as { calls: unknown[] }).calls).toHaveLength(3);
    expect(r.last).toMatchObject({ usage: { chargedMicros: 300 } });
  });
  it("a Visualizer that draws nothing usable is taken over by another company's model", async () => {
    const r = await run(PENDULUM, (part, _m, n) => (part === "visualize" && n <= 2 ? "Jag kan tyvärr inte rita här." : good(part)));
    const vis = r.agents.filter((a) => a.name === "Visualizer");
    expect(vis.filter((a) => a.status === "failed")).toHaveLength(1);
    const taken = vis.find((a) => a.status === "done")!;
    expect(company(taken.model)).not.toBe(company(vis[0]!.model));
    expect((r.last as { text: string }).text).toContain("```plot");
  });
  it("an Explainer that fails is taken over, and the reply still completes", async () => {
    const r = await run(PENDULUM, (part, _m, n) => (part === "explain" && n === 1 ? null : good(part)));
    expect(r.agents.filter((a) => a.name === "Explainer").map((a) => a.status)).toEqual(["working", "failed", "working", "done"]);
    expect(r.last).toMatchObject({ type: "completed", text: expect.stringContaining("θ''") });
  });
  it("the Verifier's correction replaces the explanation, and the visual stays", async () => {
    const r = await run(PENDULUM, (part) => (part === "verify" ? "CORRECTED\nRättad härledning: θ'' + (b/m)θ' + (g/L)θ = 0." : good(part)));
    const text = (r.last as { text: string }).text;
    expect(text).toContain("Rättad härledning");
    expect(text).not.toContain("2γθ'");
    expect(text).toContain("```plot");
  });
  it("a check that cannot be made is said plainly, never claimed", async () => {
    const r = await run(PENDULUM, (part) => (part === "verify" ? null : good(part)));
    expect((r.last as { text: string }).text).toMatch(/cross-check could not be completed/);
  });
  it("a simple visual question is one model's job", async () => {
    const r = await run("Rita en graf av sin(x) från 0 till 2π.", (part) => good(part));
    expect(r.asks).toHaveLength(1);
    expect(r.agents).toEqual([]);
  });
  it("a model the person chose answers alone", async () => {
    const r = await run(PENDULUM, (part) => good(part), { model: "gpt-6.2-sol" });
    expect(new Set(r.asks.map((a) => a.model))).toEqual(new Set(["gpt-6.2-sol"]));
    expect(r.agents).toEqual([]);
  });
  it("stopping while the models work ends the reply and asks no one else", async () => {
    const r = await run(PENDULUM, (part) => good(part), { stopAt: 2 });
    expect(r.last).toMatchObject({ type: "cancelled" });
    expect(r.asks.length).toBeLessThanOrEqual(2);
  });
});
