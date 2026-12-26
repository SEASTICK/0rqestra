import { EventEmitter } from "node:events";
import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import { HostedWindows } from "./hosted-windows";

// What the window is made of and when it goes; the page inside it is run in a real Electron window by tools/lifecycle-window.
type Handler = (...a: never[]) => unknown;
interface FakeSession { partition: string; cookies: { set: (c: { name: string; value: string }) => Promise<void> }; set: Record<string, unknown>[]; handlers: Record<string, Handler> }
interface FakeWindow extends EventEmitter { options: { webPreferences: Record<string, unknown> }; webContents: EventEmitter & { loaded: string[]; opens: Handler }; destroyed: boolean; focused: number; destroy(): void }
const made = vi.hoisted(() => ({ windows: [] as unknown[], sessions: [] as unknown[], views: [] as unknown[] }));
const windows = made.windows as FakeWindow[];
const sessions = made.sessions as FakeSession[];
interface FakeView { options: { webPreferences: Record<string, unknown> }; webContents: EventEmitter & { loaded: string[]; reloads: number; closed: boolean }; bounds: unknown; visible: boolean }
const views = made.views as FakeView[];

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class BrowserWindow extends Emitter {
    destroyed = false;
    focused = 0;
    webContents = Object.assign(new Emitter(), {
      loaded: [] as string[],
      opens: null as unknown,
      loadURL(url: string) { this.loaded.push(url); return Promise.resolve(); },
      setWindowOpenHandler(h: unknown) { this.opens = h; },
    });
    constructor(readonly options: unknown) { super(); made.windows.push(this); }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    focus() { this.focused++; }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.emit("closed"); } }
  }
  const session = {
    fromPartition(partition: string) {
      const s = {
        partition, set: [] as unknown[], handlers: {} as Record<string, unknown>,
        cookies: { set: (c: unknown) => (s.set.push(c), Promise.resolve()) },
        webRequest: { onBeforeRequest: (h: unknown) => (s.handlers.request = h) },
        setPermissionRequestHandler: (h: unknown) => (s.handlers.ask = h),
        setPermissionCheckHandler: (h: unknown) => (s.handlers.check = h),
      };
      made.sessions.push(s);
      return s;
    },
  };
  class WebContentsView {
    visible = true;
    bounds: unknown = null;
    webContents = Object.assign(new Emitter(), {
      loaded: [] as string[],
      reloads: 0,
      closed: false,
      loadURL(url: string) { this.loaded.push(url); return Promise.resolve(); },
      setWindowOpenHandler() {},
      reloadIgnoringCache() { this.reloads++; },
      close() { this.closed = true; },
    });
    constructor(readonly options: unknown) { made.views.push(this); }
    setBounds(bounds: unknown) { this.bounds = bounds; }
    setVisible(visible: boolean) { this.visible = visible; }
  }
  return { BrowserWindow, session, WebContentsView };
});

const OWNER = "00000000-0000-4000-8000-0000000000aa";
let user: string | null;
let hosted: HostedWindows;
beforeEach(() => {
  windows.length = sessions.length = views.length = 0;
  user = "me";
  hosted = new HostedWindows({ url: "ws://127.0.0.1:9/v1/hosting", getToken: async () => null, userId: () => user, watchMs: 10 });
});
afterEach(() => hosted.closeAll());

describe("the window of a hosted project", () => {
  it("is a browser's window and nothing more, let in through its own door", async () => {
    await hosted.show(OWNER, "game", "Flight game");
    const [w, s] = [windows[0]!, sessions[0]!];
    const prefs = w.options.webPreferences;
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, session: s });
    expect(prefs).not.toHaveProperty("preload");
    expect(w.options).toMatchObject({ title: "Flight game" });
    const [origin] = w.webContents.loaded;
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(s.set).toEqual([{ url: origin!.slice(0, -1), name: "orq_door", value: expect.any(String) as string, httpOnly: true, sameSite: "strict" }]);
    // The door is real, and closed to everyone without the key.
    expect(await new Promise((r) => http.get(origin!, (res) => (res.resume(), r(res.statusCode))))).toBe(403);
    const cancel = (url: string, resourceType: string) => new Promise((r) => void s.handlers.request!({ url, resourceType } as never, ((x: { cancel: boolean }) => r(x.cancel)) as never));
    expect(await Promise.all([cancel(origin!, "mainFrame"), cancel("https://example.com/", "mainFrame"), cancel("https://example.com/", "script"), cancel("http://192.168.1.1/", "image")])).toEqual([false, true, false, true]);
    expect(s.handlers.check!(null as never, "pointerLock" as never, origin as never)).toBe(true);
    expect(await new Promise((r) => void s.handlers.ask!(null as never, "media" as never, r as never, { requestingUrl: origin } as never))).toBe(false);
    // Where it may go, for the app's own rule that no page goes anywhere.
    const page = w.webContents as unknown as WebContents;
    expect([hosted.mayGo(page, `${origin}lobby`, true), hosted.mayGo(page, "https://example.com/", true), hosted.mayGo({} as WebContents, origin!, true)]).toEqual([true, false, null]);
    expect(w.webContents.opens({ url: `${origin}room/2` } as never)).toEqual({ action: "deny" });
    expect(w.webContents.opens({ url: "https://example.com/" } as never)).toEqual({ action: "deny" });
    expect(w.webContents.loaded).toEqual([origin, `${origin}room/2`]);
    // The page can neither hold the window open nor name it.
    for (const [on, event] of [[w.webContents, "will-prevent-unload"], [w, "page-title-updated"]] as const) {
      const e = { preventDefault: vi.fn() };
      on.emit(event, e, "Orqestra");
      expect(e.preventDefault, event).toHaveBeenCalledOnce();
    }
  });

  it("opens more players for testing, each with its own saved data and door, and a number that left is used again", async () => {
    await hosted.show(OWNER, "game", "Game");
    await hosted.show(OWNER, "game", "Game", true);
    await hosted.show(OWNER, "game", "Game", true);
    expect(windows.map((w) => (w.options as unknown as { title: string }).title)).toEqual(["Game", "Game (player 2)", "Game (player 3)"]);
    expect(new Set(sessions.map((s) => s.partition)).size).toBe(3);
    expect(new Set(windows.map((w) => w.webContents.loaded[0])).size).toBe(3);
    expect(new Set(sessions.map((s) => s.set[0]!.value)).size).toBe(3);
    windows[1]!.destroy();
    await hosted.show(OWNER, "game", "Game", true);
    expect(sessions[3]!.partition).toBe(sessions[1]!.partition);
    for (let i = 4; i <= 8; i++) await hosted.show(OWNER, "game", "Game", true);
    await expect(hosted.show(OWNER, "game", "Game", true)).rejects.toThrow("At most 8 players");
  });

  it("is one for each project, however often it is opened, with what it saved kept apart", async () => {
    await Promise.all([hosted.show(OWNER, "game", "Game"), hosted.show(OWNER, "game", "Game"), hosted.show(OWNER, "shop", "Shop")]);
    expect(windows).toHaveLength(2);
    expect(windows[0]!.focused).toBe(2);
    windows[0]!.destroy();
    await hosted.show(OWNER, "game", "Game");
    expect(windows).toHaveLength(3);
    const [game, shop, again] = sessions.map((s) => s.partition);
    expect(again).toBe(game);
    expect(shop).not.toBe(game);
    expect(game).toMatch(/^persist:hosted-[0-9a-f]{32}$/);
    // Another person on this computer has a browser session of their own.
    user = "someone else";
    await hosted.show(OWNER, "game", "Game");
    expect(sessions.at(-1)!.partition).not.toBe(game);
  });

  it("closes when the person signs out or another one signs in, and with the app", async () => {
    await hosted.show(OWNER, "game", "Game");
    const door = windows[0]!.webContents.loaded[0]!;
    user = null;
    await expect.poll(() => windows[0]!.destroyed).toBe(true);
    await expect(new Promise((r, no) => http.get(door, r).on("error", no))).rejects.toThrow(/ECONNREFUSED/);
    await expect(hosted.show(OWNER, "game", "Game")).rejects.toThrow("Sign in");
    user = "me";
    await hosted.show(OWNER, "game", "Game");
    hosted.closeAll();
    await expect.poll(() => windows[1]!.destroyed).toBe(true);
  });

  it("never lets one person's window use another's connection, however quickly they change", async () => {
    const sockets: { url: string; closed: boolean }[] = [];
    const createSocket = (url: string) => {
      const socket = { url, closed: false, readyState: 0, addEventListener: () => undefined, send: () => undefined, close: () => (socket.closed = true) };
      sockets.push(socket);
      return socket as never;
    };
    hosted = new HostedWindows({ url: "ws://127.0.0.1:9/v1/hosting", getToken: async () => user, userId: () => user, watchMs: 60_000, createSocket });
    const ask = (n: number) => new Promise<string>((resolve) => {
      const headers = { cookie: `orq_door=${sessions[n]!.set[0]!.value as string}` };
      http.get(windows[n]!.webContents.loaded[0]!, { headers }, (res) => { let body = ""; res.on("data", (d: Buffer) => (body += d.toString())).on("end", () => resolve(body)); }).on("error", (e) => resolve(e.message));
    });
    await hosted.show(OWNER, "game", "Game");
    void ask(0);
    await expect.poll(() => sockets.length).toBe(1);
    // Another one signs in, and the first one's window has not been closed yet.
    user = "someone else";
    await hosted.show(OWNER, "game", "Game");
    void ask(1);
    await expect.poll(() => sockets.map((s) => s.closed)).toEqual([true, false]);
    expect(await ask(0)).toContain("Sign in");
    expect(sockets).toHaveLength(2);
  });
});

describe("the app in the preview panel", () => {
  const at = { x: 10, y: 20, width: 300, height: 200 };
  const appWindow = () => {
    const children: unknown[] = [];
    return {
      children, isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), { getZoomFactor: () => 1.5 }),
      contentView: { addChildView: (v: unknown) => void children.push(v), removeChildView: (v: unknown) => void children.splice(children.indexOf(v), 1) },
    };
  };
  const status = (url: string) => new Promise((done, failed) => http.get(url, (res) => (res.resume(), done(res.statusCode))).on("error", failed));

  it("is a locked page over the panel, scaled with the app's zoom, hidden while covered and gone when closed", async () => {
    const app = appWindow();
    await hosted.showPanel(app as never, OWNER, "game", at);
    const view = views[0]!;
    expect(view.options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, session: sessions[0] });
    expect(view.options.webPreferences).not.toHaveProperty("preload");
    expect(app.children).toEqual([view]);
    expect(view.bounds).toEqual({ x: 15, y: 30, width: 450, height: 300 });
    const origin = view.webContents.loaded[0]!;
    expect(hosted.mayGo(view.webContents as unknown as WebContents, "https://example.com/", true)).toBe(false);
    hosted.movePanel(null);
    expect(view.visible).toBe(false);
    hosted.reloadPanel();
    expect(view.webContents.reloads).toBe(1);
    hosted.closePanel();
    expect(app.children).toEqual([]);
    expect(view.webContents.closed).toBe(true);
    await expect.poll(() => status(origin).catch(() => "closed")).toBe("closed");
  });

  it("steps aside while the project's own window is open, with the same way in, and comes back when it closes", async () => {
    const app = appWindow();
    await hosted.showPanel(app as never, OWNER, "game", at);
    const origin = views[0]!.webContents.loaded[0]!;
    await hosted.show(OWNER, "game", "Game");
    expect([views[0]!.webContents.closed, app.children.length]).toEqual([true, 0]);
    expect(windows[0]!.webContents.loaded).toEqual([origin]);
    await hosted.showPanel(app as never, OWNER, "game", at);
    expect(views).toHaveLength(1);
    windows[0]!.destroy();
    await expect.poll(() => views[1]?.webContents.loaded).toEqual([origin]);
    expect(app.children).toEqual([views[1]]);
    expect(sessions).toHaveLength(1);
    expect(await status(origin)).toBe(403);
    hosted.closePanel();
    await expect.poll(() => status(origin).catch(() => "closed")).toBe("closed");
  });

  it("stays beside an extra player, which has saved data of its own", async () => {
    const app = appWindow();
    await hosted.showPanel(app as never, OWNER, "game", at);
    await hosted.show(OWNER, "game", "Game", true);
    expect([views[0]!.webContents.closed, app.children.length]).toEqual([false, 1]);
    expect(sessions[1]!.partition).not.toBe(sessions[0]!.partition);
  });

  it("goes when the app's window is reloaded or the person signs out", async () => {
    const app = appWindow();
    await hosted.showPanel(app as never, OWNER, "game", at);
    app.webContents.emit("did-navigate");
    expect(views[0]!.webContents.closed).toBe(true);
    await hosted.showPanel(app as never, OWNER, "game", at);
    user = null;
    await expect.poll(() => views[1]!.webContents.closed).toBe(true);
    await expect(hosted.showPanel(app as never, OWNER, "game", at)).rejects.toThrow("Sign in");
  });
});
