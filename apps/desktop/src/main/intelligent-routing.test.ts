import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assessTask, IntelligentRouter, RoutingTelemetry, type RoutingCandidate } from "./intelligent-routing.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe("shared intelligent router", () => {
  it("routes a small visual polish task lightly, regardless of Builder role", () => {
    expect(assessTask({ surface: "team", role: "Builder", text: "Change the button color and spacing", deliverables: 1 }).need).toBe("light");
  });

  it("uses task signals and quality retries to increase capacity", () => {
    const simple = { surface: "chat" as const, text: "Hello" };
    expect(assessTask(simple).need).toBe("light");
    expect(assessTask({ ...simple, retryLevel: 1 }).need).toBe("standard");
    expect(assessTask({ ...simple, retryLevel: 2 }).need).toBe("strong");
    expect(assessTask({ surface: "team", text: "Migrate the database schema with encryption and auth checks", deliverables: 3, dependencies: 2, acceptanceChecks: 3, review: true }).need).toBe("strong");
    expect(assessTask({ surface: "chat", text: "x".repeat(15_000) }).need).toBe("light");
  });

  it("ranks by task fit, available quota and budget without selecting a stronger model automatically", () => {
    const router = new IntelligentRouter();
    const candidates: RoutingCandidate[] = [
      { provider: "strong", model: "opus", tier: "strong", strengths: ["design"], inputPrice: 15, outputPrice: 60 },
      { provider: "light", model: "haiku", tier: "light", strengths: ["design"], inputPrice: 0.01, outputPrice: 0.01 },
      { provider: "standard", model: "sonnet", tier: "standard", strengths: ["design"], inputPrice: 3, outputPrice: 15 },
    ];
    const task = { surface: "chat" as const, text: "Change the button color" };
    expect(router.choose(task, candidates)?.model).toBe("haiku");
    expect(router.choose(task, candidates, { budgetMicros: 100 })?.provider).toBe("light");
    expect(router.choose(task, candidates.map((candidate) => ({ ...candidate, quotaRemaining: 0 })))).toBeNull();
  });

  it("learns from aggregate outcomes and persists no prompt or response text", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-router-"));
    dirs.push(dir);
    const file = path.join(dir, "routing.json");
    const telemetry = new RoutingTelemetry(file);
    const router = new IntelligentRouter(telemetry);
    const task = { surface: "chat" as const, text: "secret prompt: hello" };
    const candidates: RoutingCandidate[] = [
      { provider: "historical-failures", model: "standard-a", tier: "light" },
      { provider: "historical-success", model: "standard-b", tier: "light" },
    ];
    for (let i = 0; i < 4; i += 1) router.record({ provider: candidates[0]!.provider, model: candidates[0]!.model, task, passed: false, elapsedMs: 900, retryCount: 1 });
    for (let i = 0; i < 4; i += 1) router.record({ provider: candidates[1]!.provider, model: candidates[1]!.model, task, passed: true, elapsedMs: 300, costMicros: 10 });
    expect(router.choose(task, candidates)?.provider).toBe("historical-success");
    const stored = fs.readFileSync(file, "utf8");
    expect(stored).toContain("historical-success");
    expect(stored).not.toContain("secret prompt");
    expect(stored).not.toContain("hello");
    expect(new RoutingTelemetry(file).profile("historical-success", "standard-b", "chat")).toMatchObject({ samples: 4, passRate: 1, averageCostMicros: 10, averageElapsedMs: 300 });
  });
});
