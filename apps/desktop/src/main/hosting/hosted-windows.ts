// Hosted projects seen inside Orqestra: in a window of its own or in the preview panel, for the project's members only
// (docs/hosting-plan.md, section 10).
//
// The page is the project's own code, often made by another member's agents, so its window is a browser's and nothing more: it has no preload
// and no way to the app, and it loads nothing from this computer or the network it is on (hostedPageMayLoad). What it saves is kept for each person and
// project.

import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";
import { BrowserWindow, session, WebContentsView, type Rectangle, type Session, type WebContents } from "electron";
import { hostedPageMayLoad, hostedPermission, isDevToolsShortcut, SECURE_WEB_PREFERENCES } from "../security";
import { openDoor, type Door } from "./door";
import { HostedConnection, type HostedConnectionOptions } from "./hosted-connection";

export interface HostedWindowsOptions extends HostedConnectionOptions {
  userId: () => string | null;
  icon?: string;
  // How often to look whether the same person is still signed in.
  watchMs?: number;
}

const MAX_PLAYERS = 8;

// One way in to one project: its door and the session with the key to it. A window and the preview panel of the same project share it,
// because cookies go by host and not by port: a second door would replace the first one's key.
interface Way { door: Door; ses: Session }
// The preview panel. `at` is where in the app's window, in that window's own pixels; null while something there covers it. It has no
// page (`view`) while the project is open in its own window.
interface Panel { id: string; user: string; owner: string; project: string; in: BrowserWindow; at: Rectangle | null; view: WebContentsView | null; end: () => void }

export class HostedWindows {
  private connection: { user: string; to: HostedConnection } | null = null;
  private readonly windows = new Map<string, Promise<BrowserWindow>>();
  private readonly origins = new WeakMap<WebContents, string>();
  private readonly ways = new Map<string, { made: Promise<Way>; users: number }>();
  private panel: Panel | null = null;

  constructor(private readonly o: HostedWindowsOptions) {}

  // Shows a project (`owner`: whose hosting it is), in the window it already has or in a new one. `another` opens one more
  // player for testing multiplayer: the first free number, with cookies and saved data of its own (and the same again next
  // time, so a player can leave and come back). To the hosting it is still the signed-in person.
  async show(owner: string, project: string, name: string, another = false): Promise<void> {
    const user = this.o.userId();
    if (!user) throw new Error("Sign in to use hosting.");
    const first = `${user}/${owner}/${project}`;
    let id = first;
    let title = name;
    if (another) {
      let player = 2;
      while (this.windows.has(`${first}#${player}`)) player++;
      if (player > MAX_PLAYERS) throw new Error(`At most ${MAX_PLAYERS} players can be open at once.`);
      id = `${first}#${player}`;
      title = `${name} (player ${player})`;
    }
    let made = this.windows.get(id);
    if (!made) {
      made = this.make(id, user, title, owner, project);
      this.windows.set(id, made);
      made.catch(() => this.forget(id));
      // One person, one page of it: with two, a game that knows its players would have them take each other's place.
      if (this.panel?.id === id) this.empty(this.panel);
    }
    const window = await made;
    if (window.isMinimized()) window.restore();
    window.focus();
  }

  // For main.ts, which lets no page go anywhere: whether one of these windows may, or null when it is another page.
  mayGo(contents: WebContents, url: string, mainFrame: boolean): boolean | null {
    const origin = this.origins.get(contents);
    return origin === undefined ? null : hostedPageMayLoad(url, origin, mainFrame);
  }

  closeAll(): void {
    this.closePanel();
    for (const made of this.windows.values()) made.then((window) => window.destroy(), () => undefined);
  }

  // Shows a project over a part of the app's window: the same page as in its own window, with no preload and no way to the app.
  async showPanel(parent: BrowserWindow, owner: string, project: string, at: Rectangle | null): Promise<void> {
    const user = this.o.userId();
    if (!user) throw new Error("Sign in to use hosting.");
    const id = `${user}/${owner}/${project}`;
    if (this.panel?.id === id) return this.movePanel(at);
    this.closePanel();
    const watch = setInterval(() => {
      if (this.o.userId() !== user) this.closePanel();
    }, this.o.watchMs ?? 1_000);
    // A reload of the app's window would leave the page lying over the new one.
    const gone = () => this.closePanel();
    parent.webContents.once("did-navigate", gone);
    const end = () => {
      clearInterval(watch);
      if (!parent.isDestroyed()) parent.webContents.removeListener("did-navigate", gone);
    };
    const panel: Panel = { id, user, owner, project, in: parent, at, view: null, end };
    this.panel = panel;
    try {
      await this.fill(panel);
    } catch (error) {
      if (this.panel === panel) this.closePanel();
      throw error;
    }
  }

  // Gives the panel its page, unless the project is in a window of its own or the panel is no longer wanted.
  private async fill(panel: Panel): Promise<void> {
    const wanted = () => this.panel === panel && !panel.view && !this.windows.has(panel.id) && this.o.userId() === panel.user;
    if (!wanted()) return;
    const { door, ses } = await this.enter(panel.id, panel.user, panel.owner, panel.project);
    if (!wanted()) return this.leave(panel.id);
    const view = new WebContentsView({ webPreferences: { ...SECURE_WEB_PREFERENCES, session: ses, safeDialogs: true } });
    this.dress(view.webContents, door.origin);
    panel.in.contentView.addChildView(view);
    panel.view = view;
    this.movePanel(panel.at);
    view.webContents.loadURL(`${door.origin}/`).catch(() => undefined);
  }

  private empty(panel: Panel): void {
    const view = panel.view;
    if (!view) return;
    panel.view = null;
    if (!panel.in.isDestroyed()) panel.in.contentView.removeChildView(view);
    // A view's page is not closed with its window: without this it keeps running.
    view.webContents.close();
    this.leave(panel.id);
  }

  movePanel(at: Rectangle | null): void {
    const panel = this.panel;
    if (!panel) return;
    panel.at = at;
    if (!panel.view) return;
    panel.view.setVisible(at !== null);
    if (!at) return;
    // The app's own zoom changes how large its pixels are.
    const zoom = panel.in.webContents.getZoomFactor();
    panel.view.setBounds({ x: Math.round(at.x * zoom), y: Math.round(at.y * zoom), width: Math.round(at.width * zoom), height: Math.round(at.height * zoom) });
  }

  reloadPanel(): void {
    this.panel?.view?.webContents.reloadIgnoringCache();
  }

  closePanel(): void {
    const panel = this.panel;
    if (!panel) return;
    this.panel = null;
    panel.end();
    this.empty(panel);
  }

  // A window of its own is gone, or never came: the panel shows the project again.
  private forget(id: string): void {
    this.windows.delete(id);
    if (this.panel?.id === id) this.fill(this.panel).catch(() => undefined);
  }

  private async enter(id: string, user: string, owner: string, project: string): Promise<Way> {
    let way = this.ways.get(id);
    if (!way) {
      way = { made: this.open(id, user, owner, project), users: 0 };
      this.ways.set(id, way);
    }
    way.users++;
    try {
      return await way.made;
    } catch (error) {
      if (this.ways.get(id) === way) this.ways.delete(id);
      throw error;
    }
  }

  private leave(id: string): void {
    const way = this.ways.get(id);
    if (!way || --way.users > 0) return;
    this.ways.delete(id);
    way.made.then(({ door }) => door.close(), () => undefined);
    if (this.ways.size === 0) this.connection?.to.close();
  }

  private async open(id: string, user: string, owner: string, project: string): Promise<Way> {
    const door = await openDoor(id, () => this.reach(user, owner, project));
    try {
      const { origin, key } = door;
      const ses = session.fromPartition(`persist:hosted-${createHash("sha256").update(id).digest("hex").slice(0, 32)}`);
      ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !hostedPageMayLoad(d.url, origin, d.resourceType === "mainFrame") }));
      ses.setPermissionRequestHandler((_page, permission, done, d) => done(hostedPermission(permission, d.requestingUrl, origin)));
      ses.setPermissionCheckHandler((_page, permission, from) => hostedPermission(permission, from, origin));
      await ses.cookies.set({ url: origin, name: key.name, value: key.value, httpOnly: true, sameSite: "strict" });
      return { door, ses };
    } catch (error) {
      door.close();
      throw error;
    }
  }

  // What every page of a hosted project gets, in a window of its own or in the preview panel.
  private dress(page: WebContents, origin: string): void {
    this.origins.set(page, origin);
    // The page cannot hold its place open.
    page.on("will-prevent-unload", (event) => event.preventDefault());
    // A link to another page of the project opens here. There is no window for anything else.
    page.setWindowOpenHandler(({ url }) => {
      if (hostedPageMayLoad(url, origin, true)) page.loadURL(url).catch(() => undefined);
      return { action: "deny" };
    });
    page.on("before-input-event", (event, input) => {
      const reload = input.type === "keyDown" && (input.key === "F5" || ((input.control || input.meta) && input.key.toLowerCase() === "r"));
      if (!reload && !isDevToolsShortcut(input)) return;
      event.preventDefault();
      if (reload) page.reload();
      else page.toggleDevTools();
    });
  }

  // All windows share the connection of the person who is signed in. Another person gets a new one, and the first one's windows get none.
  private async reach(user: string, owner: string, project: string): Promise<Duplex> {
    if (this.o.userId() !== user) throw new Error("not_signed_in");
    if (this.connection?.user !== user) {
      this.connection?.to.close();
      this.connection = { user, to: new HostedConnection(this.o) };
    }
    return this.connection.to.open(owner, project);
  }

  private async make(id: string, user: string, name: string, owner: string, project: string): Promise<BrowserWindow> {
    const { door, ses } = await this.enter(id, user, owner, project);
    try {
      const window = new BrowserWindow({ width: 1280, height: 800, title: name, ...(this.o.icon ? { icon: this.o.icon } : {}), webPreferences: { ...SECURE_WEB_PREFERENCES, session: ses, safeDialogs: true } });
      const page = window.webContents;
      // The title says which project this is, whatever the page would like to be called.
      window.on("page-title-updated", (event) => event.preventDefault());
      this.dress(page, door.origin);
      const watch = setInterval(() => {
        if (this.o.userId() !== user) window.destroy();
      }, this.o.watchMs ?? 1_000);
      window.on("closed", () => {
        clearInterval(watch);
        this.forget(id);
        this.leave(id);
      });
      page.loadURL(`${door.origin}/`).catch(() => undefined);
      return window;
    } catch (error) {
      this.leave(id);
      throw error;
    }
  }
}
