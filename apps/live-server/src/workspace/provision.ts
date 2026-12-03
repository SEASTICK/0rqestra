import fs from "node:fs";
import type { ProjectInfo, WorkspaceStore } from "./store.js";

// Provisioning for an owner-run workspace server. (Managed workspaces, 0rqestra Cloud, live in the
// Supabase project's Storage and need no server: migration …_project_workspaces.sql.)
//
// Storage is the server's own disk (LocalStorage); a StorageProvisioner can say it is not ready yet (for
// example a disk that is still being mounted), and provisioning then fails with a retryable error.
// Per project: the project's folder and quota (WorkspaceStore.ensureProject), idempotent.

export interface StorageStatus { kind: "local"; ready: boolean; detail: string }

export interface StorageProvisioner {
  ensureStorage(): Promise<StorageStatus>;
}

export class LocalStorage implements StorageProvisioner {
  constructor(private readonly root: string) {}
  async ensureStorage(): Promise<StorageStatus> {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    return { kind: "local", ready: true, detail: this.root };
  }
}

export class ProvisionError extends Error {
  constructor(readonly retryable: boolean, message: string) {
    super(message);
  }
}

// Provisioning a project: storage first (once), then the project's folder and quota. Idempotent.
export async function provisionProject(storage: StorageProvisioner, store: WorkspaceStore, projectId: string, quotaBytes: number): Promise<{ created: boolean; info: ProjectInfo; storage: StorageStatus }> {
  const s = await storage.ensureStorage();
  if (!s.ready) throw new ProvisionError(true, `Storage is not ready: ${s.detail}`);
  const r = await store.ensureProject(projectId, quotaBytes);
  return { ...r, storage: s };
}
