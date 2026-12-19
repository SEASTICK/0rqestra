import { ipcMain, type BrowserWindow, type IpcMainEvent } from "electron";
import { errorMessage, type SmokeOutcome } from "./smoke-outcome";

// Runtime self-check of the renderer security boundary, run by `npm run smoke` and in CI.

interface SmokeOptions {
  window: BrowserWindow;
  outcome: SmokeOutcome;
  rendererFile: string;
  isRendererUrl: (url: string) => boolean;
  isTrusted: (event: IpcMainEvent) => boolean;
}

interface PreloadDiagnostics {
  sandboxed: unknown;
  contextIsolated: unknown;
}

// Timing aid for an intermittent stall (the run sometimes sits ~20 s until the watchdog ends it): every
// line says how long into the run it is, a heartbeat every 5 s names the step being waited for, and a
// main-process event-loop lag over 1 s is reported with the step it happened in. Output only; no check changes.
const startedAt = Date.now();
let currentStep = "starting";
const since = () => `${((Date.now() - startedAt) / 1000).toFixed(1)} s`;
const step = (name: string) => {
  currentStep = name;
};

function watchTiming(outcome: SmokeOutcome): void {
  let last = Date.now();
  const lag = setInterval(() => {
    const now = Date.now();
    if (outcome.isFinished()) return clearInterval(lag);
    if (now - last > 1500) console.log(`[smoke] main process stalled ${((now - last - 250) / 1000).toFixed(1)} s (ended ${since()}, step: ${currentStep})`);
    last = now;
  }, 250);
  const beat = setInterval(() => {
    if (outcome.isFinished()) return clearInterval(beat);
    console.log(`[smoke] ${since()} still waiting in: ${currentStep}`);
  }, 5000);
  lag.unref();
  beat.unref();
}

export function runSmoke({ window, outcome, rendererFile, isRendererUrl, isTrusted }: SmokeOptions): void {
  const contents = window.webContents;
  watchTiming(outcome);

  contents.on("preload-error", (_event, _path, error) => outcome.fail("preload-error", error.message));
  contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame) outcome.fail("did-fail-load", `${code} ${description}`);
  });
  contents.on("render-process-gone", (_event, details) => outcome.fail("render-process-gone", details.reason));
  window.on("unresponsive", () => outcome.fail("unresponsive", "window became unresponsive"));
  window.on("closed", () => outcome.fail("window-closed", "window closed before checks finished"));

  const diagnostics = new Promise<PreloadDiagnostics>((resolve) => {
    ipcMain.on("smoke:diagnostics", (event, payload: PreloadDiagnostics) => {
      if (isTrusted(event)) resolve(payload);
    });
  });

  contents.once("did-finish-load", () => {
    console.log(`[smoke] page loaded (${since()})`);
    runChecks(window, isRendererUrl, diagnostics).then(
      (failed) => (failed === 0 ? outcome.pass() : outcome.fail("check", `${failed} check(s) failed`)),
      (error: unknown) => outcome.fail("check-threw", errorMessage(error)),
    );
  });

  step("loading the page");
  window.loadFile(rendererFile).catch((error: unknown) => outcome.fail("load-rejected", errorMessage(error)));
}

// Returns the number of failed checks.
async function runChecks(
  window: BrowserWindow,
  isRendererUrl: (url: string) => boolean,
  diagnostics: Promise<PreloadDiagnostics>,
): Promise<number> {
  const contents = window.webContents;
  let failed = 0;
  const record = (name: string, passed: boolean, detail: unknown) => {
    if (!passed) failed += 1;
    console.log(`${passed ? "PASS" : "FAIL  [check]"}  ${name}  ${JSON.stringify(detail)}  (${since()})`);
  };

  step("waiting for the preload report");
  const diag = await diagnostics;
  record(
    "preload reports an OS-sandboxed renderer and an isolated context",
    diag.sandboxed === true && diag.contextIsolated === true,
    diag,
  );

  step("reading the page globals");
  const globalsSeen = (await contents.executeJavaScript(
    "({ require: typeof require, process: typeof process, api: Object.keys(window.orqestra ?? {}) })",
  )) as { require: string; process: string; api: string[] };
  record(
    "page has no Node.js globals and only the narrow preload API",
    globalsSeen.require === "undefined" &&
      globalsSeen.process === "undefined" &&
      JSON.stringify(globalsSeen.api) === JSON.stringify(["getAppInfo", "notifications", "speech", "sync", "cloud", "updates", "chat", "docs", "team", "docker", "accounts", "folders", "teams", "canvas", "workspace", "access", "capabilities"]),
    globalsSeen,
  );

  step("app:get-info round trip");
  const info = (await contents.executeJavaScript("window.orqestra.getAppInfo()")) as {
    electronVersion?: string;
  };
  record("sender-validated IPC round trip works", info.electronVersion === process.versions.electron, info);

  step("project orchestration check");
  const projectContext = await contents.executeJavaScript(
    "window.orqestra.team.projectOrchestration('phase7-smoke')",
  ) as { playbook?: { version?: number }; shared?: unknown };
  record("project orchestration opens through the desktop preload", projectContext.playbook?.version === 1 && projectContext.shared === null,
    { version: projectContext.playbook?.version, shared: projectContext.shared });

  step("window.open check");
  const popupBlocked = (await contents.executeJavaScript(
    "window.open('https://example.invalid/') === null",
  )) as boolean;
  record("window.open is denied", popupBlocked, popupBlocked);

  // Navigating away must not get anywhere: no page from elsewhere loads, and no load from elsewhere even
  // fails. A fixed short wait was not enough on macOS, where the address resolves slowly, so this waits
  // (up to 4 s) for such a load to end, and stops early when one does.
  step("navigation-away check (up to 4 s)");
  const outside = await new Promise<string | null>((resolve) => {
    const done = (url: string | null) => {
      clearTimeout(timer);
      contents.off("did-navigate", onNavigate);
      contents.off("did-fail-load", onFail);
      resolve(url);
    };
    const onNavigate = (_event: unknown, url: string) => { if (!isRendererUrl(url)) done(url); };
    const onFail = (_event: unknown, _code: number, _description: string, url: string, isMainFrame: boolean) => { if (isMainFrame && !isRendererUrl(url)) done(url); };
    const timer = setTimeout(() => done(null), 4000);
    contents.on("did-navigate", onNavigate);
    contents.on("did-fail-load", onFail);
    void contents.executeJavaScript("location.href = 'https://example.invalid/'; 0");
  });
  const reached = outside;
  record("navigation away from the app page is blocked", reached === null && isRendererUrl(contents.getURL()), reached ?? contents.getURL());

  return failed;
}
