import path from "node:path";
import { app, ipcMain, safeStorage, type IpcMainInvokeEvent } from "electron";
import { ConnectionService, ConnectionStore } from "./store";

// Electron wiring for Add AI. Requests come only from the app's window. A key arrives once, when the user
// types it, and is encrypted before it is written; nothing here ever sends a key back to the window.

export function createConnectionService(): ConnectionService {
  const store = new ConnectionStore(path.join(app.getPath("userData"), "connections"), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  });
  store.ensureWritten();
  return new ConnectionService(store);
}

export function registerConnectionsIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, service: ConnectionService, changed: () => void): void {
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  ipcMain.handle("connections:catalog", (event) => {
    guard(event);
    return { catalog: service.catalog(), platform: process.platform };
  });
  ipcMain.handle("connections:list", (event) => {
    guard(event);
    return service.list();
  });
  ipcMain.handle("connections:save", (event, input: unknown) => {
    guard(event);
    const view = service.save((input ?? {}) as Parameters<ConnectionService["save"]>[0]);
    changed();
    return view;
  });
  ipcMain.handle("connections:remove", (event, id: unknown) => {
    guard(event);
    const removed = service.remove(id);
    changed();
    return removed;
  });
  ipcMain.handle("connections:test", async (event, id: unknown, model: unknown) => {
    guard(event);
    const result = await service.test(id, model);
    changed();
    return result;
  });
  ipcMain.handle("connections:discover", (event, input: unknown) => {
    guard(event);
    return service.discover((input ?? {}) as Parameters<ConnectionService["discover"]>[0]);
  });
}
