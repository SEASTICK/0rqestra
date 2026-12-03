import { describe, expect, it } from "vitest";
import { isHardTask, modelTier, routeModel, routingNeed } from "./routing.js";

const claude = [{ id: "default", efforts: [] }, { id: "opus", efforts: [] }, { id: "sonnet", efforts: [] }, { id: "haiku", efforts: [] }];
const codex = [{ id: "gpt-5.5", efforts: ["low", "medium", "high", "xhigh"] }, { id: "gpt-5.5-mini", efforts: ["low", "medium"] }];

describe("routing", () => {
  it("knows light and strong models by name", () => {
    expect(["haiku", "gpt-5.5-mini", "gemini-3-flash", "opus", "gemini-3-pro", "sonnet"].map(modelTier)).toEqual(["light", "light", "light", "strong", "strong", "standard"]);
  });
  it("calls code, debugging, security and repository reading hard, text simple", () => {
    expect(isHardTask({ role: "Builder" })).toBe(true);
    expect(isHardTask({ role: "Writer", discovery: true })).toBe(true);
    expect(isHardTask({ role: "Writer" })).toBe(false);
  });
  it("needs a model per mode, task and kind of request", () => {
    const code = { role: "Builder" }, text = { role: "Writer" };
    expect(routingNeed("performance", text, "worker")).toBe("strong");
    expect(routingNeed("economy", code, "worker")).toBe("standard");
    expect(routingNeed("economy", text, "worker")).toBe("light");
    expect(routingNeed("economy", code, "review")).toBe("light");
    expect(routingNeed("balanced", code, "worker")).toBe("strong");
    expect(routingNeed("balanced", code, "review")).toBe("strong");
    expect(routingNeed("balanced", text, "worker")).toBe("light");
    expect(routingNeed("balanced", text, "review")).toBe("standard");
  });
  it("picks a matching model and thinking level, or keeps the default", () => {
    expect(routeModel("strong", claude)).toEqual({ model: "opus", effort: null });
    expect(routeModel("light", claude)).toEqual({ model: "haiku", effort: null });
    expect(routeModel("strong", codex)).toEqual({ model: null, effort: null });
    expect(routeModel("light", codex)).toEqual({ model: "gpt-5.5-mini", effort: "low" });
    expect(routeModel("standard", claude)).toEqual({ model: null, effort: null });
    expect(routeModel("strong", [])).toEqual({ model: null, effort: null });
  });
});
