import { createHash, randomBytes } from "node:crypto";
import { hostingProjectFor } from "./artifacts";

// Hosted projects, as the window sees them (docs/hosting-plan.md). The window asks; the main process calls Supabase with the
// person's own session, under the tables' row-level security. Nothing here reaches the hosting worker directly: a request is a
// row the worker takes, and what the project is now is a row the worker writes.

export type HostingRpc = "hosting_request" | "hosting_request_shared" | "hosting_set_access" | "hosting_create_link" | "hosting_revoke_all" | "hosting_secret_set" | "hosting_secret_delete" | "hosting_secrets_list" | "hosting_add_tester" | "hosting_remove_tester" | "hosting_testing";
export type HostingTable = "hosting_status" | "hosted_projects" | "hosting_requests" | "hosting_logs" | "hosting_testers";

export interface HostingBackend {
  rpc(fn: HostingRpc, args: Record<string, unknown>): Promise<unknown>;
  select(table: HostingTable, query: string): Promise<unknown[]>;
  // The hosting-open function: a link that opens the project as this person, for the owner and for everyone the project is shared with.
  open(owner: string, project: string): Promise<unknown>;
  userId(): string | null;
}

export const HOSTING_ACTIONS = ["deploy", "stop", "start", "restart", "rollback"] as const;
export type HostingAction = (typeof HOSTING_ACTIONS)[number];
export type HostingAccess = "private" | "shared" | "public";
const STATES = ["not_deployed", "queued", "building", "starting", "running", "updating", "stopped", "failed"];
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;
// The name of a shared app's hosting (artifacts.ts, hostingProjectFor): the shared project's id and the node's key.
const SHARED_APP = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-[0-9a-f]{16}$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The same shape the database accepts for a project's address.
const ADDRESS = /^https:\/\/[a-z0-9.-]{3,200}\/$/;
// The links the window may open: a grant to enter (from the function) or the owner's own short link.
const ENTER = /^https:\/\/[a-z0-9.-]{3,200}\/__orq\/enter\?g=\d{10,16}\.[0-9a-f-]{36}\.[0-9a-f]{64}&next=%2F[A-Za-z0-9._~%-]{0,200}$/;
const LINK = /^https:\/\/[a-z0-9.-]{3,200}\/__orq\/link\?k=[A-Za-z0-9_-]{20,128}$/;

export interface HostingView {
  project: string;
  state: string;
  asleep?: boolean;
  usage?: Record<string, number>;
  version: number | null;
  versions: number[];
  lastError: string | null;
  log: string[];
  url: string | null;
  // It is seen in a window of the app and nowhere else: `url` is null, and there is nothing to share or to copy.
  inApp: boolean;
  access: HostingAccess | null;
  // True for the person who made the project's hosting; others in a shared project only look.
  owned: boolean;
  // Whose hosting it is (the owner's id), which is what opening it asks for.
  ownerId: string;
  // The latest request, so the window can say "Deploy waiting" before the worker has taken it.
  pending: { action: string; status: string; message: string | null } | null;
  updatedAt: string | null;
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// What the database said to a sentence for the window. Never the raw error, which can name tables and functions.
function friendly(error: unknown): Error {
  const m = error instanceof Error ? error.message : String(error);
  const pairs: [RegExp, string][] = [
    [/hosting_off/, "Hosting is not switched on yet."],
    [/hosting_project_busy/, "Another command for this project is still running. Wait until it has finished."],
    [/hosting_busy/, "Wait until your earlier hosting requests have finished."],
    [/view this project but not change it/, "You can view this project but not change it. Ask the owner for editor access."],
    [/not_project_member/, "You are not a member of this project."],
    [/project_deleted/, "This project was deleted."],
    [/unknown_hosted_project/, "Deploy the project first."],
    [/hosting_not_a_member/, "Only a member of that shared project can do that."],
    [/hosting_too_many_links/, "This project already has 20 open links. Revoke some first."],
    [/hosting_testers_off/, "Testers are not switched on for this server yet."],
    [/hosting_not_a_friend/, "Only a friend can be a tester."],
    [/hosting_too_many_testers/, "A project can have 50 testers. Remove one first."],
    [/hosting_bad_ttl/, "A link can last from 5 minutes to 30 days."],
    [/hosting_secret_bad_name/, "That name cannot be used. Use capital letters, digits and _, and not a name that changes how the server runs (PATH, NODE_OPTIONS, *_PROXY and the like)."],
    [/hosting_secret_bad_value/, "A secret needs a value, up to 8 KB."],
    [/hosting_secret_too_many/, "A project can have 50 secrets. Remove one first."],
    [/not_signed_in|JWT|401/, "Sign in to use hosting."],
    [/hosting_in_app/, "Hosted projects are seen inside Orqestra only, by the project's members. There is no link to share."],
  ];
  return new Error(pairs.find(([re]) => re.test(m))?.[1] ?? "Hosting could not do that. Try again in a moment.");
}

// A project someone else asked the signed-in person to try (the Tester role). Opening it shows it, and nothing else of it.
export interface Testing {
  ownerId: string;
  project: string;
  name: string;
  ownerName: string;
}

// The database has no testers until their migration is applied to this backend; to the window that means "not here yet".
const missing = (e: unknown): boolean => /PGRST202|PGRST205|Could not find the (function|table)|does not exist/i.test(e instanceof Error ? e.message : String(e));

export interface PanelPlace { x: number; y: number; width: number; height: number }
export interface HostedPanel {
  show(owner: string, project: string, at: PanelPlace | null): Promise<void>;
  move(at: PanelPlace | null): void;
  reload(): void;
  close(): void;
}

function panelPlace(raw: unknown): PanelPlace {
  const v = (raw ?? {}) as Record<string, unknown>;
  const [x, y, width, height] = [v.x, v.y, v.width, v.height].map((n) => (typeof n === "number" && n >= 0 && n <= 100_000 ? Math.round(n) : null));
  if (x == null || y == null || width == null || height == null) throw new Error("That is no place in the window.");
  return { x, y, width, height };
}

export interface HostingOptions {
  openExternal: (url: string) => Promise<void> | void;
  // Shows a project in a window of the app (hosted-windows.ts). With it, a hosted project has no address on the internet.
  show?: (owner: string, project: string, name: string) => Promise<void>;
  // One more window of the same project, as a separate player (multiplayer testing). Only where `show` is.
  showPlayer?: (owner: string, project: string, name: string) => Promise<void>;
  // The same page inside the app's own window, over the preview panel. Only where `show` is.
  panel?: HostedPanel;
  random?: (n: number) => Buffer;
}

// The worker's figures for a running project: only the known ones, and only real numbers.
function usageOf(u: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of ["cpuPercent", "memoryMb", "memoryLimitMb", "diskMb", "diskLimitMb"]) if (typeof u[k] === "number" && Number.isFinite(u[k]) && (u[k] as number) >= 0) out[k] = u[k] as number;
  return out;
}

export class Hosting {
  constructor(private readonly backend: HostingBackend, private readonly o: HostingOptions) {}

  available(): boolean {
    return this.backend.userId() !== null;
  }

  private project(projectId: unknown): string {
    if (typeof projectId !== "string" || !PROJECT.test(projectId)) throw new Error("This project cannot be hosted.");
    return projectId;
  }

  private me(): string {
    const me = this.backend.userId();
    if (!me) throw new Error("Sign in to use hosting.");
    return me;
  }

  // The project's state as the worker last reported it, with the owner's access setting and the latest request.
  async view(projectId: unknown): Promise<HostingView> {
    const project = this.project(projectId);
    const me = this.me();
    let status: unknown[];
    let requests: unknown[];
    let access: unknown[];
    try {
      [status, requests, access] = await Promise.all([
        this.backend.select("hosting_status", `select=owner_id,status,url,updated_at&project_id=eq.${project}&order=updated_at.desc&limit=5`),
        // A shared app's commands carry the id of whoever deployed it first, so everyone finds the latest by the app's own name; a private project's are the person's own.
        this.backend.select("hosting_requests", `select=action,status,message${SHARED_APP.test(project) ? "" : `&owner_id=eq.${me}`}&project_id=eq.${project}&order=created_at.desc&limit=1`),
        this.backend.select("hosted_projects", `select=owner_id,access&project_id=eq.${project}&limit=5`),
      ]);
    } catch (e) {
      throw friendly(e);
    }
    const rows = status.map(obj);
    const row = rows.find((r) => r.owner_id === me) ?? rows[0] ?? null;
    const owner = typeof row?.owner_id === "string" ? row.owner_id : me;
    const s = obj(row?.status);
    const a = access.map(obj).find((r) => r.owner_id === owner)?.access;
    const req = obj(requests[0]);
    const state = STATES.includes(s.state as string) ? (s.state as string) : "not_deployed";
    return {
      project,
      state,
      version: Number.isInteger(s.version) ? (s.version as number) : null,
      versions: (Array.isArray(s.versions) ? s.versions : []).filter((v): v is number => Number.isInteger(v)).slice(0, 20),
      lastError: text(s.lastError, 300) || null,
      // eslint-disable-next-line no-control-regex
      log: (Array.isArray(s.log) ? s.log : []).slice(-100).map((l) => text(l, 400).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")),
      // Paused for being idle: opening it starts it.
      ...(s.asleep === true ? { asleep: true } : {}),
      ...(s.usage && typeof s.usage === "object" ? { usage: usageOf(obj(s.usage)) } : {}),
      url: !this.o.show && typeof row?.url === "string" && ADDRESS.test(row.url) ? row.url : null,
      inApp: Boolean(this.o.show),
      access: a === "private" || a === "shared" || a === "public" ? a : null,
      owned: owner === me,
      ownerId: owner,
      pending: requests.length ? { action: text(req.action, 20), status: text(req.status, 20), message: text(req.message, 500) || null } : null,
      updatedAt: typeof row?.updated_at === "string" ? row.updated_at.slice(0, 40) : null,
    };
  }

  // Asks the worker to deploy, stop, start, restart or roll back. What to start is set by hand only for a deploy. For a shared app node
  // (`shared`: the project and the node's key) the hosting is the project's, and any editor of the project may ask.
  async request(projectId: unknown, action: unknown, manual?: unknown, shared?: unknown): Promise<string> {
    const project = this.project(projectId);
    const node = shared && typeof shared === "object" ? (shared as { sharedProjectId?: unknown; key?: unknown }) : null;
    if (shared != null && (!node || typeof node.sharedProjectId !== "string" || !UUID.test(node.sharedProjectId) || typeof node.key !== "string" || !/^[0-9a-f]{16}$/.test(node.key))) throw new Error("That is not a shared app of this project.");
    if (node && hostingProjectFor(node.sharedProjectId as string, node.key as string) !== project) throw new Error("That hosting does not belong to this app.");
    if (!HOSTING_ACTIONS.includes(action as HostingAction)) throw new Error("That is not something hosting can do.");
    let m: Record<string, unknown> | null = null;
    if (manual !== undefined && manual !== null) {
      const o = obj(manual);
      const bad = Object.keys(o).some((k) => !["install", "build", "start", "port", "dir", "root"].includes(k)) || Object.entries(o).some(([k, v]) => (k === "port" ? !Number.isInteger(v) : v !== null && (typeof v !== "string" || v.length > 200)));
      if (action !== "deploy" || bad || Object.keys(o).length === 0) throw new Error("Those settings are not valid.");
      m = o;
    }
    let id: unknown;
    try {
      id = node
        ? await this.backend.rpc("hosting_request_shared", { p_shared: node.sharedProjectId, p_project: project, p_action: action, p_manual: m })
        : await this.backend.rpc("hosting_request", { p_project: project, p_action: action, p_manual: m, p_limits: {} });
    } catch (e) {
      throw friendly(e);
    }
    if (typeof id !== "string" || !UUID.test(id)) throw new Error("Hosting could not do that. Try again in a moment.");
    return id;
  }

  async setAccess(projectId: unknown, access: unknown, sharedProject?: unknown): Promise<number> {
    const project = this.project(projectId);
    if (access !== "private" && access !== "shared" && access !== "public") throw new Error("That is not a way to share a project.");
    if (this.o.show && access === "public") throw friendly(new Error("hosting_in_app"));
    if (access === "shared" ? typeof sharedProject !== "string" || !UUID.test(sharedProject) : sharedProject != null) throw new Error("Choose the shared project to open it for.");
    try {
      const epoch = await this.backend.rpc("hosting_set_access", { p_project: project, p_access: access, p_shared: access === "shared" ? sharedProject : null });
      return typeof epoch === "number" ? epoch : 0;
    } catch (e) {
      throw friendly(e);
    }
  }

  // A link anyone can open until it runs out or is revoked. The secret is made here and shown once; the database keeps only its hash.
  async link(projectId: unknown, minutes: unknown): Promise<{ url: string; minutes: number }> {
    const project = this.project(projectId);
    if (this.o.show) throw friendly(new Error("hosting_in_app"));
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 5 || minutes > 43_200) throw friendly(new Error("hosting_bad_ttl"));
    const view = await this.view(project);
    if (!view.owned) throw new Error("Only the owner of the project can make a link.");
    if (!view.url || (view.state !== "running" && view.state !== "updating")) throw new Error("The project has no address yet. Deploy it first.");
    const secret = (this.o.random ?? randomBytes)(24).toString("base64url");
    const hash = createHash("sha256").update(secret).digest("hex");
    try {
      await this.backend.rpc("hosting_create_link", { p_project: project, p_ttl_minutes: minutes, p_token_hash: `\\x${hash}` });
    } catch (e) {
      throw friendly(e);
    }
    return { url: `${view.url}__orq/link?k=${secret}`, minutes };
  }

  // Who may try the signed-in person's project: their ids, or null where this backend has no testers.
  async testers(projectId: unknown): Promise<string[] | null> {
    const project = this.project(projectId);
    const me = this.me();
    try {
      const rows = await this.backend.select("hosting_testers", `select=user_id&owner_id=eq.${me}&project_id=eq.${project}&limit=50`);
      return rows.map((r) => obj(r).user_id).filter((id): id is string => typeof id === "string" && UUID.test(id));
    } catch (e) {
      if (missing(e)) return null;
      throw friendly(e);
    }
  }

  async setTester(projectId: unknown, userId: unknown, tester: unknown, name?: unknown): Promise<void> {
    const project = this.project(projectId);
    const me = this.me();
    if (typeof userId !== "string" || !UUID.test(userId)) throw new Error("Choose a friend.");
    try {
      // eslint-disable-next-line no-control-regex
      if (tester === true) await this.backend.rpc("hosting_add_tester", { p_project: project, p_user: userId, p_name: text(name, 80).replace(/[\u0000-\u001f\u007f]/g, "").trim() || "Hosted project" });
      else await this.backend.rpc("hosting_remove_tester", { p_owner: me, p_project: project, p_user: userId });
    } catch (e) {
      throw friendly(e);
    }
  }

  // The projects the signed-in person may try.
  async testing(): Promise<Testing[]> {
    if (!this.backend.userId()) return [];
    let rows: unknown;
    try {
      rows = await this.backend.rpc("hosting_testing", {});
    } catch (e) {
      if (missing(e)) return [];
      throw friendly(e);
    }
    return (Array.isArray(rows) ? rows : []).map(obj).flatMap((r) =>
      typeof r.owner_id === "string" && UUID.test(r.owner_id) && typeof r.project_id === "string" && PROJECT.test(r.project_id)
        ? [{ ownerId: r.owner_id, project: r.project_id, name: text(r.name, 80) || "Hosted project", ownerName: text(r.owner_name, 80) }]
        : []);
  }

  // Opens one of those, in a window of the app. The hosting worker asks the database whether it is still allowed, and keeps asking.
  async openTesting(ownerId: unknown, projectId: unknown): Promise<void> {
    const found = (await this.testing()).find((t) => t.ownerId === ownerId && t.project === projectId);
    if (!found) throw new Error("You are no longer a tester of that project.");
    if (!this.o.show) throw new Error("Testing a hosted project needs the desktop app.");
    return this.o.show(found.ownerId, found.project, found.name);
  }

  // Opens the project in the person's browser, as the person: through the hosting-open function, which asks the database whether this
  // person may open it (the owner, a member of the project it is shared with, or anyone if it is public). Only the owner has a fallback,
  // a link that lasts five minutes, for when that function is not switched on.
  // Where projects are seen inside the app, it opens in a window here instead (`name` is what the window is called), and the hosting worker asks the same question.
  // The preview panel shows one project at a time. Asking whose it is takes a moment: a panel closed or changed meanwhile wins.
  private panelAsk = 0;
  private panelAt: PanelPlace | null = null;

  async showPanel(projectId: unknown, at: unknown): Promise<void> {
    const panel = this.o.panel;
    if (!panel) throw new Error("This version cannot show the app here.");
    const project = this.project(projectId);
    this.panelAt = panelPlace(at);
    const ask = ++this.panelAsk;
    const view = await this.view(project);
    if (ask !== this.panelAsk) return;
    await panel.show(view.ownerId, project, this.panelAt);
  }

  movePanel(at: unknown): void {
    this.panelAt = at === null ? null : panelPlace(at);
    this.o.panel?.move(this.panelAt);
  }

  reloadPanel(): void {
    this.o.panel?.reload();
  }

  closePanel(): void {
    this.panelAsk++;
    this.o.panel?.close();
  }

  async open(projectId: unknown, name?: unknown, another?: unknown): Promise<void> {
    const project = this.project(projectId);
    const view = await this.view(project);
    if (this.o.show) {
      const show = another === true && this.o.showPlayer ? this.o.showPlayer : this.o.show;
      // eslint-disable-next-line no-control-regex
      return show(view.ownerId, project, text(name, 120).replace(/[\u0000-\u001f\u007f]/g, "").trim() || "Hosted project");
    }
    let url: string | null;
    try {
      const r = (await this.backend.open(view.ownerId, project)) as { url?: unknown } | null;
      url = typeof r?.url === "string" && ENTER.test(r.url) ? r.url : null;
    } catch {
      url = null;
    }
    if (!url) {
      if (!view.owned) throw new Error("Opening this project is not switched on yet. Ask the owner.");
      url = (await this.link(project, 5)).url;
      if (!LINK.test(url)) throw new Error("The project's address looks wrong.");
    }
    await this.o.openExternal(url);
  }

  // The build logs (the last five attempts, newest first) or the running application's last lines. Read under the database's own row-level security, which
  // lets only the owner and the project's editors read them, and cut again here: at most 200 lines of 400 characters, no control characters.
  async logs(projectId: unknown, kind: unknown, shared?: unknown): Promise<{ kind: "build" | "runtime"; entries: { attempt: number; ok: boolean | null; at: string | null; lines: string[] }[] }> {
    const project = this.project(projectId);
    if (kind !== "build" && kind !== "runtime") throw new Error("That is not a log.");
    const s = this.sharedNode(project, shared);
    const me = this.backend.userId();
    if (!me) throw friendly(new Error("not_signed_in"));
    // A shared project's hosting has its own owner (whoever deployed first), so it is found by the project's name, which holds the shared project's id; a private one is the person's own.
    const owner = s ? "" : `&owner_id=eq.${me}`;
    let rows: unknown[];
    try {
      rows = await this.backend.select("hosting_logs", `select=attempt,ok,lines,updated_at&project_id=eq.${project}${owner}&kind=eq.${kind}&order=attempt.desc&limit=${kind === "build" ? 5 : 1}`);
    } catch (e) {
      throw friendly(e);
    }
    return {
      kind,
      entries: rows.slice(0, 5).flatMap((r) => {
        const o = obj(r);
        if (typeof o.attempt !== "number") return [];
        // eslint-disable-next-line no-control-regex
        const lines = (Array.isArray(o.lines) ? o.lines : []).filter((l): l is string => typeof l === "string").slice(-200).map((l) => l.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 400));
        return [{ attempt: o.attempt, ok: typeof o.ok === "boolean" ? o.ok : null, at: typeof o.updated_at === "string" ? o.updated_at.slice(0, 40) : null, lines }];
      }),
    };
  }

  // A project's secrets: the names only. A value goes in with setSecret and is never read back: nothing here can return one.
  private sharedNode(project: string, shared: unknown): string | null {
    if (shared == null) return null;
    const node = shared as { sharedProjectId?: unknown; key?: unknown };
    if (typeof node.sharedProjectId !== "string" || !UUID.test(node.sharedProjectId) || typeof node.key !== "string" || !/^[0-9a-f]{16}$/.test(node.key) || hostingProjectFor(node.sharedProjectId, node.key) !== project) throw new Error("That hosting does not belong to this app.");
    return node.sharedProjectId;
  }

  async secrets(projectId: unknown, shared?: unknown): Promise<{ name: string; version: number; updatedAt: string | null }[]> {
    const project = this.project(projectId);
    const s = this.sharedNode(project, shared);
    try {
      const rows = await this.backend.rpc("hosting_secrets_list", { p_project: project, p_shared: s });
      return (Array.isArray(rows) ? rows : []).slice(0, 50).flatMap((r) => {
        const o = obj(r);
        return typeof o.name === "string" && SECRET_NAME.test(o.name) ? [{ name: o.name, version: typeof o.version === "number" ? o.version : 1, updatedAt: typeof o.updated_at === "string" ? o.updated_at.slice(0, 40) : null }] : [];
      });
    } catch (e) {
      throw friendly(e);
    }
  }

  async setSecret(projectId: unknown, name: unknown, value: unknown, shared?: unknown): Promise<{ name: string; version: number }> {
    const project = this.project(projectId);
    const s = this.sharedNode(project, shared);
    if (typeof name !== "string" || !SECRET_NAME.test(name)) throw friendly(new Error("hosting_secret_bad_name"));
    if (typeof value !== "string" || value === "" || Buffer.byteLength(value) > 8192) throw friendly(new Error("hosting_secret_bad_value"));
    try {
      const r = obj(await this.backend.rpc("hosting_secret_set", { p_project: project, p_name: name, p_value: value, p_shared: s }));
      return { name, version: typeof r.version === "number" ? r.version : 1 };
    } catch (e) {
      // Whatever went wrong is said without the value: friendly() never repeats the database's own message.
      throw friendly(e);
    }
  }

  async deleteSecret(projectId: unknown, name: unknown, shared?: unknown): Promise<boolean> {
    const project = this.project(projectId);
    const s = this.sharedNode(project, shared);
    if (typeof name !== "string" || !SECRET_NAME.test(name)) throw friendly(new Error("hosting_secret_bad_name"));
    try {
      return (await this.backend.rpc("hosting_secret_delete", { p_project: project, p_name: name, p_shared: s })) === true;
    } catch (e) {
      throw friendly(e);
    }
  }

  async revoke(projectId: unknown): Promise<number> {
    const project = this.project(projectId);
    try {
      const n = await this.backend.rpc("hosting_revoke_all", { p_project: project });
      return typeof n === "number" ? n : 0;
    } catch (e) {
      throw friendly(e);
    }
  }
}
