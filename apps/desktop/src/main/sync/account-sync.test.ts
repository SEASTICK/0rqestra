import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AccountSync } from "./account-sync";
import { applyItems, type RemoteItem, type SyncChange, type WindowProject } from "./sync-items";

// The server's rules in memory (supabase/migrations/20261211120000_account_sync.sql): a change on top of the
// latest revision applies, a concurrent one by its time; a deletion needs the device to have seen the item and
// everything inside it (otherwise everything there is sent again), removes the rows inside and leaves one
// tombstone; nothing is put back under a deleted parent; and tombstones can be removed (`purge`), after which a
// device behind them is told to start over.
class FakeServer {
  rev = 0;
  floor = 0;
  rows = new Map<string, RemoteItem>();
  calls: string[] = [];
  push(changes: SyncChange[], seen: number) {
    this.calls.push("push");
    const ignored: string[] = [];
    let applied = 0;
    const rev = this.rev + 1;
    let changed = false;
    for (const c of changes) {
      const parent = c.id.split("/").slice(0, -1);
      const deadParent = parent.some((_, i) => this.rows.get(parent.slice(0, i + 1).join("/"))?.deleted);
      const old = this.rows.get(c.id);
      if (old?.deleted || deadParent) {
        ignored.push(c.id);
        continue;
      }
      const inside = [...this.rows.values()].filter((r) => r.id.startsWith(`${c.id}/`));
      if (c.deleted) {
        if ((old && c.base !== old.rev) || inside.some((r) => r.rev > seen)) {
          for (const r of [old, ...inside]) if (r) this.rows.set(r.id, { ...r, rev });
          changed = true;
          ignored.push(c.id);
          continue;
        }
        for (const r of inside) this.rows.delete(r.id);
        this.rows.set(c.id, { id: c.id, kind: c.kind, body: null, deleted: true, at: Math.max(c.at, old?.at ?? 0), rev });
      } else {
        if (old && c.base !== old.rev && c.at <= old.at) {
          ignored.push(c.id);
          continue;
        }
        this.rows.set(c.id, { id: c.id, kind: c.kind, body: c.body!, deleted: false, at: Math.max(c.at, old?.at ?? 0), rev });
      }
      changed = true;
      applied++;
    }
    if (changed) this.rev = rev;
    return { rev: this.rev, applied, ignored };
  }
  purge() {
    for (const [id, r] of this.rows)
      if (r.deleted) {
        this.rows.delete(id);
        this.floor = Math.max(this.floor, r.rev);
      }
  }
  pull(since: number, after: string, limit: number) {
    this.calls.push("pull");
    if (since > 0 && since < this.floor) return { rev: this.rev, reset: true, items: [], more: false, next: { since: 0, after: "" } };
    const all = [...this.rows.values()].filter((r) => r.rev > since || (r.rev === since && r.id > after)).sort((a, b) => a.rev - b.rev || a.id.localeCompare(b.id));
    const items = all.slice(0, limit);
    const last = items[items.length - 1];
    return { rev: this.rev, items, more: all.length > limit, next: last ? { since: last.rev, after: last.id } : { since, after } };
  }
  rpc = async (fn: string, args: Record<string, unknown>) =>
    fn === "sync_push" ? this.push(args.p_changes as SyncChange[], (args.p_seen as number) ?? 0) : this.pull(args.p_since as number, args.p_after as string, args.p_limit as number);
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
    expect(server.rows.has("p2/c0/m2")).toBe(false);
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

  it("gives back a conversation that a device deleted while offline, when another device wrote in it", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const two = { ...project("p1", "Work", [msg("m1", "a")]), chats: [{ id: "c0", title: "Chat" }, { id: "c1", title: "Plan", named: true, messages: [msg("m2", "old")] }] };
    const laptop = device(server, tmp(), clock, [two]);
    laptop.engine.start("user-a");
    await settle(laptop);
    const web = device(server, tmp(), clock, []);
    web.engine.start("user-a");
    await settle(web);

    // The web app writes in "Plan" while the laptop is offline and deletes it there.
    clock.t = 2000;
    web.projects = web.projects.map((p) => ({ ...p, chats: (p.chats ?? []).map((c) => (c.id === "c1" ? { ...c, messages: [...(c.messages ?? []), msg("m3", "new on the web")] } : c)) }));
    await settle(web);
    laptop.projects = [{ ...laptop.projects[0]!, chats: (laptop.projects[0]!.chats ?? []).filter((c) => c.id !== "c1") }];
    // Back online: its push goes before it has pulled the new message (as if both happened at once).
    laptop.report();
    const sinceBefore = (laptop.engine as unknown as { since: number }).since;
    const pushed = server.push([{ id: "p1/c1", kind: "chat", at: 3000, base: server.rows.get("p1/c1")!.rev, deleted: true }], sinceBefore);
    expect(pushed.ignored).toEqual(["p1/c1"]);
    await settle(laptop);
    const plan = (laptop.projects[0]!.chats ?? []).find((c) => c.id === "c1");
    expect(plan?.messages?.map((m) => m.id)).toEqual(["m2", "m3"]);
    expect(server.rows.get("p1/c1")?.deleted).toBe(false);
  });

  it("applies an edit made on top of the latest version even with a clock far behind", async () => {
    const server = new FakeServer();
    const clock = { t: 50_000 };
    const a = device(server, tmp(), clock, [project("p1", "Name", [msg("m1", "x")])]);
    a.engine.start("user-a");
    await settle(a);
    const slow = { t: 10 };
    const b = device(server, tmp(), slow, []);
    b.engine.start("user-a");
    await settle(b);
    b.projects = [{ ...b.projects[0]!, name: "Renamed on the slow device" }];
    await settle(b);
    expect(server.rows.get("p1")?.body?.name).toBe("Renamed on the slow device");
    await settle(a);
    expect(a.projects[0]!.name).toBe("Renamed on the slow device");
  });

  it("starts over after old tombstones were removed, without bringing deleted projects back", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const a = device(server, tmp(), clock, [project("p1", "Keep", [msg("m1", "x")]), project("p2", "Delete me", [msg("m2", "y")])]);
    a.engine.start("user-a");
    await settle(a);
    const b = device(server, tmp(), clock, []);
    b.engine.start("user-a");
    await settle(b);
    // b deletes p2 and adds p3; a is offline for months and adds p4 meanwhile.
    clock.t = 2000;
    b.projects = [...b.projects.filter((p) => p.id !== "p2"), project("p3", "From b", [msg("m3", "z")])];
    await settle(b);
    server.purge();
    a.projects = [...a.projects, project("p4", "From a", [msg("m4", "w")])];
    await settle(a);
    expect(a.projects.map((p) => p.id).sort()).toEqual(["p1", "p3", "p4"]);
    expect(server.rows.has("p2")).toBe(false);
    expect(server.rows.get("p4")?.deleted).toBe(false);
    await settle(b);
    expect(b.projects.map((p) => p.id).sort()).toEqual(["p1", "p3", "p4"]);
  });

  it("keeps the project memory of both devices for the project every install has", async () => {
    const server = new FakeServer();
    const clock = { t: 1000 };
    const general = (memory: string[]) => ({ ...project("general", "Chats", [msg(`m-${memory.length}`, "hi")]), memory: memory.map((text) => ({ text })) });
    const a = device(server, tmp(), clock, [general(["Use APA"])]);
    a.engine.start("user-a");
    await settle(a);
    const b = device(server, tmp(), clock, [general(["Write in Swedish", "Use APA"])]);
    b.engine.start("user-a");
    await settle(b);
    const texts = (d: typeof a) => ((d.projects[0]!.memory as { text: string }[]) ?? []).map((m) => m.text);
    expect(texts(b)).toEqual(["Use APA", "Write in Swedish"]);
    await settle(a);
    expect(texts(a)).toEqual(["Use APA", "Write in Swedish"]);
    // Messages of both devices are kept too.
    expect(a.projects[0]!.messages.map((m) => m.id).sort()).toEqual(["m-1", "m-2"]);
  });
});
