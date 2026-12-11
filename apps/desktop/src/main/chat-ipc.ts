import type { SharedContext } from "./teams/multiplayer/shared-orchestration";
import type { ProjectDecisions } from "./team/communication";
import crypto from "node:crypto";
import type { Advisor } from "./orqestra-ai/complexity-advisor";
import fs from "node:fs";
import path from "node:path";
import { app, clipboard, dialog, ipcMain, nativeImage, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { ReplyNotifications } from "./notifications";
import type { IntelligentRouter } from "./intelligent-routing";
import { ChatService } from "./chat-service";
import { AttachmentStore, LIMITS } from "./attachments";
import { ChatLibrary } from "./chat-library";
import { fileUrls, windowsFileNames } from "./clipboard-files";
import { inside, listFiles, projectWorkspace } from "./team/workspace";
import { ClaudeCodeAdapter } from "./providers/claude-code";
import { CodexAdapter } from "./providers/codex";
import { GeminiAdapter } from "./providers/gemini";
import { COPILOT, KIMI, kimiSignInMarker, TextCliAdapter } from "./providers/text-cli";
import type { AdapterSet } from "./providers/types";
import { toolEnvironment } from "./providers/tool-env";
import { DirectApprovals } from "./access/direct-approvals";
import { sharedLimits, recordLimits } from "./providers/limits-store";

// The usage windows the tools last reported (shown in the sidebar).
export const limitsStore = sharedLimits;

// Electron wiring for the chat: three request channels from the window and one event channel
// back to it. Each request is accepted only from the app's own window (isTrusted).

let service: ChatService | null = null;

export function createAdapters(): AdapterSet & { claude: ClaudeCodeAdapter; codex: CodexAdapter; gemini: GeminiAdapter; copilot: TextCliAdapter; kimi: TextCliAdapter } {
  limitsStore.persistTo(path.join(app.getPath("userData"), "usage-limits.json"));
  return {
    claude: recordLimits(new ClaudeCodeAdapter({ settingsDir: path.join(app.getPath("userData"), "provider-settings") }), limitsStore),
    codex: recordLimits(new CodexAdapter(), limitsStore),
    gemini: recordLimits(new GeminiAdapter(), limitsStore),
    // Text-answering tools on the person's own GitHub and Kimi accounts. Whether a chat worked is remembered here.
    copilot: recordLimits(new TextCliAdapter(COPILOT, { stateFile: path.join(app.getPath("userData"), "text-cli-state.json") }), limitsStore),
    kimi: recordLimits(new TextCliAdapter(KIMI, { stateFile: path.join(app.getPath("userData"), "text-cli-state.json"), signInMarker: kimiSignInMarker(app.getPath("userData")) }), limitsStore),
  };
}

// Commands and Chrome for working directly, and web search, as the person allowed them. Commands and Chrome are
// kept only in memory (a restart asks again); "Always allow" web search is kept per project until revoked in Settings.
let directApprovals = new DirectApprovals();

// Work directly: which folder of a project allows changes (main/access), set in main.ts once access is wired.
let workFolder: (projectId: string) => string | null = () => null;
export function setWorkFolder(fn: (projectId: string) => string | null): void {
  workFolder = fn;
}

export function registerChatIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null, adapters: AdapterSet = createAdapters(), teamNow: (projectId: string) => string | null = () => null, notifications?: ReplyNotifications, router?: IntelligentRouter, advisor?: Advisor | null, projectDecisions?: ProjectDecisions, loadOrchestration?: (projectId: string) => Promise<SharedContext | null>): ChatService {
  // An empty folder that is the working directory of every chat. The tools get no tools in a
  // chat, but if one ever looked around, there is nothing here to find.
  const cwd = () => {
    const dir = path.join(app.getPath("userData"), "chat-workspace");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const store = new AttachmentStore(path.join(app.getPath("userData"), "attachments"));
  store.prune();
  service = new ChatService(adapters, cwd, Date.now, teamNow, (id) => store.get(id), (id) => workFolder(id), router, advisor ?? null, projectDecisions, loadOrchestration);
  const standingFile = path.join(app.getPath("userData"), "web-search-approvals.json");
  directApprovals = new DirectApprovals(Date.now, {
    load: () => { try { const v = JSON.parse(fs.readFileSync(standingFile, "utf8")) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; } },
    save: (ids) => fs.writeFileSync(standingFile, JSON.stringify(ids), { mode: 0o600 }),
  });
  service.useDirectApprovals(directApprovals);
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  // The PATH is read from the registry at start and on every forced check (providers/tool-env.ts).
  const firstPath = toolEnvironment.refresh();
  ipcMain.handle("chat:providers", async (event, refresh: unknown) => {
    guard(event);
    await firstPath;
    if (refresh === true) await toolEnvironment.refresh();
    return limitsStore.merge(await service!.providers(refresh === true));
  });
  ipcMain.handle("chat:send", async (event, payload: unknown) => {
    guard(event);
    await firstPath;
    await service!.providers(false);
    const sender = event.sender;
    const notify = (payload as { notifyOnCompletion?: unknown } | null)?.notifyOnCompletion === true ? notifications?.watch() : undefined;
    return service!.start(payload, (requestId, chatEvent) => {
      const window = getWindow();
      if (window && !window.isDestroyed() && window.webContents === sender && !sender.isDestroyed()) {
        sender.send("chat:event", { requestId, event: chatEvent });
        notify?.(chatEvent);
      }
    });
  });
  // A file or image the user added to a message: its bytes, checked and kept here (attachments.ts).
  ipcMain.handle("chat:attach", (event, payload: unknown) => {
    guard(event);
    return store.add(payload);
  });
  // Paste: what the browser part could not see on the clipboard. Files copied in Explorer, Finder or a file
  // manager first; otherwise a picture (a screenshot, or "Copy image" in another app). Each one goes through
  // store.add like a picked file, so its content decides what it is and the size limits apply.
  ipcMain.handle("chat:paste", async (event) => {
    guard(event);
    const items = await clipboard.read().catch(() => []);
    const raw = (format: string) => `electron application/osclipboard;format="${format}"`;
    // The first entry of a type that one of the items carries, as bytes (null when none has it).
    const bytes = async (type: string): Promise<Uint8Array | null> => {
      for (const item of items) {
        try {
          const blob = (await item.getType(type)) as Blob;
          if (blob && typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
        } catch {
          /* this item does not have it */
        }
      }
      return null;
    };
    const asText = (b: Uint8Array | null) => (b ? Buffer.from(b).toString("utf8") : "");
    const files = process.platform === "win32"
      ? windowsFileNames(await bytes(raw("FileNameW")))
      : fileUrls(asText(await bytes("text/uri-list")) || asText(await bytes(raw(process.platform === "darwin" ? "public.file-url" : "text/uri-list"))));
    const kept: unknown[] = [];
    const errors: string[] = [];
    for (const file of files) {
      const name = path.basename(file);
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) throw new Error("Folders cannot be attached.");
        if (stat.size > LIMITS.pdf) throw new Error("The file is too large.");
        kept.push(store.add({ name, data: new Uint8Array(fs.readFileSync(file)) }));
      } catch (error) {
        errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!files.length) {
      const type = items.flatMap((i) => i.types).find((t) => /^image\/(png|jpeg|gif|webp)$/.test(t));
      const data = type ? await bytes(type) : null;
      if (data && data.length) {
        try {
          const meta = store.add({ name: "Pasted image.png", data });
          const image = nativeImage.createFromBuffer(Buffer.from(data));
          const size = image.getSize();
          const scale = Math.min(1, 160 / Math.max(size.width, size.height, 1));
          kept.push({ ...meta, thumb: image.isEmpty() ? null : image.resize({ width: Math.max(1, Math.round(size.width * scale)) }).toDataURL() });
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
    }
    return { kept, errors };
  });
  // A picture the user added, shown big (the window keeps only a small copy).
  ipcMain.handle("chat:attachment-image", (event, id: unknown) => {
    guard(event);
    const a = store.get(id);
    if (!a || a.kind !== "image") return null;
    return `data:${a.mediaType};base64,${fs.readFileSync(a.path).toString("base64")}`;
  });
  // A picture the agent made or looked at while working directly (a screenshot, for example), shown in the
  // chat. Only image files inside the project's own folders, never through a link (inside()).
  ipcMain.handle("chat:work-image", (event, projectId: unknown, rel: unknown, big: unknown) => {
    guard(event);
    if (typeof projectId !== "string" || typeof rel !== "string" || !/\.(png|jpe?g|gif|webp)$/i.test(rel)) return null;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) return null;
    // The folder it works in, then the team's own folder for the project (reports the team wrote).
    const folders = [workFolder(projectId), projectWorkspace(app.getPath("userData"), projectId)].filter((f): f is string => Boolean(f));
    const clean = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    const file = folders.map((folder) => { try { const f = inside(folder, clean); return fs.statSync(f).isFile() ? f : null; } catch { return null; } }).find(Boolean);
    if (!file) return null;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 15_000_000) return null;
      const image = nativeImage.createFromPath(file);
      if (image.isEmpty()) return null;
      if (big === true) return image.toDataURL();
      const size = image.getSize();
      const scale = Math.min(1, 240 / Math.max(size.width, size.height, 1));
      return image.resize({ width: Math.max(1, Math.round(size.width * scale)) }).toDataURL();
    } catch {
      return null;
    }
  });
  // The + menu: the project's files, and one of them attached like a file the user picked. Only files inside
  // the project's folder, never through a link (workspace.ts inside()).
  ipcMain.handle("chat:project-files", (event, projectId: unknown) => {
    guard(event);
    if (typeof projectId !== "string") throw new Error("Invalid project id.");
    return listFiles(projectWorkspace(app.getPath("userData"), projectId), 200);
  });
  ipcMain.handle("chat:attach-project-file", (event, payload: unknown) => {
    guard(event);
    const v = (payload ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || typeof v.path !== "string") throw new Error("Invalid file.");
    const file = inside(projectWorkspace(app.getPath("userData"), v.projectId), v.path);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > LIMITS.pdf) throw new Error("This file cannot be attached.");
    return store.add({ name: v.path.split("/").pop(), data: new Uint8Array(fs.readFileSync(file)) });
  });
  // Import chat: the user picks a data export from Claude or ChatGPT (the zip as emailed, or conversations.json) in the
  // system's file picker; it is read here and kept only while the dialog is open. The window gets the list, the
  // search results and the chosen chats, never a path.
  const libraries = new Map<string, ChatLibrary>();
  const library = (token: unknown): ChatLibrary => {
    const found = typeof token === "string" ? libraries.get(token) : undefined;
    if (!found) throw new Error("Choose the file again.");
    return found;
  };
  ipcMain.handle("chat:library-open", async (event) => {
    guard(event);
    const window = getWindow();
    const options = { title: "Choose your data export from Claude or ChatGPT", properties: ["openFile" as const], filters: [{ name: "Data export", extensions: ["zip", "json"] }, { name: "All files", extensions: ["*"] }] };
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    const size = fs.statSync(file).size;
    if (size > 1_000_000_000) throw new Error("The file is too large for 0rqestra (over 1 GB).");
    const lib = ChatLibrary.fromFile(fs.readFileSync(file), path.basename(file));
    libraries.clear();
    const token = crypto.randomUUID();
    libraries.set(token, lib);
    return { token, source: lib.source, items: lib.list() };
  });
  ipcMain.handle("chat:library-search", (event, token: unknown, query: unknown) => {
    guard(event);
    return library(token).search(query);
  });
  ipcMain.handle("chat:library-pick", (event, token: unknown, ids: unknown) => {
    guard(event);
    return library(token).pick(ids);
  });
  ipcMain.handle("chat:library-close", (event, token: unknown) => {
    guard(event);
    if (typeof token === "string") libraries.delete(token);
    return true;
  });
  // Export a chat: the system's save dialog, then the Markdown the window made. The window never names a
  // path; only a file name is suggested.
  ipcMain.handle("chat:export", async (event, payload: unknown) => {
    guard(event);
    const v = (payload ?? {}) as Record<string, unknown>;
    if (typeof v.text !== "string" || v.text.length > 20_000_000) throw new Error("Nothing to export.");
    const name = typeof v.name === "string" ? [...v.name].map((c) => (c < " " || '\\/:*?"<>|'.includes(c) ? " " : c)).join("").slice(0, 80) || "Chat.md" : "Chat.md";
    const window = getWindow();
    const options = { title: "Export chat", defaultPath: path.join(app.getPath("documents"), name), filters: [{ name: "Markdown", extensions: ["md"] }] };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    fs.writeFileSync(result.filePath, v.text, "utf8");
    return result.filePath;
  });
  // Copy a code block from the chat.
  ipcMain.handle("chat:copy", (event, text: unknown) => {
    guard(event);
    if (typeof text !== "string" || text.length > 1_000_000) return false;
    clipboard.writeText(text);
    return true;
  });
  // A link in a reply opens in the user's own browser, and only when it is a web address.
  ipcMain.handle("chat:open-link", async (event, raw: unknown) => {
    guard(event);
    const url = safeWebUrl(raw);
    if (!url) return false;
    await shell.openExternal(url);
    return true;
  });
  // Allow / Deny for commands and Chrome (direct-approvals.ts): the window asks, main keeps and checks the answer.
  const readNeeds = (v: unknown) => ({ commands: (v as { commands?: unknown } | null)?.commands === true, browser: (v as { browser?: unknown } | null)?.browser === true, web: (v as { web?: unknown } | null)?.web === true });
  const projectOk = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id);
  ipcMain.handle("chat:allow-direct", (event, projectId: unknown, needs: unknown, scope: unknown, requestId: unknown) => {
    guard(event);
    if (!projectOk(projectId)) return false;
    if (scope !== "standing" && (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(requestId))) return false;
    directApprovals.allow(projectId, readNeeds(needs), scope === "standing" ? "standing" : "once", typeof requestId === "string" ? requestId : undefined);
    return true;
  });
  ipcMain.handle("chat:revoke-direct", (event, projectId: unknown, what: unknown) => {
    guard(event);
    if (!projectOk(projectId)) return false;
    directApprovals.revoke(projectId, readNeeds(what));
    return true;
  });
  // The answer to a question a running reply waits on (web search): Allow, Always allow (this project) or Deny.
  ipcMain.handle("chat:answer-permission", (event, projectId: unknown, requestId: unknown, answer: unknown) => {
    guard(event);
    if (!projectOk(projectId) || typeof requestId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) return false;
    if (answer !== "once" && answer !== "standing" && answer !== "deny") return false;
    return directApprovals.answer(projectId, requestId, answer);
  });
  // Settings: the projects where web search is always allowed, so each can be revoked.
  ipcMain.handle("chat:standing-access", (event) => {
    guard(event);
    return { web: directApprovals.standingWeb() };
  });
  ipcMain.handle("chat:stop", (event, requestId: unknown) => {
    guard(event);
    return service!.stop(requestId);
  });
  // Nothing keeps running in the background after the app quits.
  app.on("before-quit", () => service?.stopAll());
  return service;
}

export function safeWebUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2000 || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
}
