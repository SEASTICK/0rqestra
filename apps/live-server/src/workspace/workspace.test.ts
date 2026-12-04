import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { LocalStorage, provisionProject } from "./provision.js";
import { createWorkspaceServer } from "./server.js";
import { cleanPath, WorkspaceStore } from "./store.js";
import { supabaseTickets, TicketError, type TicketAccess, type TicketChecker } from "./tickets.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-wsrv-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const P1 = crypto.randomUUID();
const P2 = crypto.randomUUID();
const ANN = crypto.randomUUID();
const BOB = crypto.randomUUID();
const VAL = crypto.randomUUID();
const ticket = () => crypto.randomBytes(32).toString("hex");

// Tickets as Supabase's check_workspace_ticket answers them: per member and project; revocable.
class Tickets implements TicketChecker {
  readonly valid = new Map<string, { projectId: string } & TicketAccess>();
  issue(userId: string, projectId: string, role: TicketAccess["role"]): string {
    const t = ticket();
    this.valid.set(t, { projectId, userId, role, expiresAt: Date.now() + 15 * 60_000 });
    return t;
  }
  revokeUser(userId: string): void {
    for (const [k, v] of this.valid) if (v.userId === userId) this.valid.delete(k);
  }
  async check(t: string, projectId: string): Promise<TicketAccess> {
    const v = this.valid.get(t);
    if (!v || v.projectId !== projectId) throw new TicketError("unauthorized", "no");
    return v;
  }
}

let servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers) s.close();
  servers = [];
});

async function start(root: string, tickets: TicketChecker, extra: Partial<Parameters<typeof createWorkspaceServer>[0]> = {}) {
  const server = createWorkspaceServer({ store: new WorkspaceStore(root), tickets, storage: new LocalStorage(root), defaultQuotaBytes: 4 * 1024 * 1024, maxQuotaBytes: 8 * 1024 * 1024, allowInsecure: true, ...extra });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, p: string, t: string | null, body?: string | Buffer, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${p}`, { method, headers: { ...(t ? { Authorization: `Workspace ${t}` } : {}), ...headers }, ...(body !== undefined ? { body } : {}) });
    const text = await r.text();
    let json: Record<string, unknown> = {};
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* raw */ }
    return { status: r.status, json, text, etag: r.headers.get("etag") };
  };
  return { server, base, call };
}

describe("workspace store", () => {
  it("refuses paths that leave the project or use names the store keeps for itself", () => {
    expect(cleanPath("src/app.ts")).toBe("src/app.ts");
    for (const bad of ["../x", "a/../b", "/abs", "a//b", "a\\b", "C:x", ".orqestra/x", "a/./b", "x\u0000", "", "trailing.", "space "]) expect(cleanPath(bad)).toBeNull();
  });

  it("keeps projects apart, enforces the quota, refuses stale writes and links", async () => {
    const store = new WorkspaceStore(path.join(tmp, `s-${crypto.randomUUID()}`));
    await store.ensureProject(P1, 1024 * 1024);
    await store.ensureProject(P2, 1024 * 1024);
    const a = await store.write(P1, "README.md", Buffer.from("one"), null, ANN);
    expect(store.list(P2)).toEqual([]);
    await expect(store.write(P1, "README.md", Buffer.from("two"), null, BOB)).rejects.toMatchObject({ code: "conflict" });
    await expect(store.write(P1, "README.md", Buffer.from("two"), "0".repeat(64), BOB)).rejects.toMatchObject({ code: "conflict" });
    await store.write(P1, "README.md", Buffer.from("two"), a.sha256, BOB);
    await expect(store.write(P1, "big.bin", Buffer.alloc(1024 * 1024), null, ANN)).rejects.toMatchObject({ code: "quota" });
    await expect(store.write(P1, "README.md/inner", Buffer.from("x"), null, ANN)).rejects.toMatchObject({ code: "bad_path" });
    // A link planted in the storage is never followed.
    if (process.platform !== "win32") {
      fs.symlinkSync(os.tmpdir(), path.join(store.root, P1.toLowerCase(), "files", "out"));
      await expect(store.write(P1, "out/evil.txt", Buffer.from("x"), null, ANN)).rejects.toMatchObject({ code: "bad_path" });
    }
    expect(store.project(P1)).toMatchObject({ usedBytes: 3, files: 1 });
  });

  it("is idempotent to provision and persists across a restart", async () => {
    const root = path.join(tmp, `p-${crypto.randomUUID()}`);
    const first = await provisionProject(new LocalStorage(root), new WorkspaceStore(root), P1, 2 * 1024 * 1024);
    const again = await provisionProject(new LocalStorage(root), new WorkspaceStore(root), P1, 2 * 1024 * 1024);
    expect([first.created, again.created]).toEqual([true, false]);
    await new WorkspaceStore(root).write(P1, "notes/a.txt", Buffer.from("kept"), null, ANN);
    const restarted = new WorkspaceStore(root);
    expect(restarted.read(P1, "notes/a.txt").data.toString()).toBe("kept");
  });
});

describe("workspace server", () => {
  it("lets each member in with their own ticket; viewers read only; outsiders and other projects are refused", async () => {
    const tickets = new Tickets();
    const { call } = await start(path.join(tmp, `h-${crypto.randomUUID()}`), tickets);
    const ann = tickets.issue(ANN, P1, "owner");
    const bob = tickets.issue(BOB, P1, "member");
    const val = tickets.issue(VAL, P1, "viewer");
    const annOther = tickets.issue(ANN, P2, "owner");
    expect((await call("POST", `/v1/workspaces/${P1}/provision`, bob, "{}")).status).toBe(403);
    expect((await call("POST", `/v1/workspaces/${P1}/provision`, ann, JSON.stringify({ quotaBytes: 99 * 1024 * 1024 * 1024 }))).json).toMatchObject({ created: true, quotaBytes: 8 * 1024 * 1024 });
    expect((await call("POST", `/v1/workspaces/${P1}/provision`, ann, "{}")).json).toMatchObject({ created: false });
    const put = await call("PUT", `/v1/workspaces/${P1}/files/src%2Findex.ts`, bob, "export {}\n", { "If-None-Match": "*" });
    expect(put.status).toBe(200);
    const read = await call("GET", `/v1/workspaces/${P1}/files/src%2Findex.ts`, ann);
    expect([read.status, read.text, read.etag]).toEqual([200, "export {}\n", `"${put.json.sha256}"`]);
    expect((await call("PUT", `/v1/workspaces/${P1}/files/x.txt`, val, "no", { "If-None-Match": "*" })).status).toBe(403);
    expect((await call("GET", `/v1/workspaces/${P1}/files`, val)).json.files).toHaveLength(1);
    // A ticket for another project, a made-up ticket, and no ticket.
    expect((await call("GET", `/v1/workspaces/${P1}/files`, annOther)).status).toBe(401);
    expect((await call("GET", `/v1/workspaces/${P1}/files`, ticket())).status).toBe(401);
    expect((await call("GET", `/v1/workspaces/${P1}/files`, null)).status).toBe(401);
    expect((await call("GET", `/v1/workspaces/${P2}/files`, annOther)).status).toBe(404);
  });

  it("reports conflicts with the current version, quota as 507, and needs a precondition to write", async () => {
    const tickets = new Tickets();
    const { call } = await start(path.join(tmp, `c-${crypto.randomUUID()}`), tickets);
    const ann = tickets.issue(ANN, P1, "owner");
    await call("POST", `/v1/workspaces/${P1}/provision`, ann, JSON.stringify({ quotaBytes: 1024 * 1024 }));
    const first = await call("PUT", `/v1/workspaces/${P1}/files/a.txt`, ann, "1", { "If-None-Match": "*" });
    const second = await call("PUT", `/v1/workspaces/${P1}/files/a.txt`, ann, "2", { "If-Match": `"${first.json.sha256}"` });
    const stale = await call("PUT", `/v1/workspaces/${P1}/files/a.txt`, ann, "3", { "If-Match": `"${first.json.sha256}"` });
    expect(stale).toMatchObject({ status: 409, json: { error: "conflict", current: second.json.sha256 } });
    expect((await call("PUT", `/v1/workspaces/${P1}/files/a.txt`, ann, "4")).status).toBe(428);
    expect((await call("PUT", `/v1/workspaces/${P1}/files/big`, ann, Buffer.alloc(1024 * 1024 + 1), { "If-None-Match": "*" })).status).toBe(507);
    expect((await call("DELETE", `/v1/workspaces/${P1}/files/a.txt`, ann, undefined, { "If-Match": `"${second.json.sha256}"` })).status).toBe(204);
    expect((await call("GET", `/v1/workspaces/${P1}/files/..%2F..%2Fetc%2Fpasswd`, ann)).status).toBe(400);
  });

  it("ends a member's access as soon as it is revoked, and keeps the files after a restart", async () => {
    const tickets = new Tickets();
    const root = path.join(tmp, `r-${crypto.randomUUID()}`);
    const one = await start(root, tickets);
    const ann = tickets.issue(ANN, P1, "owner");
    const bob = tickets.issue(BOB, P1, "member");
    await one.call("POST", `/v1/workspaces/${P1}/provision`, ann, "{}");
    await one.call("PUT", `/v1/workspaces/${P1}/files/kept.md`, bob, "hello", { "If-None-Match": "*" });
    tickets.revokeUser(BOB);
    expect((await one.call("GET", `/v1/workspaces/${P1}/files`, bob)).status).toBe(401);
    one.server.close();
    const two = await start(root, tickets);
    expect((await two.call("GET", `/v1/workspaces/${P1}/files/kept.md`, ann)).text).toBe("hello");
  });

  it("takes only HTTPS behind the proxy", async () => {
    const tickets = new Tickets();
    const { call } = await start(path.join(tmp, `t-${crypto.randomUUID()}`), tickets, { allowInsecure: false });
    const ann = tickets.issue(ANN, P1, "owner");
    expect((await call("GET", `/v1/workspaces/${P1}`, ann)).json).toMatchObject({ error: "https_required" });
    expect((await call("POST", `/v1/workspaces/${P1}/provision`, ann, "{}", { "X-Forwarded-Proto": "https" })).status).toBe(201);
    expect((await call("GET", "/healthz", null)).status).toBe(200);
  });
});

describe("ticket check with Supabase", () => {
  it("asks check_workspace_ticket with the publishable key and this server's address, and reuses answers briefly", async () => {
    const calls: { url: string; body: Record<string, unknown>; auth: string }[] = [];
    let clock = 1_000_000;
    let answer: unknown[] = [{ user_id: BOB, role: "member", expires_at: new Date(Date.now() + 60_000).toISOString() }];
    const checker = supabaseTickets({
      url: "https://sb.example.test/", publishableKey: "sb_publishable_x", audience: "https://ws.example.test/", ttlMs: 5_000, now: () => clock,
      fetch: (async (url: string, init: { headers: Record<string, string>; body?: string }) => {
        calls.push({ url, body: JSON.parse(init.body ?? "{}") as Record<string, unknown>, auth: init.headers.Authorization ?? "" });
        return { status: 200, text: async () => JSON.stringify(answer) };
      }) as never,
    });
    const t = ticket();
    await expect(checker.check(t, P1)).resolves.toMatchObject({ userId: BOB, role: "member" });
    expect(calls[0]).toMatchObject({ url: "https://sb.example.test/rest/v1/rpc/check_workspace_ticket", body: { p_ticket: t, p_audience: "https://ws.example.test", p_project_id: P1 }, auth: "Bearer sb_publishable_x" });
    answer = [];
    await checker.check(t, P1);
    expect(calls).toHaveLength(1);
    clock += 5_001;
    await expect(checker.check(t, P1)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(checker.check("nothex", P1)).rejects.toMatchObject({ code: "unauthorized" });
  });
});

describe("version history on the workspace server (phase 6)", () => {
  it("keeps replaced and removed versions by hash, serves them, and drops them after the retention", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-wsver-"));
    let clock = Date.parse("2026-12-04T10:00:00Z");
    const store = new WorkspaceStore(root, () => clock);
    const p = crypto.randomUUID();
    await store.ensureProject(p, 1024 * 1024);
    const h = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
    await store.write(p, "a.md", Buffer.from("one"), null, "ann");
    await store.write(p, "a.md", Buffer.from("two"), h("one"), "ann");
    await store.remove(p, "a.md", h("two"), "ann");
    expect(store.readVersion(p, h("one")).toString()).toBe("one");
    expect(store.readVersion(p, h("two")).toString()).toBe("two");
    expect(() => store.readVersion(p, "../index.json")).toThrow(/Refused/);
    expect(() => store.readVersion(p, h("never"))).toThrow(/no longer kept/);
    // Kept versions are outside the files folder: listing and quota count current files only.
    expect(store.list(p)).toEqual([]);
    expect(store.project(p).usedBytes).toBe(0);
    // After the retention, the next change drops them.
    clock += 31 * 24 * 3600_000;
    await store.write(p, "b.md", Buffer.from("b1"), null, "ann");
    await store.write(p, "b.md", Buffer.from("b2"), h("b1"), "ann");
    expect(() => store.readVersion(p, h("one"))).toThrow(/no longer kept/);
    expect(store.readVersion(p, h("b1")).toString()).toBe("b1");
    fs.rmSync(root, { recursive: true, force: true });
  });
});
