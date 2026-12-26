import { ProjectDecisions } from "./team/communication";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, type IpcMainEvent, type WebContents, type IpcMainInvokeEvent } from "electron";
import { isDevToolsShortcut, isSameFileUrl, isTrustedSender, mainWindowOptions, microphonePermission, nextZoom, previewPermission, ZOOM_MAX, ZOOM_MIN, zoomShortcut, type MediaPermissionDetails, type SenderInfo } from "./security";
import { runSmoke } from "./smoke";
import { registerNotificationIpc } from "./notifications-ipc";
import { registerMicrophoneIpc } from "./speech/microphone";
import { registerSpeechIpc } from "./speech/speech-ipc";
import { registerUpdateIpc, startUpdater } from "./update";
import { setWorkFolder, createAdapters, registerChatIpc, webSearchAllowed } from "./chat-ipc";
import { teamWebSearch } from "./web-research";
import { registerTeamIpc } from "./team/team-ipc";
import { registerDocsIpc } from "./docs/docs-ipc";
import { registerCapabilitiesIpc } from "./capabilities/capabilities-ipc";
import { createConnectionService, registerConnectionsIpc } from "./connections/connections-ipc";
import { registerAccountsIpc } from "./accounts/accounts-ipc";
import { registerSyncIpc } from "./sync/sync-ipc";
import { registerCloudIpc } from "./cloud/cloud-ipc";
import { SharedArtifacts } from "./hosting/artifacts";
import { HostedWindows } from "./hosting/hosted-windows";
import type { HostedPanel } from "./hosting/hosting-client";
import { registerHostingIpc } from "./hosting/hosting-ipc";
import { sharedProductsFor } from "./hosting/shared-products";
import { openLoopback } from "./teams/oauth-loopback";
import { registerTeamsIpc, setCheckoutGrant, setProjectFolders, setSeedFolder, type TeamsWiring } from "./teams/teams-ipc";
import { OrqestraAI, withOrqestraAI } from "./orqestra-ai/orqestra-ai";
import { registerOrqestraAIIpc } from "./orqestra-ai/orqestra-ai-ipc";
import { setApprover } from "./tool-engine/approvals";
import { setCommandSandbox } from "./tool-engine/command-sandbox";
import { IntelligentRouter, RoutingTelemetry } from "./intelligent-routing";
import { findDocker } from "./sandbox/docker-cli";
import type { ApprovalRequest } from "./tool-engine/permissions";
import { HOSTING_PATH, LIVE_PATH } from "./teams/live-config";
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
import { registerSandboxIpc, setLivePreviewDir } from "./sandbox/sandbox-ipc";
import { registerAccessIpc } from "./access/access-ipc";
import { registerFolderIpc } from "./folders/folders-ipc";
import { accessService } from "./access/registry";
import { readFlavor } from "./flavor";
import { macAppMenuTemplate } from "./app-menu";
import { customerAdapters } from "./providers/customer";
import { adapterOf, isConnectionId, isToolId } from "./providers/types";
import { askOnce } from "./teams/area-proposal";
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
// The windows of hosted projects, where they are seen inside the app (set below).
let hostedWindows: HostedWindows | null = null;

function senderInfo(event: IpcMainEvent | IpcMainInvokeEvent): SenderInfo {
  const frame = event.senderFrame;
  return {
    webContentsId: event.sender.id,
    isMainFrame: frame !== null && frame.frameTreeNodeId === event.sender.mainFrame.frameTreeNodeId,
    frameUrl: frame?.url,
  };
}

function isFromMainWindow(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const trusted =
    mainWindow !== null &&
    !mainWindow.isDestroyed() &&
    isTrustedSender(senderInfo(event), {
      webContentsId: mainWindow.webContents.id,
      rendererUrl,
      caseInsensitivePaths,
    });
  // Smoke runs only: say who was refused, so an intermittent "Rejected IPC" failure explains itself
  // (the frame's address, whether it is the main frame, and whether the window exists yet).
  if (!trusted && smoke) {
    const info = senderInfo(event);
    console.error(`[smoke] refused IPC: frame ${info.frameUrl ?? "(none)"}, main frame ${info.isMainFrame}, sender ${info.webContentsId}, window ${mainWindow === null ? "not made yet" : mainWindow.isDestroyed() ? "destroyed" : `#${mainWindow.webContents.id}`}`);
  }
  return trusted;
}

function onStartupFailure(error: unknown): void {
  if (smoke) {
    smoke.fail("startup", errorMessage(error));
    return;
  }
  console.error("Orqestra failed to start:", error);
  app.exit(1);
}

app.enableSandbox();
registerPreviewScheme();

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!(hostedWindows?.mayGo(contents, url, true) ?? isRendererUrl(url))) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // A frame inside the window may only show a project's preview (see preview/products.ts). A hosted project's window has its own rule.
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !(hostedWindows?.mayGo(contents, event.url, false) ?? isPreviewUrl(event.url))) event.preventDefault();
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
const replyNotifications = registerNotificationIpc(isFromMainWindow, () => mainWindow, FLAVOR.name);
registerMicrophoneIpc(isFromMainWindow);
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
const chatService = registerChatIpc(isFromMainWindow, () => mainWindow, providerAdapters, (projectId) => teamNow(projectId), replyNotifications, intelligentRouter, complexityAdvisor, projectDecisions, async (id) => (await teamsWiring?.orchestration.load(id)) ?? null, (projectId, requestId, event) => teamsWiring?.onChatEvent(projectId, requestId, event));
if (orqestraAI) chatService.webSearch = (query, context, opts) => orqestraAI.webSearch(query, context, opts);
registerConnectionsIpc(isFromMainWindow, connections, () => chatService.invalidate());
registerAccountsIpc(isFromMainWindow, () => mainWindow, providerAdapters, () => chatService.invalidate());
// Sign-in with Google (oauth-loopback.ts): off until Google and Supabase are set up for it (docs/google-inloggning.md).
const googleSignIn = process.env.ORQESTRA_GOOGLE_SIGN_IN === "1";
const teams = registerTeamsIpc(isFromMainWindow, () => mainWindow, {
  // Areas: one model call without a conversation, for "Suggest better". Only the user's own tools; never a metered API.
  askModel: (provider, model, text) => {
    if (!isToolId(provider)) throw new Error("Unknown AI.");
    const billing = isConnectionId(provider) ? providerAdapters.connections?.billing?.(provider) : null;
    if (billing === "api" || billing === "orqestra") throw new Error("Suggestions do not use a metered API.");
    return askOnce(adapterOf(providerAdapters, provider), { provider, model, text, cwd: os.tmpdir() });
  },
  refuseHosts: FLAVOR.flavor === "commercial" ? DEV_BACKEND_HOSTS : [],
  flavor: FLAVOR.flavor === "commercial" ? "commercial" : "dev",
  ...(googleSignIn ? { oauthLoopback: { providers: ["google"], open: () => openLoopback(), browse: async (url: string) => { if (!/^https:\/\//.test(url)) throw new Error("Sign-in with Google needs https."); await shell.openExternal(url); } } } : {}),
});
teamsWiring = teams;
// Account sync: the same projects and chats on every device of the account (main/sync). Customer app only: the
// tables exist in Commercial, not in Dev, so in Dev no account is ever synced.
registerSyncIpc(isFromMainWindow, () => mainWindow, { rpc: (fn, args) => teams.service.syncRpc(fn, args), signedInUser: () => (FLAVOR.flavor === "commercial" ? teams.service.currentUserId() : null) });
// Cloud runs (main/cloud): Commercial only, where the tables are; in Dev no account is signed in for them.
registerCloudIpc(isFromMainWindow, {
  rpc: (fn, args) => teams.service.cloudRpc(fn, args),
  select: (table, query) => teams.service.cloudSelect(table, query),
  download: (name) => teams.service.cloudDownload(name),
  preview: (run, token) => teams.service.cloudPreview(run, token),
  userId: () => (FLAVOR.flavor === "commercial" ? teams.service.currentUserId() : null),
}, { web: false });
// The shared app nodes of a project, merged into the tree's products (Commercial and Dev alike: they live in the shared project's own tables).
const sharedArtifacts = new SharedArtifacts({ rpc: (fn, args) => teams.service.artifactRpc(fn, args), select: (table, query) => teams.service.artifactSelect(table, query) });
teams.service.onArtifactsChanged((id) => sharedArtifacts.forget(id));
// Hosted projects (main/hosting), in Dev and Commercial alike: each app asks its own backend, whose hosting switch decides whether anything runs.
// The worker that runs them is not part of this app.
// In Orqestra Dev they have no address on the internet: a project's members see it in a window here, through the relay in the Live server.
if (FLAVOR.flavor !== "commercial" && teams.liveUrl) {
  hostedWindows = new HostedWindows({ url: teams.liveUrl.replace(LIVE_PATH, HOSTING_PATH), getToken: () => teams.service.accessToken(), userId: () => teams.service.currentUserId(), icon: iconFile });
}
const showHosted = hostedWindows?.show.bind(hostedWindows);
const showPlayer = (owner: string, project: string, name: string) => hostedWindows!.show(owner, project, name, true);
const hostedPanel: HostedPanel = {
  show: async (owner, project, at) => { if (mainWindow) await hostedWindows!.showPanel(mainWindow, owner, project, at); },
  move: (at) => hostedWindows?.movePanel(at),
  reload: () => hostedWindows?.reloadPanel(),
  close: () => hostedWindows?.closePanel(),
};
registerHostingIpc(isFromMainWindow, {
  rpc: (fn, args) => teams.service.hostingRpc(fn, args),
  select: (table, query) => teams.service.hostingSelect(table, query),
  open: (owner, project) => teams.service.hostingOpen(owner, project),
  userId: () => teams.service.currentUserId(),
}, { openExternal: (url) => shell.openExternal(url), ...(showHosted ? { show: showHosted, showPlayer, panel: hostedPanel } : {}) }, sharedArtifacts);
registerSpeechIpc(isFromMainWindow, orqestraAI);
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
setLivePreviewDir((sharedProjectId) => teams.live.previewCopy(sharedProjectId));
// What teammates do now, and the code this project works on (Computer access), for the Manager and the Planner.
teamNow = (projectId) => [teams.service.teamNow(projectId), accessService()?.overview(projectId) ?? null].filter(Boolean).join("\n\n") || null;
// Computer access stays on this computer; Teams only answers which checkout is linked and what is reserved.
registerFolderIpc(isFromMainWindow);
const access = registerAccessIpc(isFromMainWindow, () => mainWindow, { linkFor: (id) => teams.service.linkFor(id), ownFolder: (id) => teams.service.ownFolder(id), reservedByOthers: (id, paths) => teams.service.reservedByOthers(id, paths) });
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
registerTeamIpc(isFromMainWindow, () => mainWindow, providerAdapters, (info, event) => void teams.onRunEvent(info, event), (info, notify) => teams.beforeStart(info, notify), teamNow, (runId) => teams.cancelStart(runId), intelligentRouter, projectDecisions, teams.orchestration, sharedProductsFor(sharedArtifacts, (id) => teams.service.linkFor(id), (id) => teams.service.workspaceFor(id)), orqestraAI ? (projectId) => teamWebSearch((query, context, opts) => orqestraAI.webSearch(query, context, opts), () => webSearchAllowed(projectId)) : undefined, (id) => teams.service.ownFolder(id));

if (!smoke) {
  app.on("window-all-closed", () => app.quit());
}

function createMainWindow(): void {
  // Refused, except pointer lock for a preview page, fullscreen for the preview panel and the microphone (audio
  // only) for the app's own page (security.ts).
  const inMainWindow = (contents: WebContents | null) => Boolean(contents) && contents === mainWindow?.webContents;
  const allowed = (permission: string, details: MediaPermissionDetails | undefined) =>
    previewPermission(permission, details?.requestingUrl, isRendererUrl) || microphonePermission(permission, details, isRendererUrl);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(inMainWindow(contents) && allowed(permission, details)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    inMainWindow(contents) && allowed(permission, details));
  handlePreviewScheme();

  // No File/Edit/View menu bar on Windows and Linux. (macOS needs its system menu; see update/index.ts.)
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  // macOS: the app menu and About window carry the flavor's name, not "Electron" (app-menu.ts). An installed app
  // replaces this menu with the same one plus "Check for Updates…" (update/index.ts).
  else {
    app.setAboutPanelOptions({ applicationName: FLAVOR.name, applicationVersion: app.getVersion() });
    Menu.setApplicationMenu(Menu.buildFromTemplate(macAppMenuTemplate(FLAVOR.name)));
  }
  const window = new BrowserWindow(mainWindowOptions(preloadFile, smoke !== null, iconFile, FLAVOR.name));
  mainWindow = window;
  // The hosted projects' windows go with the app.
  window.on("closed", () => hostedWindows?.closeAll());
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
  startUpdater(() => mainWindow, FLAVOR.name);
}

app
  .whenReady()
  .then(createMainWindow)
  .catch(onStartupFailure);
