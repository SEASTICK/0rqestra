import { describe, expect, it } from "vitest";
import {
  isDevToolsShortcut,
  previewPermission,
  microphonePermission,
  nextZoom,
  zoomShortcut,
  isSameFileUrl,
  isTrustedSender,
  mainWindowOptions,
  SECURE_WEB_PREFERENCES,
  SMOKE_RENDERER_FLAG,
  type SenderInfo,
} from "./security.js";

describe("Electron renderer security settings", () => {
  const prefs = mainWindowOptions("/app/dist/preload/preload.js").webPreferences;

  it("sandboxes and isolates the renderer", () => {
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, webSecurity: true });
  });

  it("disables Node.js in the renderer, workers, and subframes", () => {
    expect(prefs).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
    });
  });

  it("disables webview tags, insecure content, and experimental features", () => {
    expect(prefs).toMatchObject({
      webviewTag: false,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
    });
  });

  it("sets the app icon only when a path is given, without touching web preferences", () => {
    const withIcon = mainWindowOptions("/p.js", false, "/app/dist/icon.ico");
    expect(withIcon.icon).toBe("/app/dist/icon.ico");
    expect(withIcon.webPreferences).toEqual(mainWindowOptions("/p.js").webPreferences);
    expect("icon" in mainWindowOptions("/p.js")).toBe(false);
  });

  it("applies exactly the required settings to the normal window", () => {
    expect(prefs).toEqual({ ...SECURE_WEB_PREFERENCES, preload: "/app/dist/preload/preload.js" });
  });

  it("adds only the smoke flag in smoke mode, keeping every security setting", () => {
    const smokePrefs = mainWindowOptions("/p.js", true).webPreferences;
    expect(smokePrefs).toEqual({
      ...SECURE_WEB_PREFERENCES,
      preload: "/p.js",
      additionalArguments: [SMOKE_RENDERER_FLAG],
    });
  });
});

describe("file URL comparison", () => {
  const expected = "file:///C:/Users/MINDAT%7E1/app/index.html";

  it("treats percent-encoded and literal characters as the same path", () => {
    expect(isSameFileUrl("file:///C:/Users/MINDAT~1/app/index.html", expected, false)).toBe(true);
  });

  it("ignores letter case only when asked to", () => {
    expect(isSameFileUrl("file:///c:/users/mindat~1/app/index.html", expected, true)).toBe(true);
    expect(isSameFileUrl("file:///c:/users/mindat~1/app/index.html", expected, false)).toBe(false);
  });

  it("rejects non-file schemes, hosts, queries, fragments, and malformed URLs", () => {
    expect(isSameFileUrl("https://C:/Users/MINDAT~1/app/index.html", expected, true)).toBe(false);
    expect(isSameFileUrl("file://server/C:/Users/MINDAT~1/app/index.html", expected, true)).toBe(false);
    expect(isSameFileUrl("file:///C:/Users/MINDAT~1/app/index.html?x=1", expected, true)).toBe(false);
    expect(isSameFileUrl("file:///C:/Users/MINDAT~1/app/index.html#a", expected, true)).toBe(false);
    expect(isSameFileUrl("not a url", expected, true)).toBe(false);
    expect(isSameFileUrl("file:///C:/%E0%A4%A", expected, true)).toBe(false);
  });
});

describe("IPC sender validation", () => {
  const trusted = { webContentsId: 7, rendererUrl: "file:///app/dist/renderer/index.html", caseInsensitivePaths: false };
  const valid: SenderInfo = { webContentsId: 7, isMainFrame: true, frameUrl: trusted.rendererUrl };

  it("accepts the main frame of the app window showing the app page", () => {
    expect(isTrustedSender(valid, trusted)).toBe(true);
  });

  it("rejects a different webContents, even with the right page and main frame", () => {
    expect(isTrustedSender({ ...valid, webContentsId: 8 }, trusted)).toBe(false);
  });

  it("rejects a subframe of the app window", () => {
    expect(isTrustedSender({ ...valid, isMainFrame: false }, trusted)).toBe(false);
  });

  it("rejects other origins and other local files", () => {
    expect(isTrustedSender({ ...valid, frameUrl: "https://example.com/" }, trusted)).toBe(false);
    expect(isTrustedSender({ ...valid, frameUrl: "file:///app/dist/renderer/other.html" }, trusted)).toBe(false);
    expect(isTrustedSender({ ...valid, frameUrl: `${trusted.rendererUrl}?x=1` }, trusted)).toBe(false);
  });

  it("rejects a sender whose frame is gone", () => {
    expect(isTrustedSender({ ...valid, frameUrl: undefined, isMainFrame: false }, trusted)).toBe(false);
  });
});

describe("developer tools shortcut", () => {
  const key = (over: Partial<{ type: string; key: string; control: boolean; shift: boolean; alt: boolean; meta: boolean }>) => ({
    type: "keyDown", key: "", control: false, shift: false, alt: false, meta: false, ...over,
  });

  it("accepts F12 and Ctrl+Shift+I only", () => {
    expect(isDevToolsShortcut(key({ key: "F12" }))).toBe(true);
    expect(isDevToolsShortcut(key({ key: "I", control: true, shift: true }))).toBe(true);
    expect(isDevToolsShortcut(key({ key: "i", control: true, shift: true }))).toBe(true);
  });

  it("ignores other keys, key releases, and combinations with Alt or Meta", () => {
    expect(isDevToolsShortcut(key({ key: "i", control: true }))).toBe(false);
    expect(isDevToolsShortcut(key({ key: "F12", control: true }))).toBe(false);
    expect(isDevToolsShortcut(key({ key: "F12", type: "keyUp" }))).toBe(false);
    expect(isDevToolsShortcut(key({ key: "I", control: true, shift: true, alt: true }))).toBe(false);
    expect(isDevToolsShortcut(key({ key: "I", control: true, shift: true, meta: true }))).toBe(false);
    expect(isDevToolsShortcut(key({ key: "a" }))).toBe(false);
  });
});

describe("zoom shortcuts", () => {
  const key = (over: Record<string, unknown>) => ({ type: "keyDown", key: "", code: "", control: false, shift: false, alt: false, meta: false, ...over }) as never;
  it("zooms with Ctrl on Windows and Linux and Cmd on a Mac, and only then", () => {
    expect(zoomShortcut(key({ key: "+", control: true }), false)).toBe("in");
    expect(zoomShortcut(key({ key: "=", control: true }), false)).toBe("in");
    expect(zoomShortcut(key({ key: "-", control: true }), false)).toBe("out");
    expect(zoomShortcut(key({ key: "0", control: true }), false)).toBe("reset");
    expect(zoomShortcut(key({ key: "-", code: "NumpadSubtract", control: true }), false)).toBe("out");
    expect(zoomShortcut(key({ key: "-" }), false)).toBeNull();
    expect(zoomShortcut(key({ key: "-", meta: true }), false)).toBeNull();
    expect(zoomShortcut(key({ key: "-", meta: true }), true)).toBe("out");
    expect(zoomShortcut(key({ key: "+", control: true, alt: true }), false)).toBeNull();
    expect(zoomShortcut(key({ key: "+", control: true, type: "keyUp" }), false)).toBeNull();
  });
  it("steps half a level and stays between -3 and 3", () => {
    expect(nextZoom(0, "in")).toBe(0.5);
    expect(nextZoom(3, "in")).toBe(3);
    expect(nextZoom(-3, "out")).toBe(-3);
    expect(nextZoom(2, "reset")).toBe(0);
  });
});

describe("previewPermission", () => {
  const renderer = "file:///opt/Orqestra/resources/app/dist/renderer/index.html";
  const isRenderer = (url: string) => url === renderer;
  it("lets a preview page lock the pointer, and nothing else", () => {
    expect(previewPermission("pointerLock", "orqestra-preview://p-abc/index.html?v=3", isRenderer)).toBe(true);
    expect(previewPermission("fullscreen", "orqestra-preview://p-abc/index.html", isRenderer)).toBe(false);
    for (const p of ["media", "geolocation", "notifications", "clipboard-read", "openExternal", "hid", "usb"]) {
      expect(previewPermission(p, "orqestra-preview://p-abc/", isRenderer)).toBe(false);
    }
  });
  it("lets only the app's own page go fullscreen", () => {
    expect(previewPermission("fullscreen", renderer, isRenderer)).toBe(true);
    expect(previewPermission("fullscreen", "file:///tmp/other.html", isRenderer)).toBe(false);
    expect(previewPermission("pointerLock", renderer, isRenderer)).toBe(false);
  });
  it("refuses web pages, local servers and missing or broken addresses", () => {
    for (const url of ["https://example.com/", "http://localhost:5173/", "", "not a url", undefined]) {
      expect(previewPermission("pointerLock", url, isRenderer)).toBe(false);
      expect(previewPermission("fullscreen", url, isRenderer)).toBe(false);
    }
  });
});

describe("microphonePermission", () => {
  const renderer = "file:///opt/Orqestra/resources/app/dist/renderer/index.html";
  const isRenderer = (url: string) => url === renderer;
  const ask = (details: Record<string, unknown>) => microphonePermission("media", { isMainFrame: true, requestingUrl: renderer, ...details }, isRenderer);
  it("lets the app's own page use the microphone, when it asks and when it checks", () => {
    expect(ask({ mediaTypes: ["audio"] })).toBe(true);
    expect(ask({ mediaType: "audio" })).toBe(true);
  });
  it("never gives the camera or the screen, alone or with the microphone", () => {
    expect(ask({ mediaTypes: ["video"] })).toBe(false);
    expect(ask({ mediaTypes: ["audio", "video"] })).toBe(false);
    expect(ask({ mediaType: "video" })).toBe(false);
    expect(ask({ mediaType: "unknown" })).toBe(false);
    expect(ask({ mediaTypes: [] })).toBe(false);
    expect(ask({})).toBe(false);
  });
  it("refuses preview pages, frames, other pages and other permissions", () => {
    expect(ask({ mediaTypes: ["audio"], requestingUrl: "orqestra-preview://p-abc/index.html" })).toBe(false);
    expect(ask({ mediaTypes: ["audio"], isMainFrame: false })).toBe(false);
    expect(ask({ mediaTypes: ["audio"], isMainFrame: undefined })).toBe(false);
    for (const url of ["https://example.com/", "http://localhost:5173/", "file:///tmp/other.html", ""]) {
      expect(ask({ mediaTypes: ["audio"], requestingUrl: url })).toBe(false);
    }
    for (const p of ["geolocation", "notifications", "display-capture", "clipboard-read"]) {
      expect(microphonePermission(p, { isMainFrame: true, requestingUrl: renderer, mediaTypes: ["audio"] }, isRenderer)).toBe(false);
    }
    expect(microphonePermission("media", undefined, isRenderer)).toBe(false);
  });
});
