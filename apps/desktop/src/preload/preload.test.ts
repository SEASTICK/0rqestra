import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

// The preload runs with a mocked Electron: the exposed API is captured and IPC messages are emitted
// on a plain event emitter, as ipcRenderer would deliver them.
const ipc = new EventEmitter();
const exposed: Record<string, unknown> = {};
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => { exposed[key] = api; } },
  ipcRenderer: Object.assign(ipc, { invoke: vi.fn(async () => null), send: vi.fn() }),
}));

describe("preload Teams API", () => {
  it("offers no way to publish the user's own Manager chat to the team", async () => {
    await import("./preload.js");
    const teams = (exposed.orqestra as { teams: Record<string, unknown> }).teams;
    expect(teams.logActivity).toBeUndefined();
  });
});

describe("preload Live Sync messages", () => {
  it("delivers every message to every listener, not only the last one registered", async () => {
    await import("./preload.js");
    const teams = (exposed.orqestra as { teams: { onLive: (fn: (m: unknown) => void) => () => void } }).teams;
    const status: unknown[] = [];
    const work: unknown[] = [];
    teams.onLive((m) => status.push(m));
    const stop = teams.onLive((m) => work.push(m));
    ipc.emit("teams:live", {}, { type: "state", state: { connection: "reconnecting" } });
    expect(status).toEqual([{ type: "state", state: { connection: "reconnecting" } }]);
    expect(work).toEqual(status);
    expect(ipc.listenerCount("teams:live")).toBe(1);
    stop();
    ipc.emit("teams:live", {}, { type: "state", state: { connection: "live" } });
    expect(status).toHaveLength(2);
    expect(work).toHaveLength(1);
  });
});
