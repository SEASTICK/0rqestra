import type { AccessService, WorkspaceGrant } from "../access/access-service";
import { safeRelativePath } from "../team/plan";
import type { ResolvedWorkspace } from "./types";

export const WORKSPACE_FILES = "/workspace/files";

export interface WorkspaceFileRef {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly path: string;
  // Metadata token for this observed file. Content versions use the runner's existing SHA-256.
  readonly stamp: string;
}

type WorkspaceAccess = Pick<AccessService, "inspectWorkspaceFile" | "readWorkspaceFile"> & Partial<Pick<AccessService, "inspectWorkspaceFiles">>;

export class VirtualResources {
  constructor(
    private readonly workspace: ResolvedWorkspace,
    private readonly access: WorkspaceAccess,
    private readonly grant?: WorkspaceGrant,
  ) {}

  private isAvailable(): boolean {
    const { source, location, purpose } = this.workspace;
    if (this.grant) return source === "granted-folder" && purpose === "access" && (location?.kind === "local" || location?.kind === "github");
    return source === "app" && location?.kind === "app" && purpose === "team-run";
  }

  // The paths come from the approved task in main, never from a caller-selected scope or a scan
  // of the checkout. The app workspace has its own identity even when a linked checkout exists.
  listResources(allowed: ReadonlySet<string>): WorkspaceFileRef[] {
    const { projectId, location, dir } = this.workspace;
    if (!location || !this.isAvailable()) return [];
    const resources: WorkspaceFileRef[] = [];
    const safe = [...allowed].filter((relative) => safeRelativePath(relative) === relative);
    // One access check for the whole list when the service offers it (much faster for a large project).
    const stamps = this.access.inspectWorkspaceFiles?.(projectId, dir, safe, this.grant);
    for (const relative of safe) {
      let stamp = stamps?.get(relative);
      if (!stamps) {
        try {
          stamp = this.access.inspectWorkspaceFile(projectId, dir, relative, this.grant).stamp;
        } catch {
          // Missing and denied resources have the same externally visible result.
        }
      }
      if (stamp) resources.push({ projectId, workspaceId: location.id, path: `${WORKSPACE_FILES}/${relative}`, stamp });
    }
    return resources;
  }

  readResource(ref: WorkspaceFileRef, allowed: ReadonlySet<string>, maxChars: number, options?: { version?: string; lines?: readonly [number, number] }): { content: string; version: string } | null {
    const { projectId, location, dir } = this.workspace;
    const prefix = `${WORKSPACE_FILES}/`;
    if (!location || !this.isAvailable() ||
        ref.projectId !== projectId || ref.workspaceId !== location.id || !ref.path.startsWith(prefix)) return null;
    const relative = ref.path.slice(prefix.length);
    if (safeRelativePath(relative) !== relative || !allowed.has(relative) || !Number.isSafeInteger(maxChars) || maxChars <= 0) return null;
    const lines = options?.lines;
    if (lines && (!lines.every(Number.isSafeInteger) || lines[0] < 1 || lines[1] < lines[0])) return null;
    try {
      return this.access.readWorkspaceFile(projectId, dir, relative, ref.stamp, maxChars, options?.version, lines, this.grant);
    } catch {
      return null;
    }
  }
}
