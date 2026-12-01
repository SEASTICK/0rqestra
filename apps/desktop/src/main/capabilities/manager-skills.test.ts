import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatService } from "../chat-service.js";
import { buildPrompt } from "../providers/history.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus } from "../providers/types.js";
import { useSkillStore } from "./registry.js";
import { SkillStore } from "./skill-store.js";

// The Manager's own skills (Capabilities) reach its chat: the window sends the Manager's skill
// references with each message, the main process reads them from the skill store, and the prompt lists
// them apart from the agents' skills. Full instructions only when the user invokes the skill.

const GRAPHIFY = "---\nname: Graphify\ndescription: Builds a knowledge graph of the codebase and answers questions about it.\n---\n# Graphify\nRun graphify on the repo. GRAPHIFY-BODY-MARKER\n";
const MANAGER_KEY = "manager-martin";

let dir: string;
let store: SkillStore;
let graphify: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-manager-skills-"));
  store = new SkillStore(path.join(dir, "appdata"));
  useSkillStore(store);
  graphify = store.install(store.stageText("SKILL.md", GRAPHIFY).selectionId).id;
});
afterEach(() => {
  useSkillStore(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

class Capture implements ProviderAdapter {
  requests: ChatRequest[] = [];
  constructor(readonly id: "claude" | "codex") {}
  async status(): Promise<ProviderStatus> {
    return { provider: this.id, name: this.id, installed: true, version: "1", signedIn: true, plan: null, subscription: true, models: [], limits: [], problem: null };
  }
  chat(request: ChatRequest) {
    this.requests.push(request);
    const queue = new EventQueue<ChatEvent>();
    queue.push({ type: "completed", text: "ok", usage: null, limits: [] });
    queue.end();
    return { events: queue, stop() {} };
  }
}

// One message through the chat service; returns the prompt the tool would get (as the adapters build it).
let n = 0;
async function ask(text: string, payload: Record<string, unknown>): Promise<string> {
  const claude = new Capture("claude");
  const service = new ChatService({ claude, codex: new Capture("codex") } as never, () => path.join(dir, "cwd"));
  await new Promise<void>((resolve) => service.start({ requestId: `req-mgr-${String(++n).padStart(4, "0")}`, projectId: "p1", provider: "claude", model: null, effort: null, history: [], text, ...payload }, (_id, e) => { if (e.type === "completed" || e.type === "failed") resolve(); }));
  const r = claude.requests.at(-1)!;
  return buildPrompt(r.history, r.text, r.team, r.teamNow, r.planMode ? "plan" : "auto", r.memory ?? [], r.manager);
}

describe("the Manager's own skills in project chat", () => {
  it("a Manager with Graphify, alone in the tree, gets its name and description but not its instructions", async () => {
    store.assign(MANAGER_KEY, graphify, "Martin");
    const prompt = await ask("Vilka skills har du och vad gör de?", { team: [], manager: { agentKey: MANAGER_KEY } });
    expect(prompt).toContain("Your own skills (you, the Manager");
    expect(prompt).toContain(`- Graphify (/${graphify}): Builds a knowledge graph of the codebase and answers questions about it.`);
    expect(prompt).not.toContain("GRAPHIFY-BODY-MARKER");
    expect(prompt).not.toContain("Skills your agents have");
    expect(prompt).toContain("does not mean its command-line tool is installed");
  });

  it("keeps the Manager's skills apart from the specialists'", async () => {
    store.assign(MANAGER_KEY, graphify, "Martin");
    const prompt = await ask("Vilka skills har du?", { team: [{ name: "Bob", role: "Builder", ready: true, tool: "codex", projectSkills: [graphify] }], manager: { agentKey: MANAGER_KEY } });
    expect(prompt).toContain("Skills your agents have: Bob (Builder, Codex)");
    expect(prompt).toContain(`Your own skills (you, the Manager; set in Capabilities, not your agents' skills):\n- Graphify (/${graphify})`);
  });

  it("a project skill on for the Manager counts; the Manager's opt-out (not sent) does not", async () => {
    expect(await ask("Vilka skills har du?", { team: [], manager: { projectSkills: [graphify] } })).toContain(`- Graphify (/${graphify})`);
    expect(await ask("Vilka skills har du?", { team: [], manager: {} })).toContain("Your own skills (you, the Manager): none are on in Capabilities.");
  });

  it("reads assignments on every message: a removed skill is gone from the next request", async () => {
    store.assign(MANAGER_KEY, graphify, "Martin");
    const payload = { team: [], manager: { agentKey: MANAGER_KEY } };
    expect(await ask("Vilka skills har du?", payload)).toContain("Graphify");
    store.unassign(MANAGER_KEY, graphify);
    const after = await ask("Vilka skills har du nu?", payload);
    expect(after).not.toContain("Graphify");
    expect(after).toContain("none are on in Capabilities");
    store.assign(MANAGER_KEY, graphify, "Martin");
    expect(await ask("Och nu?", payload)).toContain("Graphify");
  });

  it("loads the full instructions only when the user invokes the skill by name", async () => {
    store.assign(MANAGER_KEY, graphify, "Martin");
    const prompt = await ask(`/${graphify} kartlägg projektet`, { team: [], manager: { agentKey: MANAGER_KEY } });
    expect(prompt).toContain("The user invoked your skill Graphify");
    expect(prompt).toContain("GRAPHIFY-BODY-MARKER");
    // A skill the Manager does not have is not loaded, even when named.
    store.unassign(MANAGER_KEY, graphify);
    expect(await ask(`/${graphify} kartlägg projektet`, { team: [], manager: { agentKey: MANAGER_KEY } })).not.toContain("GRAPHIFY-BODY-MARKER");
  });

  it("Ask anything (no project) gets no Manager skills section", async () => {
    store.assign(MANAGER_KEY, graphify, "Martin");
    const prompt = await ask("Vilka skills har du?", { manager: { agentKey: MANAGER_KEY } });
    expect(prompt).not.toContain("Your own skills");
  });
});
