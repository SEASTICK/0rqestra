// Phase 8 (multiplayer Manager coordination) against a real PostgreSQL with every migration applied
// (supabase/tests/local/pg-harness.mjs): the server-side write fence for reserved paths, the completed shared
// task registry, and shared project decisions. Runs only where a local PostgreSQL is configured:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55432"; npx vitest run apps/desktop/src/main/teams/multiplayer/multiplayer.pg.test.ts
// Without PG_BIN (CI) it is skipped.

import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { AccessService } from "../../access/access-service";
import { AccessStore } from "../../access/access-store";
import { VirtualResources } from "../../workspace/virtual-resources";
import { Workspaces } from "../../workspace";
import { SharedOrchestration, relevantShared, resourceKey, sharedBook } from "./shared-orchestration";
import { buildMessage, toPayload } from "./bridge-live";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SharedTaskCoordinator, parseView, type SharedTaskView } from "../shared-tasks";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
interface Harness {
  createDatabase(db: string, beforeMigration?: (file: string, psql: (sql: string) => Promise<string>) => Promise<void>): Promise<{ psql: (sql: string) => Promise<string>; drop: () => Promise<string> }>;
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
    db = await h.createDatabase(DB, async (file, sql) => {
      if (file !== "20261206171811_shared_orchestration_resources.sql") return;
      await sql("insert into auth.users (id, email) values ('af000000-0000-4000-8000-000000000001', 'before@example.test');" +
        "insert into public.teams (id, name, owner_id) values ('af000000-0000-4000-8000-000000000002', 'Preexisting team', 'af000000-0000-4000-8000-000000000001');" +
        "insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values " +
        "('af000000-0000-4000-8000-000000000003', 'af000000-0000-4000-8000-000000000002', 'Preexisting tree', 'acme', 'preexisting', 'af000000-0000-4000-8000-000000000001');" +
        "insert into public.member_trees (project_id, user_id, tree, version) values ('af000000-0000-4000-8000-000000000003', " +
        "'af000000-0000-4000-8000-000000000001', '{\"nodes\":[{\"id\":\"manager\",\"name\":\"Original\",\"agent\":{\"provider\":\"fixture-private\"}}],\"edges\":[]}', 7);" +
        "insert into public.project_trees (project_id, tree, version) values ('af000000-0000-4000-8000-000000000003', " +
        "'{\"nodes\":[{\"id\":\"legacy\",\"name\":\"Legacy\",\"model\":\"fixture-legacy\"}],\"edges\":[]}', 3);");
    });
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

  it("preserves exact admin-only preimages and denies destructive client grants", async () => {
    const preimages = await db.psql("select jsonb_agg(original_row order by source_table) from private.phase7_tree_preimages;");
    expect(preimages).toContain("fixture-private");
    expect(preimages).toContain("fixture-legacy");
    const projections = await db.psql("select jsonb_agg(jsonb_build_object('tree',tree,'version',version)) from (" +
      "select tree,version from public.member_trees where project_id = 'af000000-0000-4000-8000-000000000003' union all " +
      "select tree,version from public.project_trees where project_id = 'af000000-0000-4000-8000-000000000003') t;");
    expect(JSON.parse(projections)).toEqual([
      { tree: { nodes: [{ id: "manager", name: "Original" }], edges: [] }, version: 7 },
      { tree: { nodes: [{ id: "legacy", name: "Legacy" }], edges: [] }, version: 3 },
    ]);
    const privileges = await db.psql("select has_table_privilege('authenticated','public.shared_tasks','TRUNCATE'), " +
      "has_table_privilege('authenticated','public.shared_decisions','TRUNCATE'), " +
      "has_table_privilege('authenticated','private.phase7_tree_preimages','SELECT'), " +
      "has_table_privilege('service_role','private.phase7_tree_preimages','SELECT');");
    expect(privileges).toBe("f|f|f|f");
  });

  it("uses one versioned resource history across two local clients with authenticated snapshots", async () => {

    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-two-client-")));
    let online = true, editorMember = true;
    const notices: { bytes: number; status: string }[] = [];
    let taskView: SharedTaskView | null = null;
    const link = (local: string) => local === "local" ? P : null;
    const owner = new SharedOrchestration({ link, rpc: a,
      membership: (projectId) => ({ projectId, userId: h.USERS.a, role: "owner", tasks: taskView }),
      notice: (projectId, key, version, status) => {
        const payload = toPayload(buildMessage({ projectId, from: h.USERS.a, to: [h.USERS.b], kind: "decision", ref: key, version, title: "Shared project resource " + status }));
        notices.push({ bytes: Buffer.byteLength(JSON.stringify(payload)), status });
        if (online) editor.invalidate(projectId);
      },
    });
    const editor = new SharedOrchestration({ link,
      rpc: (fn, args) => online ? b(fn, args) : Promise.reject(new Error("offline")),
      membership: (projectId) => editorMember ? { projectId, userId: h.USERS.b, role: "member", tasks: taskView } : null,
    });
    const rules = [{ role: "Database", capabilities: ["database" as const], permissions: [], review: [], instructions: "Review contracts." }];
    try {
      await Promise.all([owner.load("local"), editor.load("local")]);
      expect(owner.view("local")?.resources).toEqual(editor.view("local")?.resources);
      const syncStarted = performance.now();
      await owner.save("local", "vf7.playbook", null, { kind: "playbook", rules });
      await editor.load("local");
      const syncMs = Math.round(performance.now() - syncStarted);
      expect(sharedBook(editor.view("local"))).toEqual({ version: 1, rules });
      await refused(() => editor.save("local", "vf7.playbook", 1, { kind: "playbook", rules: [] }), "playbook_owner_required");
      await refused(() => viewer("write_shared_orchestration", { p_project_id: P, p_key: "vf7.playbook", p_base: 1, p_document: { kind: "playbook", rules }, p_tasks: [] }), "project_read_only");
      await refused(() => outsider("shared_orchestration_view", { p_project_id: P }), "not_project_member");
      const proposal = resourceKey("proposal", "editor-proposal");
      await editor.save("local", proposal, null, { kind: "proposal", rules: [], base: 1 });
      online = false;
      await editor.load("local");
      expect(editor.view("local")).toMatchObject({ status: "offline", resources: [] });
      await owner.save("local", "vf7.playbook", 1, { kind: "playbook", rules });
      await expect(owner.save("local", "vf7.playbook", 1, { kind: "playbook", rules: [] })).rejects.toThrow("Another editor changed");
      online = true;
      await editor.load("local");
      expect(sharedBook(editor.view("local"))?.version).toBe(2);

      const decision = resourceKey("decision", "contract-decision");
      await owner.save("local", decision, null, { kind: "decision", category: "api", title: "API contract", summary: "Use a stable result object.", sources: [] });
      const sourceTask = "vf7-source", target = "vf7-target";
      await a("publish_shared_tasks", { p_project_id: P, p_tasks: [{ key: sourceTask, title: "API contract", paths: ["api.mjs"], depends_on: [] }] });
      await b("publish_shared_tasks", { p_project_id: P, p_tasks: [{ key: target, title: "API consumer", paths: ["consumer.mjs"], depends_on: [sourceTask] }] });
      const attempt = () => b("claim_shared_task", { p_project_id: P, p_key: target, p_run_id: "vf7-target", p_ttl_seconds: 120 });
      expect(await attempt()).toMatchObject({ status: "blocked" });
      const claim = await a("claim_shared_task", { p_project_id: P, p_key: sourceTask, p_run_id: "vf7-source", p_ttl_seconds: 120 }) as { claim_token: string; task: { version: number } };
      expect(await b("claim_shared_task", { p_project_id: P, p_key: sourceTask, p_run_id: "vf7-other", p_ttl_seconds: 120 })).toMatchObject({ status: "taken" });
      await a("update_shared_task_state", { p_project_id: P, p_key: sourceTask, p_claim_token: claim.claim_token, p_base_version: claim.task.version,
        p_state: { agent_role: "Database", verification: "passed", areas: ["playbook:v2", "capability:database"] } });
      await a("finish_task_claim", { p_project_id: P, p_key: sourceTask, p_claim_token: claim.claim_token, p_outcome: "done" });
      expect(await attempt()).toMatchObject({ status: "claimed" });
        taskView = parseView(await b("shared_task_view", { p_project_id: P }));

      const workspaces = new Workspaces(root, { checkoutFor: () => null, grantedFolders: () => [], repoOf: () => null });
      const dir = workspaces.dir("clientB", "team-run");
      const code = "export const contract = 1;\n";
      fs.writeFileSync(path.join(dir, "api.mjs"), code);
      const access = new AccessService(new AccessStore(root), (id) => workspaces.dir(id, "team-run"));
      const resources = new VirtualResources(workspaces.resolver.resolve("clientB", "team-run"), access);
      const sources = [{ path: "api.mjs", version: sha(code) }];
      const assessment = { template: "database", version: 1, criteria: ["Use a stable result object."] };
      const memory = resourceKey("memory", "verified-contract");
      const handoff = resourceKey("handoff", "verified-contract-to-B");
      const evidence = { title: "API contract", category: "api", sourceTask, sources, assessment, decisions: { [decision]: 1 } };
      await refused(() => editor.save("local", resourceKey("memory", "unowned"), null, { kind: "memory", ...evidence }), "verified_task_required");
      await owner.save("local", memory, null, { kind: "memory", ...evidence });
      await owner.save("local", handoff, null, { kind: "handoff", ...evidence }, [target]);
      await editor.load("local");
      const task = { id: "local", shared: target, needs: [sourceTask], title: "API consumer", goal: "Use API contract", role: "Developer",
        dependsOn: [], deliverables: ["consumer.mjs"] };
      const scope = new Set(["api.mjs"]);
      const selected = () => relevantShared(editor.view("local"), task, scope, resources);
      const receivingContext = selected();
      expect(receivingContext.map((entry) => entry.ref)).toEqual(expect.arrayContaining(["/memory/shared/" + memory, "/shared/resources/" + handoff]));
      expect(relevantShared(editor.view("local"), task, scope).map((entry) => entry.ref)).toEqual(["/shared/decisions/" + decision]);
      expect(relevantShared(editor.view("local"), { ...task, shared: "different" }, scope, resources).some(({ ref }) => ref.endsWith(handoff))).toBe(false);
      fs.writeFileSync(path.join(dir, "api.mjs"), "export const contract = 2;\n");
      expect(selected().map((entry) => entry.ref)).toEqual(["/shared/decisions/" + decision]);
      fs.writeFileSync(path.join(dir, "api.mjs"), code);
      await owner.save("local", decision, 1, null);
      await editor.load("local");
      expect(selected()).toEqual([]);
      await owner.save("local", memory, 1, null);
      await editor.load("local");
      expect(editor.view("local")?.resources.find(({ key }) => key === memory)).toMatchObject({ status: "revoked", document: null });
      editorMember = false;
      editor.forget(P);
      expect(editor.view("local")).toBeNull();

      const tree = { nodes: [{ id: "research", name: "Research", role: "Researcher", agent: { apiKey: "PRIVATE" }, instructions: "PRIVATE",
        skills: ["PRIVATE"], capabilities: ["research"] }], edges: [] };
      const literal = JSON.stringify(tree).replace(/'/g, "''");
      await as(h.USERS.a, "select outcome from public.save_member_tree('" + P + "', '" + literal + "'::jsonb, 0)");
      const treeSeen = await as(h.USERS.b, "select tree from public.member_trees where project_id = '" + P + "' and user_id = '" + h.USERS.a + "'");
      expect(treeSeen).toContain("research");
      expect(treeSeen).not.toContain("PRIVATE");
      console.info("phase7-two-client", { syncMs, notices: notices.length, noticeBytes: notices.map(({ bytes }) => bytes),
        handoffChars: JSON.stringify(receivingContext.find(({ ref }) => ref.endsWith(handoff))).length,
        memoryChars: JSON.stringify(receivingContext.find(({ ref }) => ref.endsWith(memory))).length,
        decisionChars: JSON.stringify(receivingContext.find(({ ref }) => ref.endsWith(decision))).length,
        duplicateClaimsRejected: 1, dependencyGate: "blocked then claimed", successfulHandoff: 1, sharedMemoryReuse: 1, additionalModelCalls: 0 });
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  }, 120_000);

  it("opens only the invited workspace and orchestration to an accepted friend", async () => {
    const row = async <T>(user: string, query: string): Promise<T> =>
      JSON.parse((await as(user, query)).split(/\r?\n/).at(-1)!);
    const friend = h.USERS.x;
    const request = await row<{ request_id: string }>(h.USERS.a,
      "select row_to_json(r) from public.send_friend_request('outsider') r");
    expect(await row<string>(friend, `select to_json(public.respond_friend_request('${request.request_id}', true))`)).toBe("accepted");

    async function expectClosed(projectId: string) {
      expect(await row<number>(friend, `select to_json(count(*)) from public.shared_projects where id = '${projectId}'`)).toBe(0);
      await refused(() => outsider("shared_orchestration_view", { p_project_id: projectId }), "not_project_member");
      await refused(() => outsider("shared_task_view", { p_project_id: projectId }), "not_project_member");
      await refused(() => outsider("workspace_changes", { p_project_id: projectId, p_since: 0 }), "not_project_member");
    }

    await expectClosed(P);
    await refused(() => a("invite_friend_to_project", { p_project_id: P, p_user_id: friend }), "project_team_has_other_projects");

    const { invite_id: invite, project_id: project } = await row<{ invite_id: string; project_id: string }>(h.USERS.a,
      `select row_to_json(r) from public.start_project_together('Friends prototype', null, null, '${friend}') r`);
    await a("set_project_workspace", { p_project_id: project, p_kind: "managed", p_quota_bytes: 4 * 1024 * 1024 });
    expect(await row<{ project_id: string }>(friend, "select row_to_json(r) from public.list_project_invites() r"))
      .toMatchObject({ project_id: project });
    await expectClosed(project);
    await refused(() => b("respond_project_invite", { p_invite_id: invite, p_accept: true }), "invite_not_found");
    const accept = () => row<string>(friend, `select to_json(public.respond_project_invite('${invite}', true))`);
    expect(await accept()).toBe(project);
    expect(await accept()).toBe(project);
    expect(await row<number>(friend, `select to_json(count(*)) from public.shared_projects where id = '${project}'`)).toBe(1);
    expect(await outsider("workspace_changes", { p_project_id: project, p_since: 0 })).toMatchObject({ files: true });
    expect(await outsider("shared_task_view", { p_project_id: project })).toHaveProperty("tasks");
    await a("write_shared_orchestration", {
      p_project_id: project, p_key: "vf7.playbook", p_base: null, p_document: { kind: "playbook", rules: [] }, p_tasks: [],
    });
    expect(await outsider("shared_orchestration_view", { p_project_id: project })).toEqual([
      expect.objectContaining({ key: "vf7.playbook", version: 1 }),
    ]);
    await expectClosed(P);
  });

  it("disables hosted orchestration without deleting resources or reopening private tree fields", async () => {
    const rollback = path.resolve(__dirname, "../../../../../../supabase/rollback/20261206171811_phase7_disable_hosted_orchestration.sql");
    await db.psql(fs.readFileSync(rollback, "utf8"));
    await refused(() => a("shared_orchestration_view", { p_project_id: P }), "permission denied");
    const old = await a("shared_decision_view", { p_project_id: P });
    expect(old).toHaveProperty("decisions");
    const preserved = await db.psql("select (select count(*) from private.phase7_tree_preimages), " +
      `(select count(*) from public.shared_decisions where project_id = '${P}' and key = 'vf7.playbook'), ` +
      "(select count(*) from pg_trigger where tgname = 'member_trees_public_fields');");
    expect(preserved).toBe("2|2|1");
  });});
