import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { folderChoices } from "../folders/folders-ipc";
import { PROJECT_ID, type LocationInput } from "./registry";
import type { Workspaces } from "./index";

// Electron wiring for Universal Workspace. Requests come only from the app's window, and the window
// never sends a local path: a folder (or a mounted server folder) is named by its id from the app's
// folder menu. A server's own address and folder are not paths on this computer and are checked in
// the registry.

export function registerWorkspaceIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, w: Workspaces): void {
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  const project = (raw: unknown) => {
    if (typeof raw !== "string" || !PROJECT_ID.test(raw)) throw new Error("Unknown project.");
    return raw;
  };
  const text = (v: unknown) => (typeof v === "string" ? v : "");

  // Every project the window has gets a workspace configuration (made from what it already had).
  // Returns how many were made now.
  ipcMain.handle("workspace:ensure", (event, ids: unknown) => {
    guard(event);
    if (!Array.isArray(ids)) return 0;
    let made = 0;
    for (const id of ids.slice(0, 500)) {
      if (typeof id !== "string" || !PROJECT_ID.test(id)) continue;
      try {
        if (!w.registry.get(id)) {
          w.resolver.config(id);
          made++;
        }
      } catch {
        /* the next call tries again */
      }
    }
    return made;
  });
  ipcMain.handle("workspace:view", (event, projectId: unknown) => {
    guard(event);
    return w.resolver.view(project(projectId));
  });
  ipcMain.handle("workspace:set-primary", (event, projectId: unknown, locationId: unknown) => {
    guard(event);
    const id = project(projectId);
    w.resolver.config(id);
    w.registry.setPrimary(id, locationId);
    return w.resolver.view(id);
  });
  ipcMain.handle("workspace:remove-location", (event, projectId: unknown, locationId: unknown) => {
    guard(event);
    const id = project(projectId);
    w.resolver.config(id);
    w.registry.remove(id, locationId);
    return w.resolver.view(id);
  });
  // A place for the project's files that is not granted through Computer access: a folder on a server
  // (with its mount on this computer, if any), a network share, or (later) 0rqestra Cloud. Agents get
  // changes in a mounted folder only once it is granted in Computer access.
  ipcMain.handle("workspace:add-location", (event, projectId: unknown, raw: unknown) => {
    guard(event);
    const id = project(projectId);
    const v = (raw ?? {}) as Record<string, unknown>;
    const mount = typeof v.mountChoiceId === "string" && v.mountChoiceId ? folderChoices.resolve(v.mountChoiceId) : null;
    let input: LocationInput;
    if (v.kind === "local") input = { kind: "local", path: folderChoices.resolve(v.choiceId), label: text(v.label) };
    else if (v.kind === "remote") input = { kind: "remote", host: text(v.host).trim(), user: text(v.user).trim() || null, port: v.port == null || v.port === "" ? null : Number(v.port), path: text(v.path).trim(), mountPath: mount, label: text(v.label) };
    else if (v.kind === "network") input = { kind: "network", protocol: v.protocol === "nfs" || v.protocol === "webdav" ? v.protocol : "smb", uri: text(v.uri).trim(), mountPath: mount, label: text(v.label) };
    else if (v.kind === "cloud") throw new Error("0rqestra Cloud is not available yet.");
    else throw new Error("Choose a kind of location.");
    w.resolver.config(id);
    w.registry.upsert(id, input, { primary: v.primary === true });
    return w.resolver.view(id);
  });
  ipcMain.handle("workspace:forget", (event, projectId: unknown) => {
    guard(event);
    w.forget(project(projectId));
    return true;
  });
}
