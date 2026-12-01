import { describe, expect, it } from "vitest";
import { directTool } from "./chat-service";
import { codexStep } from "./providers/codex";
import { LimitsStore, usageLeftText } from "./providers/limits-store";
import { plannerPrompt } from "./team/planner";
import { balanceWorkers, type TeamAgent } from "./team/runner";

const agent = (id: string, tool: "claude" | "codex" | "gemini"): TeamAgent => ({ id, name: id, role: "Builder", priority: 1, tool, model: null, effort: null } as TeamAgent);

describe("spreading work over the subscriptions", () => {
  it("knows what each tool has left from what it reported, ignoring windows that started over", () => {
    let now = 1_000_000;
    const store = new LimitsStore(() => now);
    store.record("claude", [{ label: "5-hour limit", usedPercent: 92, windowMinutes: 300, resetsAt: 2_000 }, { label: "7-day limit", usedPercent: 40, windowMinutes: 10080, resetsAt: 9_999 }]);
    store.record("codex", [{ label: "5-hour limit", usedPercent: 20, windowMinutes: 300 }]);
    expect(store.left(1_500_000)).toEqual({ claude: 8, codex: 80 });
    now = 3_000_000;
    // The 5-hour window reset at 2,000 s: the week (60% left) is the tightest one now.
    expect(store.left(3_000_000)).toEqual({ claude: 60, codex: 80 });
    expect(usageLeftText({ claude: 8, codex: 80 })).toBe("Claude Code 8% left, Codex 80% left");
    expect(usageLeftText({})).toBeNull();
  });

  it("tells the Planner how much is left, and nothing when it is unknown", () => {
    const ref = { name: "P", tool: "claude" as const, model: null };
    expect(plannerPrompt("b", ref as never, [], [], null, "Claude Code 8% left, Codex 80% left")).toMatch(/Claude Code 8% left, Codex 80% left\. The person wants all of them used evenly/);
    expect(plannerPrompt("b", ref as never, [], [], null, null)).not.toMatch(/has left right now/);
  });

  it("starts a task on an agent with room when the planned agent's tool is nearly used up", () => {
    const a = agent("Ada", "claude"), b = agent("Bo", "codex"), c = agent("Cy", "gemini");
    expect(balanceWorkers([a, b, c], { claude: 10, codex: 70, gemini: 90 }).workers.map((w) => w.id)).toEqual(["Cy", "Ada", "Bo"]);
    expect(balanceWorkers([a, b], { claude: 10, codex: 70 }).note).toBe("Bo took it instead of Ada: Claude Code has 10% left, Codex 70%.");
    // Enough left, not much better elsewhere, unknown, or nobody else: the plan stays.
    expect(balanceWorkers([a, b], { claude: 40, codex: 90 }).workers[0]!.id).toBe("Ada");
    expect(balanceWorkers([a, b], { claude: 10, codex: 30 }).workers[0]!.id).toBe("Ada");
    expect(balanceWorkers([a, b], {}).workers[0]!.id).toBe("Ada");
    expect(balanceWorkers([a], { claude: 1 }).workers[0]!.id).toBe("Ada");
  });

  it("works directly with Claude or Codex, whichever has clearly more left, Codex only with commands on", () => {
    expect(directTool(["claude", "codex"], true, {}, true)).toEqual({ provider: "claude", why: null });
    expect(directTool(["claude", "codex"], true, { claude: 3, codex: 60 }, true)).toMatchObject({ provider: "codex", why: expect.stringContaining("Codex has more left (60% vs 3%)") });
    expect(directTool(["claude", "codex"], true, { claude: 3 }, true)).toMatchObject({ provider: "codex", why: expect.stringContaining("nearly used up (3% left)") });
    expect(directTool(["claude", "codex"], true, { claude: 3, codex: 60 }, false)).toEqual({ provider: "claude", why: null });
    // Spread the use: Codex takes it when it has clearly more left (20 points), without waiting for Claude to run out.
    expect(directTool(["claude", "codex"], true, { claude: 40, codex: 90 }, true)).toMatchObject({ provider: "codex", why: expect.stringContaining("Codex has more left (90% vs 40%)") });
    expect(directTool(["claude", "codex"], true, { claude: 60, codex: 70 }, true)).toEqual({ provider: "claude", why: null });
    // A tool the person picked in the message box is used, when it can work directly.
    expect(directTool(["claude", "codex"], true, { claude: 90, codex: 10 }, true, "codex")).toEqual({ provider: "codex", why: null });
    expect(directTool(["claude", "codex"], true, { claude: 10, codex: 90 }, true, "claude")).toEqual({ provider: "claude", why: null });
    expect(directTool(["claude", "codex"], true, { claude: 10, codex: 90 }, false, "codex")).toEqual({ provider: "claude", why: null });
    expect(directTool(["codex"], true, {}, true)).toMatchObject({ provider: "codex" });
    expect(directTool(["codex"], true, {}, false)).toBeNull();
    // Not checked yet: Claude is tried.
    expect(directTool([], false, {}, false)).toEqual({ provider: "claude", why: null });
  });

  it("shows Codex's steps as short lines", () => {
    expect(codexStep({ type: "commandExecution", command: "npm   test" }, "/repo")).toBe("› Ran `npm test`");
    expect(codexStep({ type: "fileChange", changes: [{ path: "/repo/src/a.ts" }, { path: "b.ts" }] }, "/repo")).toBe("› Edited `src/a.ts`, `b.ts`");
    expect(codexStep({ type: "agentMessage" }, "/repo")).toBeNull();
  });
});
