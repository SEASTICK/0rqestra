import { ProjectDecisions } from "./team/communication";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { isDevToolsShortcut, isSameFileUrl, isTrustedSender, mainWindowOptions, nextZoom, ZOOM_MAX, ZOOM_MIN, zoomShortcut, type SenderInfo } from "./security";
import { runSmoke } from "./smoke";
import { registerNotificationIpc } from "./notifications-ipc";
import { registerUpdateIpc, startUpdater } from "./update";
import { setWorkFolder, createAdapters, registerChatIpc } from "./chat-ipc";
import { registerTeamIpc } from "./team/team-ipc";
import { registerDocsIpc } from "./docs/docs-ipc";
import { registerCapabilitiesIpc } from "./capabilities/capabilities-ipc";
import { createConnectionService, registerConnectionsIpc } from "./connections/connections-ipc";
import { registerAccountsIpc } from "./accounts/accounts-ipc";
import { registerSyncIpc } from "./sync/sync-ipc";
import { registerTeamsIpc, setCheckoutGrant, setProjectFolders, setSeedFolder, type TeamsWiring } from "./teams/teams-ipc";
import { OrqestraAI, withOrqestraAI } from "./orqestra-ai/orqestra-ai";
import { registerOrqestraAIIpc } from "./orqestra-ai/orqestra-ai-ipc";
import { setApprover } from "./tool-engine/approvals";
import { setCommandSandbox } from "./tool-engine/command-sandbox";
import { IntelligentRouter, RoutingTelemetry } from "./intelligent-routing";
import { findDocker } from "./sandbox/docker-cli";
import type { ApprovalRequest } from "./tool-engine/permissions";
import { DEV_BACKEND_HOSTS } from "./teams/teams-config";
import { registerCanvasIpc } from "./canvas/canvas-ipc";
import { Workspaces, useWorkspaces } from "./workspace";
import { registerWorkspaceIpc } from "./workspace/workspace-ipc";
import { repoOf } from "./folders/local-folders";
import fs from "node:fs";

// The zoom (Ctrl + / Ctrl -) is remembered on this computer between starts.
const zoomFile = () => path.join(app.getPath("userData"), "zoom.json");
function saveZoom(level: number): void {
  try {
    fs.writeFileSync(zoomFile(), JSON.stringify({ level }));
  } catch {
    /* kept for this session */
  }
}
function savedZoom(): number {
  try {
    const level = Number((JSON.parse(fs.readFileSync(zoomFile(), "utf8")) as { level?: unknown }).level);
    return Number.isFinite(level) ? Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, level)) : 0;
  } catch {
    return 0;
  }
}

const ensureDir = (dir: string): string => {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
import { registerSandboxIpc } from "./sandbox/sandbox-ipc";
import { registerAccessIpc } from "./access/access-ipc";
import { registerFolderIpc } from "./folders/folders-ipc";
import { accessService } from "./access/registry";
import { readFlavor } from "./flavor";
import { customerAdapters } from "./providers/customer";
import { handlePreviewScheme, isPreviewUrl, registerPreviewScheme, watchPreviewProblems } from "./preview/preview-protocol";
import {
  createSmokeOutcome,
  errorMessage,
  installProcessFailureHandlers,
  parseSmokeTimeout,
} from "./smoke-outcome";

// In smoke mode the verdict and watchdog exist before any asynchronous startup begins.
const smoke = process.argv.includes("--smoke")
  ? createSmokeOutcome({
      timeoutMs: parseSmokeTimeout(process.argv),
      exit: (code) => app.exit(code),
      log: (line) => console.log(line),
    })
  : null;
if (smoke) installProcessFailureHandlers(smoke);

const rendererFile = path.join(__dirname, "..", "renderer", "index.html");
const rendererUrl = pathToFileURL(rendererFile).href;
const preloadFile = path.join(__dirname, "..", "preload", "preload.js");
// Copied next to the renderer by scripts/build-ui.mjs from assets/icon/.
const iconFile = path.join(__dirname, "..", process.platform === "win32" ? "icon.ico" : "icon.png");
const caseInsensitivePaths = process.platform === "win32";
const isRendererUrl = (url: string | undefined) => isSameFileUrl(url, rendererUrl, caseInsensitivePaths);

let mainWindow: BrowserWindow | null = null;

function senderInfo(event: IpcMainEvent | IpcMainInvokeEvent): SenderInfo {
  const frame = event.senderFrame;
  return {
    webContentsId: event.sender.id,
    isMainFrame: frame !== null && frame.frameTreeNodeId === event.sender.mainFrame.frameTreeNodeId,
    frameUrl: frame?.url,
  };
}

function isFromMainWindow(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return (
    mainWindow !== null &&
    !mainWindow.isDestroyed() &&
    isTrustedSender(senderInfo(event), {
      webContentsId: mainWindow.webContents.id,
      rendererUrl,
      caseInsensitivePaths,
    })
  );
}

function onStartupFailure(error: unknown): void {
  if (smoke) {
    smoke.fail("startup", errorMessage(error));
    return;
  }
  console.error("0rqestra failed to start:", error);
  app.exit(1);
}

app.enableSandbox();
registerPreviewScheme();

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isRendererUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // A frame inside the window may only show a project's preview (see preview/products.ts).
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !isPreviewUrl(event.url)) event.preventDefault();
  });
});

// Orqestra Dev or the customer app Orqestra (flavor.ts).
const FLAVOR = readFlavor(app.getAppPath());
// Agents' commands (the Tool Engine) run in a sandbox; the customer app runs none without one (tool-engine/isolation.ts).
setCommandSandbox({ policy: FLAVOR.flavor === "commercial" ? "required" : "preferred", docker: () => findDocker() });

ipcMain.handle("app:get-info", (event) => {
  if (!isFromMainWindow(event)) {
    throw new Error("Rejected IPC from an untrusted sender.");
  }
  return {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    platform: process.platform,
    flavor: FLAVOR.flavor,
    flavorName: FLAVOR.name,
  };
});

if (process.platform === "win32") app.setAppUserModelId(FLAVOR.appUserModelId);
const replyNotifications = registerNotificationIpc(isFromMainWindow, () => mainWindow);
registerUpdateIpc(isFromMainWindow);
// Add AI: API providers and the user's own LLMs, beside the subscription tools.
const connections = createConnectionService();
// The customer app starts no subscription tool that its AI company has not approved (providers/customer.ts), and
// offers Orqestra AI (paid from the person's Orqestra credits) as one more connection. Orqestra Dev has neither change.
// Orqestra AI reads the account through Teams, which is registered below.
let teamsWiring: TeamsWiring | null = null;
const orqestraAI = FLAVOR.flavor === "commercial" ? new OrqestraAI({ backend: () => teamsWiring?.backend() ?? null, token: async () => (await teamsWiring?.service.accessToken()) ?? null }) : null;
const providerAdapters = { ...(orqestraAI ? customerAdapters(createAdapters()) : createAdapters()), connections: orqestraAI ? withOrqestraAI(connections, orqestraAI) : connections };
// One local, aggregate-only outcome store feeds routing in chat, Teams and Tool Engine. It stores no prompts,
// file contents, credentials or provider responses.
const intelligentRouter = new IntelligentRouter(new RoutingTelemetry(path.join(app.getPath("userData"), "routing-outcomes.json")));
registerCapabilitiesIpc(isFromMainWindow, () => mainWindow);
// Teams is registered after chat; the Manager reads "Team right now" through this late binding.
let teamNow: (projectId: string) => string | null = () => null;
// The customer app's quick check of uncertain messages (hybrid assessment, docs/routing.md): Orqestra AI's cheapest model.
const complexityAdvisor = orqestraAI ? (message: string, opts?: { sharedProjectId?: string }) => orqestraAI.judgeComplexity(message, opts) : null;
const projectDecisions = new ProjectDecisions(path.join(app.getPath("userData"), "team-decisions"));
const chatService = registerChatIpc(isFromMainWindow, () => mainWindow, providerAdapters, (projectId) => teamNow(projectId), replyNotifications, intelligentRouter, complexityAdvisor, projectDecisions, async (id) => (await teamsWiring?.orchestration.load(id)) ?? null);
if (orqestraAI) chatService.webSearch = (query, context, opts) => orqestraAI.webSearch(query, context, opts);
registerConnectionsIpc(isFromMainWindow, connections, () => chatService.invalidate());
registerAccountsIpc(isFromMainWindow, () => mainWindow, providerAdapters, () => chatService.invalidate());
const teams = registerTeamsIpc(isFromMainWindow, () => mainWindow, { refuseHosts: FLAVOR.flavor === "commercial" ? DEV_BACKEND_HOSTS : [], flavor: FLAVOR.flavor === "commercial" ? "commercial" : "dev" });
teamsWiring = teams;
// Account sync: the same projects and chats on every device of the account (main/sync). Customer app only: the
// tables exist in Commercial, not in Dev, so in Dev no account is ever synced.
registerSyncIpc(isFromMainWindow, () => mainWindow, { rpc: (fn, args) => teams.service.syncRpc(fn, args), signedInUser: () => (FLAVOR.flavor === "commercial" ? teams.service.currentUserId() : null) });
registerOrqestraAIIpc(isFromMainWindow, orqestraAI, () => chatService.invalidate(), (url) => shell.openExternal(url));

// The Tool Engine's questions (install packages, push, read a page on another site, delete a file): one at a time, in
// a dialog where the default is no. Without a window the answer is no.
let approvals: Promise<unknown> = Promise.resolve();
setApprover((request: ApprovalRequest) => {
  const ask = approvals.then(async () => {
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (!window) return false;
    const r = await dialog.showMessageBox(window, {
      type: "question", buttons: ["Allow", "Don't allow"], defaultId: 1, cancelId: 1, noLink: true, title: "Orqestra",
      message: request.title, detail: `${request.detail.slice(0, 1500)}\n\nThe agent waits for your answer. Allow it only if you expected it.`,
    });
    return r.response === 0;
  });
  approvals = ask.catch(() => false);
  return ask.catch(() => false);
});
registerSandboxIpc(isFromMainWindow, () => mainWindow);
// What teammates do now, and the code this project works on (Computer access), for the Manager and the Planner.
teamNow = (projectId) => [teams.service.teamNow(projectId), accessService()?.overview(projectId) ?? null].filter(Boolean).join("\n\n") || null;
// Computer access stays on this computer; Teams only answers which checkout is linked and what is reserved.
registerFolderIpc(isFromMainWindow);
const access = registerAccessIpc(isFromMainWindow, () => mainWindow, { linkFor: (id) => teams.service.linkFor(id), reservedByOthers: (id, paths) => teams.service.reservedByOthers(id, paths) });
// Universal Workspace: each project's places for its files (registry) and the folder each purpose
// works in (resolver). Computer access still decides what agents may read and change.
const workspaces = new Workspaces(app.getPath("userData"), {
  grantedFolders: (id) => access.store.project(id).folders.map((f) => ({ path: f.path, write: f.write })),
  checkoutFor: (id) => teams.service.checkoutFor(id),
  repoOf,
});
useWorkspaces(workspaces);
registerWorkspaceIpc(isFromMainWindow, workspaces);
setProjectFolders((id) => access.folderPaths(id));
setCheckoutGrant((id, folder) => {
  access.grantCheckout(id, folder);
  workspaces.recordCheckout(id, teams.service.checkoutFor(id));
  workspaces.recordRemoteWorkspace(id, teams.service.workspaceFor(id));
});
// A new remote workspace starts with the files of the folder the project already works in (its granted
// folder, else its folder in the app).
setSeedFolder((id) => workspaces.resolver.resolve(id, "direct").dir);
// Work directly: the project's primary folder when changes are allowed there, else its first folder that
// allows changes, else the project's own folder in the app (the team's workspace), so a project without a
// folder on this computer (a school report) can still use it (workspace/resolver.ts).
setWorkFolder((id) => ensureDir(workspaces.dir(id, "direct")));
registerCanvasIpc(isFromMainWindow, () => mainWindow, (id) => workspaces.dir(id, "direct"));
// Documents look for their images in the project's own folder (when it has one) and its folder in the app.
registerDocsIpc(isFromMainWindow, () => mainWindow, (id) => {
  const r = workspaces.resolver.resolve(id, "direct");
  return r.source === "app" ? null : r.dir;
});
registerTeamIpc(isFromMainWindow, () => mainWindow, providerAdapters, (info, event) => void teams.onRunEvent(info, event), (info, notify) => teams.beforeStart(info, notify), teamNow, (runId) => teams.cancelStart(runId), intelligentRouter, projectDecisions, teams.orchestration);

if (!smoke) {
  app.on("window-all-closed", () => app.quit());
}

function createMainWindow(): void {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  handlePreviewScheme();

  // No File/Edit/View menu bar on Windows and Linux. (macOS needs its system menu; see update/index.ts.)
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  const window = new BrowserWindow(mainWindowOptions(preloadFile, smoke !== null, iconFile));
  mainWindow = window;
  watchPreviewProblems(window);
  // Ctrl + / Ctrl - / Ctrl 0 zoom the whole app (the removed menu took Chromium's own zoom keys with it).
  window.webContents.on("before-input-event", (event, input) => {
    const zoom = zoomShortcut(input);
    if (!zoom) return;
    event.preventDefault();
    const level = nextZoom(window.webContents.getZoomLevel(), zoom);
    window.webContents.setZoomLevel(level);
    saveZoom(level);
  });
  if (process.platform !== "darwin") {
    window.removeMenu();
    // The menu took the developer-tools shortcut with it, and it is still needed to see a problem.
    window.webContents.on("before-input-event", (event, input) => {
      if (isDevToolsShortcut(input)) {
        event.preventDefault();
        window.webContents.toggleDevTools();
      }
    });
  }

  if (smoke) {
    runSmoke({ window, outcome: smoke, rendererFile, isRendererUrl, isTrusted: isFromMainWindow });
    return;
  }

  window.webContents.on("did-finish-load", () => {
    const level = savedZoom();
    if (level) window.webContents.setZoomLevel(level);
  });
  window.once("ready-to-show", () => window.show());
  window.loadFile(rendererFile).catch(onStartupFailure);
  startUpdater(() => mainWindow);
}

app
  .whenReady()
  .then(createMainWindow)
  .catch(onStartupFailure);
