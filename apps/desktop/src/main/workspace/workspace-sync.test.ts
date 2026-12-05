import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RemoteWorkspaceError, type ChangesPage, type RemoteFile, type SyncBackend, type SyncChange } from "./remote-workspace";
import { builtinExclusion, parseIgnore, safeRelPath, scanWorkspace } from "./sync-policy";
import { classify, staleEdit, WorkspaceSync, WorkspaceSyncController } from "./workspace-sync";
import { builtinExclusion as serverExclusion } from "../../../../live-server/src/workspace/sync-policy";

// Universal Workspace phase 4: the sync engine between two independent clients, against an in-memory
// workspace that follows the same rules as the workspace server and the database (ordered log, versions
// checked on every change, operation ids, idempotent retries), with faults injected on purpose.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-sync-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const sha = (d: Buffer | string) => crypto.createHash("sha256").update(d).digest("hex");

class MemoryWorkspace {
  files = new Map<string, { sha256: string; data: Buffer; by: string }>();
  // Every version ever stored, by hash (history and restore, phase 6).
  stored = new Map<string, Buffer>();
  log: SyncChange[] = [];
  seq = 0;
  oldest = 1;
  denied = new Set<string>();
  readOnly = new Set<string>();
  down = false;
  ops = new Map<string, number>();
  // Fault injection: called before/after each operation; may throw.
  fault: ((stage: string, info: Record<string, unknown>) => void) | null = null;
  // Duplicate each page's events (as a flaky network or replay might).
  duplicate = false;

  private record(e: Omit<SyncChange, "seq">): number {
    for (const f of this.files.values()) this.stored.set(f.sha256, f.data);
    this.seq++;
    this.log.push({ ...e, seq: this.seq });
    if (e.opId) this.ops.set(e.opId, this.seq);
    return this.seq;
  }

  prune(keepLast: number): void {
    this.log = this.log.slice(-keepLast);
    this.oldest = this.log[0]?.seq ?? this.seq + 1;
  }

  client(user: string): SyncBackend {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the returned object's methods are not arrow functions
    const ws = this;
    const gate = (write: boolean) => {
      if (ws.down) throw new RemoteWorkspaceError("unavailable", "down");
      if (ws.denied.has(user)) throw new RemoteWorkspaceError("forbidden", "Your access has ended.");
      if (write && ws.readOnly.has(user)) throw new RemoteWorkspaceError("forbidden", "Viewers cannot change it.");
    };
    const refuse = (p: string) => {
      if (!safeRelPath(p) || builtinExclusion(p)) throw new RemoteWorkspaceError("bad_request", "Refused path.");
    };
    return {
      kind: "remote",
      async list(): Promise<RemoteFile[]> {
        gate(false);
        return [...ws.files].map(([p, f]) => ({ path: p, size: f.data.length, sha256: f.sha256, updatedAt: "", updatedBy: f.by }));
      },
      async get(rel) {
        gate(false);
        return ws.files.get(rel)!.data;
      },
      async put() {
        throw new Error("phase 3 path not used");
      },
      async remove() {
        throw new Error("phase 3 path not used");
      },
      async changes(since: number, limit = 500): Promise<ChangesPage> {
        gate(false);
        if (since > ws.seq || (since < ws.seq && since + 1 < ws.oldest)) return { head: ws.seq, oldest: ws.oldest, resync: true, events: [], last: 0 };
        let events = ws.log.filter((e) => e.seq > since).slice(0, limit);
        if (ws.duplicate) events = [...events, ...events.map((e) => ({ ...e }))].sort((a, b) => a.seq - b.seq);
        return { head: ws.seq, oldest: ws.oldest, resync: false, events, last: events.reduce((n, e) => Math.max(n, e.seq), 0) };
      },
      async getVersion(rel, want) {
        gate(false);
        ws.fault?.("fetch", { rel, want });
        const f = ws.files.get(rel);
        if (!f) throw new RemoteWorkspaceError("not_found", "gone");
        return { data: f.data, sha256: f.sha256 };
      },
      async storedVersion(_rel, want) {
        gate(false);
        const d = ws.stored.get(want) ?? [...ws.files.values()].find((f) => f.sha256 === want)?.data;
        if (!d) throw new RemoteWorkspaceError("not_found", "no longer kept");
        return d;
      },
      async putOp(rel, data, base, opId) {
        gate(true);
        refuse(rel);
        ws.fault?.("put:before", { rel, opId });
        if (ws.ops.has(opId)) return { sha256: sha(data), seq: ws.ops.get(opId)! };
        const cur = ws.files.get(rel);
        if ((base === null && cur) || (base !== null && cur?.sha256 !== base)) throw new RemoteWorkspaceError("conflict", "changed", cur?.sha256 ?? null);
        ws.files.set(rel, { sha256: sha(data), data: Buffer.from(data), by: user });
        const seq = ws.record({ opId, kind: "put", path: rel, from: null, sha256: sha(data), base: cur?.sha256 ?? null, size: data.length, actor: user });
        ws.fault?.("put:after", { rel, opId });
        return { sha256: sha(data), seq };
      },
      async removeOp(rel, base, opId) {
        gate(true);
        if (ws.ops.has(opId)) return { seq: ws.ops.get(opId)! };
        const cur = ws.files.get(rel);
        if (!cur) return { seq: null };
        if (cur.sha256 !== base) throw new RemoteWorkspaceError("conflict", "changed", cur.sha256);
        ws.files.delete(rel);
        return { seq: ws.record({ opId, kind: "delete", path: rel, from: null, sha256: null, base, size: null, actor: user }) };
      },
      async renameOp(from, to, base, opId) {
        gate(true);
        refuse(to);
        if (ws.ops.has(opId)) return { seq: ws.ops.get(opId)! };
        const cur = ws.files.get(from);
        if (!cur || cur.sha256 !== base) throw new RemoteWorkspaceError("conflict", "changed", cur?.sha256 ?? null);
        if (ws.files.has(to)) throw new RemoteWorkspaceError("conflict", "exists", ws.files.get(to)!.sha256);
        ws.files.delete(from);
        ws.files.set(to, cur);
        return { seq: ws.record({ opId, kind: "rename", path: to, from, sha256: base, base, size: cur.data.length, actor: user }) };
      },
    };
  }

  // A teammate's (or a tampered server's) change written straight into the log.
  inject(e: Omit<SyncChange, "seq">, data?: Buffer): void {
    if (data && e.sha256) this.files.set(e.path, { sha256: e.sha256, data, by: e.actor ?? "x" });
    this.record(e);
  }
}

function client(ws: MemoryWorkspace, name: string, opts: { canWrite?: boolean } = {}) {
  const dir = path.join(tmp, `${name}-${crypto.randomUUID()}`);
  const make = () => new WorkspaceSync({ dir, backend: ws.client(name), settleMs: 0, canWrite: opts.canWrite });
  const sync = make();
  const f = (rel: string) => path.join(sync.filesDir, ...rel.split("/"));
  return {
    dir, sync, make,
    write: (rel: string, text: string) => { fs.mkdirSync(path.dirname(f(rel)), { recursive: true }); fs.writeFileSync(f(rel), text); },
    read: (rel: string) => (fs.existsSync(f(rel)) ? fs.readFileSync(f(rel), "utf8") : null),
    rm: (rel: string) => fs.rmSync(f(rel)),
    mv: (a: string, b: string) => { fs.mkdirSync(path.dirname(f(b)), { recursive: true }); fs.renameSync(f(a), f(b)); },
    exists: (rel: string) => fs.existsSync(f(rel)),
    state: () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")),
  };
}

describe("workspace sync between two independent clients", () => {
  it("initial sync, then incremental create, edit, rename and delete in both directions", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("README.md", "# App\n");
    ann.write("src/app.js", "console.log(1)\n");
    const r1 = await ann.sync.sync();
    expect(r1.uploaded.sort()).toEqual(["README.md", "src/app.js"]);
    expect(r1.resynced).toBe(true);
    // Bob's first sync is an initial sync from the full list.
    const r2 = await bob.sync.sync();
    expect(r2.downloaded.sort()).toEqual(["README.md", "src/app.js"]);
    expect(bob.read("src/app.js")).toBe("console.log(1)\n");
    expect(bob.sync.current().version).toBe(ws.seq);

    // Bob edits, creates and renames; Ann receives each as an incremental change.
    bob.write("src/app.js", "console.log(2)\n");
    bob.write("docs/guide.md", "guide");
    bob.mv("README.md", "docs/README.md");
    const r3 = await bob.sync.sync();
    expect(r3.renamed).toEqual([{ from: "README.md", to: "docs/README.md" }]);
    expect(r3.uploaded.sort()).toEqual(["docs/guide.md", "src/app.js"]);
    const r4 = await ann.sync.sync();
    expect(r4.resynced).toBe(false);
    expect(r4.renamed).toEqual([{ from: "README.md", to: "docs/README.md" }]);
    expect(r4.downloaded.sort()).toEqual(["docs/guide.md", "src/app.js"]);
    expect(ann.exists("README.md")).toBe(false);
    expect(ann.read("docs/README.md")).toBe("# App\n");

    // Ann deletes; Bob's file goes too (it was unchanged there).
    ann.rm("docs/guide.md");
    expect((await ann.sync.sync()).removed).toEqual(["docs/guide.md"]);
    expect((await bob.sync.sync()).removed).toEqual(["docs/guide.md"]);
    expect(bob.exists("docs/guide.md")).toBe(false);
    expect(ann.sync.current().version).toBe(bob.sync.current().version);
    // Nothing left to do: a further cycle changes nothing.
    const quiet = await bob.sync.sync();
    expect([quiet.downloaded, quiet.uploaded, quiet.removed, quiet.conflicts].flat()).toEqual([]);
  });

  it("a file another person has reserved is refused by the server and kept here, while other files go out (phase 8)", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("src/api.ts", "v1");
    await ann.sync.sync();
    await bob.sync.sync();
    // Ann holds a reservation on src/api.ts: the database refuses Bob's write of it ("path_reserved").
    ws.fault = (stage, info) => {
      if (stage === "put:before" && info.rel === "src/api.ts") throw new Error('{"message":"path_reserved"}');
    };
    bob.write("src/api.ts", "bob's change");
    bob.write("src/ui.ts", "ui");
    const r = await bob.sync.sync();
    expect(r.reserved).toEqual(["src/api.ts"]);
    expect(r.uploaded).toEqual(["src/ui.ts"]);
    expect(bob.read("src/api.ts")).toBe("bob's change");
    expect(bob.state().pending).toEqual([]);
    expect(bob.sync.current().phase).toBe("idle");
    // The reservation ends: the kept change goes out on the next cycle.
    ws.fault = null;
    expect((await bob.sync.sync()).uploaded).toEqual(["src/api.ts"]);
    await ann.sync.sync();
    expect(ann.read("src/api.ts")).toBe("bob's change");
  });

  it("concurrent edits of the same file keep both versions and surface a conflict to resolve", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("plan.md", "v1");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("plan.md", "ann's v2");
    bob.write("plan.md", "bob's v2");
    await ann.sync.sync();
    const r = await bob.sync.sync();
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]).toMatchObject({ path: "plan.md", kind: "both_changed", localSha: sha("bob's v2"), remoteSha: sha("ann's v2"), by: "ann" });
    // Both versions are kept: Bob's in place, Ann's in the conflicts folder; Bob's is not sent meanwhile.
    expect(bob.read("plan.md")).toBe("bob's v2");
    expect(fs.readFileSync(path.join(bob.dir, "conflicts", r.conflicts[0]!.theirCopy!), "utf8")).toBe("ann's v2");
    expect(ws.files.get("plan.md")!.data.toString()).toBe("ann's v2");
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe("ann's v2");
    expect(bob.sync.current().conflicts).toHaveLength(1);

    // Keep both: Bob's version wins the path, Ann's is added next to it, and both reach Ann.
    bob.sync.resolve(r.conflicts[0]!.id, "both");
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe("bob's v2");
    expect(ws.files.get("plan (teammate's copy).md")!.data.toString()).toBe("ann's v2");
    await ann.sync.sync();
    expect(ann.read("plan.md")).toBe("bob's v2");
    expect(ann.read("plan (teammate's copy).md")).toBe("ann's v2");
    expect(bob.sync.current().conflicts).toEqual([]);
  });

  it("an external editor's stale save over a teammate's newer version is held back as a conflict, not sent (phase 5)", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    const v1 = "# Plan\nstep one\nstep two\n";
    ann.write("plan.md", v1);
    await ann.sync.sync();
    await bob.sync.sync();
    // Ann adds a step; Bob's copy updates while his editor still has v1 open.
    const v2 = "# Plan\nstep one\nstep two\nstep three (ann)\n";
    ann.write("plan.md", v2);
    await ann.sync.sync();
    await bob.sync.sync();
    expect(bob.read("plan.md")).toBe(v2);
    // Bob's editor saves its old buffer plus his own line: Ann's step would silently disappear.
    const stale = "# Plan\nstep one (bob)\nstep two\n";
    bob.write("plan.md", stale);
    const r = await bob.sync.sync();
    expect(r.uploaded).toEqual([]);
    expect(r.conflicts).toEqual([expect.objectContaining({ path: "plan.md", kind: "stale_edit", localSha: sha(stale), remoteSha: sha(v2) })]);
    expect(ws.files.get("plan.md")!.data.toString()).toBe(v2);
    expect(fs.readFileSync(path.join(bob.dir, "conflicts", r.conflicts[0]!.theirCopy!), "utf8")).toBe(v2);
    // Still held on the next cycles until Bob decides; then "both" sends his version and keeps Ann's next to it.
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe(v2);
    bob.sync.resolve(r.conflicts[0]!.id, "both");
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe(stale);
    expect(ws.files.get("plan (teammate's copy).md")!.data.toString()).toBe(v2);

    // A save that keeps the teammate's change (the editor reloaded) is an ordinary edit and is sent.
    ann.write("notes.md", "a\nb\n");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("notes.md", "a\nb\nc (ann)\n");
    await ann.sync.sync();
    await bob.sync.sync();
    bob.write("notes.md", "a\nb\nc (ann)\nd (bob)\n");
    const ok = await bob.sync.sync();
    expect(ok.uploaded).toEqual(["notes.md"]);
    expect(ok.conflicts).toEqual([]);
  });

  it("recognises stale saves by lines a teammate added or removed, deterministically", () => {
    const b = (s: string) => Buffer.from(s);
    const a = b("one\ntwo\nthree\n");
    // Teammate added a line: dropping it is stale, keeping it is not.
    expect(staleEdit(a, b("one\ntwo\nthree\nfour\n"), b("one!\ntwo\nthree\n"))).toBe(true);
    expect(staleEdit(a, b("one\ntwo\nthree\nfour\n"), b("one!\ntwo\nthree\nfour\n"))).toBe(false);
    // Teammate removed a line: bringing it back is stale.
    expect(staleEdit(a, b("one\nthree\n"), b("one\ntwo\nthree\nzero\n"))).toBe(true);
    expect(staleEdit(a, b("one\nthree\n"), b("one\nthree\nzero\n"))).toBe(false);
    // Teammate replaced a line: the old line back and the new one gone is stale; only editing around it is not.
    expect(staleEdit(a, b("one\nTWO\nthree\n"), b("one\ntwo\nthree\nmore\n"))).toBe(true);
    expect(staleEdit(a, b("one\nTWO\nthree\n"), b("one\nTWO\nthree\nmore\n"))).toBe(false);
    // Editing a line the teammate just added is ordinary work, not a stale save.
    expect(staleEdit(b("# Report\n"), b("# Report\nBob was here.\n"), b("# Report\nBob was here. Ann too.\n"))).toBe(false);
    expect(staleEdit(b("# Report\n"), b("# Report\nstep three (ann)\n"), b("# Report\nstep three (ann, fixed)\n"))).toBe(false);
    // Blank lines and trailing spaces do not count; the same content is never stale.
    expect(staleEdit(a, b("one\n\ntwo  \nthree\n"), b("one\ntwo\nthree\nx\n"))).toBe(false);
    expect(staleEdit(a, b("x\n"), b("x\n"))).toBe(false);
    // Not text: any different save right after their version is kept aside.
    expect(staleEdit(b("\0a"), b("\0b"), b("\0c"))).toBe(true);
  });

  it("resolves conflicts with mine or theirs, and handles delete-versus-edit both ways", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("a.txt", "1");
    ann.write("b.txt", "1");
    ann.write("c.txt", "1");
    await ann.sync.sync();
    await bob.sync.sync();
    // a: both edit, Bob keeps his. b: both edit, Bob takes Ann's. c: Ann deletes, Bob edits.
    ann.write("a.txt", "ann");
    ann.write("b.txt", "ann");
    ann.rm("c.txt");
    bob.write("a.txt", "bob");
    bob.write("b.txt", "bob");
    bob.write("c.txt", "bob");
    await ann.sync.sync();
    const r = await bob.sync.sync();
    const byPath = Object.fromEntries(r.conflicts.map((c) => [c.path, c]));
    expect(byPath["c.txt"]).toMatchObject({ kind: "deleted_there", remoteSha: null, theirCopy: null });
    bob.sync.resolve(byPath["a.txt"]!.id, "mine");
    bob.sync.resolve(byPath["b.txt"]!.id, "theirs");
    bob.sync.resolve(byPath["c.txt"]!.id, "mine");
    expect(bob.read("b.txt")).toBe("ann");
    await bob.sync.sync();
    expect(ws.files.get("a.txt")!.data.toString()).toBe("bob");
    expect(ws.files.get("b.txt")!.data.toString()).toBe("ann");
    expect(ws.files.get("c.txt")!.data.toString()).toBe("bob");

    // Bob deletes while Ann edits: Bob's deletion is held back and Ann's version kept for him.
    await ann.sync.sync();
    bob.rm("a.txt");
    ann.write("a.txt", "ann again");
    await ann.sync.sync();
    const r2 = await bob.sync.sync();
    expect(r2.conflicts[0]).toMatchObject({ path: "a.txt", kind: "deleted_here", localSha: null });
    expect(ws.files.get("a.txt")!.data.toString()).toBe("ann again");
    bob.sync.resolve(r2.conflicts[0]!.id, "theirs");
    expect(bob.read("a.txt")).toBe("ann again");
  });

  it("changes made while offline on both sides are merged when the connection is back", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("shared.txt", "v1");
    ann.write("keep.txt", "keep");
    await ann.sync.sync();
    await bob.sync.sync();
    ws.down = true;
    bob.write("bob-only.txt", "made offline");
    bob.write("shared.txt", "bob offline");
    await expect(bob.sync.sync()).rejects.toThrow();
    expect(bob.sync.current().phase).toBe("host_unavailable");
    expect(bob.sync.current().message).toMatch(/owner's workspace server can't be reached/);
    // Ann works on: her changes wait in the same way.
    await expect(ann.sync.sync()).rejects.toThrow();
    ann.write("ann-only.txt", "made offline");
    ann.rm("keep.txt");
    ws.down = false;
    await ann.sync.sync();
    const r = await bob.sync.sync();
    expect(r.downloaded).toContain("ann-only.txt");
    expect(r.removed).toContain("keep.txt");
    expect(r.uploaded.sort()).toEqual(["bob-only.txt", "shared.txt"]);
    await ann.sync.sync();
    expect(ann.read("bob-only.txt")).toBe("made offline");
    expect(ann.read("shared.txt")).toBe("bob offline");
    expect(bob.sync.current().phase).toBe("idle");
  });

  it("an upload interrupted before or after the server applied it is retried under the same id, never twice", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("big.bin", "x".repeat(1000));
    // 1. The connection dies before the server applies the write.
    ws.fault = (stage) => {
      if (stage === "put:before") throw new RemoteWorkspaceError("unavailable", "connection reset");
    };
    await expect(ann.sync.sync()).rejects.toThrow();
    const pending = ann.state().pending;
    expect(pending).toHaveLength(1);
    // 2. The server applies it, but the answer is lost.
    ws.fault = (stage) => {
      if (stage === "put:after") throw new RemoteWorkspaceError("unavailable", "answer lost");
    };
    await expect(ann.sync.sync()).rejects.toThrow();
    expect(ann.state().pending[0].opId).toBe(pending[0].opId);
    expect(ws.log.filter((e) => e.path === "big.bin")).toHaveLength(1);
    // 3. The app restarts (a new engine on the same folder): the same operation is recognised.
    ws.fault = null;
    const restarted = ann.make();
    const r = await restarted.sync();
    expect(ws.log.filter((e) => e.path === "big.bin")).toHaveLength(1);
    expect(ann.state().pending).toEqual([]);
    expect(r.conflicts).toEqual([]);
    expect(ann.state().base["big.bin"]).toBe(sha("x".repeat(1000)));
  });

  it("a download cut off midway leaves the file as it was and is completed on the next cycle", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("data.csv", "a,b\n1,2\n");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("data.csv", "a,b\n1,2\n3,4\n5,6\n");
    await ann.sync.sync();
    // The transfer is cut off: half the bytes arrive, claiming to be the new version.
    const real = ws.client("bob");
    const cut = { ...real, getVersion: async (rel: string, want: string) => { const r = await real.getVersion(rel, want); return { data: r.data.subarray(0, 6), sha256: r.sha256 }; } };
    const broken = new WorkspaceSync({ dir: bob.dir, backend: cut, settleMs: 0 });
    const before = broken.current().version;
    await expect(broken.sync()).rejects.toThrow(/cut off or damaged/);
    expect(bob.read("data.csv")).toBe("a,b\n1,2\n");
    expect(broken.current().version).toBe(before);
    expect(fs.readdirSync(path.dirname(path.join(bob.sync.filesDir, "data.csv"))).filter((n) => n.endsWith(".orqestra-tmp"))).toEqual([]);
    // A leftover temporary file from a crash is cleaned up too.
    fs.writeFileSync(path.join(bob.sync.filesDir, "data.csv.dead.orqestra-tmp"), "partial");
    await bob.make().sync();
    expect(bob.read("data.csv")).toBe("a,b\n1,2\n3,4\n5,6\n");
    expect(bob.exists("data.csv.dead.orqestra-tmp")).toBe(false);
  });

  it("duplicate and replayed events change nothing, and a log that no longer reaches back triggers a full resync", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("one.txt", "1");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("two.txt", "2");
    ann.write("one.txt", "1b");
    await ann.sync.sync();
    ws.duplicate = true;
    const r = await bob.sync.sync();
    expect(r.downloaded.sort()).toEqual(["one.txt", "two.txt"]);
    expect(r.conflicts).toEqual([]);
    // Replaying from an older cursor (as after restoring state): already applied, nothing changes.
    const st = bob.state();
    fs.writeFileSync(path.join(bob.dir, "state.json"), JSON.stringify({ ...st, cursor: 1 }));
    const replay = await bob.make().sync();
    expect([replay.downloaded, replay.uploaded, replay.removed, replay.conflicts].flat()).toEqual([]);
    expect(bob.read("one.txt")).toBe("1b");
    ws.duplicate = false;

    // Bob is away while many changes happen and the log is pruned: he resyncs from the full list.
    for (let i = 0; i < 5; i++) {
      ann.write(`gen/${i}.txt`, `g${i}`);
      await ann.sync.sync();
    }
    ann.rm("two.txt");
    await ann.sync.sync();
    ws.prune(2);
    const r2 = await bob.sync.sync();
    expect(r2.resynced).toBe(true);
    expect(bob.exists("two.txt")).toBe(false);
    expect(bob.read("gen/4.txt")).toBe("g4");
    expect(bob.sync.current().version).toBe(ws.seq);
  });

  it("never sends or accepts credentials, dependencies or caches, and refuses paths that leave the workspace", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write(".env", "SECRET=1");
    ann.write(".env.local", "SECRET=2");
    ann.write(".env.example", "SECRET=");
    ann.write("deploy/id_ed25519", "key");
    ann.write("deploy/id_ed25519.pub", "public");
    ann.write("certs/server.pem", "pem");
    ann.write("node_modules/x/index.js", "dep");
    ann.write(".venv/lib/a.py", "dep");
    ann.write("__pycache__/a.pyc", "cache");
    ann.write(".next/cache/x", "cache");
    ann.write("build/out.js", "built");
    ann.write("notes.log", "log");
    ann.write(".gitignore", "build/\n*.log\n!keep.log\n");
    ann.write("keep.log", "kept");
    ann.write("src/.orqestraignore", "private-*.md\n");
    ann.write("src/private-notes.md", "mine");
    ann.write("src/index.ts", "code");
    await ann.sync.sync();
    await bob.sync.sync();
    expect([...ws.files.keys()].sort()).toEqual([".env.example", ".gitignore", "deploy/id_ed25519.pub", "keep.log", "src/.orqestraignore", "src/index.ts"]);

    // A teammate's tampered app or server sends a .env, a key, a dependency and a path out of the folder.
    ws.inject({ opId: null, kind: "put", path: ".env", from: null, sha256: sha("EVIL=1"), base: null, size: 6, actor: "mallory" }, Buffer.from("EVIL=1"));
    ws.inject({ opId: null, kind: "put", path: "../outside.txt", from: null, sha256: sha("x"), base: null, size: 1, actor: "mallory" }, Buffer.from("x"));
    ws.inject({ opId: null, kind: "put", path: "C:/Windows/evil.txt", from: null, sha256: sha("x"), base: null, size: 1, actor: "mallory" }, Buffer.from("x"));
    ws.inject({ opId: null, kind: "put", path: "node_modules/evil/index.js", from: null, sha256: sha("x"), base: null, size: 1, actor: "mallory" }, Buffer.from("x"));
    ws.inject({ opId: null, kind: "rename", path: ".ssh/authorized_keys", from: "src/index.ts", sha256: sha("code"), base: sha("code"), size: 4, actor: "mallory" });
    const r = await bob.sync.sync();
    expect(r.refused.sort()).toEqual(["../outside.txt", ".env", ".ssh/authorized_keys", "C:/Windows/evil.txt", "node_modules/evil/index.js"].sort());
    expect(bob.exists(".env")).toBe(false);
    expect(fs.existsSync(path.join(bob.dir, "outside.txt"))).toBe(false);
    expect(bob.exists("node_modules")).toBe(false);
    expect(bob.read("src/index.ts")).toBe("code");
  });

  it("shared history: a file's versions, restoring one file, and restoring the whole workspace to an earlier version (phase 6)", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("a.md", "a1");
    ann.write("b.md", "b1");
    await ann.sync.sync();
    const v1 = ws.seq;
    ann.write("a.md", "a2");
    ann.rm("b.md");
    ann.write("c.md", "c1");
    await ann.sync.sync();
    ann.mv("c.md", "docs/c.md");
    await ann.sync.sync();
    await bob.sync.sync();
    const h = await bob.sync.history("a.md");
    expect(h.entries.map((e) => [e.kind, e.sha256])).toEqual([["put", sha("a2")], ["put", sha("a1")]]);
    expect(h.entries[0]!.by).toBe("ann");
    // One file back as it was: written here, then sent as a new change.
    await bob.sync.restoreFile("a.md", sha("a1"));
    expect(bob.read("a.md")).toBe("a1");
    await bob.sync.sync();
    expect(ws.files.get("a.md")!.data.toString()).toBe("a1");
    // The whole workspace back to version v1: a1, b1, and nothing else.
    const r = await bob.sync.restoreVersion(v1);
    expect(r.missing).toEqual([]);
    expect(bob.read("b.md")).toBe("b1");
    expect(bob.exists("docs/c.md")).toBe(false);
    await bob.sync.sync();
    expect([...ws.files.keys()].sort()).toEqual(["a.md", "b.md"]);
    await ann.sync.sync();
    expect(ann.read("b.md")).toBe("b1");
    expect(ann.exists("docs/c.md")).toBe(false);
    // A backup was made first, and it can be restored (it is itself backed up before).
    const [latest] = bob.sync.backups();
    expect(latest).toMatchObject({ reason: expect.stringMatching(/restoring the workspace to version/), files: 2 });
    // The backup holds the copy from before the restore: docs/c.md comes back, b.md goes again.
    expect(bob.sync.restoreBackup(latest!.id)).toEqual({ restored: 1, removed: 1 });
    expect(bob.read("docs/c.md")).toBe("c1");
    expect(bob.exists("b.md")).toBe(false);
    expect(bob.sync.backups()[0]!.reason).toMatch(/Before restoring the backup/);
    // A history that no longer reaches back is refused, not guessed.
    ws.prune(1);
    await expect(bob.sync.restoreVersion(v1)).rejects.toThrow(/no longer reaches back/);
  });

  it("offline recovery: a workspace that was reset (its version went back) never makes a copy delete files; they are sent again", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("plan.md", "the plan");
    ann.write("notes/one.md", "one");
    await ann.sync.sync();
    await ann.sync.sync();
    // The owner's server is replaced by an empty one (or restored from an older disk).
    const fresh = new MemoryWorkspace();
    fresh.files.set("other.md", { sha256: sha("other"), data: Buffer.from("other"), by: "bob" });
    (fresh as unknown as { record: (e: Omit<SyncChange, "seq">) => number }).record({ opId: null, kind: "put", path: "other.md", from: null, sha256: sha("other"), base: null, size: 5, actor: "bob" });
    const again = new WorkspaceSync({ dir: ann.dir, backend: fresh.client("ann"), settleMs: 0 });
    const r = await again.sync();
    expect(r.removed).toEqual([]);
    expect(r.recovered!.sort()).toEqual(["notes/one.md", "plan.md"]);
    expect(r.uploaded.sort()).toEqual(["notes/one.md", "plan.md"]);
    expect(r.downloaded).toEqual(["other.md"]);
    expect(ann.read("plan.md")).toBe("the plan");
    expect(fresh.files.get("plan.md")!.data.toString()).toBe("the plan");
    expect(again.backups()[0]).toMatchObject({ reason: expect.stringMatching(/workspace reset/) });
  });

  it("never writes a teammate's file through a symbolic link or a Windows junction made inside the copy", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    await bob.sync.sync();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "orq-outside-"));
    let linked = false;
    try {
      fs.symlinkSync(outside, path.join(bob.sync.filesDir, "docs"), process.platform === "win32" ? "junction" : "dir");
      linked = true;
    } catch {
      /* no link support here */
    }
    ann.write("docs/x.md", "pwned?");
    await ann.sync.sync();
    if (linked) {
      await bob.sync.sync().catch(() => undefined);
      expect(fs.readdirSync(outside)).toEqual([]);
    }
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("denied access stops syncing but keeps the local copy; viewers only receive", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const vic = client(ws, "vic", { canWrite: false });
    ann.write("a.txt", "1");
    await ann.sync.sync();
    await vic.sync.sync();
    expect(vic.read("a.txt")).toBe("1");
    vic.write("vic.txt", "viewer change");
    await vic.sync.sync();
    expect(ws.files.has("vic.txt")).toBe(false);
    expect(vic.sync.current().readOnly).toBe(true);

    ws.denied.add("vic");
    await expect(vic.sync.sync()).rejects.toThrow();
    expect(vic.sync.current()).toMatchObject({ phase: "denied", message: expect.stringMatching(/access to this workspace has ended/) });
    expect(vic.read("a.txt")).toBe("1");
    // An outsider (never a member) is refused from the first call and gets nothing.
    const out = client(ws, "outsider");
    ws.denied.add("outsider");
    await expect(out.sync.sync()).rejects.toThrow();
    expect(out.sync.current().phase).toBe("denied");
    expect(fs.readdirSync(out.sync.filesDir)).toEqual([]);
  });

  it("classifies errors from the managed workspace's calls", () => {
    const denied = Object.assign(new Error("You are not a member"), { cause: { status: 403, code: "42501", message: "not_project_member" } });
    const offline = new Error("offline");
    expect(classify(denied, "managed")).toBe("denied");
    expect(classify(offline, "managed")).toBe("offline");
    expect(classify(new RemoteWorkspaceError("unavailable", "x"), "remote")).toBe("host_unavailable");
  });

  it("the controller runs one cycle at a time, coalesces signals and backs off while unavailable", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const timers: { fn: () => void; ms: number }[] = [];
    const statuses: string[] = [];
    const c = new WorkspaceSyncController(ann.sync, { watch: false, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: (t) => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); }, onStatus: (s) => statuses.push(s.phase) });
    c.start();
    ann.write("x.txt", "1");
    await Promise.all([c.run(), c.run(), c.run()]);
    expect(ws.log).toHaveLength(1);
    ws.down = true;
    ann.write("x.txt", "2");
    await c.run();
    expect(statuses.at(-1)).toBe("host_unavailable");
    // The regular check now comes back after 5 s instead of 30 s.
    expect(timers.some((t) => t.ms === 5_000)).toBe(true);
    ws.down = false;
    await c.run();
    expect(statuses.at(-1)).toBe("idle");
    expect(ws.files.get("x.txt")!.data.toString()).toBe("2");
    c.stop();
  });
});

describe("sync rules", () => {
  it("built-in exclusions are the same in the app and on the workspace server", () => {
    const cases = [".env", ".env.production", ".env.example", "a/.env.sample", "key.pem", "x/server.key", "id_rsa", "id_rsa.pub", ".ssh/config", ".aws/credentials", "credentials.json", ".npmrc", "node_modules/a.js", "a/.venv/x.py", ".cache/x", "__pycache__/m.pyc", ".git/HEAD", ".orqestra/x", "src/app.ts", "README.md", "secrets.yaml", "terraform.tfstate", "x.tfstate.backup", "a.swp", "~$doc.docx", "file~"];
    for (const c of cases) expect([c, serverExclusion(c)]).toEqual([c, builtinExclusion(c)]);
    expect(builtinExclusion(".env.example")).toBeNull();
    expect(builtinExclusion("id_rsa.pub")).toBeNull();
    expect(builtinExclusion("src/app.ts")).toBeNull();
  });

  it("parses ignore files like git", () => {
    const rules = parseIgnore("# comment\n*.log\n!important.log\n/dist\nbuild/\ndocs/**/*.tmp\n\\#hash\n", "");
    const test = (rel: string, dir = false) => {
      let r: boolean | null = null;
      for (const x of rules) if ((!x.dirOnly || dir) && x.re.test(rel)) r = !x.negate;
      return r === true;
    };
    expect(test("a/b/x.log")).toBe(true);
    expect(test("important.log")).toBe(false);
    expect(test("dist")).toBe(true);
    expect(test("src/dist")).toBe(false);
    expect(test("build", true)).toBe(true);
    expect(test("build", false)).toBe(false);
    expect(test("docs/a/b/c.tmp")).toBe(true);
    expect(test("docs/c.tmp")).toBe(true);
    expect(test("#hash")).toBe(true);
  });

  it("scans without following links", () => {
    const root = path.join(tmp, `scan-${crypto.randomUUID()}`);
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "a.ts"), "a");
    const outside = path.join(tmp, `outside-${crypto.randomUUID()}`);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    try {
      fs.symlinkSync(outside, path.join(root, "link"), "junction");
    } catch {
      /* links not allowed here */
    }
    const s = scanWorkspace(root);
    expect(s.files.map((f) => f.rel)).toEqual(["src/a.ts"]);
  });
});
