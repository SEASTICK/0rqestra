import { describe, expect, it } from "vitest";
import { CONFIG_VERSION, PROJECT_TYPES, agentContext, changeConfig, infrastructureSummary, newConfig, readConfig } from "./project-config.js";

describe("project configuration", () => {
  it("reads a project from before it had one as a local custom web project", () => {
    for (const old of [undefined, null, "x", []]) {
      expect(readConfig(old)).toEqual({ config: { version: CONFIG_VERSION, type: "custom", platforms: ["web"], hosting: "local", collaboration: "solo", services: ["preview"], multiplayer: [] }, writable: true });
    }
  });

  it("gives each type its defaults and keeps multiplayer apart from collaboration", () => {
    const solo = newConfig({ type: "game-lobby", hosting: "cloud" });
    expect(solo).toMatchObject({ collaboration: "solo", services: ["preview", "backend", "websockets"], multiplayer: ["identities", "lobbies", "realtime"] });
    expect(newConfig({ type: "game-single", collaboration: "team" })).toMatchObject({ collaboration: "team", multiplayer: [] });
    expect(Object.keys(PROJECT_TYPES)).toHaveLength(16);
  });

  it("drops what it does not know, including names every object has", () => {
    expect(newConfig({ type: "constructor", platforms: ["ios", "amiga", "ios"], hosting: "toString" })).toMatchObject({ type: "custom", platforms: ["ios"], hosting: "local" });
    expect(newConfig({ platforms: [] }).platforms).toEqual(["web"]);
    expect(readConfig({ version: 1, type: "api", services: ["database", "root"] }).config.services).toEqual(["database"]);
  });

  it("does not save over a configuration from a newer app", () => {
    expect(readConfig({ version: CONFIG_VERSION + 1, type: "saas" }).writable).toBe(false);
  });

  it("never takes a service away just because the type changed", () => {
    const saas = newConfig({ type: "saas" });
    expect(changeConfig(saas, { type: "website" }).services).toEqual(["preview", "backend", "database"]);
    expect(changeConfig(saas, { type: "game-lobby" }).services).toEqual(["preview", "backend", "database", "websockets"]);
    expect(changeConfig(saas, { services: ["preview"] }).services).toEqual(["preview"]);
  });

  it("promises no database and says what a native platform needs", () => {
    const config = newConfig({ type: "saas", hosting: "cloud", platforms: ["web", "ios"] });
    expect(infrastructureSummary(config).join(" ")).toMatch(/No database yet.*needs a Mac with Xcode/s);
    expect(agentContext(config)).toContain("There is no managed database");
    expect(infrastructureSummary(newConfig({ type: "saas" }))).toEqual(["Files and preview stay on this computer."]);
  });
});
