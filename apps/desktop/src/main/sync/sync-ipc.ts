// IPC for account sync (account-sync.ts). The window reports its projects for the account it has bound its
// storage to; the engine syncs only when that is the account signed in here, so one account's projects are
// never sent with another account's session.

import path from "node:path";
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { AccountSync, type SyncRpc, type SyncStatus } from "./account-sync";
import type { WindowProject } from "./sync-items";

export interface SyncWiring {
  engine: AccountSync;
  // Call when the signed-in account may have changed.
  accountChanged: () => void;
}

export function registerSyncIpc(
  isTrusted: (event: IpcMainInvokeEvent) => boolean,
  getWindow: () => BrowserWindow | null,
  deps: { rpc: SyncRpc; signedInUser: () => string | null; dir?: string },
): SyncWiring {
  const send = (channel: string, message: unknown) => {
    const window = getWindow();
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, message);
  };
  const engine = new AccountSync({
    rpc: deps.rpc,
    dir: deps.dir ?? path.join(app.getPath("userData"), "sync"),
    emit: (gen, items) => send("sync:remote", { gen, items }),
    onStatus: (status: SyncStatus) => send("sync:status", status),
  });
  // The account the window's storage belongs to (it says so with each report).
  let windowUser: string | null = null;
  const reconcile = () => {
    const user = deps.signedInUser();
    engine.start(user && user === windowUser ? user : null);
  };
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  ipcMain.handle("sync:attach", (event, userId: unknown) => {
    guard(event);
    windowUser = typeof userId === "string" && userId ? userId : null;
    reconcile();
    return { ...engine.attach(), status: engine.current };
  });
  ipcMain.handle("sync:local", (event, payload: unknown) => {
    guard(event);
    const p = payload as { userId?: unknown; gen?: unknown; projects?: unknown } | null;
    if (!p || typeof p.userId !== "string" || p.userId !== windowUser || typeof p.gen !== "number" || !Array.isArray(p.projects)) return false;
    reconcile();
    if (engine.current.userId !== p.userId) return false;
    engine.local(p.gen, p.projects.filter(isProject));
    return true;
  });
  ipcMain.handle("sync:now", async (event) => {
    guard(event);
    reconcile();
    await engine.syncNow();
    return engine.current;
  });
  return { engine, accountChanged: reconcile };
}

function isProject(value: unknown): value is WindowProject {
  const p = value as WindowProject | null;
  return Boolean(p && typeof p === "object" && typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.messages));
}
