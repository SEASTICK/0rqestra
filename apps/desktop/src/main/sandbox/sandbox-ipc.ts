import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { app, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { findProducts, type Product } from "../preview/products";
import { rememberAppHost } from "../preview/preview-protocol";
import { findBinary, killTree, providerEnv, spawnTool } from "../providers/process";
import { toolEnvironment } from "../providers/tool-env";
import { projectWorkspace, inside } from "../team/workspace";
import { resetCommandSandbox } from "../tool-engine/command-sandbox";
import { endpointUrl, findRoutes, isAppKind, scriptOrder, type AppKind } from "./app-kind";
import { DesktopApprovals, DesktopLauncher, desktopPlan } from "./desktop-launch";
import { createDockerCli } from "./docker-cli";
import { DockerSetup, INSTALL_DOCS, LICENSE_URL, realSetupDeps } from "./docker-setup";
import { Sandbox, type AppStatus } from "./sandbox";
import { sourceFiles } from "./sync";

// Electron wiring for running the apps the team built (sandbox.ts) and for getting Docker ready
// (docker-setup.ts). The window names a project and a product; the main process finds the product in the
// project's folder and decides everything else.

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_BODY = 100_000;

export function registerSandboxIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null): Sandbox {
  const base = () => app.getPath("userData");
  const send = (channel: string, message: unknown) => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send(channel, message);
  };
  const emit = (projectId: string, productId: string, status: AppStatus) => {
    const host = rememberAppHost(projectId, productId, status.state === "running" ? status.port : null);
    send("team:app-event", { projectId, productId, host, status: publicStatus(status) });
  };
  const docker = createDockerCli();
  const sandbox = new Sandbox({
    docker,
    dirFor: (projectId, productId) => path.join(base(), "sandbox", projectId, crypto.createHash("sha256").update(productId).digest("hex").slice(0, 16)),
    emit,
  });
  // Desktop apps run on this computer with the user's own permissions, only after a confirmation.
  const env = () => providerEnv(toolEnvironment.env());
  const desktop = new DesktopLauncher({
    approvals: new DesktopApprovals(path.join(base(), "desktop-launch-approvals.json")),
    emit: (projectId, productId, status) => send("team:app-event", { projectId, productId, host: null, status: publicStatus(status) }),
    killTree,
    spawn: (step, cwd) => {
      if (step.command === "exe") return spawn(step.args[0]!, [], { cwd, env: env(), stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
      const npm = findBinary("npm", env());
      if (!npm) throw new Error("npm is not installed on this computer, so the app's start script cannot run.");
      return spawnTool({ bin: npm, args: step.args, cwd, env: env() });
    },
  });
  // Docker, step by step on the user's click. When it becomes ready, the preview and the engine's checks use it
  // without a restart (the engine finds its command sandbox again).
  const setup = new DockerSetup(realSetupDeps({ check: () => sandbox.dockerState(), tempDir: () => path.join(app.getPath("temp"), "orqestra-docker-setup") }));
  setup.onChange((view) => send("docker:event", view));
  setup.onReady(() => resetCommandSandbox());

  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  const target = (raw: unknown, any = false) => {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    const workspace = projectWorkspace(base(), v.projectId);
    const product = findProducts(workspace).find((p) => p.id === v.productId && (any || p.kind === "app"));
    if (!product) throw new Error("This app is no longer in the project folder.");
    const kind: AppKind = isAppKind(v.kind) ? v.kind : product.appKind ?? "web";
    return { projectId: v.projectId, product, workspace, kind };
  };
  const folderOf = (workspace: string, product: Product) => (product.folder ? path.join(workspace, ...product.folder.split("/")) : workspace);
  const readIn = (workspace: string, product: Product) => (rel: string) => {
    try {
      const full = inside(workspace, product.folder ? `${product.folder}/${rel}` : rel);
      return fs.statSync(full).size < 400_000 ? fs.readFileSync(full, "utf8") : null;
    } catch {
      return null;
    }
  };

  ipcMain.handle("team:app-docker", (event) => {
    guard(event);
    return sandbox.dockerState();
  });
  ipcMain.handle("team:app-status", (event, projectId: unknown) => {
    guard(event);
    if (typeof projectId !== "string" || !ID.test(projectId)) throw new Error("Invalid project id.");
    const out: Record<string, { host: string | null; status: ReturnType<typeof publicStatus> }> = {};
    for (const [productId, status] of Object.entries(sandbox.status(projectId))) {
      out[productId] = { host: rememberAppHost(projectId, productId, status.state === "running" ? status.port : null), status: publicStatus(status) };
    }
    for (const [productId, status] of Object.entries(desktop.status(projectId))) {
      if (status.state !== "stopped" || !out[productId]) out[productId] = { host: null, status: publicStatus(status) };
    }
    return out;
  });
  ipcMain.handle("team:app-start", (event, raw: unknown) => {
    guard(event);
    const { projectId, product, workspace, kind } = target(raw);
    if (kind === "mobile-native" || kind === "unknown") throw new Error(kind === "unknown" ? "Choose what kind of app this is first." : "This app runs on a phone or an emulator, not in the preview.");
    if (kind === "desktop") {
      const folder = folderOf(workspace, product);
      const files = sourceFiles(folder);
      let pkg: unknown = null;
      if (files.includes("package.json")) {
        try { pkg = JSON.parse(readIn(workspace, product)("package.json") ?? "null"); } catch { throw new Error("package.json is not valid JSON."); }
      }
      return desktop.launch(projectId, product.id, desktopPlan(folder, pkg, files), (raw as { confirmed?: unknown }).confirmed);
    }
    void sandbox.start(projectId, product, workspace, scriptOrder(kind));
    return { state: "started", host: rememberAppHost(projectId, product.id, null) };
  });
  ipcMain.handle("team:app-sync", (event, raw: unknown) => {
    guard(event);
    const { projectId, product, workspace } = target(raw);
    return sandbox.sync(projectId, product, workspace);
  });
  ipcMain.handle("team:app-stop", async (event, raw: unknown) => {
    guard(event);
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || !ID.test(v.projectId) || typeof v.productId !== "string" || v.productId.length > 200) throw new Error("Invalid app.");
    if (desktop.running(v.projectId, v.productId)) desktop.stop(v.projectId, v.productId);
    await sandbox.stop(v.projectId, v.productId);
    return true;
  });
  ipcMain.handle("team:app-stop-project", async (event, projectId: unknown) => {
    guard(event);
    if (typeof projectId !== "string" || !ID.test(projectId)) throw new Error("Invalid project.");
    desktop.stopProject(projectId);
    await sandbox.stopProject(projectId);
    return true;
  });
  // An API's routes, read from its OpenAPI file or its code (nothing runs).
  ipcMain.handle("team:app-routes", (event, raw: unknown) => {
    guard(event);
    const { product, workspace } = target(raw);
    return findRoutes(sourceFiles(folderOf(workspace, product)), readIn(workspace, product));
  });
  // The endpoint tester: one request to the app's own port on this computer's loopback address, nothing else.
  ipcMain.handle("team:app-request", async (event, raw: unknown) => {
    guard(event);
    const v = (raw ?? {}) as Record<string, unknown>;
    const { projectId, product } = target(raw);
    const port = sandbox.status(projectId)[product.id]?.port;
    if (!port) throw new Error("Start the app first.");
    const { url, method } = endpointUrl(port, v);
    const body = typeof v.body === "string" ? v.body.slice(0, MAX_BODY) : "";
    const headers: Record<string, string> = { accept: "application/json, text/plain, */*" };
    if (body && method !== "GET") headers["content-type"] = "application/json";
    const started = Date.now();
    try {
      const res = await fetch(url, { method, headers, ...(body && method !== "GET" ? { body } : {}), redirect: "manual", signal: AbortSignal.timeout(20_000) });
      const text = await res.text();
      return { status: res.status, statusText: res.statusText, type: res.headers.get("content-type") ?? "", location: res.headers.get("location"), body: text.slice(0, MAX_BODY), truncated: text.length > MAX_BODY, ms: Date.now() - started };
    } catch (error) {
      throw new Error(`The app did not answer: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  });
  // "Open in browser": the running app's own address on this computer.
  ipcMain.handle("team:app-open-browser", async (event, raw: unknown) => {
    guard(event);
    const { projectId, product } = target(raw);
    const port = sandbox.status(projectId)[product.id]?.port;
    if (!port) throw new Error("Start the app first.");
    await shell.openExternal(`http://127.0.0.1:${port}/`);
    return true;
  });

  ipcMain.handle("docker:status", (event) => {
    guard(event);
    return setup.check();
  });
  ipcMain.handle("docker:start", (event) => {
    guard(event);
    return setup.start();
  });
  ipcMain.handle("docker:install", (event) => {
    guard(event);
    return setup.install();
  });
  // Docker's own pages only: its terms, and its install page for this system.
  ipcMain.handle("docker:open-page", async (event, which: unknown) => {
    guard(event);
    const url = which === "license" ? LICENSE_URL : INSTALL_DOCS[process.platform] ?? INSTALL_DOCS.linux!;
    await shell.openExternal(url);
    return true;
  });

  // Leftovers from a crash are removed at start, and nothing keeps running after the app quits.
  void sandbox.cleanup();
  // Quitting is not held up (an update restarts the app this way): the containers are removed at once,
  // within a few seconds at most, and only when an app was started.
  app.on("will-quit", () => { sandbox.stopAllNow(); desktop.stopAll(); });
  return sandbox;
}

// The port is the app's address on this computer's loopback (shown for APIs); never anything secret.
function publicStatus(status: AppStatus) {
  return { state: status.state, message: status.message, startedAt: status.startedAt, port: status.state === "running" ? status.port : null, log: status.log.slice(-120) };
}
