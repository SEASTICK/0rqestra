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

const push = async (rpc: Rpc, changes: unknown[]) => (await rpc("sync_push", { p_changes: changes })) as Pushed;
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
    const del = await push(a, [{ id: "p1", kind: "project", at: 5, deleted: true }]);
    expect(del.applied).toBe(1);
    const after = await pull(a, before.next.since, before.next.after);
    expect(after.items.map((i) => [i.id, i.deleted]).sort()).toEqual([["p1", true], ["p1/c1", true], ["p1/c1/m1", true]]);
    expect(after.items.every((i) => i.body === null)).toBe(true);
    // An offline device pushes a later edit and a new message to the deleted project.
    const stale = await push(a, [{ id: "p1", kind: "project", at: 99, body: { name: "Back?" } }, msg("p1/c1/m2", "late", 99), { id: "p1/c9", kind: "chat", at: 99, body: {} }]);
    expect(stale.applied).toBe(0);
    expect(stale.ignored.sort()).toEqual(["p1", "p1/c1/m2", "p1/c9"]);
    expect((await pull(a)).items.filter((i) => !i.deleted).map((i) => i.id)).toEqual(["p2"]);
    const state = await db.psql(`select items from public.sync_state where user_id = '${h.USERS.a}'`);
    expect(state).toBe("1");
  });

  it("deletes one conversation and keeps the others", async () => {
    await push(a, [{ id: "p1", kind: "project", at: 1, body: {} }, { id: "p1/c1", kind: "chat", at: 1, body: {} }, { id: "p1/c10", kind: "chat", at: 1, body: {} }, msg("p1/c1/m", "x"), msg("p1/c10/m", "y")]);
    await push(a, [{ id: "p1/c1", kind: "chat", at: 2, deleted: true }]);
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
