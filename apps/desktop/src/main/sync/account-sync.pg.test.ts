// Account sync (supabase/migrations/20261211120000_account_sync.sql) against a real PostgreSQL with every
// migration applied (supabase/tests/local/pg-harness.mjs). Runs only where a local PostgreSQL is configured:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/desktop/src/main/sync/account-sync.pg.test.ts
// Without PG_BIN (CI) it is skipped.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: (sql: string) => Promise<string>; drop: () => Promise<string> }>;
  rpcAs(psql: (sql: string) => Promise<string>, user: string): Rpc;
  USERS: Record<"a" | "b" | "v" | "x", string>;
}
interface Pulled {
  rev: number;
  reset?: boolean;
  items: { id: string; kind: string; body: Record<string, unknown> | null; deleted: boolean; at: number; rev: number }[];
  more: boolean;
  next: { since: number; after: string };
}
interface Pushed {
  rev: number;
  applied: number;
  ignored: string[];
}

const DB = "orqestra_account_sync_test";
const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let a: Rpc;
let b: Rpc;

const push = async (rpc: Rpc, changes: unknown[], seen = 0) => (await rpc("sync_push", { p_changes: changes, p_seen: seen })) as Pushed;
const pull = async (rpc: Rpc, since = 0, after = "", limit = 1000) => (await rpc("sync_pull", { p_since: since, p_after: after, p_limit: limit })) as Pulled;
const msg = (id: string, text: string, at = 1) => ({ id, kind: "message", at, body: { kind: "user", text } });

describe.skipIf(!enabled)("account sync in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase(DB);
    a = h.rpcAs(db.psql, h.USERS.a);
    b = h.rpcAs(db.psql, h.USERS.b);
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql("delete from public.sync_items; delete from public.sync_state;");
  });

  it("gives a second device what the first one pushed", async () => {
    const r = await push(a, [
      { id: "p1", kind: "project", at: 1, body: { name: "Report", memory: ["Use APA"] } },
      { id: "p1/c1", kind: "chat", at: 1, body: { title: "Intro" } },
      msg("p1/c1/m1", "Hello"),
    ]);
    expect(r).toEqual({ rev: 1, applied: 3, ignored: [] });
    const got = await pull(a);
    expect(got.items.map((i) => i.id)).toEqual(["p1", "p1/c1", "p1/c1/m1"]);
    expect(got.items[0]!.body).toEqual({ name: "Report", memory: ["Use APA"] });
    expect(got.rev).toBe(1);
    expect(got.more).toBe(false);
    // Nothing new after that revision.
    expect((await pull(a, got.next.since, got.next.after)).items).toEqual([]);
  });

  it("stores a message pushed twice once, and keeps messages two devices add at the same time", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: { name: "P" } }, { id: "p1/c1", kind: "chat", at: 1, body: {} }]);
    await Promise.all([
      push(a, [msg("p1/c1/from-laptop", "A")]),
      push(a, [msg("p1/c1/from-web", "B")]),
      push(a, [msg("p1/c1/from-laptop", "A")]),
    ]);
    const ids = (await pull(a)).items.filter((i) => i.kind === "message").map((i) => i.id).sort();
    expect(ids).toEqual(["p1/c1/from-laptop", "p1/c1/from-web"]);
    const count = await db.psql(`select count(*) from public.sync_items where user_id = '${h.USERS.a}' and id = 'p1/c1/from-laptop'`);
    expect(count).toBe("1");
  });

  it("never lets a pull pass a change that commits later (pushes of one account are serialized)", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: { name: "P" } }]);
    const seen = new Set<string>();
    let cursor = { since: 0, after: "" };
    const pushes = Array.from({ length: 12 }, (_, i) => push(a, [msg(`p1/c1/m${i}`, `n${i}`)]));
    // Pull repeatedly while the pushes run.
    const pulling = (async () => {
      for (let k = 0; k < 20; k += 1) {
        const page = await pull(a, cursor.since, cursor.after);
        for (const item of page.items) seen.add(item.id);
        cursor = page.next;
      }
    })();
    await Promise.all([...pushes, pulling]);
    for (;;) {
      const page = await pull(a, cursor.since, cursor.after);
      for (const item of page.items) seen.add(item.id);
      cursor = page.next;
      if (!page.items.length) break;
    }
    expect([...seen].filter((id) => id.includes("/m")).sort()).toEqual(Array.from({ length: 12 }, (_, i) => `p1/c1/m${i}`).sort());
  });

  it("deletes a project with its conversations and messages, and a stale device cannot bring them back", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: { name: "P" } }, { id: "p1/c1", kind: "chat", at: 1, body: {} }, msg("p1/c1/m1", "x"), { id: "p2", kind: "project", at: 1, body: { name: "Keep" } }]);
    const before = await pull(a);
    const del = await push(a, [{ id: "p1", kind: "project", at: 5, base: 1, deleted: true }], before.rev);
    expect(del.applied).toBe(1);
    // One tombstone tells other devices; the rows inside are gone.
    const after = await pull(a, before.next.since, before.next.after);
    expect(after.items.map((i) => [i.id, i.deleted, i.body])).toEqual([["p1", true, null]]);
    expect(await db.psql(`select count(*) from public.sync_items where user_id = '${h.USERS.a}' and id like 'p1/%'`)).toBe("0");
    // An offline device pushes a later edit and a new message to the deleted project.
    const stale = await push(a, [{ id: "p1", kind: "project", at: 99, base: 1, body: { name: "Back?" } }, msg("p1/c1/m2", "late", 99), { id: "p1/c9", kind: "chat", at: 99, body: {} }, { id: "p1/c1", kind: "chat", at: 99, base: 1, deleted: true }]);
    expect(stale.applied).toBe(0);
    expect(stale.ignored.sort()).toEqual(["p1", "p1/c1", "p1/c1/m2", "p1/c9"]);
    expect((await pull(a)).items.filter((i) => !i.deleted).map((i) => i.id)).toEqual(["p2"]);
    const state = await db.psql(`select items || ' ' || bytes from public.sync_state where user_id = '${h.USERS.a}'`);
    const keep = await db.psql(`select sum(size) from public.sync_items where user_id = '${h.USERS.a}'`);
    // The tombstone counts as an item.
    expect(state).toBe(`2 ${keep}`);
  });

  it("deletes one conversation and keeps the others", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: {} }, { id: "p1/c1", kind: "chat", at: 1, body: {} }, { id: "p1/c10", kind: "chat", at: 1, body: {} }, msg("p1/c1/m", "x"), msg("p1/c10/m", "y")]);
    await push(a, [{ id: "p1/c1", kind: "chat", at: 2, base: 1, deleted: true }], 1);
    expect((await pull(a)).items.filter((i) => !i.deleted).map((i) => i.id).sort()).toEqual(["p1", "p1/c10", "p1/c10/m"]);
  });

  it("keeps the change made last when two devices edit the same item", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 200, body: { name: "Newer" } }]);
    const older = await push(a, [{ id: "p1", kind: "project", at: 100, body: { name: "Older" } }]);
    expect(older).toMatchObject({ applied: 0, ignored: ["p1"] });
    expect((await pull(a)).items[0]!.body).toEqual({ name: "Newer" });
    // Nothing changed, so the revision did not move.
    expect(older.rev).toBe(1);
  });

  it("applies a change made on top of the latest one, whatever the device's clock says", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 5_000, body: { name: "First" } }]);
    // A device whose clock is far behind edits what it has seen (revision 1).
    const late = await push(a, [{ id: "p1", kind: "project", at: 10, base: 1, body: { name: "Second" } }], 1);
    expect(late).toEqual({ rev: 2, applied: 1, ignored: [] });
    expect((await pull(a)).items[0]).toMatchObject({ body: { name: "Second" }, at: 5_000 });
    // A device that has not seen revision 2 and edits at an older time loses.
    const stale = await push(a, [{ id: "p1", kind: "project", at: 4_000, base: 1, body: { name: "Stale" } }], 1);
    expect(stale.ignored).toEqual(["p1"]);
  });

  it("does not let a clock in the future win every later conflict", async () => {
    const now = Date.now();
    await push(a, [{ id: "p1", kind: "project", at: now + 10 * 365 * 86_400_000, body: { name: "From the future" } }]);
    const stored = (await pull(a)).items[0]!.at;
    expect(stored).toBeLessThanOrEqual(Date.now() + 61_000);
    // Another device with a correct clock edits concurrently a few minutes later and wins.
    const later = await push(a, [{ id: "p1", kind: "project", at: stored + 120_000, body: { name: "Now" } }]);
    expect(later.applied).toBe(1);
  });

  it("refuses a delete from a device that has not seen the latest, and sends everything back to it", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: { name: "P" } }, { id: "p1/c1", kind: "chat", at: 1, body: {} }, msg("p1/c1/m1", "old")]);
    const seen = (await pull(a)).next;
    // The laptop saw revision 1 and goes offline. The web app adds a message.
    await push(a, [msg("p1/c1/m2", "new on the web", 2)], 1);
    // Back online, the laptop deletes the conversation without having pulled.
    const del = await push(a, [{ id: "p1/c1", kind: "chat", at: 3, base: 1, deleted: true }], 1);
    expect(del).toEqual({ rev: 3, applied: 0, ignored: ["p1/c1"] });
    // Nothing is lost, and the laptop's next pull gets the conversation and both messages again.
    const back = await pull(a, seen.since, seen.after);
    expect(back.items.map((i) => [i.id, i.deleted, i.rev])).toEqual([["p1/c1", false, 3], ["p1/c1/m1", false, 3], ["p1/c1/m2", false, 3]]);
    // Once it has seen them, the same delete goes through.
    const again = await push(a, [{ id: "p1/c1", kind: "chat", at: 4, base: 3, deleted: true }], 3);
    expect(again.applied).toBe(1);
    expect((await pull(a)).items.filter((i) => !i.deleted).map((i) => i.id)).toEqual(["p1"]);
  });

  it("refuses a delete of an item another device changed since", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: { name: "P" } }]);
    await push(a, [{ id: "p1", kind: "project", at: 2, base: 1, body: { name: "Renamed" } }], 1);
    const del = await push(a, [{ id: "p1", kind: "project", at: 9, base: 1, deleted: true }], 2);
    expect(del.ignored).toEqual(["p1"]);
    expect((await pull(a)).items[0]).toMatchObject({ deleted: false, body: { name: "Renamed" } });
  });

  it("removes tombstones after 90 days and tells a device that missed them to start over", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: {} }, { id: "p2", kind: "project", at: 1, body: {} }]);
    await push(a, [{ id: "p1", kind: "project", at: 2, base: 1, deleted: true }], 1);
    await db.psql(`update public.sync_items set updated_at = now() - interval '91 days' where user_id = '${h.USERS.a}' and deleted`);
    await push(a, [{ id: "p3", kind: "project", at: 3, body: {} }], 2);
    expect(await db.psql(`select string_agg(id, ',' order by id) from public.sync_items where user_id = '${h.USERS.a}'`)).toBe("p2,p3");
    expect(await db.psql(`select items || ' ' || floor_rev from public.sync_state where user_id = '${h.USERS.a}'`)).toBe("2 2");
    // A device at revision 1 never saw p1 deleted: it must start over.
    expect(await pull(a, 1, "")).toMatchObject({ reset: true, items: [] });
    // A device that had seen the delete continues; a fresh one gets everything that is left.
    expect((await pull(a, 2, "")).items.map((i) => i.id)).toEqual(["p3"]);
    expect((await pull(a)).items.map((i) => i.id)).toEqual(["p2", "p3"]);
  });

  it("counts tombstones against the item limit", async () => {
    await db.psql(`create or replace function private.sync_limit(p_name text) returns bigint language sql immutable set search_path = '' as $f$
      select case p_name when 'changes' then 500 when 'project_bytes' then 1048576 when 'chat_bytes' then 16384 when 'message_bytes' then 524288
      when 'items' then 3 when 'bytes' then 524288000 when 'pull' then 1000 when 'tombstone_days' then 90 when 'clock_skew_ms' then 60000 end $f$`);
    try {
      await push(a, [{ id: "p1", kind: "project", at: 1, body: {} }, { id: "p2", kind: "project", at: 1, body: {} }]);
      await push(a, [{ id: "gone", kind: "project", at: 1, deleted: true }]);
      await expect(push(a, [{ id: "p4", kind: "project", at: 1, body: {} }])).rejects.toThrow(/sync_quota_items/);
      await expect(push(a, [{ id: "gone2", kind: "project", at: 1, deleted: true }])).rejects.toThrow(/sync_quota_items/);
    } finally {
      await db.psql(`create or replace function private.sync_limit(p_name text) returns bigint language sql immutable set search_path = '' as $f$
        select case p_name when 'changes' then 500 when 'project_bytes' then 1048576 when 'chat_bytes' then 16384 when 'message_bytes' then 524288
        when 'items' then 200000 when 'bytes' then 524288000 when 'pull' then 1000 when 'tombstone_days' then 90 when 'clock_skew_ms' then 60000 end $f$`);
    }
  });

  it("shows each account only its own items", async () => {
    await push(a, [{ id: "secret", kind: "project", at: 1, body: { name: "A's private project" } }, msg("secret/c/m", "private")]);
    expect((await pull(b)).items).toEqual([]);
    // b's own item with the same id is a different row.
    await push(b, [{ id: "secret", kind: "project", at: 1, body: { name: "B" } }]);
    expect((await pull(a)).items.find((i) => i.id === "secret")!.body).toEqual({ name: "A's private project" });
    // The tables cannot be read or written directly, only through the two functions.
    await expect(db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${h.USERS.b}', true); select count(*) from public.sync_items; commit;`)).rejects.toThrow(/permission denied/);
    await expect(db.psql(`begin; set local role anon; select public.sync_pull(0); commit;`)).rejects.toThrow(/permission denied/);
    await expect(db.psql(`begin; set local role authenticated; select public.sync_pull(0); commit;`)).rejects.toThrow(/not_signed_in/);
  });

  it("refuses malformed changes and calls over the limits", async () => {
    await expect(push(a, [{ id: "a/b", kind: "project", at: 1, body: {} }])).rejects.toThrow(/bad_kind/);
    await expect(push(a, [{ id: "../x", kind: "project", at: 1, body: {} }])).rejects.toThrow(/bad_id/);
    await expect(push(a, [{ id: "p", kind: "project", at: -1, body: {} }])).rejects.toThrow(/bad_time/);
    await expect(push(a, [{ id: "p", kind: "project", at: 1, body: "text" }])).rejects.toThrow(/bad_body/);
    await expect(push(a, [msg("p/c/m", "x".repeat(600_000))])).rejects.toThrow(/item_too_large/);
    await expect(push(a, Array.from({ length: 501 }, (_, i) => msg(`p/c/m${i}`, "x")))).rejects.toThrow(/too_many_changes/);
    // A refused call changes nothing.
    expect((await pull(a)).items).toEqual([]);
  });

  it("pages through many items without missing or repeating any", async () => {
    await push(a, Array.from({ length: 250 }, (_, i) => msg(`p/c/m${String(i).padStart(3, "0")}`, "x")));
    const ids: string[] = [];
    let cursor = { since: 0, after: "" };
    for (;;) {
      const page = await pull(a, cursor.since, cursor.after, 100);
      ids.push(...page.items.map((i) => i.id));
      cursor = page.next;
      if (!page.more) break;
    }
    expect(ids).toHaveLength(250);
    expect(new Set(ids).size).toBe(250);
  });

  it("removes everything when the account is deleted", async () => {
    await push(a, [msg("p/c/m", "x")]);
    await db.psql(`delete from auth.users where id = '${h.USERS.x}'`);
    await push(h.rpcAs(db.psql, h.USERS.v), [msg("p/c/m", "v")]);
    await db.psql(`delete from public.team_members where user_id = '${h.USERS.v}'; delete from public.profiles where user_id = '${h.USERS.v}'; delete from auth.users where id = '${h.USERS.v}'`);
    expect(await db.psql(`select count(*) from public.sync_items where user_id = '${h.USERS.v}'`)).toBe("0");
    expect(await db.psql(`select count(*) from public.sync_state where user_id = '${h.USERS.v}'`)).toBe("0");
  });
});
