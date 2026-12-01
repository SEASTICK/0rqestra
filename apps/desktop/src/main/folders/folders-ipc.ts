import os from "node:os";
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { FolderChoices } from "./local-folders";

// One list of this computer's folders for every in-app folder menu (Add repository, Work in a
// folder, linking a checkout, where clones go). Other parts add the folders they already know.
const knownSources: (() => string[])[] = [];
export function addKnownFolders(source: () => string[]): void {
  knownSources.push(source);
}
export const folderChoices = new FolderChoices({
  home: os.homedir(),
  known: () => knownSources.flatMap((s) => {
    try {
      return s();
    } catch {
      return [];
    }
  }),
});

export function registerFolderIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null): void {
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Not allowed.");
  };
  ipcMain.handle("folders:list", (event, kind: unknown) => {
    guard(event);
    return kind === "roots" ? folderChoices.roots() : folderChoices.list();
  });
  // "Other folder…": the system's folder dialog, only for a folder the menu does not list.
  ipcMain.handle("folders:browse", async (event, title: unknown) => {
    guard(event);
    const window = getWindow();
    const options = { title: typeof title === "string" && title.length < 120 ? title : "Choose a folder", properties: ["openDirectory" as const, "createDirectory" as const] };
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const chosen = result.filePaths[0];
    if (result.canceled || !chosen) return null;
    return folderChoices.register(chosen);
  });
}
