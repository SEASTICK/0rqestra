import crypto from "node:crypto";
import type { FetchLike } from "./supabase-api";

// A small stand-in for Supabase that applies the same rules as the migrations' functions, for the Teams
// tests and for trying the app locally against it (never the live project). supabase/tests and the local
// Postgres run check the real database rules.
export class FakeSupabase {
  users = new Map<string, string>(); // email -> id
  tokens = new Map<string, { userId: string; expired?: boolean }>();
  refreshTokens = new Map<string, string>(); // refresh token -> user id
  codes = new Map<string, string>(); // email -> code
  teams: { id: string; name: string; owner_id: string; created_at: number }[] = [];
  members: { team_id: string; user_id: string; email: string; role: "owner" | "member" }[] = [];
  invites: { id: string; team_id: string; email: string; code: string; expires_at: number; redeemed_at: string | null; revoked_at: string | null; created_at: number }[] = [];
  avatars = new Map<string, string>();
  projects: { id: string; team_id: string; name: string; repo_owner: string | null; repo_name: string | null; repo_key: string | null }[] = [];
  briefs: { id: string; project_id: string; run_id: string; title: string; status: string; author_id: string; author_name: string; branch: string | null; paths: string[]; updated_at: string; seq: number; outcome: string | null; finished_at: string | null }[] = [];
  reads = new Map<string, number>();
  reservations: { id: string; project_id: string; run_id: string; reserved_by: string; reserved_by_name: string; summary: string; branch: string | null; paths: string[]; expires_at: string }[] = [];
  now = Date.now();
  requests: { method: string; url: string; headers: Record<string, string> }[] = [];
  meta = new Map<string, string>(); // email -> display name
  otpRequests: { email: string; createUser: boolean }[] = [];
  rateLimited = false;
  offline = false;
  profiles = new Map<string, string>(); // user id -> username
  friendships: { id: string; requester: string; addressee: string; status: "pending" | "accepted" }[] = [];
  memberInvites: { id: string; team_id: string; invitee: string; invited_by: string; status: "pending" | "accepted" | "declined" | "revoked" }[] = [];
  // A server without the …_friends_lookup_live migration: no lookup or cancel, and a request back
  // accepts the first one.
  legacyFriends = false;
  // Project invitations (migration …_project_invites.sql); projectInvitesMissing: an older server.
  projectInvites: { id: string; project_id: string; team_id: string; invitee: string; invited_by: string; status: "pending" | "accepted" | "declined" | "revoked" }[] = [];
  projectInvitesMissing = false;
  // Notes and last active (migration …_friends_notes_last_active.sql); notesMissing: an older server.
  notes: { id: string; project_id: string; sender_id: string; recipient_id: string; body: string; created_at: string; read_at: string | null }[] = [];
  shareLast = new Set<string>();
  lastActive = new Map<string, string>();
  notesMissing = false;
  // The shared checklist (migration …_project_checklist.sql); checklistMissing: an older server.
  checklist: { id: string; project_id: string; title: string; notes: string; status: string; assignee_id: string | null; blocked_reason: string | null; archived: boolean; run_id: string | null; created_by: string | null; created_at: number; updated_by: string | null; updated_at: string; version: number }[] = [];
  checklistMissing = false;
  // Team chat (migration …_team_chat.sql). chatMissing: a server without that migration.
  messages: { id: string; project_id: string; author_id: string; author_name: string; kind: string; body: string; created_at: string }[] = [];
  chatMissing = false;
  // The shared agent tree (migration …_shared_project_tree.sql).
  trees = new Map<string, { tree: unknown; version: number; updated_by: string; updated_at: string }>();
  // One tree per member (migration …_member_trees.sql); memberTreesMissing: an older server.
  memberTrees: { project_id: string; user_id: string; tree: unknown; version: number; updated_at: string }[] = [];
  memberTreesMissing = false;

  fetch: FetchLike = async (url, init) => {
    if (this.offline) throw new Error("offline");
    this.requests.push({ method: init.method, url, headers: init.headers });
    const u = new URL(url);
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const reply = (status: number, value: unknown) => ({ ok: status < 300, status, text: async () => (value === undefined ? "" : JSON.stringify(value)) });
    const pgError = (status: number, code: string, message: string) => reply(status, { code, message, details: null, hint: null });
    if (init.headers.apikey !== "sb_publishable_test") return reply(401, { message: "Invalid API key" });
    if (u.pathname === "/auth/v1/health") return reply(200, { name: "GoTrue" });
    const USER = /^[a-z0-9][a-z0-9_]{2,23}$/;
    if (u.pathname === "/rest/v1/rpc/username_available") {
      const n = String(body.p_username).trim().toLowerCase();
      return reply(200, USER.test(n) && ![...this.profiles.values()].includes(n));
    }
    if (u.pathname === "/auth/v1/otp") {
      const email = String(body.email);
      // As Supabase: without create_user an unknown address is refused, and nothing is sent.
      if (!this.users.has(email) && body.create_user !== true) return reply(422, { code: 422, error_code: "otp_disabled", msg: "Signups not allowed for otp" });
      if (this.rateLimited) return reply(429, { code: 429, error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 42 seconds." });
      if (!this.users.has(email)) {
        this.users.set(email, crypto.randomUUID());
        const data = body.data as { display_name?: string; username?: string } | undefined;
        if (data?.display_name) this.meta.set(email, data.display_name);
      }
      this.otpRequests.push({ email, createUser: body.create_user === true });
      this.codes.set(email, "123456");
      return reply(200, {});
    }
    if (u.pathname === "/auth/v1/user" && init.method === "PUT") {
      const auth = this.tokens.get((init.headers.Authorization ?? "").replace(/^Bearer /, ""));
      if (!auth) return reply(401, { code: 401, msg: "invalid JWT" });
      const email = [...this.users].find(([, id]) => id === auth.userId)![0];
      this.meta.set(email, String((body.data as { display_name?: string }).display_name ?? ""));
      return reply(200, { id: auth.userId, email, user_metadata: { display_name: this.meta.get(email) } });
    }
    if (u.pathname === "/auth/v1/verify") {
      const email = String(body.email);
      if (body.type !== "email" || this.codes.get(email) !== body.token) return reply(403, { code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" });
      this.codes.delete(email);
      return reply(200, this.issue(this.users.get(email)!, email));
    }
    if (u.pathname === "/auth/v1/token") {
      const userId = this.refreshTokens.get(String(body.refresh_token));
      if (!userId) return reply(400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
      this.refreshTokens.delete(String(body.refresh_token));
      const email = [...this.users].find(([, id]) => id === userId)![0];
      return reply(200, this.issue(userId, email));
    }
    const auth = this.tokens.get((init.headers.Authorization ?? "").replace(/^Bearer /, ""));
    if (!auth) return reply(401, { code: "PGRST301", message: "JWT invalid" });
    if (auth.expired) return reply(401, { code: "PGRST303", message: "JWT expired" });
    const me = auth.userId;
    const myEmail = [...this.users].find(([, id]) => id === me)![0];
    const isMember = (teamId: string) => this.members.some((m) => m.team_id === teamId && m.user_id === me);
    const isOwner = (teamId: string) => this.teams.some((t) => t.id === teamId && t.owner_id === me);
    if (u.pathname === "/auth/v1/logout") return reply(204, undefined);
    // Row deletes under the migration's row-level security: an owner removes members, a member
    // leaves (their own member row), an owner deletes the team or a shared project. A row the
    // policy does not allow is simply not deleted (an empty result), as in PostgREST.
    if (init.method === "DELETE") {
      const eq = (k: string) => (u.searchParams.get(k) ?? "").replace(/^eq\./, "");
      if (u.pathname === "/rest/v1/team_members") {
        const gone = this.members.filter((m) => m.team_id === eq("team_id") && m.user_id === eq("user_id") && m.role === "member" && (isOwner(m.team_id) || m.user_id === me));
        this.members = this.members.filter((m) => !gone.includes(m));
        return reply(200, gone.map(({ team_id, user_id, role }) => ({ team_id, user_id, role })));
      }
      if (u.pathname === "/rest/v1/teams") {
        const gone = this.teams.filter((t) => t.id === eq("id") && t.owner_id === me);
        this.teams = this.teams.filter((t) => !gone.includes(t));
        this.members = this.members.filter((m) => !gone.some((t) => t.id === m.team_id));
        this.projects = this.projects.filter((p) => !gone.some((t) => t.id === p.team_id));
        return reply(200, gone);
      }
      if (u.pathname === "/rest/v1/shared_projects") {
        const gone = this.projects.filter((p) => p.id === eq("id") && isOwner(p.team_id));
        this.projects = this.projects.filter((p) => !gone.includes(p));
        this.reservations = this.reservations.filter((x) => !gone.some((p) => p.id === x.project_id));
        return reply(200, gone);
      }
      return reply(404, { message: "not found" });
    }
    if (u.pathname === "/rest/v1/rpc/transfer_team_ownership") {
      const teamId = String(body.p_team_id);
      const to = String(body.p_new_owner);
      if (!isOwner(teamId)) return pgError(403, "42501", "not_team_owner");
      if (to === me) return pgError(400, "22023", "invalid_new_owner");
      if (!this.members.some((m) => m.team_id === teamId && m.user_id === to)) return pgError(404, "P0002", "not_a_member");
      for (const m of this.members) if (m.team_id === teamId) m.role = m.user_id === to ? "owner" : m.user_id === me ? "member" : m.role;
      this.teams.find((t) => t.id === teamId)!.owner_id = to;
      return reply(204, undefined);
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/project_trees") {
      const ids = (/^in\.\((.*)\)$/.exec(u.searchParams.get("project_id") ?? "")?.[1] ?? "").split(",");
      return reply(200, [...this.trees].filter(([id]) => ids.includes(id) && this.projects.some((p) => p.id === id && isMember(p.team_id))).map(([project_id, t]) => ({ project_id, ...t })));
    }
    if (u.pathname === "/rest/v1/rpc/save_project_tree") return pgError(403, "42501", "project_tree_read_only");
    if (init.method === "GET" && u.pathname === "/rest/v1/member_trees") {
      if (this.memberTreesMissing) return pgError(404, "PGRST205", "Could not find the table 'public.member_trees' in the schema cache");
      const ids = (/^in\.\((.*)\)$/.exec(u.searchParams.get("project_id") ?? "")?.[1] ?? "").split(",");
      return reply(200, this.memberTrees.filter((t) => ids.includes(t.project_id) && this.projects.some((p) => p.id === t.project_id && isMember(p.team_id))));
    }
    // As save_member_tree: only my own row, only as a member; a stale version is a conflict.
    if (u.pathname === "/rest/v1/rpc/save_member_tree") {
      const id = String(body.p_project_id);
      const project = this.projects.find((p) => p.id === id);
      if (!project || !isMember(project.team_id)) return pgError(403, "42501", "not_project_member");
      const old = this.memberTrees.find((t) => t.project_id === id && t.user_id === me);
      const base = Number(body.p_base_version);
      if ((old?.version ?? 0) !== base) return reply(200, [{ outcome: "conflict", version: old?.version ?? 0, tree: old?.tree ?? null, updated_at: old?.updated_at ?? null }]);
      const next = { project_id: id, user_id: me, tree: body.p_tree, version: base + 1, updated_at: new Date(this.now).toISOString() };
      this.memberTrees = [...this.memberTrees.filter((t) => t !== old), next];
      return reply(200, [{ outcome: "saved", version: next.version, tree: null, updated_at: next.updated_at }]);
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/teams") {
      return reply(200, this.teams.filter((t) => isMember(t.id)).map((t) => ({
        id: t.id, name: t.name, owner_id: t.owner_id,
        team_members: this.members.filter((m) => m.team_id === t.id).map(({ user_id, role }) => ({ user_id, username: this.profiles.get(user_id) ?? null, role })),
        shared_projects: this.projects.filter((p) => p.team_id === t.id),
      })));
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/team_invitations") {
      return reply(200, this.invites.filter((i) => isOwner(i.team_id)).map((i) => ({ id: i.id, team_id: i.team_id, email: i.email, expires_at: new Date(i.expires_at).toISOString(), redeemed_at: i.redeemed_at, revoked_at: i.revoked_at })));
    }
    if (u.pathname === "/rest/v1/rpc/team_catch_up") {
      const projectId = String(body.p_project_id);
      const project = this.projects.find((p) => p.id === projectId);
      if (!project || !isMember(project.team_id)) return pgError(403, "42501", "not_project_member");
      return reply(200, this.briefs.filter((b) => b.project_id === projectId && b.author_id !== me && (this.reads.get(`${me}:${b.id}`) ?? 0) < b.seq)
        .map((b) => ({ brief_id: b.id, run_id: b.run_id, author_id: b.author_id, author_name: b.author_name, title: b.title, status: b.status, branch: b.branch, paths: b.paths, outcome: b.outcome, seq: b.seq, seen_seq: this.reads.get(`${me}:${b.id}`) ?? null, updated_at: b.updated_at, finished_at: b.finished_at })));
    }
    if (u.pathname === "/rest/v1/rpc/mark_briefs_seen") {
      const projectId = String(body.p_project_id);
      const project = this.projects.find((p) => p.id === projectId);
      if (!project || !isMember(project.team_id)) return pgError(403, "42501", "not_project_member");
      for (const i of body.p_items as { id: string; seq: number }[]) {
        const b = this.briefs.find((x) => x.id === i.id && x.project_id === projectId);
        if (b) this.reads.set(`${me}:${b.id}`, Math.max(this.reads.get(`${me}:${b.id}`) ?? 0, Math.min(i.seq, b.seq)));
      }
      return reply(200, 1);
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/task_reservations") {
      const memberOf = (projectId: string) => this.projects.some((p) => p.id === projectId && isMember(p.team_id));
      return reply(200, this.reservations.filter((r) => memberOf(r.project_id)));
    }
    // ---- shared checklist (same rules as the migration)
    const memberOfProject = (projectId: string) => this.projects.some((p) => p.id === projectId && isMember(p.team_id));
    if (/checklist/.test(u.pathname) && this.checklistMissing) return pgError(404, "PGRST205", "Could not find the table 'public.checklist_items' in the schema cache");
    if (init.method === "GET" && u.pathname === "/rest/v1/checklist_items") {
      return reply(200, this.checklist.filter((c) => memberOfProject(c.project_id)).sort((x, y) => x.created_at - y.created_at));
    }
    if (u.pathname.startsWith("/rest/v1/rpc/") && /checklist/.test(u.pathname)) {
      const assigneeOk = (projectId: string, user: unknown) => user === null || user === undefined || this.projects.some((p) => p.id === projectId && this.members.some((m) => m.team_id === p.team_id && m.user_id === user));
      const touch = (c: (typeof this.checklist)[number]) => { c.updated_by = me; this.now += 1000; c.updated_at = new Date(this.now).toISOString(); c.version += 1; };
      if (u.pathname === "/rest/v1/rpc/add_checklist_item") {
        const projectId = String(body.p_project_id);
        if (!memberOfProject(projectId)) return pgError(403, "42501", "not_project_member");
        const title = String(body.p_title ?? "").trim();
        if (!title || title.length > 200) return pgError(400, "22023", "invalid_checklist_item");
        if (!assigneeOk(projectId, body.p_assignee)) return pgError(400, "22023", "invalid_assignee");
        this.now += 1000;
        const row = { id: crypto.randomUUID(), project_id: projectId, title, notes: String(body.p_notes ?? ""), status: "todo", assignee_id: (body.p_assignee as string | null) ?? null, blocked_reason: null, archived: false, run_id: null, created_by: me, created_at: this.now, updated_by: me, updated_at: new Date(this.now).toISOString(), version: 1 };
        this.checklist.push(row);
        return reply(200, row.id);
      }
      const item = this.checklist.find((c) => c.id === body.p_item_id);
      if (!item || !memberOfProject(item.project_id)) return pgError(404, "P0002", "checklist_item_not_found");
      if (u.pathname === "/rest/v1/rpc/claim_checklist_item") {
        if (item.assignee_id === null && !item.archived) { item.assignee_id = me; touch(item); return reply(200, [{ outcome: "claimed", assignee_id: me }]); }
        return reply(200, [{ outcome: item.assignee_id === me ? "yours" : item.assignee_id === null ? "archived" : "taken", assignee_id: item.assignee_id }]);
      }
      if (u.pathname === "/rest/v1/rpc/set_checklist_status") {
        const st = String(body.p_status);
        if (!["todo", "in_progress", "blocked", "done"].includes(st)) return pgError(400, "22023", "invalid_status");
        const why = typeof body.p_blocked_reason === "string" ? body.p_blocked_reason.trim() : "";
        if (st === "blocked" && !why) return pgError(400, "22023", "blocked_reason_required");
        item.status = st; item.blocked_reason = st === "blocked" ? why : null; touch(item);
        return reply(200, item.version);
      }
      if (u.pathname === "/rest/v1/rpc/update_checklist_item") {
        if (!assigneeOk(item.project_id, body.p_assignee)) return pgError(400, "22023", "invalid_assignee");
        item.title = String(body.p_title).trim(); item.notes = String(body.p_notes ?? ""); item.assignee_id = (body.p_assignee as string | null) ?? null; touch(item);
        return reply(200, item.version);
      }
      if (u.pathname === "/rest/v1/rpc/archive_checklist_item") { item.archived = body.p_archived !== false; touch(item); return reply(200, item.version); }
      if (u.pathname === "/rest/v1/rpc/link_checklist_run") { item.run_id = (body.p_run_id as string | null) ?? null; touch(item); return reply(200, item.version); }
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/work_briefs" && u.searchParams.get("run_id")) {
      const runs = u.searchParams.get("run_id")!.replace(/^in\.\(|\)$/g, "").split(",");
      return reply(200, this.briefs.filter((b) => memberOfProject(b.project_id) && runs.includes(b.run_id)).map((b) => ({ project_id: b.project_id, run_id: b.run_id, status: b.status, outcome: b.outcome, title: b.title })));
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/work_briefs" && u.searchParams.get("author_id")) {
      const author = u.searchParams.get("author_id")!.replace(/^eq\./, "");
      const projectId = u.searchParams.get("project_id")!.replace(/^eq\./, "");
      const project = this.projects.find((p) => p.id === projectId);
      if (!project || !isMember(project.team_id)) return reply(200, []);
      return reply(200, this.briefs.filter((b) => b.project_id === projectId && b.author_id === author));
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/work_briefs") {
      const memberOf = (projectId: string) => this.projects.some((p) => p.id === projectId && isMember(p.team_id));
      return reply(200, this.briefs.filter((b) => memberOf(b.project_id) && ["in_progress", "blocked"].includes(b.status)));
    }
    if (init.method === "POST" && u.pathname === "/rest/v1/shared_projects") {
      const teamId = String(body.team_id);
      if (!isOwner(teamId)) return pgError(403, "42501", 'new row violates row-level security policy for table "shared_projects"');
      const repo_key = `github.com/${body.repo_owner}/${body.repo_name}`.toLowerCase();
      if (this.projects.some((p) => p.team_id === teamId && p.repo_key === repo_key)) return pgError(409, "23505", "duplicate key value violates unique constraint");
      const row = { id: crypto.randomUUID(), team_id: teamId, name: String(body.name), repo_owner: String(body.repo_owner), repo_name: String(body.repo_name), repo_key };
      this.projects.push(row);
      return reply(201, [{ id: row.id, repo_key }]);
    }
    if (u.pathname === "/rest/v1/rpc/create_team") {
      const id = crypto.randomUUID();
      this.teams.push({ id, name: String(body.p_name).trim(), owner_id: me, created_at: this.now });
      this.members.push({ team_id: id, user_id: me, email: myEmail, role: "owner" });
      return reply(200, id);
    }
    if (u.pathname === "/rest/v1/rpc/create_invitation") {
      const teamId = String(body.p_team_id);
      if (!isOwner(teamId)) return pgError(403, "42501", "not_team_owner");
      const email = String(body.p_email).trim().toLowerCase();
      for (const i of this.invites) if (i.team_id === teamId && i.email === email && !i.redeemed_at && !i.revoked_at) i.revoked_at = new Date(this.now).toISOString();
      const raw = crypto.randomBytes(12).toString("hex").toUpperCase();
      const code = raw.match(/.{6}/g)!.join("-");
      const inv = { id: crypto.randomUUID(), team_id: teamId, email, code: raw, expires_at: this.now + 72 * 3600_000, redeemed_at: null, revoked_at: null, created_at: this.now };
      this.invites.push(inv);
      return reply(200, [{ invitation_id: inv.id, code, email, expires_at: new Date(inv.expires_at).toISOString() }]);
    }
    if (u.pathname === "/rest/v1/rpc/revoke_invitation") {
      const inv = this.invites.find((i) => i.id === body.p_invitation_id && isOwner(i.team_id));
      if (!inv) return pgError(404, "P0002", "invite_not_found");
      if (!inv.redeemed_at) inv.revoked_at ??= new Date(this.now).toISOString();
      return reply(204, undefined);
    }
    if (u.pathname === "/rest/v1/rpc/redeem_invitation") {
      const code = String(body.p_code).replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
      const inv = this.invites.find((i) => i.code === code);
      if (!inv) return pgError(404, "P0002", "invite_not_found");
      if (inv.revoked_at) return pgError(400, "P0001", "invite_revoked");
      if (inv.redeemed_at) return pgError(400, "P0001", "invite_used");
      if (inv.expires_at <= this.now) return pgError(400, "P0001", "invite_expired");
      if (inv.email !== myEmail) return pgError(403, "42501", "invite_wrong_email");
      this.members.push({ team_id: inv.team_id, user_id: me, email: myEmail, role: "member" });
      inv.redeemed_at = new Date(this.now).toISOString();
      return reply(200, inv.team_id);
    }
    // ---- usernames, friends and team invitations to friends (same rules as the migration)
    const pair = (x: string, y: string) => this.friendships.find((f) => (f.requester === x && f.addressee === y) || (f.requester === y && f.addressee === x));
    const needName = () => (this.profiles.has(me) ? null : pgError(401, "28000", "username_required"));
    const displayOf = (id: string) => this.meta.get([...this.users].find(([, uid]) => uid === id)?.[0] ?? "") ?? null;
    const byName = (raw: unknown) => [...this.profiles].find(([, name]) => name === String(raw).trim().toLowerCase())?.[0];
    const missing = () => pgError(404, "PGRST202", "Could not find the function in the schema cache");
    if (init.method === "GET" && u.pathname === "/rest/v1/profiles") {
      return reply(200, this.profiles.has(me) ? [{ username: this.profiles.get(me), ...(this.notesMissing ? {} : { share_last_active: this.shareLast.has(me) }) }] : []);
    }
    if (u.pathname === "/rest/v1/rpc/set_username") {
      const n = String(body.p_username).trim().toLowerCase();
      if (!USER.test(n)) return pgError(400, "22023", "invalid_username");
      if ([...this.profiles].some(([id, name]) => name === n && id !== me)) return pgError(409, "23505", "username_taken");
      this.profiles.set(me, n);
      return reply(200, n);
    }
    if (u.pathname === "/rest/v1/rpc/list_friends") {
      return reply(200, this.friendships.filter((f) => f.requester === me || f.addressee === me).map((f) => {
        const other = f.requester === me ? f.addressee : f.requester;
        const lastActive = f.status === "accepted" && this.shareLast.has(other) ? (this.lastActive.get(other) ?? null) : null;
        return { request_id: f.id, user_id: other, username: this.profiles.get(other) ?? "unknown", ...(this.legacyFriends ? {} : { display_name: displayOf(other) }), state: f.status === "accepted" ? "friend" : f.requester === me ? "outgoing" : "incoming", ...(this.notesMissing ? {} : { last_active: lastActive }) };
      }));
    }
    if (u.pathname === "/rest/v1/rpc/find_friend_candidate") {
      if (this.legacyFriends) return missing();
      const refusal = needName();
      if (refusal) return refusal;
      const target = byName(body.p_username);
      if (!target) return pgError(404, "P0002", "user_not_found");
      const f = pair(me, target);
      const relation = target === me ? "self" : !f ? "none" : f.status === "accepted" ? "friend" : f.requester === me ? "outgoing" : "incoming";
      return reply(200, [{ user_id: target, username: this.profiles.get(target), display_name: displayOf(target), relation, request_id: f?.id ?? null }]);
    }
    if (u.pathname === "/rest/v1/rpc/send_friend_request") {
      const refusal = needName();
      if (refusal) return refusal;
      const target = byName(body.p_username);
      if (!target) return pgError(404, "P0002", "user_not_found");
      if (target === me) return pgError(400, "22023", "cannot_friend_self");
      let f = pair(me, target);
      if (this.legacyFriends) {
        if (f && f.status === "pending" && f.addressee === me) f.status = "accepted";
        if (!f) this.friendships.push((f = { id: crypto.randomUUID(), requester: me, addressee: target, status: "pending" }));
        return reply(200, [{ request_id: f.id, status: f.status }]);
      }
      if (f) return reply(200, [{ request_id: f.id, status: f.status, outcome: f.status === "accepted" ? "already_friends" : f.requester === me ? "already_pending" : "incoming_pending" }]);
      this.friendships.push((f = { id: crypto.randomUUID(), requester: me, addressee: target, status: "pending" }));
      return reply(200, [{ request_id: f.id, status: f.status, outcome: "sent" }]);
    }
    if (u.pathname === "/rest/v1/rpc/cancel_friend_request") {
      if (this.legacyFriends) return missing();
      const f = pair(me, String(body.p_user_id));
      if (!f) return reply(200, "gone");
      if (f.status === "accepted") return reply(200, "accepted");
      if (f.requester !== me) return pgError(404, "P0002", "request_not_found");
      this.friendships = this.friendships.filter((x) => x !== f);
      return reply(200, "cancelled");
    }
    if (u.pathname === "/rest/v1/rpc/respond_friend_request") {
      const f = this.friendships.find((x) => x.id === body.p_request_id && (x.requester === me || x.addressee === me));
      if (!f) return pgError(404, "P0002", "request_not_found");
      if (f.status === "accepted") return reply(200, "accepted");
      if (f.addressee !== me) return pgError(404, "P0002", "request_not_found");
      if (body.p_accept === true) { f.status = "accepted"; return reply(200, "accepted"); }
      this.friendships = this.friendships.filter((x) => x !== f);
      return reply(200, "declined");
    }
    if (u.pathname === "/rest/v1/rpc/remove_friend") {
      const other = String(body.p_user_id);
      this.friendships = this.friendships.filter((f) => !(pair(me, other) === f && (f.status === "accepted" || f.requester === me)));
      for (const i of this.projectInvites) if (i.status === "pending" && ((i.invited_by === me && i.invitee === other) || (i.invited_by === other && i.invitee === me))) i.status = "revoked";
      return reply(204, undefined);
    }
    // ---- notes and last active (same rules as the migration)
    const bothMembers = (projectId: string, x: string, y: string) => {
      const p = this.projects.find((q) => q.id === projectId);
      return Boolean(p) && [x, y].every((id) => this.members.some((m) => m.team_id === p!.team_id && m.user_id === id));
    };
    if (this.notesMissing && (/project_note|last_active/.test(u.pathname) || u.pathname === "/rest/v1/project_notes")) return u.pathname.includes("/rpc/") ? missing() : pgError(404, "42P01", "relation does not exist");
    if (init.method === "GET" && u.pathname === "/rest/v1/project_notes") {
      return reply(200, this.notes.filter((n) => (n.sender_id === me || n.recipient_id === me) && bothMembers(n.project_id, n.sender_id, n.recipient_id)).sort((x, y) => y.created_at.localeCompare(x.created_at)));
    }
    if (u.pathname === "/rest/v1/rpc/send_project_note") {
      const refusal = needName();
      if (refusal) return refusal;
      const to = String(body.p_recipient), text = String(body.p_body ?? "").trim();
      if (to === me) return pgError(400, "22023", "invalid_note_recipient");
      if (text.length < 1 || text.length > 280) return pgError(400, "22023", "invalid_note");
      if (!bothMembers(String(body.p_project_id), me, to)) return pgError(403, "42501", "not_project_members");
      const n = { id: crypto.randomUUID(), project_id: String(body.p_project_id), sender_id: me, recipient_id: to, body: text, created_at: new Date(this.now + this.notes.length).toISOString(), read_at: null };
      this.notes.push(n);
      return reply(200, n.id);
    }
    if (u.pathname === "/rest/v1/rpc/mark_project_notes_read") {
      const ids = (body.p_ids as string[]) ?? [];
      let count = 0;
      for (const n of this.notes) if (ids.includes(n.id) && n.recipient_id === me && !n.read_at) { n.read_at = new Date(this.now).toISOString(); count++; }
      return reply(200, count);
    }
    if (u.pathname === "/rest/v1/rpc/set_share_last_active") {
      const refusal = needName();
      if (refusal) return refusal;
      if (body.p_on === true) this.shareLast.add(me);
      else { this.shareLast.delete(me); this.lastActive.delete(me); }
      return reply(200, body.p_on === true);
    }
    if (u.pathname === "/rest/v1/rpc/touch_last_active") {
      if (this.shareLast.has(me)) this.lastActive.set(me, new Date(Math.floor(this.now / 300_000) * 300_000).toISOString());
      return reply(204, undefined);
    }
    // ---- project invitations (same rules as the migration)
    if (u.pathname.startsWith("/rest/v1/rpc/") && /project_invite|invite_friend_to_project|start_project_together/.test(u.pathname) && this.projectInvitesMissing) return missing();
    const alone = (projectId: string) => {
      const p = this.projects.find((x) => x.id === projectId);
      return Boolean(p) && this.projects.filter((x) => x.team_id === p!.team_id).length === 1;
    };
    const createProjectInvite = (projectId: string, invitee: string) => {
      const project = this.projects.find((p) => p.id === projectId);
      if (!project || !isOwner(project.team_id)) return pgError(403, "42501", "not_team_owner");
      if (pair(me, invitee)?.status !== "accepted") return pgError(403, "42501", "not_friends");
      if (this.members.some((m) => m.team_id === project.team_id && m.user_id === invitee)) return pgError(409, "23505", "already_member");
      if (!alone(projectId)) return pgError(403, "42501", "project_team_has_other_projects");
      let inv = this.projectInvites.find((i) => i.project_id === projectId && i.invitee === invitee && i.status === "pending");
      if (!inv) this.projectInvites.push((inv = { id: crypto.randomUUID(), project_id: projectId, team_id: project.team_id, invitee, invited_by: me, status: "pending" }));
      return inv.id;
    };
    if (u.pathname === "/rest/v1/rpc/invite_friend_to_project") {
      const r = createProjectInvite(String(body.p_project_id), String(body.p_user_id));
      return typeof r === "string" ? reply(200, r) : r;
    }
    if (u.pathname === "/rest/v1/rpc/set_my_avatar") {
      this.avatars.set(me, body.p_avatar == null ? "" : String(body.p_avatar));
      return reply(204, null);
    }
    if (u.pathname === "/rest/v1/rpc/get_avatars") {
      const ids = (body.p_user_ids as string[]) ?? [];
      return reply(200, ids.filter((id) => this.avatars.get(id) && (id === me || pair(me, id)?.status === "accepted")).map((id) => ({ user_id: id, avatar: this.avatars.get(id) })));
    }
    if (u.pathname === "/rest/v1/rpc/start_project_together") {
      const invitee = String(body.p_user_id);
      if (pair(me, invitee)?.status !== "accepted") return pgError(403, "42501", "not_friends");
      const teamId = crypto.randomUUID();
      this.teams.push({ id: teamId, name: String(body.p_name).trim(), owner_id: me, created_at: this.now });
      this.members.push({ team_id: teamId, user_id: me, email: myEmail, role: "owner" });
      const hasRepo = body.p_repo_owner != null && body.p_repo_name != null;
      const repo_key = hasRepo ? `github.com/${body.p_repo_owner}/${body.p_repo_name}`.toLowerCase() : null;
      const project = { id: crypto.randomUUID(), team_id: teamId, name: String(body.p_name).trim(), repo_owner: hasRepo ? String(body.p_repo_owner) : null, repo_name: hasRepo ? String(body.p_repo_name) : null, repo_key };
      this.projects.push(project);
      const r = createProjectInvite(project.id, invitee);
      if (typeof r !== "string") return r;
      return reply(200, [{ invite_id: r, project_id: project.id, team_id: teamId, repo_key }]);
    }
    if (u.pathname === "/rest/v1/rpc/respond_project_invite") {
      const inv = this.projectInvites.find((i) => i.id === body.p_invite_id && i.invitee === me);
      if (!inv || inv.status === "declined") return pgError(404, "P0002", "invite_not_found");
      if (inv.status === "accepted") return reply(200, inv.project_id);
      if (inv.status === "revoked") return pgError(400, "P0001", "invite_revoked");
      if (body.p_accept !== true) { inv.status = "declined"; return reply(200, null); }
      if (!alone(inv.project_id)) return pgError(403, "42501", "project_team_has_other_projects");
      if (!isMember(inv.team_id)) this.members.push({ team_id: inv.team_id, user_id: me, email: myEmail, role: "member" });
      inv.status = "accepted";
      return reply(200, inv.project_id);
    }
    if (u.pathname === "/rest/v1/rpc/revoke_project_invite") {
      const inv = this.projectInvites.find((i) => i.id === body.p_invite_id);
      if (!inv || !(inv.invited_by === me || isOwner(inv.team_id))) return pgError(404, "P0002", "invite_not_found");
      if (inv.status !== "pending") return reply(200, inv.status);
      inv.status = "revoked";
      return reply(200, "revoked");
    }
    if (u.pathname === "/rest/v1/rpc/list_project_invites") {
      return reply(200, this.projectInvites.filter((i) => i.status === "pending" && (i.invitee === me || i.invited_by === me)).map((i) => {
        const incoming = i.invitee === me;
        const other = incoming ? i.invited_by : i.invitee;
        const p = this.projects.find((x) => x.id === i.project_id)!;
        return { invite_id: i.id, project_id: i.project_id, team_id: i.team_id, project_name: p.name, repo_owner: p.repo_owner, repo_name: p.repo_name, user_id: other, username: this.profiles.get(other) ?? "unknown", display_name: displayOf(other), direction: incoming ? "incoming" : "outgoing" };
      }));
    }
    if (u.pathname === "/rest/v1/rpc/invite_friend_to_team") {
      const teamId = String(body.p_team_id), invitee = String(body.p_user_id);
      if (!isOwner(teamId)) return pgError(403, "42501", "not_team_owner");
      if (pair(me, invitee)?.status !== "accepted") return pgError(403, "42501", "not_friends");
      if (this.members.some((m) => m.team_id === teamId && m.user_id === invitee)) return pgError(409, "23505", "already_member");
      let inv = this.memberInvites.find((i) => i.team_id === teamId && i.invitee === invitee && i.status === "pending");
      if (!inv) this.memberInvites.push((inv = { id: crypto.randomUUID(), team_id: teamId, invitee, invited_by: me, status: "pending" }));
      return reply(200, inv.id);
    }
    if (u.pathname === "/rest/v1/rpc/list_team_invites") {
      return reply(200, this.memberInvites.filter((i) => i.status === "pending" && (i.invitee === me || isOwner(i.team_id))).map((i) => {
        const incoming = i.invitee === me;
        const other = incoming ? i.invited_by : i.invitee;
        return { invite_id: i.id, team_id: i.team_id, team_name: this.teams.find((t) => t.id === i.team_id)!.name, user_id: other, username: this.profiles.get(other) ?? "unknown", direction: incoming ? "incoming" : "outgoing" };
      }));
    }
    if (u.pathname === "/rest/v1/rpc/respond_team_invite") {
      const inv = this.memberInvites.find((i) => i.id === body.p_invite_id && i.invitee === me);
      if (!inv || inv.status === "declined") return pgError(404, "P0002", "invite_not_found");
      if (inv.status === "accepted") return reply(200, inv.team_id);
      if (inv.status === "revoked") return pgError(400, "P0001", "invite_revoked");
      if (body.p_accept !== true) { inv.status = "declined"; return reply(200, null); }
      if (!isMember(inv.team_id)) this.members.push({ team_id: inv.team_id, user_id: me, email: myEmail, role: "member" });
      inv.status = "accepted";
      return reply(200, inv.team_id);
    }
    if (!this.chatMissing && init.method === "GET" && u.pathname === "/rest/v1/team_messages") {
      const memberOf = (projectId: string) => this.projects.some((p) => p.id === projectId && isMember(p.team_id));
      return reply(200, this.messages.filter((m) => memberOf(m.project_id)).sort((x, y) => y.created_at.localeCompare(x.created_at)));
    }
    if (!this.chatMissing && u.pathname === "/rest/v1/rpc/send_team_message") {
      const project = this.projects.find((p) => p.id === body.p_project_id);
      if (!project || !isMember(project.team_id)) return pgError(403, "42501", "not_project_member");
      const text = String(body.p_body ?? "").trim();
      if (!text || text.length > 4000) return pgError(400, "22023", "invalid_message");
      const id = crypto.randomUUID();
      this.now += 1000;
      this.messages.push({ id, project_id: project.id, author_id: me, author_name: this.profiles.get(me) ?? "member", kind: body.p_kind === "summary" ? "summary" : "message", body: text, created_at: new Date(this.now).toISOString() });
      return reply(200, [{ message_id: id, created_at: new Date(this.now).toISOString() }]);
    }
    if (u.pathname === "/rest/v1/rpc/revoke_team_invite") {
      const inv = this.memberInvites.find((i) => i.id === body.p_invite_id && isOwner(i.team_id));
      if (!inv) return pgError(404, "P0002", "invite_not_found");
      if (inv.status === "pending") inv.status = "revoked";
      return reply(204, undefined);
    }
    return reply(404, { message: `No route ${init.method} ${u.pathname}` });
  };

  private issue(userId: string, email: string) {
    const access = crypto.randomUUID();
    const refresh = crypto.randomUUID();
    this.tokens.set(access, { userId });
    this.refreshTokens.set(refresh, userId);
    const name = this.meta.get(email);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: "bearer", user: { id: userId, email, user_metadata: name ? { display_name: name } : {} } };
  }
}
