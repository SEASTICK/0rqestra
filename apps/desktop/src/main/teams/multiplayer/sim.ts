// A simulated shared project for tests and the phase 8 benchmark: one in-memory "server" with the rules the real
// services enforce (Supabase: membership, atomic reservations with rotating lease tokens, atomic task claims, versioned
// file writes refused on a stale base or a path reserved by someone else; the Live Event Server: one ordered event log
// per project with an epoch that changes on restart, addressed delivery), and any number of simulated clients, each with
// its own files, its own Manager gate and the phase 8 sync rules. The real database rules are tested separately against
// PostgreSQL (multiplayer.pg.test.ts). A simulated client is never a verified two-computer test.

import { createHash, randomUUID } from "node:crypto";
import { syncablePath } from "../../workspace/sync-policy";
import { ManagerGate, type BridgeEvent, type Role } from "./bridge";
import { IncomingPatches, afterReconnect, decideOutgoing, type OwnershipView, type Outgoing, type PatchEvent } from "./patch-guard";
import type { CrossTeamMessage } from "./messages";

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const overlaps = (a: string, b: string) => { const x = a.toLowerCase().replace(/\/+$/, ""); const y = b.toLowerCase().replace(/\/+$/, ""); return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`); };

export class SimError extends Error {
  constructor(readonly code: string, message?: string) { super(message ?? code); }
}

interface Lease { id: string; project: string; user: string; name: string; runId: string; paths: string[]; token: string; expiresAt: number; status: "active" | "released" }
interface Claim { key: string; project: string; user: string | null; runId: string | null; token: string | null; expiresAt: number; status: "open" | "claimed" | "done"; dependsOn: string[] }
type Frame = { kind: "patch"; event: PatchEvent } | { kind: "message"; message: CrossTeamMessage } | { kind: "revoked" };

export interface ServerStats { writes: number; refusedReserved: number; refusedStale: number; refusedPath: number; refusedAccess: number; replayedOps: number; frames: number; bytes: number; claimsRefused: number }

export class SimServer {
  now = 0;
  epoch = randomUUID();
  // Durable (Supabase): survives a restart.
  private readonly members = new Map<string, Map<string, Role>>();
  private readonly leases: Lease[] = [];
  private readonly claims = new Map<string, Claim>();
  private readonly files = new Map<string, Map<string, string>>();
  private readonly ops = new Map<string, number>();
  private readonly seqs = new Map<string, number>();
  readonly log = new Map<string, PatchEvent[]>();
  // In memory (Live Event Server): lost on restart.
  private readonly subscribers = new Map<string, Set<SimClient>>();
  stats: ServerStats = { writes: 0, refusedReserved: 0, refusedStale: 0, refusedPath: 0, refusedAccess: 0, replayedOps: 0, frames: 0, bytes: 0, claimsRefused: 0 };
  ttlMs = 120_000;

  addMember(project: string, user: string, role: Role): void {
    if (!this.members.has(project)) this.members.set(project, new Map());
    this.members.get(project)!.set(user, role);
  }
  roleOf(project: string, user: string): Role | null {
    return this.members.get(project)?.get(user) ?? null;
  }
  revoke(project: string, user: string): void {
    this.members.get(project)?.delete(user);
    for (const c of [...(this.subscribers.get(project) ?? [])]) if (c.user === user) { this.subscribers.get(project)!.delete(c); this.frame(c, { kind: "revoked" }); }
  }
  private requireMember(project: string, user: string, write = false): Role {
    const role = this.roleOf(project, user);
    if (!role) { this.stats.refusedAccess += 1; throw new SimError("not_project_member"); }
    if (write && role === "viewer") { this.stats.refusedAccess += 1; throw new SimError("project_read_only"); }
    return role;
  }

  // ---- Live Event Server
  join(project: string, c: SimClient, since: { epoch: string; seq: number } | null): { resync: boolean; events: PatchEvent[] } {
    this.requireMember(project, c.user);
    if (!this.subscribers.has(project)) this.subscribers.set(project, new Set());
    this.subscribers.get(project)!.add(c);
    const log = this.log.get(project) ?? [];
    if (!since || since.epoch !== this.epoch) return { resync: true, events: [] };
    return { resync: false, events: log.filter((e) => e.seq > since.seq) };
  }
  leave(project: string, c: SimClient): void {
    this.subscribers.get(project)?.delete(c);
  }
  restart(): void {
    this.epoch = randomUUID();
    this.subscribers.clear();
    this.log.clear();
  }
  private frame(c: SimClient, f: Frame): void {
    this.stats.frames += 1;
    this.stats.bytes += JSON.stringify(f).length;
    c.inbox.push(f);
  }
  private broadcast(project: string, f: Frame, except: SimClient | null, only?: Set<string>): void {
    for (const c of this.subscribers.get(project) ?? []) {
      if (c === except) continue;
      if (!this.roleOf(project, c.user)) continue;
      if (only && !only.has(c.user)) continue;
      this.frame(c, f);
    }
  }
  sendMessage(project: string, from: SimClient, m: CrossTeamMessage): void {
    this.requireMember(project, from.user, m.kind !== "status_request");
    if (m.from !== from.user) { this.stats.refusedAccess += 1; throw new SimError("forbidden", "sender"); }
    this.broadcast(project, { kind: "message", message: m }, from, new Set(m.to));
  }

  // ---- Reservations (task_reservations)
  private expire(): void {
    for (const l of this.leases) if (l.status === "active" && l.expiresAt <= this.now) l.status = "released";
  }
  acquire(project: string, user: string, name: string, runId: string, paths: string[]): { granted: true; id: string; token: string } | { granted: false; holder: string; paths: string[] } {
    this.requireMember(project, user, true);
    this.expire();
    const mine = this.leases.find((l) => l.project === project && l.user === user && l.runId === runId && l.status === "active");
    if (mine) return { granted: true, id: mine.id, token: mine.token };
    const clash = this.leases.find((l) => l.project === project && l.status === "active" && l.paths.some((p) => paths.some((q) => overlaps(p, q))));
    if (clash) return { granted: false, holder: clash.name, paths: clash.paths };
    const l: Lease = { id: randomUUID(), project, user, name, runId, paths: [...paths], token: randomUUID(), expiresAt: this.now + this.ttlMs, status: "active" };
    this.leases.push(l);
    return { granted: true, id: l.id, token: l.token };
  }
  renew(id: string, token: string): boolean {
    this.expire();
    const l = this.leases.find((x) => x.id === id);
    if (!l || l.status !== "active" || l.token !== token) return false;
    l.expiresAt = this.now + this.ttlMs;
    return true;
  }
  // After a lost connection: still mine (same token), given back with a new token (expired, nobody took over), or lost.
  resume(id: string, token: string): { status: "renewed"; token: string } | { status: "lost" } {
    this.expire();
    const l = this.leases.find((x) => x.id === id);
    if (!l || l.token !== token) return { status: "lost" };
    if (l.status === "active") { l.expiresAt = this.now + this.ttlMs; return { status: "renewed", token: l.token }; }
    const taken = this.leases.some((x) => x !== l && x.project === l.project && x.status === "active" && x.paths.some((p) => l.paths.some((q) => overlaps(p, q))));
    if (taken) return { status: "lost" };
    l.status = "active";
    l.token = randomUUID();
    l.expiresAt = this.now + this.ttlMs;
    return { status: "renewed", token: l.token };
  }
  release(id: string, token: string): boolean {
    const l = this.leases.find((x) => x.id === id);
    if (!l || l.status !== "active" || l.token !== token) return false;
    l.status = "released";
    return true;
  }
  reservations(project: string, user: string): OwnershipView {
    this.requireMember(project, user);
    this.expire();
    return { reservations: this.leases.filter((l) => l.project === project && l.status === "active").map((l) => ({ userId: l.user, name: l.name, paths: l.paths, expiresAt: l.expiresAt })), confirmedAt: this.now };
  }

  // ---- Shared tasks (shared_tasks): atomic claims, one start per task across computers
  publish(project: string, user: string, key: string, dependsOn: string[] = []): void {
    this.requireMember(project, user, true);
    const id = `${project}/${key}`;
    if (!this.claims.has(id)) this.claims.set(id, { key, project, user: null, runId: null, token: null, expiresAt: 0, status: "open", dependsOn });
  }
  claim(project: string, user: string, key: string, runId: string): { status: "claimed"; token: string } | { status: "held" | "blocked" | "closed" } {
    this.requireMember(project, user, true);
    const c = this.claims.get(`${project}/${key}`);
    if (!c || c.status === "done") return { status: "closed" };
    if (c.status === "claimed" && c.expiresAt > this.now && !(c.user === user && c.runId === runId)) { this.stats.claimsRefused += 1; return { status: "held" }; }
    if (c.dependsOn.some((d) => this.claims.get(`${project}/${d}`)?.status !== "done")) return { status: "blocked" };
    if (!(c.status === "claimed" && c.user === user && c.runId === runId && c.expiresAt > this.now)) c.token = randomUUID();
    Object.assign(c, { status: "claimed", user, runId, expiresAt: this.now + this.ttlMs });
    return { status: "claimed", token: c.token! };
  }
  finish(project: string, user: string, key: string, token: string): boolean {
    const c = this.claims.get(`${project}/${key}`);
    if (!c || c.status !== "claimed" || c.user !== user || c.token !== token) return false;
    c.status = "done";
    return true;
  }
  taskStatus(project: string, key: string): Claim["status"] | null {
    return this.claims.get(`${project}/${key}`)?.status ?? null;
  }

  // ---- Workspace files (workspace_files + workspace_events)
  current(project: string, path: string): string | null {
    return this.files.get(project)?.get(path) ?? null;
  }
  snapshot(project: string): { seq: number; files: Map<string, string> } {
    return { seq: this.seqs.get(project) ?? 0, files: new Map(this.files.get(project) ?? []) };
  }
  write(project: string, from: SimClient, op: { opId: string; kind: "put" | "delete"; path: string; base: string | null; sha: string | null }): { ok: true; seq: number } | { ok: false; current: string | null } {
    this.requireMember(project, from.user, true);
    if (!syncablePath(op.path)) { this.stats.refusedPath += 1; throw new SimError("workspace_path_not_syncable"); }
    const done = this.ops.get(`${project}/${op.opId}`);
    if (done !== undefined) { this.stats.replayedOps += 1; return { ok: true, seq: done }; }
    this.expire();
    if (this.leases.some((l) => l.project === project && l.status === "active" && l.user !== from.user && l.paths.some((p) => overlaps(p, op.path)))) {
      this.stats.refusedReserved += 1;
      throw new SimError("path_reserved");
    }
    const cur = this.current(project, op.path);
    if (cur !== op.base) { this.stats.refusedStale += 1; return { ok: false, current: cur }; }
    if (!this.files.has(project)) this.files.set(project, new Map());
    if (op.kind === "delete") this.files.get(project)!.delete(op.path);
    else this.files.get(project)!.set(op.path, op.sha!);
    const seq = (this.seqs.get(project) ?? 0) + 1;
    this.seqs.set(project, seq);
    this.ops.set(`${project}/${op.opId}`, seq);
    const event: PatchEvent = { seq, opId: op.opId, origin: from.clientId, kind: op.kind, path: op.path, from: null, base: op.base, sha: op.sha };
    if (!this.log.has(project)) this.log.set(project, []);
    this.log.get(project)!.push(event);
    this.stats.writes += 1;
    this.broadcast(project, { kind: "patch", event }, null);
    return { ok: true, seq };
  }
}

export interface ClientStats { managerCalls: number; specialistCalls: number; managerTokens: number; specialistTokens: number; extraAiCalls: number; held: number; conflicts: number; applied: number; resyncs: number; reconnects: number; reconnectMs: number[]; syncLatencyMs: number[] }

// One app session (one computer) of one person in one project.
export class SimClient {
  readonly clientId = randomUUID();
  inbox: Frame[] = [];
  connected = false;
  files = new Map<string, string>();
  base = new Map<string, string>();
  view: OwnershipView = { reservations: [], confirmedAt: null };
  incoming: IncomingPatches;
  gate: ManagerGate;
  epochSeen: string | null = null;
  leases = new Map<string, { id: string; token: string }>();
  conflicts: { path: string; ours: string | null; theirs: string | null }[] = [];
  held: Outgoing[] = [];
  messages: CrossTeamMessage[] = [];
  revoked = false;
  stats: ClientStats = { managerCalls: 0, specialistCalls: 0, managerTokens: 0, specialistTokens: 0, extraAiCalls: 0, held: 0, conflicts: 0, applied: 0, resyncs: 0, reconnects: 0, reconnectMs: [], syncLatencyMs: [] };
  private readonly sentAt = new Map<string, number>();

  constructor(readonly server: SimServer, readonly project: string, readonly user: string, readonly name: string) {
    this.incoming = new IncomingPatches(0, this.clientId);
    this.gate = new ManagerGate(user);
  }

  connect(): void {
    const started = this.server.now;
    const since = this.epochSeen ? { epoch: this.epochSeen, seq: this.incoming.version } : null;
    const r = this.server.join(this.project, this, since);
    this.connected = true;
    this.epochSeen = this.server.epoch;
    // Nothing is assumed after a reconnect: ownership is confirmed again before any write.
    this.view = this.server.reservations(this.project, this.user);
    for (const [run, l] of [...this.leases]) {
      const res = this.server.resume(l.id, l.token);
      if (res.status === "lost") this.leases.delete(run);
      else this.leases.set(run, { id: l.id, token: res.token });
    }
    if (r.resync) this.resync();
    else for (const e of r.events) this.take(e);
    if (since) { this.stats.reconnects += 1; this.stats.reconnectMs.push(this.server.now - started); }
  }
  disconnect(): void {
    this.connected = false;
    this.server.leave(this.project, this);
    this.view = afterReconnect(this.view);
  }
  // The app crashed: in-memory state is gone; files on disk and the saved base remain.
  crash(): void {
    this.disconnect();
    this.inbox = [];
    this.incoming = new IncomingPatches(this.incoming.version, this.clientId);
  }

  edit(path: string, content: string | null): void {
    if (content === null) this.files.delete(path);
    else this.files.set(path, sha(content));
    this.sentAt.set(path, this.server.now);
  }

  private resync(): void {
    const snap = this.server.snapshot(this.project);
    this.stats.resyncs += 1;
    for (const [p, s] of snap.files) {
      const local = this.files.get(p) ?? null;
      const base = this.base.get(p) ?? null;
      if (local === s) { this.base.set(p, s); continue; }
      if (local === base) { this.files.set(p, s); this.base.set(p, s); continue; }
      this.conflicts.push({ path: p, ours: local, theirs: s });
      this.stats.conflicts += 1;
    }
    this.incoming.resyncedTo(snap.seq);
  }

  private take(e: PatchEvent): void {
    const { results, resync } = this.incoming.receive(e, { base: (p) => this.base.get(p) ?? null, current: (p) => this.files.get(p) ?? null });
    if (resync) return this.resync();
    for (const r of results) {
      const ev = r.event;
      if (r.action === "own") { if (ev.sha) this.base.set(ev.path, ev.sha); else this.base.delete(ev.path); continue; }
      if (r.action === "refused") continue;
      if (r.action === "keep_both") { this.conflicts.push({ path: ev.path, ours: r.local, theirs: ev.sha }); this.stats.conflicts += 1; continue; }
      if (ev.sha) { this.files.set(ev.path, ev.sha); this.base.set(ev.path, ev.sha); } else { this.files.delete(ev.path); this.base.delete(ev.path); }
      this.stats.applied += 1;
    }
  }

  // Delivers what the server sent, in any order the test chooses.
  drain(order?: (frames: Frame[]) => Frame[]): void {
    const frames = order ? order(this.inbox) : this.inbox;
    this.inbox = [];
    for (const f of frames) {
      if (f.kind === "revoked") { this.revoked = true; this.connected = false; continue; }
      if (f.kind === "message") { this.messages.push(f.message); continue; }
      this.take(f.event);
    }
  }

  // Sends the local changes that may be sent; keeps the rest here with the reason.
  push(): { sent: string[]; held: Outgoing[] } {
    const sent: string[] = [];
    this.held = [];
    if (this.connected) this.view = this.server.reservations(this.project, this.user);
    const paths = new Set([...this.files.keys(), ...this.base.keys()]);
    for (const p of [...paths].sort()) {
      const cur = this.files.get(p) ?? null;
      const base = this.base.get(p) ?? null;
      if (cur === base || this.conflicts.some((c) => c.path === p)) continue;
      const d = this.connected ? decideOutgoing(p, this.user, this.view, this.server.now) : decideOutgoing(p, this.user, { reservations: [], confirmedAt: null }, this.server.now);
      if (!d.send) { this.held.push(d); this.stats.held += 1; continue; }
      try {
        const r = this.server.write(this.project, this, { opId: randomUUID(), kind: cur === null ? "delete" : "put", path: p, base, sha: cur });
        if (r.ok) { sent.push(p); const t = this.sentAt.get(p); if (t !== undefined) this.stats.syncLatencyMs.push(this.server.now - t); }
        else { this.conflicts.push({ path: p, ours: cur, theirs: r.current }); this.stats.conflicts += 1; }
      } catch (e) {
        if (e instanceof SimError && e.code === "path_reserved") { this.held.push({ send: false, path: p, held: "reserved", reason: "reserved (server)" }); this.stats.held += 1; continue; }
        throw e;
      }
    }
    return { sent, held: this.held };
  }

  reserve(runId: string, paths: string[]): boolean {
    const r = this.server.acquire(this.project, this.user, this.name, runId, paths);
    if (r.granted) this.leases.set(runId, { id: r.id, token: r.token });
    return r.granted;
  }
  release(runId: string): void {
    const l = this.leases.get(runId);
    if (l) this.server.release(l.id, l.token);
    this.leases.delete(runId);
  }

  // A Manager call only when the gate says so (a real decision for this team).
  bridgeEvent(e: BridgeEvent, tokens = 5000): boolean {
    const call = this.gate.consider(e);
    if (call) { this.stats.managerCalls += 1; this.stats.managerTokens += tokens; this.stats.extraAiCalls += 1; }
    return call;
  }
  managerPlan(tokens: number): void {
    this.stats.managerCalls += 1;
    this.stats.managerTokens += tokens;
  }
  specialist(tokens: number): void {
    this.stats.specialistCalls += 1;
    this.stats.specialistTokens += tokens;
  }
}
