import os from "node:os";
import { ipcMain, type IpcMainInvokeEvent } from "electron";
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

export function registerFolderIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean): void {
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Not allowed.");
  };
  ipcMain.handle("folders:list", (event, kind: unknown) => {
    guard(event);
    return kind === "roots" ? folderChoices.roots() : kind === "places" ? folderChoices.places() : folderChoices.list();
  });
  // Browsing inside the app: the folders in one folder (by id).
  ipcMain.handle("folders:open", (event, id: unknown) => {
    guard(event);
    return folderChoices.childrenOf(id);
  });
}
