import fs from "node:fs";
import { projectWorkspace } from "../team/workspace";
import { WorkspaceRegistry } from "./registry";
import { WorkspaceResolver, type ResolverDeps } from "./resolver";
import type { WorkspacePurpose } from "./types";

// The app's Universal Workspace: registry, resolver and the few changes other services report
// (a folder granted or revoked, a Teams checkout linked, a project removed). Made once in main.ts,
// after Computer access and Teams; null in tests that do not use it (callers then fall back to the
// app's own project folder, as before).

export class Workspaces {
  readonly registry: WorkspaceRegistry;
  readonly resolver: WorkspaceResolver;

  constructor(private readonly dataDir: string, deps: Omit<ResolverDeps, "registry" | "appDir"> & { appDir?: ResolverDeps["appDir"] }) {
    this.registry = new WorkspaceRegistry(dataDir);
    this.resolver = new WorkspaceResolver({ ...deps, registry: this.registry, appDir: deps.appDir ?? ((id) => projectWorkspace(dataDir, id)) });
  }

  dir(projectId: string, purpose: WorkspacePurpose): string {
    return this.resolver.resolve(projectId, purpose).dir;
  }

  // A folder was granted in Computer access (chosen, cloned from GitHub or a Teams checkout). It is
  // recorded as a location, a GitHub repository when it is a checkout with a GitHub remote, and becomes
  // primary when it allows changes and the project worked only in the app's own folder until now.
  recordFolder(projectId: string, folder: string, write: boolean, repoOf: (folder: string) => string | null): void {
    try {
      this.resolver.config(projectId);
      let real = folder;
      try {
        real = fs.realpathSync.native(folder);
      } catch {
        /* recorded as given */
      }
      const repo = repoOf(real);
      const [owner, name] = repo ? repo.split("/") : [];
      this.registry.upsert(projectId, owner && name ? { kind: "github", owner, name, path: real } : { kind: "local", path: real }, { primary: write ? "if-app" : false });
    } catch {
      // The registry never stops a grant; the resolver falls back to Computer access.
    }
  }

  // This computer's Teams checkout of a shared project was linked.
  recordCheckout(projectId: string, checkout: { path: string; owner: string; name: string } | null): void {
    if (!checkout) return;
    try {
      this.resolver.config(projectId);
      let real = checkout.path;
      try {
        real = fs.realpathSync.native(checkout.path);
      } catch {
        /* recorded as given */
      }
      this.registry.upsert(projectId, { kind: "github", owner: checkout.owner, name: checkout.name, path: real, linked: true });
    } catch {
      /* as above */
    }
  }

  // This computer's copy of a remote or managed workspace was linked (phase 3): it becomes the project's
  // primary location when the project worked only in the app's own folder.
  recordRemoteWorkspace(projectId: string, ws: { sharedProjectId: string; kind: "managed" | "remote"; endpoint: string | null; path: string } | null): void {
    if (!ws) return;
    try {
      this.resolver.config(projectId);
      let real = ws.path;
      try {
        real = fs.realpathSync.native(ws.path);
      } catch {
        /* recorded as given */
      }
      // A managed workspace lives in 0rqestra's own Supabase project: no address of its own.
      if (ws.kind === "managed" || !ws.endpoint) this.registry.upsert(projectId, { kind: "cloud", workspaceId: ws.sharedProjectId, endpoint: null, mountPath: real }, { primary: "if-app" });
      else {
        const u = new URL(ws.endpoint);
        this.registry.upsert(projectId, { kind: "remote", protocol: "https", host: u.hostname, port: u.port ? Number(u.port) : null, path: "/", mountPath: real }, { primary: "if-app" });
      }
    } catch {
      /* the registry never stops linking; the resolver falls back to Computer access */
    }
  }

  dropFolder(projectId: string, folder: string): void {
    try {
      this.registry.dropFolder(projectId, folder);
    } catch {
      /* as above */
    }
  }

  forget(projectId: string): void {
    try {
      this.registry.forget(projectId);
    } catch {
      /* an unknown id has nothing to forget */
    }
  }
}

let current: Workspaces | null = null;

export function useWorkspaces(w: Workspaces | null): void {
  current = w;
}

export function workspaces(): Workspaces | null {
  return current;
}

// The folder for a purpose: through the resolver when the app has one, else the app's own project
// folder (tests, and before main.ts wired it).
export function workspaceDir(dataDir: string, projectId: string, purpose: WorkspacePurpose): string {
  if (current) {
    try {
      return current.dir(projectId, purpose);
    } catch {
      /* below */
    }
  }
  return projectWorkspace(dataDir, projectId);
}
