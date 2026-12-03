import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { app, clipboard, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { kimiSignInMarker } from "../providers/text-cli";
import { findBinary, killTree, providerEnv, spawnTool } from "../providers/process";
import { toolEnvironment } from "../providers/tool-env";
import type { AdapterSet } from "../providers/types";
import { AccountsService, parseKind, parseProvider } from "./accounts-service";
import { installScript, signInCommand } from "./commands";
import { openTerminalWindow, startInstallerProcess } from "./terminal";

// Electron wiring for AI accounts. Every request is accepted only from the app's own window, and
// carries at most a provider id and a command kind, both checked against fixed lists. The window
// never chooses a program, a path, an argument, or text that is run.

export function registerAccountsIpc(
  isTrusted: (event: IpcMainInvokeEvent) => boolean,
  getWindow: () => BrowserWindow | null,
  adapters: AdapterSet,
  invalidate: () => void,
): AccountsService {
  // Installers and sign-in get the same cleaned environment as the tools: no API keys.
  const env = () => providerEnv(toolEnvironment.env());
  const service = new AccountsService({
    adapters,
    refreshPath: () => toolEnvironment.refresh(),
    invalidate,
    startInstaller: (provider) => startInstallerProcess(installScript(provider, process.platform), env()),
    openTerminal: process.platform === "win32" || process.platform === "darwin" ? (request) => openTerminalWindow(request, env()) : null,
    cwd: () => {
      const dir = path.join(app.getPath("userData"), "chat-workspace");
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    },
    emit: (accounts) => {
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("accounts:event", { accounts });
    },
    killTree,
    // Only Kimi needs the mark: the others leave their own sign-in on disk.
    signInMarker: (provider) => (provider === "kimi" ? kimiSignInMarker(app.getPath("userData")) : null),
    // The tool's own sign-in, hidden: the card shows the page and code it prints. Fixed arguments only. Python
    // tools (Kimi) hold back what they print while it goes to a pipe, so they are told not to.
    startSignIn: (provider) => {
      const command = signInCommand(provider);
      const bin = command ? findBinary(command.tool, toolEnvironment.env()) : null;
      if (!command || !bin) return null;
      return spawnTool({ bin, args: command.args, cwd: os.homedir(), env: { ...env(), NO_COLOR: "1", PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" } });
    },
    // Only links the service took from the tool's output, on the provider's own sites, reach this.
    openUrl: (url) => { if (/^https:\/\//.test(url)) void shell.openExternal(url); },
  });
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  ipcMain.handle("accounts:status", async (event, refresh: unknown) => {
    guard(event);
    return refresh === false ? service.view() : service.refresh();
  });
  ipcMain.handle("accounts:install", (event, provider: unknown) => {
    guard(event);
    return service.install(provider);
  });
  ipcMain.handle("accounts:sign-in", (event, provider: unknown) => {
    guard(event);
    return service.signIn(provider);
  });
  ipcMain.handle("accounts:open-terminal", (event, provider: unknown, kind: unknown) => {
    guard(event);
    return service.openTerminal(provider, kind);
  });
  ipcMain.handle("accounts:open-sign-in-page", (event, provider: unknown) => {
    guard(event);
    return service.openSignInPage(provider);
  });
  ipcMain.handle("accounts:sign-in-code", (event, provider: unknown, code: unknown) => {
    guard(event);
    return service.sendSignInCode(provider, code);
  });
  ipcMain.handle("accounts:cancel", (event, provider: unknown) => {
    guard(event);
    return service.cancel(provider);
  });
  ipcMain.handle("accounts:test", (event, provider: unknown) => {
    guard(event);
    return service.test(provider);
  });
  // Copies an official command for the user to paste into a terminal themselves.
  ipcMain.handle("accounts:copy", (event, provider: unknown, kind: unknown) => {
    guard(event);
    const id = parseProvider(provider);
    const which = parseKind(kind);
    const view = service.view().find((a) => a.provider === id)!;
    clipboard.writeText(which === "install" ? view.commands.install : view.commands.signIn);
    return true;
  });
  app.on("before-quit", () => service.stopAll());
  return service;
}
