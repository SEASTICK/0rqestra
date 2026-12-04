import crypto from "node:crypto";
import { parseChanges, RemoteWorkspaceError, type ChangesPage, type RemoteFile, type SyncBackend } from "./remote-workspace";

// A managed workspace (0rqestra Cloud) in this Supabase project's Storage (migration
// …_project_workspaces.sql). Every call uses the member's own session; row-level security and the storage
// policies decide on each one. Contents are stored by their SHA-256 (<project>/blobs/<sha256>) and never
// overwritten; a path changes only through commit_workspace_file when the version this computer last saw
// is still current. Before anything is uploaded the database checks the project's quota and the total
// for all managed workspaces; when the project is full, old versions are cleaned up first and the upload
// is tried once more. After changes, old versions past their retention are removed (claim → delete
// through the Storage API → finish). Nothing here costs more than the Supabase plan.

export interface ManagedCalls {
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  select<T>(table: string, query: string): Promise<T[]>;
  upload(name: string, data: Buffer): Promise<void>;
  download(name: string): Promise<Buffer>;
  removeObjects(names: string[]): Promise<string[]>;
}

export interface ManagedUsage {
  quota_bytes: number; used_bytes: number; current_bytes: number; history_bytes: number; files: number; percent: number;
  retention_days: number; cleanup_at_percent: number; warning: "high" | "almost_full" | "full" | null;
  cloud_used_bytes: number; cloud_total_bytes: number; cloud_warning: "almost_full" | "full" | null;
}

const sha = (data: Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;

export class ManagedWorkspaceClient implements SyncBackend {
  readonly kind = "managed" as const;

  constructor(private readonly projectId: string, private readonly calls: ManagedCalls) {}

  private name(hash: string): string {
    return `${this.projectId}/blobs/${hash}`;
  }

  async list(): Promise<RemoteFile[]> {
    // Access first: row-level security shows a member without access an empty list, which a mirror must
    // never take for "every file was removed" (it would delete this computer's copies). workspace_usage
    // refuses instead when access has ended.
    await this.usage();
    const rows = await this.calls.select<{ path: string; sha256: string; size: number; updated_at: string; updated_by: string | null }>(
      "workspace_files", `select=path,sha256,size,updated_at,updated_by&project_id=eq.${this.projectId}&order=path.asc`,
    );
    return rows.map((r) => ({ path: r.path, sha256: r.sha256, size: Number(r.size), updatedAt: r.updated_at, updatedBy: r.updated_by }));
  }

  async get(_rel: string, hash: string): Promise<Buffer> {
    void _rel;
    return this.calls.download(this.name(hash));
  }

  usage(): Promise<ManagedUsage> {
    return this.calls.rpc<ManagedUsage>("workspace_usage", { p_project_id: this.projectId });
  }

  // Asks for room for a content; when the project is full, cleans up old versions and asks once more.
  private async begin(hash: string, size: number): Promise<"exists" | "upload"> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await this.calls.rpc<{ status: string; used_bytes?: number; quota_bytes?: number; max_file_bytes?: number }>("begin_workspace_upload", { p_project_id: this.projectId, p_sha256: hash, p_size: size });
      if (r.status === "exists" || r.status === "upload") return r.status;
      if (r.status === "too_large") throw new RemoteWorkspaceError("quota", `A file may be at most ${mb(Number(r.max_file_bytes ?? 0))}.`);
      if (r.status === "cloud_full") throw new RemoteWorkspaceError("quota", "0rqestra Cloud has no room left for more files right now. Nothing was lost; try again later or remove files.");
      if (r.status === "full") {
        if (attempt === 0 && (await this.cleanup(size)).removed > 0) continue;
        throw new RemoteWorkspaceError("quota", `The workspace is full (${mb(Number(r.used_bytes ?? 0))} of ${mb(Number(r.quota_bytes ?? 0))}). Old versions were already removed; remove files or ask the owner for more space.`);
      }
      throw new RemoteWorkspaceError("bad_request", "The server gave an unknown answer.");
    }
    throw new RemoteWorkspaceError("quota", "The workspace is full.");
  }

  async put(rel: string, data: Buffer, base: string | null): Promise<string> {
    const hash = sha(data);
    for (let attempt = 0; ; attempt++) {
      if ((await this.begin(hash, data.length)) === "upload") await this.calls.upload(this.name(hash), data);
      try {
        const r = await this.calls.rpc<{ ok: boolean; current?: string | null }>("commit_workspace_file", { p_project_id: this.projectId, p_path: rel, p_base: base, p_sha256: hash });
        if (r.ok) return hash;
        // Our own earlier write whose answer was lost counts as done.
        if (r.current === hash) return hash;
        throw new RemoteWorkspaceError("conflict", `${rel} was changed by someone else.`, r.current ?? null);
      } catch (error) {
        // The content was cleaned up between announcing and committing: announce and upload again, once.
        if (attempt === 0 && error instanceof Error && /workspace_blob_missing|uploaded content is missing/.test(error.message)) continue;
        throw error;
      }
    }
  }

  async remove(rel: string, base: string): Promise<void> {
    const r = await this.calls.rpc<{ ok: boolean; current?: string | null }>("delete_workspace_file", { p_project_id: this.projectId, p_path: rel, p_base: base });
    if (!r.ok) throw new RemoteWorkspaceError("conflict", `${rel} was changed by someone else.`, r.current ?? null);
  }

  // Removes what the database says may go: old versions past the retention (or the oldest while the
  // project is near its quota) and uploads never committed. Current files are never among them.
  // needBytes: room an upload needs now (old versions go, oldest first, until it fits).
  async cleanup(needBytes = 0): Promise<{ removed: number }> {
    const claimed = await this.calls.rpc<{ names: string[] }>("claim_workspace_cleanup", { p_project_id: this.projectId, p_need_bytes: needBytes });
    const names = Array.isArray(claimed.names) ? claimed.names : [];
    if (!names.length) return { removed: 0 };
    for (let i = 0; i < names.length; i += 100) await this.calls.removeObjects(names.slice(i, i + 100));
    const removed = await this.calls.rpc<number>("finish_workspace_cleanup", { p_project_id: this.projectId });
    return { removed: Number(removed) || 0 };
  }

  async afterChanges(): Promise<void> {
    await this.cleanup();
  }

  // ---- phase 4 (migration …_workspace_sync.sql) ----

  // File changes after a version. A member whose workspace access ended gets no file changes at all,
  // which must never be taken for "nothing changed": it is refused here instead.
  async changes(since: number, limit = 500): Promise<ChangesPage> {
    const r = await this.calls.rpc<Record<string, unknown>>("workspace_changes", { p_project_id: this.projectId, p_since: Math.max(0, Math.floor(since)), p_limit: limit });
    if (r.files === false) {
      // Why: workspace_usage refuses with the reason (access revoked by the owner, or no longer a member).
      let reason = "Your access to this workspace has ended.";
      try {
        await this.usage();
      } catch (error) {
        if (error instanceof Error && error.message) reason = error.message;
      }
      throw new RemoteWorkspaceError("forbidden", reason);
    }
    return parseChanges(r);
  }

  // Contents are stored by their hash, so a download is always the version asked for (or fails). A content
  // that is gone was removed by the cleanup, which only removes versions a later change replaced: the
  // sync engine then skips to that later change ("not_found").
  async getVersion(_rel: string, hash: string): Promise<{ data: Buffer; sha256: string | null }> {
    void _rel;
    try {
      return { data: await this.calls.download(this.name(hash)), sha256: hash };
    } catch (error) {
      const cause = (error as { cause?: { status?: unknown; message?: unknown } })?.cause;
      if (Number(cause?.status) === 404 || /not found/i.test(`${String(cause?.message ?? "")} ${(error as Error)?.message ?? ""}`)) throw new RemoteWorkspaceError("not_found", "That version is no longer stored.");
      throw error;
    }
  }

  async storedVersion(rel: string, hash: string): Promise<Buffer> {
    const got = await this.getVersion(rel, hash);
    if (sha(got.data) !== hash) throw new RemoteWorkspaceError("unavailable", "That version arrived damaged; try again.");
    return got.data;
  }

  async putOp(rel: string, data: Buffer, base: string | null, opId: string): Promise<{ sha256: string; seq: number | null }> {
    const hash = sha(data);
    for (let attempt = 0; ; attempt++) {
      if ((await this.begin(hash, data.length)) === "upload") {
        try {
          await this.calls.upload(this.name(hash), data);
        } catch (error) {
          // The same content was stored by an earlier attempt whose answer was lost: that is fine.
          if (!(error instanceof Error && /already exists|Duplicate|409/i.test(error.message))) throw error;
        }
      }
      try {
        const r = await this.calls.rpc<{ ok: boolean; seq?: number | null; current?: string | null }>("sync_put_file", { p_project_id: this.projectId, p_op_id: opId, p_path: rel, p_base: base, p_sha256: hash });
        if (r.ok || r.current === hash) return { sha256: hash, seq: typeof r.seq === "number" ? r.seq : null };
        throw new RemoteWorkspaceError("conflict", `${rel} was changed by someone else.`, r.current ?? null);
      } catch (error) {
        if (attempt === 0 && error instanceof Error && /workspace_blob_missing|uploaded content is missing/.test(error.message)) continue;
        throw error;
      }
    }
  }

  async removeOp(rel: string, base: string, opId: string): Promise<{ seq: number | null }> {
    const r = await this.calls.rpc<{ ok: boolean; seq?: number | null; current?: string | null }>("sync_delete_file", { p_project_id: this.projectId, p_op_id: opId, p_path: rel, p_base: base });
    if (!r.ok) throw new RemoteWorkspaceError("conflict", `${rel} was changed by someone else.`, r.current ?? null);
    return { seq: typeof r.seq === "number" ? r.seq : null };
  }

  async renameOp(from: string, to: string, base: string, opId: string): Promise<{ seq: number | null }> {
    const r = await this.calls.rpc<{ ok: boolean; seq?: number | null; current?: string | null; reason?: string }>("sync_rename_file", { p_project_id: this.projectId, p_op_id: opId, p_from: from, p_to: to, p_base: base });
    if (!r.ok) throw new RemoteWorkspaceError("conflict", r.reason === "target_exists" ? `${to} already exists.` : `${from} was changed by someone else.`, r.current ?? null);
    return { seq: typeof r.seq === "number" ? r.seq : null };
  }
}

// Contents this person uploaded to projects that were deleted since, so they stop using space.
export async function cleanupOrphans(calls: ManagedCalls): Promise<number> {
  const r = await calls.rpc<{ names: string[]; projects: string[] }>("claim_orphaned_workspace_blobs", {});
  const names = Array.isArray(r.names) ? r.names : [];
  if (!names.length) return 0;
  for (let i = 0; i < names.length; i += 100) await calls.removeObjects(names.slice(i, i + 100));
  let n = 0;
  for (const p of Array.isArray(r.projects) ? r.projects : []) n += Number(await calls.rpc<number>("finish_workspace_cleanup", { p_project_id: p })) || 0;
  return n;
}
