import fs from "node:fs";
import path from "node:path";
import { app, ipcMain, safeStorage, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { projectWorkspace } from "../team/workspace";
import { CanvasClient, canvasBase, DEFAULT_CANVAS, validToken } from "./canvas";

// "Add from Canvas": the person's Canvas address and access token, kept on this computer only. The token
// is encrypted with the system's key store (safeStorage); where that is not available it is kept for this
// session only and never written to disk. It never reaches the window, an agent or a log.

const PROJECT_ID = /^[A-Za-z0-9_-]{1,80}$/;

interface Saved { base: string; token: string }

export function registerCanvasIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null, folderFor: (projectId: string) => string | null): void {
  const file = () => path.join(app.getPath("userData"), "canvas.json");
  let session: Saved | null = null;
  let name: string | null = null;
  const load = (): Saved | null => {
    if (session) return session;
    try {
      const v = JSON.parse(fs.readFileSync(file(), "utf8")) as { base?: string; token?: string };
      if (!v.base || !v.token || !safeStorage.isEncryptionAvailable()) return null;
      session = { base: canvasBase(v.base), token: safeStorage.decryptString(Buffer.from(v.token, "base64")) };
      return session;
    } catch {
      return null;
    }
  };
  const client = () => {
    const s = load();
    if (!s) throw new Error("Connect Canvas first.");
    return new CanvasClient(s.base, s.token);
  };
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  const status = () => {
    const s = load();
    return { connected: Boolean(s), base: s?.base ?? null, name, defaultBase: DEFAULT_CANVAS, keptOnDisk: safeStorage.isEncryptionAvailable() };
  };

  ipcMain.handle("canvas:status", (event) => {
    guard(event);
    return status();
  });
  ipcMain.handle("canvas:connect", async (event, rawBase: unknown, rawToken: unknown) => {
    guard(event);
    const base = canvasBase(rawBase);
    const token = validToken(rawToken);
    const me = await new CanvasClient(base, token).me();
    session = { base, token };
    name = me.name;
    if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(file(), JSON.stringify({ base, token: safeStorage.encryptString(token).toString("base64") }), { mode: 0o600 });
    }
    return status();
  });
  ipcMain.handle("canvas:disconnect", (event) => {
    guard(event);
    session = null;
    name = null;
    fs.rmSync(file(), { force: true });
    return status();
  });
  ipcMain.handle("canvas:courses", async (event) => {
    guard(event);
    return client().courses();
  });
  ipcMain.handle("canvas:items", async (event, courseId: unknown) => {
    guard(event);
    return client().items(courseId);
  });
  ipcMain.handle("canvas:download", async (event, projectId: unknown, courseId: unknown, courseName: unknown, keys: unknown) => {
    guard(event);
    if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) throw new Error("Unknown project.");
    if (typeof courseId !== "number" || !Number.isInteger(courseId)) throw new Error("Choose a course.");
    if (!Array.isArray(keys) || !keys.length || keys.length > 500 || !keys.every((k) => typeof k === "string" && /^(file|assignment):\d{1,15}$/.test(k))) throw new Error("Choose the files to add.");
    // The project's own folder when it has one that allows changes, else its workspace in the app.
    const target = folderFor(projectId) ?? projectWorkspace(app.getPath("userData"), projectId);
    fs.mkdirSync(target, { recursive: true });
    const send = (done: number, total: number, current: string) => {
      const w = getWindow();
      if (w && !w.isDestroyed()) w.webContents.send("canvas:progress", { projectId, done, total, current });
    };
    const result = await client().download(courseId, typeof courseName === "string" ? courseName : `course-${courseId}`, keys as string[], target, send);
    return { ...result, target };
  });
}
