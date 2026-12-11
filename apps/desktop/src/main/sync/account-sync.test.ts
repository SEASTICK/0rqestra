import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AccountSync } from "./account-sync";
import { applyItems, type RemoteItem, type SyncChange, type WindowProject } from "./sync-items";

// The server's rules in memory (supabase/migrations/20261211120000_account_sync.sql): last writer wins per item by
// its time, a deletion removes everything under it, and nothing is put back under a deleted parent.
class FakeServer {
  rev = 0;
  rows = new Map<string, RemoteItem>();
  calls: string[] = [];
  push(changes: SyncChange[]) {
    this.calls.push("push");
    const ignored: string[] = [];
    let applied = 0;
    for (const c of changes) {
      const parent = c.id.split("/").slice(0, -1);
      const deadParent = parent.some((_, i) => this.rows.get(parent.slice(0, i + 1).join("/"))?.deleted);
      const old = this.rows.get(c.id);
      if ((!c.deleted && deadParent) || (old && old.at > c.at)) {
        ignored.push(c.id);
        continue;
      }
      applied++;
      this.rev++;
      if (c.deleted) {
        for (const [id, row] of this.rows) if (id.startsWith(`${c.id}/`) && !row.deleted) this.rows.set(id, { ...row, deleted: true, body: null, rev: this.rev });
        this.rows.set(c.id, { id: c.id, kind: c.kind, body: null, deleted: true, at: c.at, rev: this.rev });
      } else this.rows.set(c.id, { id: c.id, kind: c.kind, body: c.body!, deleted: false, at: c.at, rev: this.rev });
    }
    return { rev: this.rev, applied, ignored };
  }
  pull(since: number, after: string, limit: number) {
    this.calls.push("pull");
    const all = [...this.rows.values()].filter((r) => r.rev > since || (r.rev === since && r.id > after)).sort((a, b) => a.rev - b.rev || a.id.localeCompare(b.id));
    const items = all.slice(0, limit);
    const last = items[items.length - 1];
    return { rev: this.rev, items, more: all.length > limit, next: last ? { since: last.rev, after: last.id } : { since, after } };
  }
  rpc = async (fn: string, args: Record<string, unknown>) =>
    fn === "sync_push" ? this.push(args.p_changes as SyncChange[]) : this.pull(args.p_since as number, args.p_after as string, args.p_limit as number);
}

// One device: an engine and a window that applies what arrives and reports back, as App.jsx does.
function device(server: FakeServer, dir: string, clock: { t: number }, projects: WindowProject[]) {
  const d = {
    projects,
    gen: 0,
    engine: null as unknown as AccountSync,
    report() {
      d.engine.local(d.gen, d.projects);
    },
  };
  d.engine = new AccountSync({
    rpc: server.rpc as never,
    dir,
    now: () => clock.t,
    emit: (gen, items) => {
      d.projects = applyItems(d.projects, items);
      d.gen = gen;
    },
    setTimer: () => null,
    clearTimer: () => {},
  });
  return d;
}

const msg = (id: string, text: string) => ({ id, role: "user", text });
const project = (id: string, name: string, messages: Record<string, unknown>[] = []): WindowProject => ({ id, name, graph: { nodes: [], edges: [] }, messages, chats: [{ id: "c0", title: "Chat" }], chatId: "c0" });

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "orq-sync-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function settle(d: ReturnType<typeof device>) {
  // Attach as the window does, then sync until nothing changes.
  const a = d.engine.attach();
  if (a.items.length) d.projects = applyItems(d.projects, a.items);
  d.gen = a.gen;
  for (let i = 0; i < 4; i++) {
    d.report();
    await d.engine.syncNow();
  }
}

describe("account sync engine", () => {
  it("sends existing local projects to the account and brings them to a second device", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const a = device(server, tmp(), clock, [project("p1", "Garden", [msg("m1", "hi"), msg("m2", "there")])]);
    a.engine.start("user-a");
    await settle(a);
    expect([...server.rows.keys()].sort()).toEqual(["p1", "p1/c0", "p1/c0/m1", "p1/c0/m2"]);

    const b = device(server, tmp(), clock, []);
    b.engine.start("user-a");
    await settle(b);
    expect(b.projects.map((p) => p.name)).toEqual(["Garden"]);
    expect(b.projects[0]!.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("does not delete on the server what the window has not received yet", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const a = device(server, tmp(), clock, [project("p1", "One", [msg("m1", "x")])]);
    a.engine.start("user-a");
    await settle(a);
    const b = device(server, tmp(), clock, []);
    b.engine.start("user-a");
    // The window has not applied anything yet and reports an older state (gen 0).
    b.engine.attach();
    b.engine.local(0, []);
    await b.engine.syncNow();
    expect(server.rows.get("p1")?.deleted).toBe(false);
    expect(server.calls.filter((c) => c === "push")).toHaveLength(1);
  });

  it("keeps messages written at the same time on two devices, once each", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const a = device(server, tmp(), clock, [project("p1", "Shared", [msg("m1", "start")])]);
    a.engine.start("user-a");
    await settle(a);
    const b = device(server, tmp(), clock, []);
    b.engine.start("user-a");
    await settle(b);

    clock.t = 2000;
    a.projects = [{ ...a.projects[0]!, messages: [...a.projects[0]!.messages, msg("ma", "from a")] }];
    b.projects = [{ ...b.projects[0]!, messages: [...b.projects[0]!.messages, msg("mb", "from b")] }];
    a.report();
    b.report();
    await a.engine.syncNow();
    await b.engine.syncNow();
    await settle(a);
    await settle(b);
    await settle(a);
    const ids = (d: typeof a) => d.projects[0]!.messages.map((m) => m.id);
    expect(ids(a)).toEqual(ids(b));
    expect([...ids(a)].sort()).toEqual(["m1", "ma", "mb"]);
  });

  it("syncs a deleted chat and a deleted project", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const two = { ...project("p1", "Two", [msg("m1", "a")]), chats: [{ id: "c0", title: "Chat" }, { id: "c1", title: "Old", messages: [msg("m9", "old")] }] };
    const a = device(server, tmp(), clock, [two, project("p2", "Gone", [msg("m2", "b")])]);
    a.engine.start("user-a");
    await settle(a);
    const b = device(server, tmp(), clock, []);
    b.engine.start("user-a");
    await settle(b);
    expect(b.projects).toHaveLength(2);

    clock.t = 2000;
    a.projects = [{ ...a.projects[0]!, chats: (a.projects[0]!.chats ?? []).filter((c) => c.id !== "c1") }];
    await settle(a);
    expect(server.rows.get("p2")?.deleted).toBe(true);
    expect(server.rows.get("p2/c0/m2")?.deleted).toBe(true);
    expect(server.rows.get("p1/c1")?.deleted).toBe(true);
    await settle(b);
    expect(b.projects.map((p) => p.id)).toEqual(["p1"]);
    expect((b.projects[0]!.chats ?? []).map((c) => c.id)).toEqual(["c0"]);
  });

  it("lets the later change win and keeps the agreed state per account", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const dirA = tmp();
    const a = device(server, dirA, clock, [project("p1", "Name")]);
    a.projects = [{ ...a.projects[0]!, messages: [msg("m1", "x")] }];
    a.engine.start("user-a");
    await settle(a);
    const b = device(server, tmp(), clock, []);
    b.engine.start("user-a");
    await settle(b);

    clock.t = 3000;
    b.projects = [{ ...b.projects[0]!, name: "Later" }];
    b.report();
    clock.t = 2000;
    a.projects = [{ ...a.projects[0]!, name: "Earlier" }];
    a.report();
    await b.engine.syncNow();
    await a.engine.syncNow();
    await settle(a);
    expect(a.projects[0]!.name).toBe("Later");
    expect(server.rows.get("p1")?.body?.name).toBe("Later");

    const files = fs.readdirSync(dirA);
    expect(files).toEqual(["user-a.json"]);
    if (process.platform !== "win32") expect(fs.statSync(path.join(dirA, "user-a.json")).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(dirA, "user-a.json"), "utf8")).not.toContain("Later");
  });

  it("stops syncing at sign-out and never sends to another account", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const a = device(server, tmp(), clock, [project("p1", "Mine", [msg("m1", "x")])]);
    a.engine.start("user-a");
    await settle(a);
    a.engine.start(null);
    a.projects = [project("p9", "After", [msg("m9", "y")])];
    a.engine.local(a.gen, a.projects);
    await a.engine.syncNow();
    expect(server.rows.has("p9")).toBe(false);
    expect(a.engine.current.state).toBe("off");
  });
});
