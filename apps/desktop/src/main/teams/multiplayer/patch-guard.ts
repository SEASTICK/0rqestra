// Live file synchronization rules between computers (Lightweight Manager phase 8.5, 8.4, 8.12). Plain rules.
//
// The transport and storage already exist (workspace-sync.ts: an ordered, versioned change log per project; every
// change carries the version it was based on; downloads are checked against their hash; the built-in rules refuse
// credentials and dependencies). Phase 8 adds what multiplayer needs on top:
//
// Sending (decideOutgoing): a local change is offered to the shared project only when
//   - the path may be synchronized at all (the built-in rules: never credentials, private configuration, secrets),
//   - nobody else holds a reservation that covers it (the server's answer, which is authoritative: the database
//     refuses such a write anyway, "path_reserved"), and
//   - the server can confirm ownership right now (connected, the reservation view is fresh). When it cannot, the change
//     stays local ("held") with the reason: isolated local work continues, nothing reaches the shared project unchecked.
// A held change is never dropped: the file stays as the person left it and is offered again later.
//
// Receiving (IncomingPatches): events arrive in the server's order (seq). Duplicates and replays are ignored, an event
// that arrives early waits for the ones before it, a gap that does not close asks for a resync, and the echo of our own
// change is recognised (so two computers never send the same change back and forth). A remote change is applied only
// when the local file is still the version it was based on; otherwise both versions are kept (the person's local
// change is never overwritten).
//
// Layers (layerOf): a change is "local" (only here), "live" (accepted by the shared project), "verified" (the shared
// checks passed at a project version that contains it) or "published" (in a GitHub commit). Live Sync never commits or
// pushes: publishing is always the person's own GitHub action.

import { syncablePath, builtinExclusion } from "../../workspace/sync-policy";

export interface Reservation { userId: string; name: string; paths: string[]; expiresAt: number }
export interface OwnershipView {
  // The project's active reservations as the server last reported them.
  reservations: Reservation[];
  // When that answer came (server-confirmed); null: never, or the connection was lost since.
  confirmedAt: number | null;
}

export type Outgoing =
  | { send: true; path: string }
  | { send: false; path: string; held: "not_syncable" | "reserved" | "unconfirmed"; reason: string; holder?: string };

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const overlaps = (a: string, b: string) => { const x = norm(a); const y = norm(b); return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`); };

// How old the reservation view may be before ownership counts as unconfirmed.
export const OWNERSHIP_FRESH_MS = 30_000;

export function decideOutgoing(rel: string, me: string, view: OwnershipView, now: number): Outgoing {
  const safe = syncablePath(rel);
  if (!safe) {
    const why = builtinExclusion(rel);
    return { send: false, path: rel, held: "not_syncable", reason: why === "secret" ? "Credentials and private configuration are never synchronized." : "This path is not synchronized." };
  }
  if (view.confirmedAt === null || now - view.confirmedAt > OWNERSHIP_FRESH_MS) {
    return { send: false, path: safe, held: "unconfirmed", reason: "The server cannot confirm who may write this file right now. The change stays on this computer until it can." };
  }
  const holder = view.reservations.find((r) => r.userId !== me && r.expiresAt > now && r.paths.some((p) => overlaps(p, safe)));
  if (holder) return { send: false, path: safe, held: "reserved", holder: holder.name, reason: `${holder.name} has reserved ${safe}. Your change stays on this computer until the reservation ends.` };
  return { send: true, path: safe };
}

// After a reconnect nothing is assumed: the view is unconfirmed until the server answers again.
export function afterReconnect(view: OwnershipView): OwnershipView {
  return { reservations: view.reservations, confirmedAt: null };
}

export interface PatchEvent {
  seq: number;
  opId: string;
  // The computer (app session) that made the change.
  origin: string;
  kind: "put" | "delete" | "rename";
  path: string;
  from: string | null;
  // The version the change was based on, and the version it leads to (null: removed).
  base: string | null;
  sha: string | null;
}

export type Applied =
  | { action: "apply"; event: PatchEvent }
  | { action: "own"; event: PatchEvent }
  | { action: "keep_both"; event: PatchEvent; local: string | null }
  | { action: "refused"; event: PatchEvent; reason: string };

// What this computer has of each file: the version last agreed with the project (base) and what is on disk now.
export interface LocalFiles {
  base(path: string): string | null | undefined;
  current(path: string): string | null;
}

export class IncomingPatches {
  private cursor: number;
  private readonly early = new Map<number, PatchEvent>();
  private readonly seenOps = new Set<string>();
  duplicates = 0;
  outOfOrder = 0;
  echoes = 0;
  constructor(cursor: number, private readonly me: string, private readonly maxGap = 200) {
    this.cursor = cursor;
  }
  get version(): number {
    return this.cursor;
  }
  // Takes one event in any order; returns the events that may now be applied, in order, and whether a resync is
  // needed (a gap that is too large to wait for).
  receive(e: PatchEvent, local: LocalFiles): { results: Applied[]; resync: boolean } {
    if (e.seq <= this.cursor || this.early.has(e.seq) || this.seenOps.has(e.opId)) {
      this.duplicates += 1;
      return { results: [], resync: false };
    }
    if (e.seq > this.cursor + 1) {
      this.outOfOrder += 1;
      this.early.set(e.seq, e);
      return { results: [], resync: this.early.size > this.maxGap };
    }
    const results: Applied[] = [];
    let next: PatchEvent | undefined = e;
    while (next) {
      results.push(this.decide(next, local));
      this.cursor = next.seq;
      this.seenOps.add(next.opId);
      next = this.early.get(this.cursor + 1);
      if (next) this.early.delete(next.seq);
    }
    return { results, resync: false };
  }
  // After a resync the cursor jumps to the snapshot's version; anything older that arrives later is a duplicate.
  resyncedTo(version: number): void {
    this.cursor = Math.max(this.cursor, version);
    for (const s of [...this.early.keys()]) if (s <= this.cursor) this.early.delete(s);
  }
  private decide(e: PatchEvent, local: LocalFiles): Applied {
    if (e.origin === this.me) { this.echoes += 1; return { action: "own", event: e }; }
    for (const p of [e.path, e.from].filter((x): x is string => x !== null)) {
      if (!syncablePath(p)) return { action: "refused", event: e, reason: `Refused path from the shared project: ${p}` };
    }
    const at = e.kind === "rename" ? e.from! : e.path;
    const base = local.base(at);
    const current = local.current(at);
    // Already there (a replay after a crash): nothing to do, but it is applied (idempotent).
    if (e.kind !== "rename" && current === e.sha) return { action: "apply", event: e };
    const unchangedHere = current === (base ?? null);
    if (!unchangedHere) return { action: "keep_both", event: e, local: current };
    return { action: "apply", event: e };
  }
}

export type Layer = "local" | "live" | "verified" | "published";
// change: the project version (seq) at which the shared project accepted it (null: not yet). verifiedAt: the project
// version the last passing shared verification ran on. publishedSha: whether a GitHub commit contains this content.
export function layerOf(change: { acceptedAt: number | null }, verifiedAt: number | null, published: boolean): Layer {
  if (published) return "published";
  if (change.acceptedAt === null) return "local";
  if (verifiedAt !== null && verifiedAt >= change.acceptedAt) return "verified";
  return "live";
}

// What the app shows about synchronization, in one line.
export function syncStatusLine(o: { connected: boolean; held: Outgoing[]; pending: number; conflicts: number; version: number }): string {
  if (!o.connected) return o.pending || o.held.length ? `Offline: ${o.pending + o.held.length} change(s) kept on this computer until the server confirms them.` : "Offline: changes stay on this computer.";
  const reserved = o.held.filter((h) => !h.send && h.held === "reserved");
  if (reserved.length) return `${reserved.length} change(s) wait for a teammate's reservation (${[...new Set(reserved.map((h) => (h.send ? "" : h.holder)))].join(", ")}).`;
  if (o.conflicts) return `${o.conflicts} file(s) changed here and there: both versions kept until you choose.`;
  if (o.pending) return `Sending ${o.pending} change(s)…`;
  return `Up to date (version ${o.version}).`;
}
