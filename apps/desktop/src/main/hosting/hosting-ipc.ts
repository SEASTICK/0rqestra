// IPC for hosted projects (hosting-client.ts). The window asks; the main process calls Supabase with the person's session.

import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { hostingProjectFor, type SharedArtifacts } from "./artifacts";
import { Hosting, type HostingBackend, type HostingOptions } from "./hosting-client";

export function registerHostingIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, backend: HostingBackend, options: HostingOptions, artifacts?: Pick<SharedArtifacts, "link">): Hosting {
  const hosting = new Hosting(backend, options);
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  ipcMain.handle("hosting:available", (event) => {
    guard(event);
    return hosting.available();
  });
  ipcMain.handle("hosting:view", (event, projectId: unknown) => {
    guard(event);
    return hosting.view(projectId);
  });
  ipcMain.handle("hosting:request", async (event, projectId: unknown, action: unknown, manual: unknown, shared: unknown) => {
    guard(event);
    const id = await hosting.request(projectId, action, manual, shared);
    // The first deploy of a shared app makes its hosting; the node is linked to it so every member's window opens the same one.
    const node = shared as { sharedProjectId?: string; key?: string } | null;
    if (action === "deploy" && node?.sharedProjectId && node.key && artifacts) await artifacts.link(node.sharedProjectId, node.key, hostingProjectFor(node.sharedProjectId, node.key)).catch(() => undefined);
    return id;
  });
  ipcMain.handle("hosting:access", (event, projectId: unknown, access: unknown, shared: unknown) => {
    guard(event);
    return hosting.setAccess(projectId, access, shared);
  });
  ipcMain.handle("hosting:link", (event, projectId: unknown, minutes: unknown) => {
    guard(event);
    return hosting.link(projectId, minutes);
  });
  ipcMain.handle("hosting:open", (event, projectId: unknown, name: unknown, another: unknown) => {
    guard(event);
    return hosting.open(projectId, name, another);
  });
  // The running app inside the app's window, over the preview panel.
  ipcMain.handle("hosting:panel-show", (event, projectId: unknown, at: unknown) => {
    guard(event);
    return hosting.showPanel(projectId, at);
  });
  ipcMain.handle("hosting:panel-move", (event, at: unknown) => {
    guard(event);
    hosting.movePanel(at);
  });
  ipcMain.handle("hosting:panel-reload", (event) => {
    guard(event);
    hosting.reloadPanel();
  });
  ipcMain.handle("hosting:panel-close", (event) => {
    guard(event);
    hosting.closePanel();
  });
  // Logs: the last lines of a build or of the running application, for the owner and the project's editors.
  ipcMain.handle("hosting:logs", (event, projectId: unknown, kind: unknown, shared: unknown) => {
    guard(event);
    return hosting.logs(projectId, kind, shared);
  });
  // Secrets: names come back, values never. A value is sent once, from the window to Supabase through here, and is not kept or logged.
  ipcMain.handle("hosting:secrets", (event, projectId: unknown, shared: unknown) => {
    guard(event);
    return hosting.secrets(projectId, shared);
  });
  ipcMain.handle("hosting:secret-set", (event, projectId: unknown, name: unknown, value: unknown, shared: unknown) => {
    guard(event);
    return hosting.setSecret(projectId, name, value, shared);
  });
  ipcMain.handle("hosting:secret-delete", (event, projectId: unknown, name: unknown, shared: unknown) => {
    guard(event);
    return hosting.deleteSecret(projectId, name, shared);
  });
  ipcMain.handle("hosting:testers", (event, projectId: unknown) => {
    guard(event);
    return hosting.testers(projectId);
  });
  ipcMain.handle("hosting:tester-set", (event, projectId: unknown, userId: unknown, tester: unknown, name: unknown) => {
    guard(event);
    return hosting.setTester(projectId, userId, tester, name);
  });
  ipcMain.handle("hosting:testing", (event) => {
    guard(event);
    return hosting.testing();
  });
  ipcMain.handle("hosting:testing-open", (event, ownerId: unknown, projectId: unknown) => {
    guard(event);
    return hosting.openTesting(ownerId, projectId);
  });
  ipcMain.handle("hosting:revoke", (event, projectId: unknown) => {
    guard(event);
    return hosting.revoke(projectId);
  });
  return hosting;
}
