import fs from "node:fs";
import { currentPlatform, samePath, type PathPlatform } from "./paths";
import type { MigrationSeed, WorkspaceRegistry } from "./registry";
import type { LocationStatus, ResolvedWorkspace, WorkspaceConfig, WorkspaceLocation, WorkspacePurpose, WorkspaceView } from "./types";

// The Workspace Resolver: the one place that answers "which folder does this project work in, for
// this purpose?" for the Manager's direct work, team runs, direct requests to an agent, the preview,
// the canvas, Computer access and "Open project folder".
//
// Security does not move here: Computer access still decides what agents may read and change, and is
// enforced where files are read and written (access-service). The resolver only hands out a folder
// for changes when Computer access allows changes there, and otherwise falls back exactly as the app
// did before (the first granted folder that allows changes, else the app's own project folder).

export interface ResolverDeps {
  registry: WorkspaceRegistry;
  // The app's own project folder (made when missing).
  appDir: (projectId: string) => string;
  // Folders granted in Computer access, read live (a revoke takes effect at once).
  grantedFolders: (projectId: string) => { path: string; write: boolean }[];
  // This computer's Teams checkout of a shared project, if linked.
  checkoutFor: (projectId: string) => { path: string; owner: string; name: string } | null;
  repoOf: (folder: string) => string | null;
  isDir?: (p: string) => boolean;
  platform?: PathPlatform;
}

const defaultIsDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const real = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

export class WorkspaceResolver {
  private readonly isDir: (p: string) => boolean;
  private readonly platform: PathPlatform;

  constructor(private readonly deps: ResolverDeps) {
    this.isDir = deps.isDir ?? defaultIsDir;
    this.platform = deps.platform ?? currentPlatform();
  }

  // The project's configuration, made from what it already had the first time (transparent migration).
  config(projectId: string): WorkspaceConfig {
    return this.deps.registry.ensure(projectId, () => this.seed(projectId));
  }

  // Paths as the file system names them (Windows short names such as MINDAT~1 resolved), so one folder
  // reached two ways is one location.
  private seed(projectId: string): MigrationSeed {
    const checkout = this.safeCheckout(projectId);
    return {
      granted: this.safeGranted(projectId).map((g) => ({ ...g, path: real(g.path) })),
      checkout: checkout ? { ...checkout, path: real(checkout.path) } : null,
      repoOf: (f) => this.deps.repoOf(f),
    };
  }

  private safeGranted(projectId: string): { path: string; write: boolean }[] {
    try {
      return this.deps.grantedFolders(projectId);
    } catch {
      return [];
    }
  }

  private safeCheckout(projectId: string): { path: string; owner: string; name: string } | null {
    try {
      return this.deps.checkoutFor(projectId);
    } catch {
      return null;
    }
  }

  // A local folder for a location on this computer, or null (with why).
  localPath(projectId: string, loc: WorkspaceLocation): { path: string | null; problem: string | null } {
    const own = (p: string | null, pf: PathPlatform | null, missing: string) => {
      if (!p) return { path: null, problem: missing };
      if (pf && pf !== this.platform) return { path: null, problem: "This folder was added on another kind of computer." };
      if (!this.isDir(p)) return { path: null, problem: "The folder is not there on this computer." };
      return { path: p, problem: null };
    };
    switch (loc.kind) {
      case "app": return { path: this.deps.appDir(projectId), problem: null };
      case "local": return own(loc.path, loc.platform, "No folder.");
      case "github": return own(loc.path, loc.platform, `${loc.owner}/${loc.name} is not cloned on this computer.`);
      case "remote": return own(loc.mountPath, loc.platform, loc.protocol === "https" ? `The project's files on ${loc.host} are not fetched on this computer yet.` : `Agents cannot work on ${loc.host} directly yet. Mount the server's folder on this computer to use it.`);
      case "network": return own(loc.mountPath, loc.platform, "The network folder is not mounted on this computer.");
      case "cloud": return loc.mountPath ? own(loc.mountPath, loc.platform, "The project's 0rqestra Cloud files are not fetched on this computer yet.") : { path: null, problem: "The project's 0rqestra Cloud files are not fetched on this computer yet." };
    }
  }

  private grantFor(projectId: string, dir: string): { path: string; write: boolean } | null {
    const r = real(dir);
    return this.safeGranted(projectId).find((g) => samePath(g.path, dir, this.platform) || samePath(g.path, r, this.platform)) ?? null;
  }

  private firstWritable(projectId: string): string | null {
    return this.safeGranted(projectId).find((g) => g.write && this.isDir(g.path))?.path ?? null;
  }

  resolve(projectId: string, purpose: WorkspacePurpose): ResolvedWorkspace {
    const appDir = this.deps.appDir(projectId);
    const appLoc = { id: "app", kind: "app" as const, label: "0rqestra" };
    const answer = (dir: string, source: ResolvedWorkspace["source"], location: ResolvedWorkspace["location"], fallbackReason: string | null = null): ResolvedWorkspace =>
      ({ projectId, purpose, dir, appDir, location, source, fallbackReason });
    // Team runs and products always use the app's own folder: changes reach the real folder only
    // after the user reviewed them.
    if (purpose === "team-run" || purpose === "preview") return answer(appDir, "app", appLoc);

    let config: WorkspaceConfig | null = null;
    try {
      config = this.config(projectId);
    } catch {
      /* an unreadable registry: the earlier behaviour below */
    }
    const primary = config?.locations.find((l) => l.id === config!.primary) ?? null;
    const asLoc = (l: WorkspaceLocation) => ({ id: l.id, kind: l.kind, label: l.label });
    const fallback = (reason: string | null, needWrite: boolean): ResolvedWorkspace => {
      const granted = needWrite ? this.firstWritable(projectId) : this.safeGranted(projectId).find((g) => this.isDir(g.path))?.path ?? null;
      if (granted) return answer(granted, "granted-folder", this.locationOf(config, granted), reason);
      if (purpose === "open") {
        const checkout = this.safeCheckout(projectId);
        if (checkout && this.isDir(checkout.path)) return answer(checkout.path, "teams-checkout", this.locationOf(config, checkout.path), reason);
      }
      return answer(appDir, "app", appLoc, reason);
    };

    if (!primary || primary.kind === "app") {
      // "Open project folder" showed the Teams checkout first; Work directly the first granted
      // folder that allows changes. Both are kept for projects whose primary is the app's folder.
      if (purpose === "open") {
        const checkout = this.safeCheckout(projectId);
        if (checkout && this.isDir(checkout.path)) return answer(checkout.path, "teams-checkout", this.locationOf(config, checkout.path));
        return answer(appDir, "app", appLoc);
      }
      return fallback(null, purpose === "direct");
    }

    const local = this.localPath(projectId, primary);
    if (!local.path) return fallback(local.problem, purpose === "direct");
    if (purpose === "open") return answer(local.path, "primary", asLoc(primary));
    const grant = this.grantFor(projectId, local.path);
    if (purpose === "direct" && !grant?.write) return fallback(grant ? `Changes are not allowed in ${primary.label} (Computer access).` : `${primary.label} is not granted in Computer access.`, true);
    if (purpose === "access" && !grant) return fallback(`${primary.label} is not granted in Computer access.`, false);
    return answer(local.path, "primary", asLoc(primary));
  }

  private locationOf(config: WorkspaceConfig | null, dir: string): ResolvedWorkspace["location"] {
    const loc = config?.locations.find((l) => (l.kind === "local" || l.kind === "github") && l.path && samePath(l.path, dir, this.platform));
    return loc ? { id: loc.id, kind: loc.kind, label: loc.label } : null;
  }

  // The project's workspace for the window: every location and where Work directly happens now.
  view(projectId: string): WorkspaceView {
    const config = this.config(projectId);
    const locations: LocationStatus[] = config.locations.map((l) => {
      const local = this.localPath(projectId, l);
      return { id: l.id, kind: l.kind, label: l.label, primary: l.id === config.primary, path: local.path, available: local.path !== null, problem: local.problem };
    });
    const direct = this.resolve(projectId, "direct");
    return { projectId, primary: config.primary, locations, direct: { dir: direct.dir, kind: direct.location?.kind ?? "app", source: direct.source, fallbackReason: direct.fallbackReason }, migratedAt: config.migratedAt };
  }
}
