import type { BrowserWindowConstructorOptions, WebPreferences } from "electron";

// Required renderer settings; see docs/architecture.md §4.
export const SECURE_WEB_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  experimentalFeatures: false,
} as const satisfies WebPreferences;

export const SMOKE_RENDERER_FLAG = "--orqestra-smoke";

export function mainWindowOptions(preloadPath: string, smokeMode = false, iconPath?: string): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    show: false,
    title: "0rqestra",
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: preloadPath,
      ...(smokeMode ? { additionalArguments: [SMOKE_RENDERER_FLAG] } : {}),
    },
  };
}

export interface SenderInfo {
  webContentsId: number;
  isMainFrame: boolean;
  frameUrl: string | undefined;
}

export interface TrustedRenderer {
  webContentsId: number;
  rendererUrl: string;
  caseInsensitivePaths: boolean;
}

function filePathOf(url: string | undefined): string | null {
  if (url === undefined || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "file:" || parsed.host !== "" || parsed.search !== "" || parsed.hash !== "") return null;
  try {
    return decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
}

// Compares file URLs by decoded path: Node encodes "~" as "%7E" but Chromium does not.
export function isSameFileUrl(candidate: string | undefined, expected: string, caseInsensitive: boolean): boolean {
  const a = filePathOf(candidate);
  const b = filePathOf(expected);
  if (a === null || b === null) return false;
  return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// IPC is accepted only from the main frame of the app's own window, showing the app's own page.
export function isTrustedSender(sender: SenderInfo, trusted: TrustedRenderer): boolean {
  return (
    sender.webContentsId === trusted.webContentsId &&
    sender.isMainFrame &&
    isSameFileUrl(sender.frameUrl, trusted.rendererUrl, trusted.caseInsensitivePaths)
  );
}

export interface KeyInput {
  type: string;
  key: string;
  // The physical key (Electron gives it; "NumpadAdd" and so on). Optional so older callers still fit.
  code?: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

// F12, or Ctrl+Shift+I, opens the developer tools in the window.
// Ctrl (Cmd on a Mac) with + or =, -, or 0: zoom the whole window in, out, or back to 100 %.
export function zoomShortcut(input: KeyInput, mac = process.platform === "darwin"): "in" | "out" | "reset" | null {
  if (input.type !== "keyDown" || input.alt) return null;
  if (!(mac ? input.meta : input.control)) return null;
  const k = input.key;
  if (k === "+" || k === "=" || input.code === "NumpadAdd") return "in";
  if (k === "-" || k === "_" || input.code === "NumpadSubtract") return "out";
  if (k === "0" || input.code === "Numpad0") return "reset";
  return null;
}
export const ZOOM_STEP = 0.5;
export const ZOOM_MIN = -3;
export const ZOOM_MAX = 3;
export function nextZoom(level: number, action: "in" | "out" | "reset"): number {
  if (action === "reset") return 0;
  const next = level + (action === "in" ? ZOOM_STEP : -ZOOM_STEP);
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, next));
}

export function isDevToolsShortcut(input: KeyInput): boolean {
  if (input.type !== "keyDown" || input.alt || input.meta) return false;
  if (input.key === "F12") return !input.control && !input.shift;
  return input.control && input.shift && input.key.toLowerCase() === "i";
}
