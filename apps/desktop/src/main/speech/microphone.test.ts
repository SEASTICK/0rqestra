import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { microphoneAccess } from "./microphone.js";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() }, systemPreferences: {} }));

const system = (platform: NodeJS.Platform, status: string | (() => string), ask = vi.fn(async () => true)) =>
  ({ platform, status: typeof status === "function" ? status : () => status, ask });

describe("microphoneAccess", () => {
  it("asks once on macOS when the person has not decided yet", async () => {
    const yes = system("darwin", "not-determined");
    expect(await microphoneAccess(yes)).toBe("granted");
    expect(yes.ask).toHaveBeenCalledOnce();
    expect(await microphoneAccess(system("darwin", "not-determined", vi.fn(async () => false)))).toBe("denied");
  });

  it("reports what the system already decided, without asking again", async () => {
    for (const status of ["granted", "denied", "restricted"] as const) {
      const s = system("darwin", status);
      expect(await microphoneAccess(s)).toBe(status);
      expect(s.ask).not.toHaveBeenCalled();
    }
  });

  it("reads the Windows privacy setting", async () => {
    expect(await microphoneAccess(system("win32", "denied"))).toBe("denied");
    expect(await microphoneAccess(system("win32", "granted"))).toBe("granted");
    expect(await microphoneAccess(system("win32", "not-determined"))).toBe("unknown");
  });

  it("says unknown on Linux and when the system cannot answer, so the page simply tries", async () => {
    expect(await microphoneAccess(system("linux", "granted"))).toBe("unknown");
    expect(await microphoneAccess(system("darwin", () => { throw new Error("no TCC"); }))).toBe("unknown");
    expect(await microphoneAccess(system("darwin", "not-determined", vi.fn(async () => { throw new Error("failed"); })))).toBe("unknown");
  });

  it("explains on macOS why the app wants the microphone (macOS stops apps that ask without it)", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "package.json"), "utf8"));
    expect(pkg.build.mac.extendInfo.NSMicrophoneUsageDescription).toMatch(/voice/i);
  });
});
