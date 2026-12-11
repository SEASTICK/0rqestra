// Account sync in the main process: keeps the window's projects, conversations and messages the same on every
// device of the signed-in account (supabase/migrations/20261211120000_account_sync.sql).
//
// The window owns its projects and tells this engine about each save (`local`). The engine:
//   - pulls what other devices changed since the revision it has seen, and hands the window only items that
//     differ from what it has (`emit`), so the window merges them (sync-items.ts applyItems);
//   - then pushes what changed here since the last agreed state (diff), a few at a time;
//   - pulls again every `pollMs` while signed in.
// Pull comes before push, so a change made elsewhere is known before this device's own change is sent. Each
// change names the item's revision this device last saw (`base`), and each push the revision it has pulled up to
// (`p_seen`): the server refuses a deletion of something this device has not seen in full, and sends it back.
//
// The agreed state is kept per account (one file per account id, a hash per item, no contents), so one
// account's data never leaves with another account's session on the same computer.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_CHANGES_PER_PUSH, diff, flatten, mergeMemory, type BaseEntry, type RemoteItem, type SyncChange, type WindowProject } from "./sync-items";

export type SyncRpc = (fn: "sync_push" | "sync_pull", args: Record<string, unknown>) => Promise<unknown>;

export interface SyncStatus {
  state: "off" | "syncing" | "synced" | "offline" | "error";
  userId: string | null;
  lastSyncedAt: number | null;
  // Items that stay on this device (an id the server refuses, or larger than its limit).
  localOnly: number;
  problem: string | null;
}

export interface AccountSyncDeps {
  rpc: SyncRpc;
  dir: string;
  // Sends items from other devices to the window, numbered: the window says which number it has applied.
  emit: (gen: number, items: RemoteItem[]) => void;
  onStatus?: (status: SyncStatus) => void;
  now?: () => number;
  pollMs?: number;
  // After an error the server gave (not a lost connection): asked again less often.
  errorPollMs?: number;
  pushDelayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Saved {
  version: 1;
  userId: string;
  since: number;
  after: string;
  base: [string, BaseEntry][];
  // Items sent to the window that it has not confirmed yet (sent again when it opens).
  unacked: RemoteItem[];
  // While starting over after the server removed old tombstones: what this device had agreed before.
  known?: [string, BaseEntry][];
}

export const hashBody = (body: unknown): string => crypto.createHash("sha256").update(JSON.stringify(body)).digest("base64url");

interface PushResult {
  rev: number;
  applied: number;
  ignored: string[];
}
interface PullResult {
  rev: number;
  reset?: boolean;
  items: RemoteItem[];
  more: boolean;
  next: { since: number; after: string };
}

export class AccountSync {
  private userId: string | null = null;
  private since = 0;
  private after = "";
  private base = new Map<string, BaseEntry>();
  private latest: WindowProject[] | null = null;
  // Items from other devices the window has not confirmed, and the number of the latest sending. Until the
  // window confirms it, nothing is pushed: what it reports would not have them yet and would read as deleted.
  private unacked: RemoteItem[] = [];
  private gen = 0;
  private windowGen = -1;
  // No agreed state on this device yet for this account: on the first pull the account's copy wins over what
  // this device has for the same item (new items here are still sent).
  private fresh = false;
  // Starting over (see Saved.known): items agreed before that the account no longer has were deleted elsewhere.
  private known: Map<string, BaseEntry> | null = null;
  // When each item last changed here and was not yet agreed, so a later change from another device wins and an
  // earlier one does not.
  private dirtyAt = new Map<string, number>();
  private running: Promise<void> | null = null;
  private again = false;
  private pushTimer: unknown = null;
  private pollTimer: unknown = null;
  private status: SyncStatus = { state: "off", userId: null, lastSyncedAt: null, localOnly: 0, problem: null };
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: AccountSyncDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  get current(): SyncStatus {
    return { ...this.status };
  }

  // Signed in (or another account signed in): load that account's agreed state and sync. null: signed out.
  start(userId: string | null): void {
    if (userId === this.userId) return;
    this.stopTimers();
    this.userId = userId;
    this.latest = null;
    this.dirtyAt.clear();
    this.windowGen = -1;
    if (!userId) {
      this.base = new Map();
      this.since = 0;
      this.after = "";
      this.unacked = [];
      this.known = null;
      this.setStatus({ state: "off", userId: null, lastSyncedAt: null, localOnly: 0, problem: null });
      return;
    }
    const saved = this.load(userId);
    this.base = new Map(saved?.base ?? []);
    this.since = saved?.since ?? 0;
    this.after = saved?.after ?? "";
    this.unacked = saved?.unacked ?? [];
    this.known = saved?.known ? new Map(saved.known) : null;
    this.gen += 1;
    this.fresh = !saved;
    this.setStatus({ state: "syncing", userId, lastSyncedAt: null, localOnly: 0, problem: null });
    this.kick();
  }

  // The window opened (or the account changed): what it has to apply first.
  attach(): { gen: number; items: RemoteItem[] } {
    return { gen: this.gen, items: [...this.unacked] };
  }

  // The window saved its projects, having applied every sending up to `gen`.
  local(gen: number, projects: WindowProject[]): void {
    if (!this.userId) return;
    this.latest = projects;
    this.windowGen = gen;
    if (gen !== this.gen) return;
    if (this.unacked.length) {
      this.unacked = [];
      this.save(this.userId);
    }
    const at = this.now();
    const now = flatten(projects);
    for (const change of diff(this.base, now, at, hashBody)) if (!this.dirtyAt.has(change.id)) this.dirtyAt.set(change.id, at);
    if (this.pushTimer) return;
    this.pushTimer = this.setTimer(() => {
      this.pushTimer = null;
      this.kick();
    }, this.deps.pushDelayMs ?? 800);
  }

  // Runs a pull and push now (also what the poll timer and "Sync now" call). Resolves when done.
  syncNow(): Promise<void> {
    return this.kick();
  }

  stop(): void {
    this.stopTimers();
    this.userId = null;
  }

  private kick(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.cycle();
      } while (this.again && this.userId);
    })().finally(() => {
      this.running = null;
      this.schedulePoll();
    });
    return this.running;
  }

  private async cycle(): Promise<void> {
    const user = this.userId;
    if (!user) return;
    try {
      await this.pull(user);
      if (this.userId !== user) return;
      await this.push(user);
      if (this.userId !== user) return;
      const local = this.latest ? flatten(this.latest).skipped.length : this.status.localOnly;
      this.setStatus({ state: "synced", userId: user, lastSyncedAt: this.now(), localOnly: local, problem: null });
    } catch (error) {
      if (this.userId !== user) return;
      const message = error instanceof Error ? error.message : String(error);
      const offline = /fetch failed|network|offline|ENOTFOUND|ECONNREFUSED|timed? ?out/i.test(message);
      this.setStatus({ ...this.status, state: offline ? "offline" : "error", problem: offline ? null : message });
    }
  }

  private async pull(user: string): Promise<void> {
    const seen = new Set<string>();
    for (;;) {
      const page = (await this.deps.rpc("sync_pull", { p_since: this.since, p_after: this.after, p_limit: 1000 })) as PullResult;
      if (this.userId !== user) return;
      if (page?.reset) {
        // Tombstones this device never saw are gone from the server: start over from the account's copy.
        if (!this.known) this.known = new Map(this.base);
        this.base = new Map();
        this.since = 0;
        this.after = "";
        this.fresh = true;
        seen.clear();
        this.save(user);
        continue;
      }
      const items = Array.isArray(page?.items) ? page.items : [];
      const forWindow: RemoteItem[] = [];
      const current = this.latest ? flatten(this.latest).items : null;
      for (const item of items) {
        seen.add(item.id);
        const dirty = this.dirtyAt.get(item.id);
        if (item.deleted) {
          for (const id of [...this.base.keys()]) if (id === item.id || id.startsWith(`${item.id}/`)) this.base.delete(id);
          for (const id of [...this.dirtyAt.keys()]) if (id === item.id || id.startsWith(`${item.id}/`)) this.dirtyAt.delete(id);
          forWindow.push(item);
          continue;
        }
        if (!item.body) continue;
        const h = hashBody(item.body);
        const agreed: BaseEntry = { kind: item.kind, hash: h, rev: item.rev };
        // A change made here later than the other device's stays; it is pushed next, on top of this revision.
        if (dirty !== undefined && dirty > item.at && !this.fresh) {
          this.base.set(item.id, agreed);
          continue;
        }
        this.base.set(item.id, agreed);
        this.dirtyAt.delete(item.id);
        const mine = current?.get(item.id);
        // The window already has exactly this (its own change coming back): nothing to merge.
        if (mine && hashBody(mine.body) === h) continue;
        // First sync: the account's copy wins, but the memory of a project both have is kept from both.
        if (this.fresh && mine && item.kind === "project") {
          forWindow.push({ ...item, body: mergeMemory(item.body, mine.body) });
          continue;
        }
        forWindow.push(item);
      }
      this.since = page.next?.since ?? this.since;
      this.after = page.next?.after ?? this.after;
      if (!page.more && this.known) {
        // Done starting over: what was agreed before and is not in the account any more was deleted elsewhere.
        const gone: string[] = [];
        for (const [id, entry] of [...this.known].sort(([x], [y]) => x.localeCompare(y))) {
          if (seen.has(id) || this.base.has(id) || gone.some((g) => id.startsWith(`${g}/`))) continue;
          gone.push(id);
          forWindow.push({ id, kind: entry.kind, body: null, deleted: true, at: 0, rev: 0 });
        }
        this.known = null;
      }
      if (forWindow.length) {
        this.unacked = mergeItems(this.unacked, forWindow);
        this.gen += 1;
      }
      this.save(user);
      if (forWindow.length) this.deps.emit(this.gen, [...this.unacked]);
      if (!page.more) break;
    }
    this.fresh = false;
  }

  private async push(user: string): Promise<void> {
    if (!this.latest || this.windowGen !== this.gen) return;
    const now = flatten(this.latest);
    const changes = diff(this.base, now, this.now(), hashBody).map((c) => ({ ...c, at: this.dirtyAt.get(c.id) ?? c.at }));
    for (let i = 0; i < changes.length; i += MAX_CHANGES_PER_PUSH) {
      const batch = changes.slice(i, i + MAX_CHANGES_PER_PUSH);
      const result = (await this.deps.rpc("sync_push", { p_changes: batch, p_seen: this.since })) as PushResult;
      if (this.userId !== user) return;
      const ignored = new Set(result?.ignored ?? []);
      for (const change of batch) this.agree(change, ignored.has(change.id), result.rev);
      this.save(user);
    }
  }

  private agree(change: SyncChange, ignored: boolean, rev: number): void {
    this.dirtyAt.delete(change.id);
    // The server kept something else (a later change, or a deletion; for a refused deletion, everything inside
    // is sent again): the next pull brings it, and the window gets it back.
    if (ignored) return;
    if (change.deleted) {
      for (const id of [...this.base.keys()]) if (id === change.id || id.startsWith(`${change.id}/`)) this.base.delete(id);
    } else if (change.body) {
      this.base.set(change.id, { kind: change.kind, hash: hashBody(change.body), rev });
    }
  }

  private schedulePoll(): void {
    if (!this.userId || this.pollTimer) return;
    this.pollTimer = this.setTimer(() => {
      this.pollTimer = null;
      void this.kick();
    }, this.status.state === "error" ? (this.deps.errorPollMs ?? 300_000) : (this.deps.pollMs ?? 20_000));
  }

  private stopTimers(): void {
    if (this.pushTimer) this.clearTimer(this.pushTimer);
    if (this.pollTimer) this.clearTimer(this.pollTimer);
    this.pushTimer = null;
    this.pollTimer = null;
  }

  private setStatus(status: SyncStatus): void {
    this.status = status;
    this.deps.onStatus?.({ ...status });
  }

  private file(userId: string): string {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(userId)) throw new Error("Bad account id.");
    return path.join(this.deps.dir, `${userId}.json`);
  }

  private load(userId: string): Saved | null {
    try {
      const v = JSON.parse(fs.readFileSync(this.file(userId), "utf8")) as Saved;
      if (v?.version !== 1 || v.userId !== userId || !Array.isArray(v.base) || typeof v.since !== "number") return null;
      return { ...v, after: typeof v.after === "string" ? v.after : "", unacked: Array.isArray(v.unacked) ? v.unacked : [], ...(Array.isArray(v.known) ? { known: v.known } : {}) };
    } catch {
      return null;
    }
  }

  private save(userId: string): void {
    const saved: Saved = { version: 1, userId, since: this.since, after: this.after, base: [...this.base], unacked: this.unacked, ...(this.known ? { known: [...this.known] } : {}) };
    try {
      fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
      const file = this.file(userId);
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch {
      /* kept in memory; the next save tries again */
    }
  }
}

// The latest of each item, in the order they arrived.
function mergeItems(earlier: readonly RemoteItem[], later: readonly RemoteItem[]): RemoteItem[] {
  const byId = new Map<string, RemoteItem>();
  for (const item of [...earlier, ...later]) {
    byId.delete(item.id);
    byId.set(item.id, item);
  }
  return [...byId.values()];
}
