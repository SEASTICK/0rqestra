import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { GitRunner } from "../access/git";
import type { SyncBackend } from "../workspace/remote-workspace";
import { syncablePath } from "../workspace/sync-policy";
import { LiveFeed, type LiveEntry, type LiveFile } from "./live-feed";
import { liveExclusion, WITHHELD_TEXT } from "./live-filter";
import { LiveOutbox, type BridgeReport } from "./live-outbox";
import { IdeaEvaluator, LiveNotes, readHolders, type LiveCalls, type LiveMode, type LiveNote, type NoteKind } from "./live-notes";
import { LivePublisher, type PublishPreview } from "./live-publish";
import { WorkspaceSync } from "../workspace/workspace-sync";
import { pathsOverlap } from "../teams/reservations";

// The live view of one shared project on this computer: what the partner sees (the change feed, files, diffs,
// notes) and what the builder runs (the bridge from the working folder, the idea queue, publishing). It is
// the only place the pieces meet, so the rules are readable in one file:
//   - a signal only makes it READ (refresh); the only writes are a person's click and the queue evaluation
//     (new waiting ideas, at most every MIN_EVAL_MS, never for its own writes);
//   - nothing here changes how files synchronize; the bridge writes the mirror's files/, the unchanged engine does the rest;
//   - a partner can read, comment and send ideas; only a builder changes the mode, decides on ideas, applies an
//     edit, or publishes.

export interface LiveContext {
  sharedProjectId: string;
  userId: string;
  userName: string;
  builderName: string;
  isBuilder: boolean;
  backend: SyncBackend;
  calls: LiveCalls;
  // Where this computer keeps the live view's own state, and the Cloud mirror's files/ folder.
  dir: string;
  mirrorFiles: string;
  // The builder's working folder (null: unknown, or it is the Cloud folder itself, so there is nothing to bridge).
  workDir: string | null;
  nameOf: (userId: string | null) => string | null;
  // Short lines from the work log (agent.activity titles): never conversations.
  workLines: () => { text: string; at: number }[];
  // How this computer's copy stands against the workspace: changes made here and not yet sent, and files changed on both sides (null: no engine runs for it).
  syncState?: () => LiveSync | null;
}

export interface LiveSync { phase: string; pending: number; conflicts: number; readOnly: boolean; lastSyncAt: number | null; files: number }

export interface LiveServiceDeps {
  context: (sharedProjectId: string) => LiveContext;
  git: GitRunner;
  // The mode of a project became known or changed (a read-only copy for partners while a live view is on).
  onMode?: (sharedProjectId: string, mode: LiveMode, isBuilder: boolean) => void;
  // The view changed: the window should read it again.
  notify?: (sharedProjectId: string) => void;
  // "Pause incoming" is on for this project and account on this computer: the change feed (a metadata log, no file contents) is not read and the
  // preview copy is not refreshed, so the Live view's list and preview stay as they were. The sync engine (WorkspaceSyncController) is not touched.
  // With the live view off nothing is read here either way.
  paused?: (sharedProjectId: string) => boolean;
  now?: () => number;
  signalDebounceMs?: number;
  modeEveryMs?: number;
  bridgeDebounceMs?: number;
}

export interface LiveView {
  sharedProjectId: string;
  mode: LiveMode;
  available: boolean;
  you: { id: string; name: string; isBuilder: boolean };
  builderName: string;
  tree: LiveEntry[];
  hidden: number;
  head: number | null;
  notes: LiveNote[];
  counts: Record<"noted" | "waiting" | "merged" | "rejected" | "blocked", number>;
  bridge: { active: boolean; hasFolder: boolean; copied: number; clashes: string[]; withheld: { path: string; why: string; text: string }[] };
  activity: { text: string; at: number }[];
  canPublish: boolean;
  // Changes made on this computer that are not in the workspace yet, and files changed on both sides. A deploy reads the workspace, so it does not carry these.
  sync: LiveSync | null;
}

export const MIN_EVAL_MS = 15_000;

interface Runtime {
  ctx: LiveContext;
  feed: LiveFeed;
  notes: LiveNotes;
  evaluator: IdeaEvaluator;
  outbox: LiveOutbox | null;
  mode: LiveMode;
  modeAt: number;
  noteList: LiveNote[];
  lastEvalAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  unavailable: boolean;
  bridge: BridgeReport | null;
  // A "live_changed" came in while a read was waiting: read the notes and mode too, not only the files.
  wantNotes: boolean;
}

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

export class LiveService {
  private readonly rt = new Map<string, Runtime>();
  private readonly publisher: LivePublisher;
  private readonly now: () => number;
  // How many times each kind of read or write was made (the traffic test reads these).
  stats = { signals: 0, refreshes: 0, evaluations: 0, noteWrites: 0 };

  constructor(private readonly deps: LiveServiceDeps) {
    this.publisher = new LivePublisher(deps.git);
    this.now = deps.now ?? Date.now;
  }

  private runtime(id: string): Runtime {
    const ctx = this.deps.context(id);
    const kept = this.rt.get(id);
    if (kept) {
      kept.ctx = ctx;
      return kept;
    }
    const notes = new LiveNotes(ctx.calls, id);
    const r: Runtime = {
      ctx, notes, feed: new LiveFeed({ backend: ctx.backend, dir: path.join(ctx.dir, "live"), nameOf: ctx.nameOf, now: this.now, paused: () => this.deps.paused?.(id) ?? false }),
      evaluator: new IdeaEvaluator(ctx.calls, notes, id, this.now), outbox: null, mode: "off", modeAt: Number.NEGATIVE_INFINITY, noteList: [], lastEvalAt: Number.NEGATIVE_INFINITY, timer: null, unavailable: false, bridge: null, wantNotes: false,
    };
    this.rt.set(id, r);
    return r;
  }

  // Reads the project's mode (at most every modeEveryMs unless forced) and starts or stops the bridge.
  private async readMode(r: Runtime, force = false): Promise<void> {
    if (!force && this.now() - r.modeAt < (this.deps.modeEveryMs ?? 5 * 60_000)) return;
    r.modeAt = this.now();
    try {
      r.mode = await r.notes.mode();
      r.unavailable = false;
    } catch {
      // A server without the live view's database update: the project simply has no live view.
      r.mode = "off";
      r.unavailable = true;
    }
    this.deps.onMode?.(r.ctx.sharedProjectId, r.mode, r.ctx.isBuilder);
    this.syncBridge(r);
  }

  private syncBridge(r: Runtime): void {
    const want = r.ctx.isBuilder && r.mode !== "off" && r.ctx.workDir !== null;
    if (want && !r.outbox) {
      r.outbox = new LiveOutbox({
        workDir: r.ctx.workDir!, mirrorFiles: r.ctx.mirrorFiles, stateFile: path.join(r.ctx.dir, "live", "outbox.json"), debounceMs: this.deps.bridgeDebounceMs,
        onReport: (report) => { r.bridge = report; },
      });
      r.outbox.start();
    } else if (!want && r.outbox) {
      r.outbox.stop();
      r.outbox = null;
    }
  }

  // Called with the shared projects this account can see; reads their mode when it is time (one select each).
  async attach(ids: string[]): Promise<void> {
    for (const id of ids) {
      try {
        await this.readMode(this.runtime(id));
      } catch {
        /* not a live project on this computer */
      }
    }
  }

  stopAll(): void {
    for (const r of this.rt.values()) {
      r.outbox?.stop();
      if (r.timer) clearTimeout(r.timer);
    }
    this.rt.clear();
  }

  // ---- reading ----

  private async refreshAll(r: Runtime, force = false): Promise<void> {
    this.stats.refreshes++;
    await this.readMode(r, force);
    if (r.mode === "off") return;
    if (!this.deps.paused?.(r.ctx.sharedProjectId)) await r.feed.refresh();
    r.noteList = await r.notes.list();
    // The queue: only the builder, only in Collaborate, at most every MIN_EVAL_MS, and only for ideas that wait.
    if (r.ctx.isBuilder && r.mode === "collaborate" && this.now() - r.lastEvalAt >= MIN_EVAL_MS && r.noteList.some((n) => n.kind !== "comment" && (n.status === "waiting" || n.status === "blocked"))) {
      r.lastEvalAt = this.now();
      this.stats.evaluations++;
      const wrote = await r.evaluator.run(r.noteList);
      this.stats.noteWrites += wrote;
      if (wrote) r.noteList = await r.notes.list();
    }
  }

  // A "workspace_changed" (kind "files": only the change feed is read) or "live_changed" (kind "live": the notes
  // and mode too). Several within the debounce give one read. A signal never writes, except that a read of the
  // notes may run the queue (see refreshAll), which is limited and ignores its own writes.
  signal(id: string, kind: "files" | "live" = "live"): void {
    this.stats.signals++;
    const r = this.rt.get(id) ?? this.runtime(id);
    if (kind === "live") r.wantNotes = true;
    if (r.timer) return;
    r.timer = setTimeout(() => {
      r.timer = null;
      const notes = r.wantNotes;
      r.wantNotes = false;
      const work = notes ? this.refreshAll(r, true) : r.mode === "off" || this.deps.paused?.(id) ? Promise.resolve() : (this.stats.refreshes++, r.feed.refresh());
      void work.then(() => this.deps.notify?.(id)).catch(() => undefined);
    }, this.deps.signalDebounceMs ?? 1000);
    (r.timer as NodeJS.Timeout).unref?.();
  }

  // The end of a pause: read the change list once, so what changed meanwhile shows, and tell the window.
  async catchUp(id: string): Promise<void> {
    await this.refreshAll(this.runtime(id), true);
    this.deps.notify?.(id);
  }

  async view(id: string, o: { refresh?: boolean } = {}): Promise<LiveView> {
    const r = this.runtime(id);
    if (o.refresh !== false) await this.refreshAll(r, true);
    const counts = { noted: 0, waiting: 0, merged: 0, rejected: 0, blocked: 0 };
    for (const n of r.noteList) if (n.kind !== "comment") counts[n.status]++;
    const held = r.bridge?.withheld ?? [];
    const recent = r.feed.tree().filter((e) => e.at !== null && e.status !== "same").sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 5);
    const activity = [
      ...recent.map((e) => ({ text: `${e.byName ?? "Someone"} ${e.status === "deleted" ? "removed" : e.status === "new" ? "added" : "changed"} ${e.path}`, at: e.at ?? 0 })),
      ...r.ctx.workLines(),
    ].sort((a, b) => b.at - a.at).slice(0, 8);
    return {
      sharedProjectId: id, mode: r.mode, available: !r.unavailable, you: { id: r.ctx.userId, name: r.ctx.userName, isBuilder: r.ctx.isBuilder }, builderName: r.ctx.builderName,
      tree: r.feed.tree(), hidden: r.feed.hiddenCount(), head: r.feed.head(), notes: r.noteList, counts,
      bridge: { active: r.outbox !== null, hasFolder: r.ctx.workDir !== null, copied: r.bridge?.copied.length ?? 0, clashes: r.bridge?.clashes ?? [], withheld: held.map((h) => ({ path: h.path, why: h.why, text: WITHHELD_TEXT[h.why] })) },
      activity, canPublish: r.ctx.isBuilder && r.ctx.workDir !== null,
      sync: r.ctx.syncState?.() ?? null,
    };
  }

  async openFile(id: string, rel: unknown): Promise<LiveFile> {
    const r = this.runtime(id);
    if (r.mode === "off") throw new Error("The live view is not on for this project.");
    if (typeof rel !== "string" || !syncablePath(rel) || liveExclusion(rel)) throw new Error("That file is not shared in the live view.");
    return r.feed.open(rel);
  }

  markSeen(id: string, rel: unknown): void {
    if (typeof rel === "string") this.runtime(id).feed.markSeen(rel);
  }

  markAllSeen(id: string): void {
    this.runtime(id).feed.markAllSeen();
  }

  // ---- the builder's controls ----

  private builder(id: string): Runtime {
    const r = this.runtime(id);
    if (!r.ctx.isBuilder) throw new Error("Only the person who builds this project can do that.");
    return r;
  }

  async setMode(id: string, mode: unknown): Promise<LiveView> {
    const r = this.builder(id);
    if (mode !== "off" && mode !== "watch" && mode !== "collaborate") throw new Error("Choose Watch only or Collaborate.");
    await r.notes.setMode(mode);
    r.mode = mode;
    r.modeAt = this.now();
    this.deps.onMode?.(id, mode, true);
    this.syncBridge(r);
    if (mode === "off") return this.view(id, { refresh: false });
    return this.view(id);
  }

  // ---- notes ----

  async addNote(id: string, input: unknown): Promise<LiveView> {
    const r = this.runtime(id);
    const v = (input ?? {}) as Record<string, unknown>;
    const kind = v.kind === "idea" || v.kind === "edit" ? (v.kind as NoteKind) : "comment";
    const body = typeof v.body === "string" ? v.body.trim() : "";
    if (!body || body.length > 1000) throw new Error("Write 1 to 1000 characters.");
    let rel: string | null = null;
    if (typeof v.path === "string" && v.path) {
      rel = syncablePath(v.path);
      if (!rel || liveExclusion(rel)) throw new Error("That file is not shared in the live view.");
    }
    const line = Number.isInteger(v.line) && (v.line as number) > 0 ? (v.line as number) : null;
    const entry = rel ? r.feed.tree().find((e) => e.path === rel) : null;
    let editText: string | null = null;
    if (kind === "edit") {
      if (!rel || !entry?.sha || typeof v.text !== "string") throw new Error("Open a file to propose an edit of it.");
      if (v.text.length > 50_000) throw new Error("This file is too large to propose as an edit (50,000 characters at most). Comment on it or send an idea instead.");
      editText = v.text;
    }
    const res = await r.notes.add({ kind, path: rel, line, sha: entry?.sha ?? null, body, editText });
    this.stats.noteWrites++;
    void res;
    r.noteList = await r.notes.list();
    return this.view(id, { refresh: false });
  }

  // approve | reject | lift (a noted idea into the queue) | managers (the Managers place it if nothing collides)
  async decide(id: string, noteId: unknown, action: unknown): Promise<LiveView> {
    const r = this.builder(id);
    const note = r.noteList.find((n) => n.id === noteId) ?? (await r.notes.list()).find((n) => n.id === noteId);
    if (!note) throw new Error("That note is gone.");
    if (note.kind === "comment") throw new Error("A comment is not decided; it is read.");
    if ((action === "lift" || action === "approve" || action === "managers") && r.mode !== "collaborate" && note.status === "noted") throw new Error("This idea was only noted (Watch only). Switch to Collaborate to put it in the queue.");
    if (action === "reject") await r.notes.decide(note, "rejected", { reason: "Rejected by the builder." });
    else if (action === "lift") await r.notes.decide(note, "waiting");
    else if (action === "approve" || action === "managers") {
      if (note.kind === "edit") return this.applyEdit(id, note.id);
      const holders = await readHolders(r.ctx.calls, id);
      const hit = note.path ? holders.hard.find((h) => h.paths.some((p) => pathsOverlap(note.path!, p))) : undefined;
      if (hit) {
        const p = hit.paths.find((x) => pathsOverlap(note.path!, x))!;
        await r.notes.decide(note, "blocked", { reason: `Collides with ${p} (${hit.who}).`, paths: [p] });
      } else {
        const key = await r.notes.publishTask(note);
        await r.notes.decide(note, "merged", { taskKey: key });
      }
    } else throw new Error("Unknown choice.");
    this.stats.noteWrites++;
    r.noteList = await r.notes.list();
    return this.view(id, { refresh: false });
  }

  // The builder applies a partner's proposed edit to their own folder, only when the file there is still the
  // version the edit was made from and nothing holds it. Otherwise nothing is written and the reason is said.
  async applyEdit(id: string, noteId: unknown): Promise<LiveView> {
    const r = this.builder(id);
    const note = (await r.notes.list()).find((n) => n.id === noteId);
    if (!note || note.kind !== "edit" || !note.path) throw new Error("That is not a proposed edit.");
    if (note.status === "merged" || note.status === "rejected") throw new Error("That edit was already decided.");
    if (note.status === "noted") throw new Error("This edit was only noted (Watch only). Switch to Collaborate to put it in the queue.");
    if (!r.ctx.workDir) throw new Error("This project has no folder on this computer to apply it to.");
    const rel = syncablePath(note.path);
    if (!rel || liveExclusion(rel)) throw new Error("That file is not shared in the live view.");
    const holders = await readHolders(r.ctx.calls, id);
    const hit = holders.hard.find((h) => h.paths.some((p) => pathsOverlap(rel, p)));
    if (hit) {
      await r.notes.decide(note, "blocked", { reason: `Collides with ${rel} (${hit.who}).`, paths: [rel] });
      throw new Error(`Not applied: ${rel} is being worked on by ${hit.who}. The edit waits.`);
    }
    const file = path.join(r.ctx.workDir, ...rel.split("/"));
    let current: Buffer | null;
    try {
      current = fs.readFileSync(file);
    } catch {
      current = null;
    }
    if ((current ? sha(current) : null) !== note.sha) {
      await r.notes.decide(note, "blocked", { reason: `${rel} changed since this edit was made. Compare both versions.`, paths: [rel] });
      throw new Error(`Not applied: ${rel} changed after the edit was proposed, so nothing was overwritten.`);
    }
    const text = await r.notes.editText(note.id);
    if (text === null) throw new Error("The proposed text is missing.");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.orqestra-tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    await r.notes.decide(note, "merged", { reason: "Applied by the builder." });
    r.noteList = await r.notes.list();
    r.outbox?.trigger();
    return this.view(id, { refresh: false });
  }

  async proposedEdit(id: string, noteId: unknown): Promise<{ text: string | null; current: string | null }> {
    const r = this.builder(id);
    const note = (await r.notes.list()).find((n) => n.id === noteId);
    if (!note?.path) return { text: null, current: null };
    let current: string | null;
    try {
      current = fs.readFileSync(path.join(r.ctx.workDir ?? "", ...note.path.split("/")), "utf8");
    } catch {
      current = null;
    }
    return { text: await r.notes.editText(note.id), current };
  }

  // ---- publishing ----

  async publishPreview(id: string): Promise<PublishPreview> {
    const r = this.builder(id);
    if (!r.ctx.workDir) throw new Error("This project has no folder on this computer to publish from.");
    return this.publisher.preview(r.ctx.workDir);
  }

  async publish(id: string, approved: unknown, token: unknown, message: unknown): Promise<{ commit: string; branch: string | null; pushed: string | null }> {
    const r = this.builder(id);
    if (!r.ctx.workDir) throw new Error("This project has no folder on this computer to publish from.");
    return this.publisher.publish(r.ctx.workDir, approved, token, message);
  }

  // The partner's own, read-only copy of the live files for running the app (brought up to date now, on request;
  // nothing runs in the background). Returns the folder holding the files.
  async previewCopy(id: string): Promise<string> {
    const r = this.runtime(id);
    if (r.mode === "off") throw new Error("The live view is not on for this project.");
    const dir = path.join(r.ctx.dir, "live-copy");
    const ready = path.join(dir, "preview-ready");
    const paused = () => this.deps.paused?.(id) ?? false;
    const check = () => { if (paused()) throw new Error("Incoming is paused. Catch up before refreshing the live preview."); };
    if (paused()) {
      if (fs.existsSync(ready) && fs.existsSync(path.join(dir, "files"))) return path.join(dir, "files");
      check();
    }
    // Check both sides of each network wait: a pause can start while a response is in flight.
    const guarded = async <T>(read: () => Promise<T>): Promise<T> => { check(); const value = await read(); check(); return value; };
    const backend = Object.create(r.ctx.backend) as SyncBackend;
    backend.list = () => guarded(() => r.ctx.backend.list());
    backend.changes = (...args) => guarded(() => r.ctx.backend.changes(...args));
    backend.getVersion = (...args) => guarded(() => r.ctx.backend.getVersion(...args));
    fs.rmSync(ready, { force: true });
    const sync = new WorkspaceSync({ dir, backend, canWrite: false, settleMs: 0 });
    await sync.sync({ push: false, settleMs: 0 });
    check();
    fs.writeFileSync(ready, "ready");
    return sync.filesDir;
  }

  // A copy of the working folder into the live copy right now (the bridge also does this on its own, after changes).
  bridgeNow(id: string): BridgeReport | null {
    const r = this.rt.get(id);
    return r?.outbox ? r.outbox.copyOnce() : null;
  }
}
