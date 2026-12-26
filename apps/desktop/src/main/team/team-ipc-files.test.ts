import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter } from "../providers/types.js";
import { IntelligentRouter } from "../intelligent-routing.js";
import { ProjectDecisions } from "./communication.js";

// The Planner is asked through the window's own handler, as the app does it. In a cloud project the files live in the
// shared copy, so a computer that never worked on the project must still plan and work with them.

const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
let userData = "";
vi.mock("electron", () => ({
  app: { getPath: () => userData, isPackaged: false, on: vi.fn() },
  ipcMain: { handle: (channel: string, fn: (event: unknown, payload: unknown) => unknown) => handlers.set(channel, fn), on: vi.fn() },
  shell: {},
  dialog: {},
}));

const plan = { goal: "g", tasks: [{ id: "t1", title: "x", role: "Builder", goal: "y", dependsOn: [], deliverables: ["game/public/game.js"] }] };
const builder = { id: "b1", name: "Code builder", role: "Builder", priority: 1, tool: "codex", model: "gpt-6.1-sol", effort: "high" };
const planner = { id: "pl", name: "The planner", role: "Planner", priority: 1, tool: "codex", model: "gpt-6.2-sol", effort: null };

const asked: ChatRequest[] = [];
const fake = {
  id: "codex",
  async status() { throw new Error("unused"); },
  chat(request: ChatRequest) {
    asked.push(request);
    const events = new EventQueue<ChatEvent>();
    setTimeout(() => { events.push({ type: "completed", text: `Plan.\n<orqestra-plan>\n${JSON.stringify(plan)}\n</orqestra-plan>`, usage: null, limits: [] }); events.end(); }, 1);
    return { events, stop: () => {} };
  },
} as unknown as ProviderAdapter;

let shared = "";
beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "orq-ipc-"));
  shared = path.join(userData, "shared-copy");
  fs.mkdirSync(path.join(shared, "game", "public"), { recursive: true });
  fs.writeFileSync(path.join(shared, "game", "public", "game.js"), "draw();");
  handlers.clear();
  asked.length = 0;
});
afterEach(() => fs.rmSync(userData, { recursive: true, force: true }));

describe("a team in a cloud project", () => {
  it("plans with the shared project's files, on a computer that never worked on it", async () => {
    const { registerTeamIpc } = await import("./team-ipc.js");
    registerTeamIpc(() => true, () => null, { codex: fake, claude: fake }, undefined, undefined, undefined, undefined, new IntelligentRouter(), new ProjectDecisions(null), undefined, undefined, undefined,
      (projectId) => (projectId === "p1" ? shared : null));
    await handlers.get("team:plan")!({ sender: {} }, { requestId: "plan-1", projectId: "p1", brief: "Make the planes look like fighter jets.", planner, agents: [planner, builder], team: [{ name: "Code builder", role: "Builder", ready: true }] });
    expect(asked.map((r) => `${r.stable ?? ""}\n${r.text}`).join("\n")).toContain("game/public/game.js");
    const run = fs.readdirSync(userData, { recursive: true }).map(String).filter((f) => f.endsWith(path.join("game", "public", "game.js")) && !f.startsWith("shared-copy"));
    expect(run).toHaveLength(1);
  });
});
