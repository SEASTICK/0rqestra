// Phase 8 (multiplayer Manager coordination) against a real PostgreSQL with every migration applied
// (supabase/tests/local/pg-harness.mjs): the server-side write fence for reserved paths, the completed shared
// task registry, and shared project decisions. Runs only where a local PostgreSQL is configured:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55432"; npx vitest run apps/desktop/src/main/teams/multiplayer/multiplayer.pg.test.ts
// Without PG_BIN (CI) it is skipped.

import crypto from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SharedTaskCoordinator } from "../shared-tasks";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: (sql: string) => Promise<string>; drop: () => Promise<string> }>;
  rpcAs(psql: (sql: string) => Promise<string>, user: string): Rpc;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1" | "p2", string>;
}

const DB = "orqestra_phase8_test";
const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let P: string;
let a: Rpc, b: Rpc, viewer: Rpc, outsider: Rpc;

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const id = () => crypto.randomUUID();
const as = (user: string, sql: string) => db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);

async function refused(fn: () => Promise<unknown>, code: string) {
  try {
    await fn();
  } catch (e) {
    expect(String((e as Error).message)).toContain(code);
    return;
  }
  throw new Error(`was allowed, expected ${code}`);
}

// Uploads the content's blob and writes the file through sync_put_file, as the app does.
async function put(rpc: Rpc, user: string, file: string, content: string, base: string | null) {
  const hash = sha(content);
  const begun = (await rpc("begin_workspace_upload", { p_project_id: P, p_sha256: hash, p_size: content.length })) as { status: string };
  if (begun.status === "upload") await as(user, `insert into storage.objects (bucket_id, name) values ('workspaces', '${P}/blobs/${hash}')`).catch(() => undefined);
  return { sha: hash, r: (await rpc("sync_put_file", { p_project_id: P, p_op_id: id(), p_path: file, p_base: base, p_sha256: hash })) as { ok: boolean; seq?: number; current?: string } };
}

describe.skipIf(!enabled)("phase 8 multiplayer coordination (real PostgreSQL)", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve(__dirname, "../../../../../../supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase(DB);
    P = h.PROJECTS.p1;
    a = h.rpcAs(db.psql, h.USERS.a);
    b = h.rpcAs(db.psql, h.USERS.b);
    viewer = h.rpcAs(db.psql, h.USERS.v);
    outsider = h.rpcAs(db.psql, h.USERS.x);
    await a("set_project_workspace", { p_project_id: P, p_kind: "managed", p_quota_bytes: 4 * 1024 * 1024 });
  }, 180_000);
  afterAll(async () => {
    if (db) await db.drop();
  });

  it("a path reserved by another person cannot be written, deleted or renamed by anyone else; the holder can", async () => {
    const first = await put(a, h.USERS.a, "src/api/users.ts", "v1", null);
    expect(first.r.ok).toBe(true);
    const lease = (await b("acquire_reservation", { p_project_id: P, p_run_id: "runB", p_summary: "API", p_branch: "main", p_paths: ["src/api/"], p_ttl_seconds: 120 })) as { status: string; reservation_id: string; lease_token: string };
    expect(lease.status).toBe("granted");
    // A (stale or not) cannot write the reserved file, whatever A's app believes.
    await refused(() => put(a, h.USERS.a, "src/api/users.ts", "v2 by A", first.sha), "path_reserved");
    await refused(() => a("sync_delete_file", { p_project_id: P, p_op_id: id(), p_path: "src/api/users.ts", p_base: first.sha }), "path_reserved");
    await refused(() => a("sync_rename_file", { p_project_id: P, p_op_id: id(), p_from: "src/api/users.ts", p_to: "src/users.ts", p_base: first.sha }), "path_reserved");
    // A file outside the reservation is free: independent work continues in parallel.
    expect((await put(a, h.USERS.a, "src/ui/page.tsx", "ui", null)).r.ok).toBe(true);
    // The holder writes.
    const byB = await put(b, h.USERS.b, "src/api/users.ts", "v2 by B", first.sha);
    expect(byB.r.ok).toBe(true);
    // Released: A may write again, on the current version only.
    await b("release_reservation", { p_reservation_id: lease.reservation_id, p_lease_token: lease.lease_token });
    const stale = await put(a, h.USERS.a, "src/api/users.ts", "v3 stale", first.sha);
    expect(stale.r.ok).toBe(false);
    expect(stale.r.current).toBe(byB.sha);
    expect((await put(a, h.USERS.a, "src/api/users.ts", "v3", byB.sha)).r.ok).toBe(true);
  });

  it("an expired reservation taken over: the old holder's token can neither renew nor write", async () => {
    const old = (await a("acquire_reservation", { p_project_id: P, p_run_id: "runA2", p_summary: "db", p_branch: "main", p_paths: ["db/schema.sql"], p_ttl_seconds: 120 })) as { status: string; reservation_id: string; lease_token: string };
    expect(old.status).toBe("granted");
    await db.psql(`update public.task_reservations set expires_at = now() - interval '1 second' where id = '${old.reservation_id}'`);
    const taken = (await b("acquire_reservation", { p_project_id: P, p_run_id: "runB2", p_summary: "db", p_branch: "main", p_paths: ["db/schema.sql"], p_ttl_seconds: 120 })) as { status: string; reservation_id: string; lease_token: string };
    expect(taken.status).toBe("granted");
    const renewed = (await a("renew_reservation", { p_reservation_id: old.reservation_id, p_lease_token: old.lease_token, p_ttl_seconds: 120 })) as { status: string };
    expect(renewed.status).not.toBe("renewed");
    await refused(() => put(a, h.USERS.a, "db/schema.sql", "create table x();", null), "path_reserved");
    await b("release_reservation", { p_reservation_id: taken.reservation_id, p_lease_token: taken.lease_token });
  });

  it("only the claim holder updates a task's agent, goal, verification and blockers, on the current version", async () => {
    await a("publish_shared_tasks", { p_project_id: P, p_tasks: [{ key: "api-users", title: "Users API", paths: ["src/api/users.ts"], depends_on: [] }] });
    const claim = (await a("claim_shared_task", { p_project_id: P, p_key: "api-users", p_run_id: "runA3", p_ttl_seconds: 120 })) as { status: string; claim_token: string; task: { version: number } };
    expect(claim.status).toBe("claimed");
    const v = claim.task.version;
    const state = { agent_name: "Dev", agent_role: "Developer", goal: "Users endpoint", areas: ["folder:src/api"], verification: "passed", blockers: [] };
    // Another person (even with a guessed token) cannot change A's mission.
    const notHolder = (await b("update_shared_task_state", { p_project_id: P, p_key: "api-users", p_claim_token: claim.claim_token, p_base_version: v, p_state: state })) as { status: string };
    expect(notHolder.status).toBe("not_holder");
    await refused(() => viewer("update_shared_task_state", { p_project_id: P, p_key: "api-users", p_claim_token: claim.claim_token, p_base_version: v, p_state: state }), "project_read_only");
    await refused(() => outsider("update_shared_task_state", { p_project_id: P, p_key: "api-users", p_claim_token: claim.claim_token, p_base_version: v, p_state: state }), "not_project_member");
    const ok = (await a("update_shared_task_state", { p_project_id: P, p_key: "api-users", p_claim_token: claim.claim_token, p_base_version: v, p_state: state })) as { status: string; task: Record<string, unknown> };
    expect(ok.status).toBe("updated");
    expect(ok.task).toMatchObject({ agent_name: "Dev", verification: "passed", areas: ["folder:src/api"], version: v + 1 });
    expect(JSON.stringify(ok.task)).not.toContain(claim.claim_token);
    // A late update written against the older version is refused.
    const stale = (await a("update_shared_task_state", { p_project_id: P, p_key: "api-users", p_claim_token: claim.claim_token, p_base_version: v, p_state: { verification: "failed" } })) as { status: string };
    expect(stale.status).toBe("stale");
    await refused(() => a("update_shared_task_state", { p_project_id: P, p_key: "api-users", p_claim_token: claim.claim_token, p_base_version: v + 1, p_state: { prompt: "x" } }), "invalid_state");
    // Members see it in the view; outsiders do not.
    const view = (await b("shared_task_view", { p_project_id: P })) as { tasks: { key: string; verification: string; agent_name: string }[] };
    expect(view.tasks.find((t) => t.key === "api-users")).toMatchObject({ verification: "passed", agent_name: "Dev" });
    await refused(() => outsider("shared_task_view", { p_project_id: P }), "not_project_member");
  });

  it("the app's coordinator reports a running task's verification and blocker to the registry, then finishes it", async () => {
    const timers = { setTimer: () => null, clearTimer: () => {}, sleep: async () => {} };
    const coordinator = new SharedTaskCoordinator({ rpc: b, linkFor: (id) => (id === "local" ? { sharedProjectId: P, userId: h.USERS.b } : null), waitForClaimMs: 0, ...timers });
    const gate = await coordinator.claimRun({ runId: "runB9", localProjectId: "local", plan: { goal: "ui", tasks: [{ id: "form", title: "Signup form", role: "Developer", goal: "Build the form", dependsOn: [], deliverables: ["src/ui/form.tsx"] }] } });
    expect(gate.kind).toBe("claimed");
    await coordinator.onTask("runB9", "form", "blocked", { agentName: "Dev B", blocker: "Waits for the users API contract" });
    let row = ((await a("shared_task_view", { p_project_id: P })) as { tasks: Record<string, unknown>[] }).tasks.find((t) => t.key === "runB9.form")!;
    expect(row).toMatchObject({ status: "claimed", owner: "seastick", agent_name: "Dev B", verification: "blocked", blockers: ["Waits for the users API contract"] });
    await coordinator.onTask("runB9", "form", "done");
    row = ((await a("shared_task_view", { p_project_id: P })) as { tasks: Record<string, unknown>[] }).tasks.find((t) => t.key === "runB9.form")!;
    expect(row).toMatchObject({ status: "done", verification: "passed", blockers: [] });
  });

  it("shared decisions: versions, conflicts without overwrite, revocation by the approver or owner only", async () => {
    const d1 = (await b("record_shared_decision", { p_project_id: P, p_key: "currency", p_topic: "Which currency?", p_answer: "EUR", p_task_keys: ["api-users"], p_base_version: null })) as { status: string; decision: { version: number; approved_by: string } };
    expect(d1.status).toBe("recorded");
    expect(d1.decision.version).toBe(1);
    expect(d1.decision.approved_by).toBe(h.USERS.b);
    // A conflicting answer written without knowing version 1 does not overwrite it.
    const conflict = (await a("record_shared_decision", { p_project_id: P, p_key: "currency", p_topic: "Which currency?", p_answer: "SEK", p_task_keys: [], p_base_version: null })) as { status: string; active: { answer: string } };
    expect(conflict.status).toBe("conflict");
    expect(conflict.active.answer).toBe("EUR");
    // Superseding on purpose (naming version 1) is allowed.
    const d2 = (await a("record_shared_decision", { p_project_id: P, p_key: "currency", p_topic: "Which currency?", p_answer: "SEK", p_task_keys: [], p_base_version: 1 })) as { status: string; decision: { version: number } };
    expect(d2.status).toBe("recorded");
    expect(d2.decision.version).toBe(2);
    const view = (await b("shared_decision_view", { p_project_id: P })) as { decisions: { key: string; version: number; answer: string }[] };
    expect(view.decisions).toEqual([expect.objectContaining({ key: "currency", version: 2, answer: "SEK" })]);
    // B did not record version 2 and is not the owner: may not revoke it. The owner (A) may.
    await refused(() => b("revoke_shared_decision", { p_project_id: P, p_key: "currency", p_version: 2 }), "not_decision_owner");
    await refused(() => viewer("record_shared_decision", { p_project_id: P, p_key: "x", p_topic: "t", p_answer: "a", p_task_keys: [], p_base_version: null }), "project_read_only");
    await refused(() => outsider("shared_decision_view", { p_project_id: P }), "not_project_member");
    const revoked = (await a("revoke_shared_decision", { p_project_id: P, p_key: "currency", p_version: 2 })) as { status: string };
    expect(revoked.status).toBe("revoked");
    // A revoked decision is never offered again.
    expect(((await b("shared_decision_view", { p_project_id: P })) as { decisions: unknown[] }).decisions).toEqual([]);
    const sent = await db.psql(`select count(*) from realtime.sent where event = 'decision_changed'`);
    expect(Number(sent.split(/\r?\n/).filter(Boolean).pop())).toBeGreaterThan(0);
  });
});
