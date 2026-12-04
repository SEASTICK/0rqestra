import { describe, expect, it } from "vitest";
import { customerAdapters, NOT_OFFERED } from "./customer.js";
import type { ProviderAdapter } from "./types.js";

const started: string[] = [];
const real = (id: string) => ({ id, status: async () => { started.push(`status ${id}`); return {} as never; }, chat: () => { started.push(`chat ${id}`); return {} as never; } }) as unknown as ProviderAdapter;

describe("customer app", () => {
  it("never starts a subscription tool and says why", async () => {
    const set = customerAdapters({ claude: real("claude"), codex: real("codex"), gemini: real("gemini"), copilot: real("copilot"), kimi: real("kimi") });
    for (const id of ["claude", "codex", "gemini", "copilot", "kimi"] as const) {
      const a = set[id]!;
      expect(await a.status()).toMatchObject({ provider: id, installed: false, subscription: false, problem: NOT_OFFERED });
      const events = [];
      for await (const e of a.chat({ provider: id, model: null, effort: null, history: [], text: "hi" } as never).events) events.push(e);
      expect(events).toEqual([{ type: "failed", reason: "not_installed", message: NOT_OFFERED, text: "" }]);
    }
    expect(started).toEqual([]);
  });
  it("keeps the person's own AI connections", () => {
    const connections = { adapter: () => null, statuses: async () => [] };
    expect(customerAdapters({ claude: real("claude"), codex: real("codex"), connections }).connections).toBe(connections);
  });
});
