// The desktop app's main process, run in the browser. Same services and the same IPC channels as
// apps/desktop/src/main/main.ts (customer flavor), minus what only a computer can do: the window
// itself, the updater, local previews and the sandbox for commands. A request for one of those gets the
// "desktop only" answer from shims/electron.ts.
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { ProjectDecisions } from "../../desktop/src/main/team/communication";
import { registerNotificationIpc } from "../../desktop/src/main/notifications-ipc";
import { setWorkFolder, createAdapters, registerChatIpc } from "../../desktop/src/main/chat-ipc";
import { registerTeamIpc } from "../../desktop/src/main/team/team-ipc";
import { registerDocsIpc } from "../../desktop/src/main/docs/docs-ipc";
import { registerCapabilitiesIpc } from "../../desktop/src/main/capabilities/capabilities-ipc";
import { createConnectionService, registerConnectionsIpc } from "../../desktop/src/main/connections/connections-ipc";
import { registerAccountsIpc } from "../../desktop/src/main/accounts/accounts-ipc";
import { registerSyncIpc } from "../../desktop/src/main/sync/sync-ipc";
import { registerCloudIpc } from "../../desktop/src/main/cloud/cloud-ipc";
import { registerTeamsIpc, setCheckoutGrant, setProjectFolders, setSeedFolder, type TeamsWiring } from "../../desktop/src/main/teams/teams-ipc";
import { OrqestraAI, withOrqestraAI } from "../../desktop/src/main/orqestra-ai/orqestra-ai";
import { registerOrqestraAIIpc } from "../../desktop/src/main/orqestra-ai/orqestra-ai-ipc";
import { registerSpeechIpc } from "../../desktop/src/main/speech/speech-ipc";
import { setApprover } from "../../desktop/src/main/tool-engine/approvals";
import { setCommandSandbox } from "../../desktop/src/main/tool-engine/command-sandbox";
import { IntelligentRouter, RoutingTelemetry } from "../../desktop/src/main/intelligent-routing";
import type { ApprovalRequest } from "../../desktop/src/main/tool-engine/permissions";
import { DEV_BACKEND_HOSTS } from "../../desktop/src/main/teams/teams-config";
import { registerCanvasIpc } from "../../desktop/src/main/canvas/canvas-ipc";
import { Workspaces, useWorkspaces } from "../../desktop/src/main/workspace";
import { registerWorkspaceIpc } from "../../desktop/src/main/workspace/workspace-ipc";
import { repoOf } from "../../desktop/src/main/folders/local-folders";
import { registerAccessIpc } from "../../desktop/src/main/access/access-ipc";
import { registerFolderIpc } from "../../desktop/src/main/folders/folders-ipc";
import { accessService } from "../../desktop/src/main/access/registry";
import { readFlavor } from "../../desktop/src/main/flavor";
import { customerAdapters } from "../../desktop/src/main/providers/customer";
import { appRedirect, oauthReturn, withoutOAuth, type OAuthWiring, type PendingOAuth } from "../../desktop/src/main/teams/oauth";
import fs from "node:fs";

const ensureDir = (dir: string): string => {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

// Every request comes from this page: there is no other window or frame that could send one.
const fromPage = (): boolean => true;
// The one window is this page (shims/electron.ts).
const getWindow = (): BrowserWindow => BrowserWindow.getAllWindows()[0]!;

const FLAVOR = readFlavor(app.getAppPath());
// Commands never run in the web app: there is no sandbox here, and the customer flavor requires one.
setCommandSandbox({ policy: "required", docker: () => null });

ipcMain.handle("app:get-info", () => ({
  appVersion: app.getVersion(),
  electronVersion: "web",
  platform: "web",
  flavor: FLAVOR.flavor,
  flavorName: FLAVOR.name,
  web: true,
}));

const replyNotifications = registerNotificationIpc(fromPage, getWindow);
const connections = createConnectionService();
let teamsWiring: TeamsWiring | null = null;
const orqestraAI = new OrqestraAI({ backend: () => teamsWiring?.backend() ?? null, token: async () => (await teamsWiring?.service.accessToken()) ?? null });
const providerAdapters = { ...customerAdapters(createAdapters()), connections: withOrqestraAI(connections, orqestraAI) };
const intelligentRouter = new IntelligentRouter(new RoutingTelemetry(path.join(app.getPath("userData"), "routing-outcomes.json")));
registerCapabilitiesIpc(fromPage, getWindow);
let teamNow: (projectId: string) => string | null = () => null;
const complexityAdvisor = (message: string, opts?: { sharedProjectId?: string }) => orqestraAI.judgeComplexity(message, opts);
const projectDecisions = new ProjectDecisions(path.join(app.getPath("userData"), "team-decisions"));
const chatService = registerChatIpc(fromPage, getWindow, providerAdapters, (projectId) => teamNow(projectId), replyNotifications, intelligentRouter, complexityAdvisor, projectDecisions, async (id) => (await teamsWiring?.orchestration.load(id)) ?? null);
chatService.webSearch = (query, context, opts) => orqestraAI.webSearch(query, context, opts);
registerConnectionsIpc(fromPage, connections, () => chatService.invalidate());
registerAccountsIpc(fromPage, getWindow, providerAdapters, () => chatService.invalidate());
// The refresh token stays in the server's HttpOnly cookie (apps/web/src/server/session-cookie.mjs), not in the page.
// The page itself (this code runs in the browser; tsconfig.main.json has no DOM types).
interface PageLike { location: { href: string; origin: string }; history: { state: unknown; replaceState(s: unknown, t: string, u: string): void }; sessionStorage: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }; __ORQESTRA_WEB__?: { googleSignIn?: boolean } }
const page = globalThis as unknown as PageLike;
const webConfig = page.__ORQESTRA_WEB__;
const teams = registerTeamsIpc(fromPage, getWindow, { refuseHosts: DEV_BACKEND_HOSTS, flavor: "commercial", tokensOnServer: true, ...(webConfig?.googleSignIn ? { oauth: googleOAuth() } : {}) });
// Back from Google: the code leaves the address first (a reload or a shared link must not carry it), then it is
// exchanged with the verifier this tab kept.
if (webConfig?.googleSignIn) {
  const back = oauthReturn(page.location.href);
  if (back) {
    page.history.replaceState(page.history.state, "", withoutOAuth(page.location.href));
    void teams.service.finishOAuth(back).catch(() => {});
  }
}
teamsWiring = teams;
// Account sync: the same projects and chats on every device of the account (main/sync).
registerSyncIpc(fromPage, getWindow, { rpc: (fn, args) => teams.service.syncRpc(fn, args), signedInUser: () => teams.service.currentUserId() });
// Cloud runs: work that needs a terminal or a workspace runs in the cloud by default here (main/cloud).
registerCloudIpc(fromPage, {
  rpc: (fn, args) => teams.service.cloudRpc(fn, args),
  select: (table, query) => teams.service.cloudSelect(table, query),
  download: (name) => teams.service.cloudDownload(name),
  preview: (run, token) => teams.service.cloudPreview(run, token),
  userId: () => teams.service.currentUserId(),
}, { web: true });
// Stripe's pages open in the same tab; Stripe sends the person back to the app afterwards.
// Voice input: the same gateway route as in the desktop app. (Whether the system allows the microphone is the
// browser's question here, so speech:microphone-access stays desktop only.)
registerSpeechIpc(fromPage, orqestraAI);
registerOrqestraAIIpc(fromPage, orqestraAI, () => chatService.invalidate(), async (url) => {
  // tsconfig.main.json has no DOM types; this file still runs in the page.
  (globalThis as unknown as { location: { assign(href: string): void } }).location.assign(url);
});

let approvals: Promise<unknown> = Promise.resolve();
setApprover((request: ApprovalRequest) => {
  const ask = approvals.then(async () => {
    const r = await dialog.showMessageBox(getWindow(), { type: "question", buttons: ["Allow", "Don't allow"], defaultId: 1, cancelId: 1, title: "Orqestra", message: request.title, detail: request.detail.slice(0, 1500) });
    return r.response === 0;
  });
  approvals = ask.catch(() => false);
  return ask.catch(() => false);
});
teamNow = (projectId) => [teams.service.teamNow(projectId), accessService()?.overview(projectId) ?? null].filter(Boolean).join("\n\n") || null;
registerFolderIpc(fromPage);
const access = registerAccessIpc(fromPage, getWindow, { linkFor: (id) => teams.service.linkFor(id), ownFolder: (id) => teams.service.ownFolder(id), reservedByOthers: (id, paths) => teams.service.reservedByOthers(id, paths) });
const workspaces = new Workspaces(app.getPath("userData"), {
  grantedFolders: (id) => access.store.project(id).folders.map((f) => ({ path: f.path, write: f.write })),
  checkoutFor: (id) => teams.service.checkoutFor(id),
  repoOf,
});
useWorkspaces(workspaces);
registerWorkspaceIpc(fromPage, workspaces);
setProjectFolders((id) => access.folderPaths(id));
setCheckoutGrant((id, folder) => {
  access.grantCheckout(id, folder);
  workspaces.recordCheckout(id, teams.service.checkoutFor(id));
  workspaces.recordRemoteWorkspace(id, teams.service.workspaceFor(id));
});
setSeedFolder((id) => workspaces.resolver.resolve(id, "direct").dir);
setWorkFolder((id) => ensureDir(workspaces.dir(id, "direct")));
registerCanvasIpc(fromPage, getWindow, (id) => workspaces.dir(id, "direct"));
registerDocsIpc(fromPage, getWindow, (id) => {
  const r = workspaces.resolver.resolve(id, "direct");
  return r.source === "app" ? null : r.dir;
});
registerTeamIpc(fromPage, getWindow, providerAdapters, (info, event) => void teams.onRunEvent(info, event), (info, notify) => teams.beforeStart(info, notify), teamNow, (runId) => teams.cancelStart(runId), intelligentRouter, projectDecisions, teams.orchestration, undefined, undefined, (id) => teams.service.ownFolder(id));

// The updater's channels answer that the web app is always the newest version.
ipcMain.handle("update:subscribe", () => ({ state: "idle", web: true }));
ipcMain.handle("update:check", () => ({ state: "idle", web: true }));
ipcMain.handle("update:set-automatic", () => true);
ipcMain.handle("update:respond", () => true);

// Sign-in with Google in the browser: the verifier waits in this tab's sessionStorage while the person is at Google.
function googleOAuth(): OAuthWiring {
  const KEY = "orqestra.oauth";
  return {
    providers: ["google"],
    redirectTo: () => appRedirect(page.location.origin),
    store: {
      save: (p: PendingOAuth) => { try { page.sessionStorage.setItem(KEY, JSON.stringify(p)); } catch { /* the sign-in then asks to try again */ } },
      take: () => {
        try {
          const raw = page.sessionStorage.getItem(KEY);
          page.sessionStorage.removeItem(KEY);
          const v = raw ? (JSON.parse(raw) as Partial<PendingOAuth>) : null;
          return v && typeof v.verifier === "string" && typeof v.at === "number" ? { verifier: v.verifier, at: v.at } : null;
        } catch { return null; }
      },
    },
  };
}
