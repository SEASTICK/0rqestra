// Electron for the browser. The desktop app is split in two: the main process (Node) answers the window's
// requests over IPC, and the preload script gives the window `window.orqestra`. The web app runs both
// halves in the same page: this module is the IPC between them, plus browser versions of the few
// Electron services the main process uses (paths, clipboard, links, notifications).
//
// Features that need the computer itself (running programs, local folders, the OS key store) are not
// faked: their handlers either answer that they are desktop only, or are not registered at all.
import { Buffer } from "./buffer";
import { EventEmitter } from "./events";
import { ensureDir } from "./vfs";

type Handler = (event: IpcEvent, ...args: unknown[]) => unknown;
type Listener = (event: { sender: unknown }, ...args: unknown[]) => void;

const handlers = new Map<string, Handler>();
const mainListeners = new Map<string, Set<(event: IpcEvent, ...args: unknown[]) => void>>();
const rendererListeners = new Map<string, Set<Listener>>();

const WEB_CONTENTS_ID = 1;
const PAGE_URL = typeof location === "undefined" ? "web://orqestra/" : location.href;

const frame = { frameTreeNodeId: 1, url: PAGE_URL };
// The page's webContents. Main-process code checks `window.webContents === event.sender`, so the window
// below and every IPC event share this one object.
const sender = {
  id: WEB_CONTENTS_ID,
  mainFrame: frame,
  session: { webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } },
  isDestroyed: () => false,
  send: (channel: string, ...args: unknown[]) => toRenderer(channel, ...args),
  on: (): unknown => sender,
  once: (): unknown => sender,
  setWindowOpenHandler() {},
  getZoomLevel: () => 0,
  setZoomLevel() {},
  toggleDevTools() {},
  executeJavaScript: () => Promise.resolve(undefined),
  printToPDF: (): Promise<never> => Promise.reject(new Error("Saving as PDF needs the Orqestra desktop app.")),
};

export interface IpcEvent {
  sender: typeof sender;
  senderFrame: typeof frame;
  returnValue?: unknown;
}

const event = (): IpcEvent => ({ sender, senderFrame: frame });

// A structured clone between the halves, as Electron does: the window never shares objects with "main".
function copy<T>(value: T): T {
  if (value === undefined) return value;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

const debug = (): boolean => {
  try {
    return localStorage.getItem("orqestra.debug-ipc") === "1";
  } catch {
    return false;
  }
};

function toRenderer(channel: string, ...args: unknown[]): void {
  if (debug()) console.debug(`[ipc] main -> page ${channel}`, JSON.stringify(args).slice(0, 300));
  const listeners = rendererListeners.get(channel);
  if (!listeners) return;
  const copied = args.map(copy);
  queueMicrotask(() => {
    for (const listener of [...listeners]) {
      try {
        listener({ sender: null }, ...copied);
      } catch (error) {
        console.error(`Listener for ${channel} failed`, error);
      }
    }
  });
}

interface IpcMainLike {
  handle(channel: string, handler: Handler): void;
  handleOnce(channel: string, handler: Handler): void;
  removeHandler(channel: string): void;
  on(channel: string, listener: (event: IpcEvent, ...args: unknown[]) => void): IpcMainLike;
  removeAllListeners(channel?: string): void;
}
interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  sendSync(channel: string, ...args: unknown[]): unknown;
  on(channel: string, listener: Listener): IpcRendererLike;
  once(channel: string, listener: Listener): IpcRendererLike;
  removeListener(channel: string, listener: Listener): IpcRendererLike;
  off(channel: string, listener: Listener): IpcRendererLike;
  removeAllListeners(channel?: string): IpcRendererLike;
}

export const ipcMain: IpcMainLike = {
  handle(channel: string, handler: Handler): void {
    if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
    handlers.set(channel, handler);
  },
  handleOnce(channel: string, handler: Handler): void {
    ipcMain.handle(channel, (e, ...args) => {
      handlers.delete(channel);
      return handler(e, ...args);
    });
  },
  removeHandler(channel: string): void {
    handlers.delete(channel);
  },
  on(channel: string, listener: (event: IpcEvent, ...args: unknown[]) => void): typeof ipcMain {
    if (!mainListeners.has(channel)) mainListeners.set(channel, new Set());
    mainListeners.get(channel)!.add(listener);
    return ipcMain;
  },
  removeAllListeners(channel?: string): void {
    if (channel) mainListeners.delete(channel);
    else mainListeners.clear();
  },
};

// Channels whose feature needs the desktop app. The window gets a clear answer instead of a missing handler.
export const DESKTOP_ONLY = { unavailable: "desktop", message: "This needs the Orqestra desktop app." } as const;

export const ipcRenderer: IpcRendererLike = {
  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    if (debug()) console.debug(`[ipc] page -> main ${channel}`, JSON.stringify(args).slice(0, 300));
    const handler = handlers.get(channel);
    if (!handler) {
      console.warn(`[web] No handler for ${channel}; it is desktop only.`);
      throw new Error(`${DESKTOP_ONLY.message} (${channel})`);
    }
    return copy(await handler(event(), ...args.map(copy)));
  },
  send(channel: string, ...args: unknown[]): void {
    for (const listener of mainListeners.get(channel) ?? []) listener(event(), ...args.map(copy));
  },
  sendSync(channel: string, ...args: unknown[]): unknown {
    const e = event();
    for (const listener of mainListeners.get(channel) ?? []) listener(e, ...args.map(copy));
    return copy(e.returnValue);
  },
  on(channel: string, listener: Listener): typeof ipcRenderer {
    if (!rendererListeners.has(channel)) rendererListeners.set(channel, new Set());
    rendererListeners.get(channel)!.add(listener);
    return ipcRenderer;
  },
  once(channel: string, listener: Listener): typeof ipcRenderer {
    const wrapped: Listener = (e, ...args) => {
      ipcRenderer.removeListener(channel, wrapped);
      listener(e, ...args);
    };
    return ipcRenderer.on(channel, wrapped);
  },
  removeListener(channel: string, listener: Listener): typeof ipcRenderer {
    rendererListeners.get(channel)?.delete(listener);
    return ipcRenderer;
  },
  off(channel: string, listener: Listener): typeof ipcRenderer {
    return ipcRenderer.removeListener(channel, listener);
  },
  removeAllListeners(channel?: string): typeof ipcRenderer {
    if (channel) rendererListeners.delete(channel);
    else rendererListeners.clear();
    return ipcRenderer;
  },
};

export const contextBridge = {
  exposeInMainWorld(name: string, api: unknown): void {
    (globalThis as Record<string, unknown>)[name] = api;
  },
};

export const webUtils = {
  getPathForFile: (): string => "",
};

// The web app's folders, inside its own virtual file system (shims/vfs.ts).
const PATHS: Record<string, string> = {
  userData: "/web/userData",
  appData: "/web/appData",
  home: "/web/home",
  temp: "/web/tmp",
  documents: "/web/home/Documents",
  downloads: "/web/home/Downloads",
  desktop: "/web/home/Desktop",
  logs: "/web/userData/logs",
  sessionData: "/web/userData",
  exe: "/web/app",
};
for (const dir of Object.values(PATHS)) ensureDir(dir);

class App extends EventEmitter {
  isPackaged = true;
  name = "Orqestra";
  getPath(name: string): string {
    return PATHS[name] ?? `/web/${name}`;
  }
  getAppPath(): string {
    return "/web/app";
  }
  getVersion(): string {
    return (globalThis as { __ORQESTRA_WEB__?: { version?: string } }).__ORQESTRA_WEB__?.version ?? "web";
  }
  getName(): string {
    return this.name;
  }
  getLocale(): string {
    return navigator.language || "en-US";
  }
  isReady(): boolean {
    return true;
  }
  whenReady(): Promise<void> {
    return Promise.resolve();
  }
  quit(): void {}
  exit(): void {}
  relaunch(): void {
    location.reload();
  }
  focus(): void {}
  setAppUserModelId(): void {}
  enableSandbox(): void {}
  requestSingleInstanceLock(): boolean {
    return true;
  }
  setAsDefaultProtocolClient(): boolean {
    return false;
  }
}
export const app = new App();

// The one window: this page.
export class BrowserWindow extends EventEmitter {
  static getAllWindows(): BrowserWindow[] {
    return [mainWindow];
  }
  static getFocusedWindow(): BrowserWindow {
    return mainWindow;
  }
  static fromWebContents(): BrowserWindow {
    return mainWindow;
  }
  webContents = sender;
  isDestroyed(): boolean {
    return false;
  }
  isMinimized(): boolean {
    return false;
  }
  isFocused(): boolean {
    return typeof document !== "undefined" && document.hasFocus();
  }
  isVisible(): boolean {
    return typeof document === "undefined" || document.visibilityState === "visible";
  }
  show(): void {}
  focus(): void {
    window.focus();
  }
  restore(): void {}
  flashFrame(): void {}
  setProgressBar(): void {}
  removeMenu(): void {}
  loadFile(): Promise<void> {
    return Promise.resolve();
  }
  loadURL(): Promise<void> {
    return Promise.resolve();
  }
  close(): void {}
  destroy(): void {}
}
const mainWindow = new BrowserWindow();
export const webWindow = (): BrowserWindow => mainWindow;

export const shell = {
  openExternal: async (url: string): Promise<void> => {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:" && parsed.protocol !== "mailto:") throw new Error("Only web links can be opened.");
    window.open(parsed.href, "_blank", "noopener,noreferrer");
  },
  openPath: async (): Promise<string> => "Opening files on the computer needs the Orqestra desktop app.",
  showItemInFolder: (): void => {},
  beep: (): void => {},
};

export const clipboard = {
  writeText: (text: string): void => {
    void navigator.clipboard?.writeText(String(text)).catch(() => undefined);
  },
  readText: (): string => "",
  write: (data: { text?: string }): void => {
    if (data?.text) clipboard.writeText(data.text);
  },
  read: (): string => "",
  readImage: () => nativeImage.createEmpty(),
  availableFormats: (): string[] => [],
};

export const dialog = {
  showMessageBox: async (_window: unknown, options?: { message?: string; detail?: string; buttons?: string[] }) => {
    const opts = (options ?? _window) as { message?: string; detail?: string; buttons?: string[] };
    const yes = window.confirm([opts.message, opts.detail].filter(Boolean).join("\n\n"));
    return { response: yes ? 0 : (opts.buttons?.length ?? 2) - 1, checkboxChecked: false };
  },
  showOpenDialog: async () => ({ canceled: true, filePaths: [] as string[] }),
  showSaveDialog: async () => ({ canceled: true, filePath: undefined as string | undefined }),
  showErrorBox: (title: string, content: string): void => window.alert(`${title}\n\n${content}`),
};

// The session token is kept like any web app keeps one: in this browser's storage for this site. The
// desktop app encrypts it with the operating system's key store instead.
export const safeStorage = {
  isEncryptionAvailable: (): boolean => true,
  encryptString: (text: string): Buffer => Buffer.from(String(text), "utf8"),
  decryptString: (data: Uint8Array): string => Buffer.from(data).toString("utf8"),
  getSelectedStorageBackend: (): string => "web",
};

export const nativeImage = {
  createEmpty: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0), toDataURL: () => "", getSize: () => ({ width: 0, height: 0 }) }),
  createFromPath: () => nativeImage.createEmpty(),
  createFromBuffer: () => nativeImage.createEmpty(),
  createFromDataURL: () => nativeImage.createEmpty(),
};

class PowerMonitor extends EventEmitter {
  getSystemIdleTime(): number {
    return 0;
  }
  getSystemIdleState(): string {
    return "active";
  }
}
export const powerMonitor = new PowerMonitor();

export class Notification extends EventEmitter {
  static isSupported(): boolean {
    return typeof window !== "undefined" && "Notification" in window;
  }
  constructor(private readonly options: { title?: string; body?: string; silent?: boolean }) {
    super();
  }
  show(): void {
    if (!Notification.isSupported() || window.Notification.permission !== "granted") return;
    const n = new window.Notification(this.options.title ?? "Orqestra", { body: this.options.body ?? "", silent: this.options.silent === true });
    n.onclick = () => {
      window.focus();
      this.emit("click");
    };
  }
  close(): void {}
}

export const net = {
  fetch: (url: string, init?: RequestInit): Promise<Response> => fetch(url, init),
  isOnline: (): boolean => navigator.onLine,
};
export const session = {
  defaultSession: {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
    protocol: { handle() {} },
  },
};
export const protocol = { registerSchemesAsPrivileged() {}, handle() {}, unhandle() {} };
export const Menu = { setApplicationMenu() {}, buildFromTemplate: () => ({ popup() {} }) };
export class ClipboardItem {}
export type IpcMainEvent = IpcEvent;
export type IpcMainInvokeEvent = IpcEvent;

export default {
  ipcMain, ipcRenderer, contextBridge, webUtils, app, BrowserWindow, shell, clipboard, dialog, safeStorage, nativeImage, powerMonitor,
  Notification, net, session, protocol, Menu, ClipboardItem,
};
