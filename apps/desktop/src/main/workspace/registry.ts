import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { currentPlatform, folderLabel, normalizeLocalPath, samePath, type PathPlatform } from "./paths";
import type { WorkspaceConfig, WorkspaceLocation } from "./types";

// The Workspace Registry: one workspace configuration per project, in userData/workspaces/registry.json.
// Like Computer access, the file is read again on every call (a change in one window or service is
// seen at once) and written atomically. An unreadable file is kept aside, never overwritten silently.

export const PROJECT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const HOST = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const USER = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_LOCATIONS = 20;
const PLATFORMS: PathPlatform[] = ["win32", "darwin", "linux"];

interface RegistryFile { version: 1; projects: Record<string, WorkspaceConfig> }

// What a project already had before Universal Workspace, used once to make its configuration.
export interface MigrationSeed {
  // Folders granted in Computer access, in their order, with whether changes are allowed.
  granted: { path: string; write: boolean }[];
  // This computer's Teams checkout of the project, if linked.
  checkout: { path: string; owner: string; name: string } | null;
  // The GitHub repository of a folder ("owner/name"), when it is a checkout with a GitHub remote.
  repoOf: (folder: string) => string | null;
}

// Input for a location the user adds (from the window or a service). Paths are checked here.
export type LocationInput =
  | { kind: "local"; path: string; label?: string }
  | { kind: "github"; owner: string; name: string; path?: string | null; linked?: boolean; label?: string }
  | { kind: "remote"; protocol?: "ssh" | "https"; host: string; port?: number | null; user?: string | null; path: string; mountPath?: string | null; label?: string }
  | { kind: "cloud"; workspaceId: string; region?: string | null; endpoint?: string | null; mountPath?: string | null; label?: string }
  | { kind: "network"; protocol: "smb" | "nfs" | "webdav"; uri: string; mountPath?: string | null; label?: string };

const now = () => new Date().toISOString();
const newId = () => `l${crypto.randomBytes(5).toString("hex")}`;

function checkProject(projectId: unknown): string {
  if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) throw new Error("Unknown project.");
  return projectId;
}

function cleanLabel(raw: unknown, fallback: string): string {
  const s = typeof raw === "string" ? [...raw].map((c) => (c.charCodeAt(0) < 32 ? " " : c)).join("").trim().slice(0, 80) : "";
  return s || fallback;
}

// A location from the file or from input, checked field by field; null when it is not valid.
export function parseLocation(raw: unknown, platform: PathPlatform = currentPlatform()): WorkspaceLocation | null {
  const v = (raw ?? {}) as Record<string, unknown>;
  const id = typeof v.id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v.id) ? v.id : null;
  const addedAt = typeof v.addedAt === "string" ? v.addedAt : null;
  if (!id || !addedAt) return null;
  const recorded = (p: unknown): PathPlatform | null => (typeof p === "string" && PLATFORMS.includes(p as PathPlatform) ? (p as PathPlatform) : null);
  switch (v.kind) {
    case "app":
      return { id, kind: "app", label: cleanLabel(v.label, "0rqestra"), addedAt };
    case "local": {
      const pf = recorded(v.platform) ?? platform;
      const p = normalizeLocalPath(v.path, pf);
      if (!p) return null;
      return { id, kind: "local", label: cleanLabel(v.label, folderLabel(p, pf)), addedAt, path: p, platform: pf };
    }
    case "github": {
      if (typeof v.owner !== "string" || !OWNER.test(v.owner) || typeof v.name !== "string" || !REPO.test(v.name) || v.name === "." || v.name === "..") return null;
      const pf = v.path == null ? null : recorded(v.platform) ?? platform;
      const p = pf ? normalizeLocalPath(v.path, pf) : null;
      if (v.path != null && !p) return null;
      return { id, kind: "github", label: cleanLabel(v.label, `${v.owner}/${v.name}`), addedAt, host: "github.com", owner: v.owner, name: v.name, path: p, platform: p ? pf : null, linked: v.linked === true };
    }
    case "remote": {
      if (typeof v.host !== "string" || !HOST.test(v.host)) return null;
      const port = v.port == null ? null : Number(v.port);
      if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) return null;
      const user = v.user == null || v.user === "" ? null : typeof v.user === "string" && USER.test(v.user) ? v.user : undefined;
      if (user === undefined) return null;
      // The folder on the server is a POSIX path (or ~/...).
      if (typeof v.path !== "string" || !/^(\/|~\/?)/.test(v.path) || v.path.length > 1024 || [...v.path].some((c) => c.charCodeAt(0) < 32)) return null;
      const pf = v.mountPath == null ? null : recorded(v.platform) ?? platform;
      const mount = pf ? normalizeLocalPath(v.mountPath, pf) : null;
      if (v.mountPath != null && !mount) return null;
      const protocol = v.protocol === "https" ? "https" : "ssh";
      return { id, kind: "remote", label: cleanLabel(v.label, `${user ? `${user}@` : ""}${v.host}`), addedAt, protocol, host: v.host, port, user, path: v.path, mountPath: mount, platform: mount ? pf : null };
    }
    case "cloud": {
      if (typeof v.workspaceId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(v.workspaceId)) return null;
      const region = v.region == null ? null : typeof v.region === "string" && /^[a-z0-9-]{1,40}$/.test(v.region) ? v.region : undefined;
      if (region === undefined) return null;
      const endpoint = v.endpoint == null ? null : typeof v.endpoint === "string" && /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$|^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(v.endpoint) ? v.endpoint : undefined;
      if (endpoint === undefined) return null;
      const pf = v.mountPath == null ? null : recorded(v.platform) ?? platform;
      const mount = pf ? normalizeLocalPath(v.mountPath, pf) : null;
      if (v.mountPath != null && !mount) return null;
      return { id, kind: "cloud", label: cleanLabel(v.label, "0rqestra Cloud"), addedAt, workspaceId: v.workspaceId, region, endpoint, mountPath: mount, platform: mount ? pf : null };
    }
    case "network": {
      if (v.protocol !== "smb" && v.protocol !== "nfs" && v.protocol !== "webdav") return null;
      if (typeof v.uri !== "string" || v.uri.length > 1024 || [...v.uri].some((c) => c.charCodeAt(0) < 32) || !/^(smb|nfs|https?|\\\\)/i.test(v.uri)) return null;
      const pf = v.mountPath == null ? null : recorded(v.platform) ?? platform;
      const mount = pf ? normalizeLocalPath(v.mountPath, pf) : null;
      if (v.mountPath != null && !mount) return null;
      return { id, kind: "network", label: cleanLabel(v.label, "Network folder"), addedAt, protocol: v.protocol, uri: v.uri, mountPath: mount, platform: mount ? pf : null };
    }
    default:
      return null;
  }
}

function parseConfig(projectId: string, raw: unknown): WorkspaceConfig | null {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (v.version !== 1 || v.projectId !== projectId || !Array.isArray(v.locations)) return null;
  const locations = v.locations.map((l) => parseLocation(l)).filter((l): l is WorkspaceLocation => l !== null);
  // The app's own folder is always there.
  if (!locations.some((l) => l.kind === "app")) locations.unshift(appLocation());
  const primary = typeof v.primary === "string" && locations.some((l) => l.id === v.primary) ? v.primary : locations.find((l) => l.kind === "app")!.id;
  return {
    version: 1, projectId, primary, locations,
    createdAt: typeof v.createdAt === "string" ? v.createdAt : now(),
    updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : now(),
    migratedAt: typeof v.migratedAt === "string" ? v.migratedAt : null,
  };
}

function appLocation(): WorkspaceLocation {
  return { id: "app", kind: "app", label: "0rqestra", addedAt: now() };
}

// The same place as an existing location (same folder, same repository, same server folder).
function samePlace(a: WorkspaceLocation, b: WorkspaceLocation): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "app": return true;
    case "local": return b.kind === "local" && a.platform === b.platform && samePath(a.path, b.path, a.platform);
    case "github": return b.kind === "github" && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();
    case "remote": return b.kind === "remote" && a.protocol === b.protocol && a.host.toLowerCase() === b.host.toLowerCase() && (a.port ?? 22) === (b.port ?? 22) && a.user === b.user && a.path === b.path;
    case "cloud": return b.kind === "cloud" && a.workspaceId === b.workspaceId;
    case "network": return b.kind === "network" && a.uri.toLowerCase() === b.uri.toLowerCase();
  }
}

export class WorkspaceRegistry {
  private readonly file: string;

  constructor(dataDir: string, private readonly platform: PathPlatform = currentPlatform()) {
    this.file = path.join(dataDir, "workspaces", "registry.json");
  }

  private read(): RegistryFile {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch {
      return { version: 1, projects: {} };
    }
    try {
      const v = JSON.parse(text) as RegistryFile;
      if (v && v.version === 1 && v.projects && typeof v.projects === "object") return v;
    } catch {
      /* handled below */
    }
    // Unreadable: kept aside once, so the configurations can be recovered by hand.
    try {
      fs.copyFileSync(this.file, `${this.file}.unreadable-${Date.now()}`);
      fs.rmSync(this.file, { force: true });
    } catch {
      /* the next write replaces it */
    }
    return { version: 1, projects: {} };
  }

  private write(data: RegistryFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(temp, this.file);
  }

  // The project's configuration, or null when it has none yet.
  get(projectId: string): WorkspaceConfig | null {
    const id = checkProject(projectId);
    return parseConfig(id, this.read().projects[id]);
  }

  all(): WorkspaceConfig[] {
    const data = this.read();
    return Object.keys(data.projects).filter((k) => PROJECT_ID.test(k)).map((k) => parseConfig(k, data.projects[k])).filter((c): c is WorkspaceConfig => c !== null);
  }

  private change(projectId: string, fn: (c: WorkspaceConfig) => void): WorkspaceConfig {
    const id = checkProject(projectId);
    const data = this.read();
    const config = parseConfig(id, data.projects[id]) ?? this.fresh(id, null);
    fn(config);
    config.updatedAt = now();
    data.projects[id] = config;
    this.write(data);
    return config;
  }

  private fresh(projectId: string, migratedAt: string | null): WorkspaceConfig {
    const app = appLocation();
    const at = now();
    return { version: 1, projectId, primary: app.id, locations: [app], createdAt: at, updatedAt: at, migratedAt };
  }

  // The project's configuration, made the first time from what the project already had (folders
  // granted in Computer access, a Teams checkout), so existing projects keep working unchanged:
  // the primary location is the folder Work directly already used (the first granted folder that
  // allows changes), else the Teams checkout, else the app's own folder.
  ensure(projectId: string, seed: () => MigrationSeed): WorkspaceConfig {
    const existing = this.get(projectId);
    if (existing) return existing;
    const s = seed();
    const config = this.fresh(checkProject(projectId), null);
    const locations: WorkspaceLocation[] = [];
    const push = (input: LocationInput) => {
      const loc = this.build(input);
      if (loc && !locations.some((l) => samePlace(l, loc))) locations.push(loc);
      return loc ? locations.find((l) => samePlace(l, loc)) ?? null : null;
    };
    let primary: WorkspaceLocation | null = null;
    const linked = s.checkout ? push({ kind: "github", owner: s.checkout.owner, name: s.checkout.name, path: s.checkout.path, linked: true }) : null;
    for (const g of s.granted) {
      let loc: WorkspaceLocation | null;
      if (linked && s.checkout && samePath(s.checkout.path, g.path, this.platform)) loc = linked;
      else {
        const repo = s.repoOf(g.path);
        const [owner, name] = repo ? repo.split("/") : [];
        // A second checkout of the linked repository stays a plain folder (one location per repository).
        const sameRepo = linked?.kind === "github" && owner && name && linked.owner.toLowerCase() === owner.toLowerCase() && linked.name.toLowerCase() === name.toLowerCase();
        loc = owner && name && !sameRepo ? push({ kind: "github", owner, name, path: g.path }) : push({ kind: "local", path: g.path });
      }
      // The folder Work directly used: the first granted folder that allows changes.
      if (!primary && g.write && loc) primary = loc;
    }
    if (!primary && s.checkout) primary = locations.find((l) => l.kind === "github" && l.linked) ?? null;
    config.locations.push(...locations.slice(0, MAX_LOCATIONS - 1));
    if (primary && config.locations.includes(primary)) config.primary = primary.id;
    config.migratedAt = locations.length ? now() : null;
    const data = this.read();
    // Another call made it meanwhile: that one wins.
    const raced = parseConfig(config.projectId, data.projects[config.projectId]);
    if (raced) return raced;
    data.projects[config.projectId] = config;
    this.write(data);
    return config;
  }

  private build(input: LocationInput): WorkspaceLocation | null {
    const base = { id: newId(), addedAt: now(), ...(input.label ? { label: input.label } : {}) };
    switch (input.kind) {
      case "local": return parseLocation({ ...base, kind: "local", path: input.path, platform: this.platform }, this.platform);
      case "github": return parseLocation({ ...base, kind: "github", owner: input.owner, name: input.name, path: input.path ?? null, platform: input.path ? this.platform : null, linked: input.linked === true }, this.platform);
      case "remote": return parseLocation({ ...base, kind: "remote", protocol: input.protocol ?? "ssh", host: input.host, port: input.port ?? null, user: input.user ?? null, path: input.path, mountPath: input.mountPath ?? null, platform: input.mountPath ? this.platform : null }, this.platform);
      case "cloud": return parseLocation({ ...base, kind: "cloud", workspaceId: input.workspaceId, region: input.region ?? null, endpoint: input.endpoint ?? null, mountPath: input.mountPath ?? null, platform: input.mountPath ? this.platform : null }, this.platform);
      case "network": return parseLocation({ ...base, kind: "network", protocol: input.protocol, uri: input.uri, mountPath: input.mountPath ?? null, platform: input.mountPath ? this.platform : null }, this.platform);
      default: return null;
    }
  }

  // Adds a location (or updates the same place: a repository's checkout path, a Teams link), and
  // makes it primary when asked or when the project had only the app's own folder as primary.
  upsert(projectId: string, input: LocationInput, opts: { primary?: boolean | "if-app" } = {}): { config: WorkspaceConfig; location: WorkspaceLocation } {
    const loc = this.build(input);
    if (!loc) throw new Error("That location is not valid.");
    let kept: WorkspaceLocation = loc;
    const config = this.change(projectId, (c) => {
      const i = c.locations.findIndex((l) => samePlace(l, loc));
      if (i >= 0) {
        const old = c.locations[i]!;
        kept = { ...loc, id: old.id, addedAt: old.addedAt, label: input.label ? loc.label : old.label } as WorkspaceLocation;
        // A known repository keeps its checkout path when the update gives none.
        if (kept.kind === "github" && old.kind === "github" && !kept.path && old.path) kept = { ...kept, path: old.path, platform: old.platform, linked: kept.linked || old.linked };
        c.locations[i] = kept;
      } else {
        // A folder already recorded as a plain local folder becomes the repository's checkout.
        // It keeps that location's id, so a primary choice stays.
        if (loc.kind === "github" && loc.path) {
          const j = c.locations.findIndex((l) => l.kind === "local" && samePath(l.path, loc.path!, l.platform));
          if (j >= 0) {
            const old = c.locations[j]!;
            kept = { ...loc, id: old.id, addedAt: old.addedAt };
            c.locations.splice(j, 1);
          }
        }
        if (c.locations.length >= MAX_LOCATIONS) throw new Error(`At most ${MAX_LOCATIONS} locations per project.`);
        c.locations.push(kept);
      }
      const primaryIsApp = c.locations.find((l) => l.id === c.primary)?.kind === "app";
      if (opts.primary === true || (opts.primary === "if-app" && primaryIsApp)) c.primary = kept.id;
    });
    return { config, location: kept };
  }

  setPrimary(projectId: string, locationId: unknown): WorkspaceConfig {
    return this.change(projectId, (c) => {
      if (!c.locations.some((l) => l.id === locationId)) throw new Error("Unknown location.");
      c.primary = locationId as string;
    });
  }

  remove(projectId: string, locationId: unknown): WorkspaceConfig {
    return this.change(projectId, (c) => {
      const loc = c.locations.find((l) => l.id === locationId);
      if (!loc) return;
      if (loc.kind === "app") throw new Error("The project's own folder in 0rqestra cannot be removed.");
      c.locations = c.locations.filter((l) => l.id !== locationId);
      if (c.primary === locationId) c.primary = c.locations.find((l) => l.kind === "app")!.id;
    });
  }

  // A folder is no longer granted (or its checkout was unlinked): local locations for it go; a
  // repository keeps its identity but forgets the checkout path. Returns whether anything changed.
  dropFolder(projectId: string, folder: string): boolean {
    const before = this.get(projectId);
    if (!before) return false;
    const matches = (l: WorkspaceLocation) => (l.kind === "local" || l.kind === "github") && !!l.path && !!l.platform && samePath(l.path, folder, l.platform);
    if (!before.locations.some(matches)) return false;
    this.change(projectId, (c) => {
      const dropped = new Set(c.locations.filter((l) => l.kind === "local" && matches(l)).map((l) => l.id));
      c.locations = c.locations.filter((l) => !dropped.has(l.id)).map((l) => (l.kind === "github" && matches(l) ? { ...l, path: null, platform: null, linked: false } : l));
      if (dropped.has(c.primary)) c.primary = c.locations.find((l) => l.kind === "app")!.id;
    });
    return true;
  }

  // The project was removed from 0rqestra.
  forget(projectId: string): void {
    const id = checkProject(projectId);
    const data = this.read();
    if (!data.projects[id]) return;
    delete data.projects[id];
    this.write(data);
  }
}
