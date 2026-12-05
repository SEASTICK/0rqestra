import { describe, expect, it } from "vitest";
import { ChatService, chatTaskFor, modelCandidates, parseSend } from "./chat-service";
import { IntelligentRouter } from "./intelligent-routing";
import { chooseLead, readLead, type Lead } from "./lead";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderStatus, type TeamMember } from "./providers/types";

// The dynamic Lead (lead.ts): Orqestra chooses which model leads a project's work, every model can lead, the role moves
// when the work moves to what another model is clearly better at, and a handover loses no project state.

const all = ["tools", "vision", "pdf"];
// The five models as the gateway lists them (prices per million tokens).
const MODELS = [
  { id: "gpt-6.2-sol", efforts: ["low", "medium", "high", "xhigh", "max"], abilities: all, inputPrice: 2, outputPrice: 10 },
  { id: "gpt-6-luna", efforts: ["none", "low", "medium", "high", "xhigh", "max"], abilities: all, inputPrice: 0.1, outputPrice: 0.5 },
  { id: "gpt-5.6-terra", efforts: [], abilities: ["tools", "vision"], inputPrice: 2, outputPrice: 12 },
  { id: "claude-sonnet-5-5", efforts: [], abilities: all, inputPrice: 2, outputPrice: 10 },
  { id: "claude-haiku-5-5", efforts: [], abilities: all, inputPrice: 0.1, outputPrice: 0.5 },
].map((m) => ({ ...m, label: m.id }));
const ID = "conn_orqestraai";
const status = (models = MODELS) => ({ provider: ID, name: "Orqestra AI", installed: true, version: null, signedIn: true, plan: null, subscription: true, billing: "orqestra", models, limits: [], problem: null }) as unknown as ProviderStatus;
const candidates = (models = MODELS) => modelCandidates(ID, [status(models)]);
const lead = (text: string, current: Lead | null, models = MODELS) => chooseLead(new IntelligentRouter(), { ...chatTaskFor(text), discovery: true }, candidates(models), current, 1000)!;

// A course project (KU2) in its phases.
const COURSE = "Gå igenom kursmaterialet och rapportkraven för KU2 och sammanfatta vad rapporten måste innehålla.";
const CALCULATE = "Dimensionera axeln: beräkna böjspänning och vridspänning, härled säkerhetsfaktorn mot utmattning steg för steg.";
const CHECK = "Kontrollera beräkningarna numeriskt med Python och jämför med handräkningen.";
const REPORT = "Skriv rapporten: sammanställ resultaten och strukturera texten enligt mallen.";

describe("choosing the Lead", () => {
  it("gives different kinds of work different Leads, chosen by Orqestra, not a fixed model", () => {
    expect(lead(COURSE, null)).toMatchObject({ change: "chosen", lead: { model: "claude-sonnet-5-5", taskType: "writing" } });
    expect(lead(CALCULATE, null)).toMatchObject({ change: "chosen", lead: { model: "gpt-6.2-sol", taskType: "analysis" } });
    expect(lead(REPORT, null).lead.model).toBe("claude-sonnet-5-5");
  });

  it("moves the Lead between phases, keeps it while it suits the work, and says why", () => {
    const first = lead(COURSE, null);
    const second = lead(CALCULATE, first.lead);
    expect(second).toMatchObject({ change: "handover", from: { model: "claude-sonnet-5-5" }, lead: { model: "gpt-6.2-sol" } });
    expect(second.why).toMatch(/GPT-6.2 Sol takes over as Lead/);
    // A numerical check alone would go to Sonnet, but Sol still does it well: no handover for a small gain.
    expect(lead(CHECK, null).lead.model).toBe("claude-sonnet-5-5");
    const third = lead(CHECK, second.lead);
    expect(third).toMatchObject({ change: "kept", lead: { model: "gpt-6.2-sol", since: second.lead.since } });
    expect(third.why).toMatch(/stays Lead/);
    const fourth = lead(REPORT, third.lead);
    expect(fourth).toMatchObject({ change: "handover", from: { model: "gpt-6.2-sol" }, lead: { model: "claude-sonnet-5-5" } });
  });

  it("hands over when the Lead is no longer available, and any available model can lead", () => {
    const sonnet: Lead = { provider: ID, model: "claude-sonnet-5-5", effort: null, taskType: "writing", since: 1 };
    const without = MODELS.filter((m) => m.id !== "claude-sonnet-5-5");
    const next = lead(REPORT, sonnet, without);
    expect(next.change).toBe("handover");
    expect(next.why).toMatch(/Claude Sonnet 5.5 is not available now/);
    // Only the small models left: one of them leads rather than nobody.
    const small = MODELS.filter((m) => m.id === "gpt-6-luna" || m.id === "claude-haiku-5-5");
    expect(["gpt-6-luna", "claude-haiku-5-5"]).toContain(lead(REPORT, sonnet, small).lead.model);
  });

  it("lets a small model lead only when no stronger one is available, even for easy work", () => {
    expect(lead("Skriv ett kort mejl till gruppen om mötet på fredag.", null).lead.model).not.toMatch(/luna|haiku/);
    expect(lead(COURSE, null).lead.model).not.toMatch(/luna|haiku/);
  });

  it("does not count a model's highest level as its strength (a level change is not a handover)", () => {
    const sol: Lead = { provider: ID, model: "gpt-6.2-sol", effort: "medium", taskType: "analysis", since: 5 };
    const kept = lead(CHECK, sol);
    expect(kept.change).toBe("kept");
    expect(kept.lead.since).toBe(5);
  });

  it("calls a safety factor calculation, not security work", () => {
    expect(lead(CALCULATE, null).choice.taskType).toBe("analysis");
  });

  it("reads only a well-formed Lead from the window", () => {
    expect(readLead({ provider: ID, model: "gpt-6.2-sol", effort: "low", taskType: "analysis", since: 3 })).toEqual({ provider: ID, model: "gpt-6.2-sol", effort: "low", taskType: "analysis", since: 3 });
    expect(readLead({ provider: ID })).toBeNull();
    expect(readLead("gpt")).toBeNull();
    const payload = parseSend({ requestId: "req-lead-0", projectId: "p1", provider: "auto", model: "auto", effort: null, history: [], text: "hej", team: [{ name: "Ada", role: "Builder", ready: true }], lead: { provider: ID, model: "gpt-6.2-sol" } });
    expect(payload.lead).toMatchObject({ model: "gpt-6.2-sol", effort: null });
  });
});

// The whole chat path in a team project with an Auto Manager.
class Gateway {
  readonly id = ID;
  requests: ChatRequest[] = [];
  constructor(private models = MODELS) {}
  async status() { return status(this.models); }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const queue = new EventQueue<ChatEvent>();
    setTimeout(() => { queue.push({ type: "completed", text: "Okej.", usage: { inputTokens: 10, outputTokens: 2, chargedMicros: 30 }, limits: [] }); queue.end(); }, 1);
    return { events: queue, stop: () => { queue.push({ type: "cancelled", text: "" }); queue.end(); } };
  }
}
const off = (id: "claude" | "codex") => ({ id, status: async () => ({ provider: id, name: id, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: [], limits: [], problem: "not offered" }), chat: () => { throw new Error("must not start"); } });
const TEAM: TeamMember[] = [{ name: "Ada", role: "Builder", ready: true, tool: ID, model: "gpt-6.2-sol" }, { name: "Bo", role: "Writer", ready: true, tool: ID, model: "claude-sonnet-5-5" }];
const HISTORY = [{ role: "user" as const, text: "Vi gör KU2-rapporten om axeln. Beräkna böjspänningen och härled säkerhetsfaktorn." }, { role: "assistant" as const, text: "Bra, jag har läst kraven och beräkningen är klar." }];
const COORDINATION = { runs: [{ status: "done", tasks: [{ id: "t1", title: "Läs kursmaterialet", role: "Researcher", status: "done", decisions: ["Använd Eulers formel"], files: ["krav.md"] }] }] };

async function ask(gateway: Gateway, text: string, current: Lead | null) {
  const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections: { adapter: (id: string) => (id === ID ? gateway : null), statuses: async () => [await gateway.status()] } } as never, () => "/tmp");
  await service.providers(true);
  const events: ChatEvent[] = [];
  const payload = parseSend({ requestId: `req-lead-${Math.random().toString(36).slice(2, 10)}`, projectId: "p1", provider: "auto", model: "auto", effort: null, history: HISTORY, text, team: TEAM, memory: ["Budgettak 20 kr"], coordination: COORDINATION, sharedProjectId: "11111111-2222-3333-4444-555555555555", ...(current ? { lead: current } : {}) });
  await new Promise<void>((resolve) => service.start(payload, (_id, e) => { events.push(e); if (e.type === "completed" || e.type === "failed") resolve(); }));
  return { events, route: events.find((e): e is Extract<ChatEvent, { type: "route" }> => e.type === "route")?.route, request: gateway.requests.at(-1)! };
}

describe("the Lead in a team project", () => {
  it("answers as Manager with the Lead Orqestra chose, and a handover keeps the whole project state", async () => {
    const gateway = new Gateway();
    const first = await ask(gateway, COURSE, null);
    expect(first.route?.lead).toMatchObject({ change: "chosen", lead: { model: "claude-sonnet-5-5" }, from: null });
    expect(first.request.model).toBe("claude-sonnet-5-5");
    const second = await ask(gateway, CALCULATE, first.route!.lead!.lead as Lead);
    expect(second.route?.lead).toMatchObject({ change: "handover", from: { model: "claude-sonnet-5-5", modelName: "Claude Sonnet 5.5" }, lead: { model: "gpt-6.2-sol" } });
    expect(second.events.find((e) => e.type === "routed")).toMatchObject({ provider: ID, model: "gpt-6.2-sol", reason: expect.stringMatching(/takes over as Lead/) });
    // The new Lead gets the same project state from Orqestra: history, decisions and files, memory, team, budget scope,
    // and the Manager's coordinator role. Nothing came from the previous model.
    const { request } = second;
    expect(request.model).toBe("gpt-6.2-sol");
    expect(request.history).toEqual(HISTORY);
    expect(request.coordination?.runs[0]?.tasks[0]).toMatchObject({ decisions: ["Använd Eulers formel"], files: ["krav.md"] });
    expect(request.memory).toEqual(["Budgettak 20 kr"]);
    expect(request.team?.map((m) => m.name)).toEqual(["Ada", "Bo"]);
    expect(request.sharedProjectId).toBe("11111111-2222-3333-4444-555555555555");
    expect(request.coordinatorOnly).toBe(true);
    const third = await ask(gateway, CHECK, second.route!.lead!.lead as Lead);
    expect(third.route?.lead).toMatchObject({ change: "kept", lead: { model: "gpt-6.2-sol" } });
    // The phase is what this message asks for: after a conversation about calculations, the report goes to Sonnet.
    const fourth = await ask(gateway, REPORT, third.route!.lead!.lead as Lead);
    expect(fourth.route?.lead).toMatchObject({ change: "handover", from: { model: "gpt-6.2-sol" }, lead: { model: "claude-sonnet-5-5", taskType: "writing" } });
  });

  it("keeps leading and answering apart: a simple step goes to a cheaper model and the Lead stays", async () => {
    const gateway = new Gateway();
    const sonnet: Lead = { provider: ID, model: "claude-sonnet-5-5", effort: null, taskType: "writing", since: 7 };
    const simple = await ask(gateway, "Vad är 7 · 8?", sonnet);
    // The Lead and the project's phase stay exactly as they were.
    expect(simple.route?.lead).toMatchObject({ change: "kept", lead: sonnet, answeredBy: "other", why: expect.stringMatching(/stays Lead: this step is simple/) });
    expect(["claude-haiku-5-5", "gpt-6-luna"]).toContain(simple.request.model);
    expect(simple.route?.model).toBe(simple.request.model);
    // The reply keeps the whole project state and the coordinator role, whoever answers.
    expect(simple.request).toMatchObject({ coordinatorOnly: true, history: HISTORY, memory: ["Budgettak 20 kr"] });
    // Work at the Lead's level is the Lead's own.
    const hard = await ask(gateway, REPORT, sonnet);
    expect(hard.route?.lead).toMatchObject({ change: "kept", answeredBy: "lead" });
    expect(hard.request.model).toBe("claude-sonnet-5-5");
  });

  it("is not used without a team, or when the person chose the Manager's model", async () => {
    const gateway = new Gateway();
    const service = new ChatService({ claude: off("claude"), codex: off("codex"), connections: { adapter: (id: string) => (id === ID ? gateway : null), statuses: async () => [await gateway.status()] } } as never, () => "/tmp");
    await service.providers(true);
    const run = (extra: Record<string, unknown>) => new Promise<ChatEvent[]>((resolve) => {
      const events: ChatEvent[] = [];
      service.start(parseSend({ requestId: `req-lead-${Math.random().toString(36).slice(2, 10)}`, projectId: `p-${Math.random().toString(36).slice(2, 8)}`, provider: "auto", model: "auto", effort: null, history: [], text: CALCULATE, ...extra }), (_id, e) => { events.push(e); if (e.type === "completed" || e.type === "failed") resolve(events); });
    });
    const solo = await run({});
    expect(solo.find((e) => e.type === "route")).not.toHaveProperty("route.lead");
    const chosen = await run({ provider: ID, model: "claude-haiku-5-5", team: TEAM });
    expect(chosen.find((e) => e.type === "route")).not.toHaveProperty("route.lead");
    expect(gateway.requests.at(-1)?.model).toBe("claude-haiku-5-5");
  });
});
