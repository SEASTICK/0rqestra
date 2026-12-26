import crypto from "node:crypto";
import type { FetchLike } from "./supabase-api";
import { builtinExclusion } from "../workspace/sync-policy";

// A small stand-in for Supabase that applies the same rules as the migrations' functions, for the Teams
// tests and for trying the app locally against it (never the live project). supabase/tests and the local
// Postgres run check the real database rules.
export class FakeSupabase {
  users = new Map<string, string>(); // email -> id
  tokens = new Map<string, { userId: string; expired?: boolean }>();
  refreshTokens = new Map<string, string>(); // refresh token -> user id
  codes = new Map<string, string>(); // email -> code
  // Email + password accounts (Supabase Auth "Confirm email" on): passwords, confirmed addresses,
  // and the sign-up and password reset codes waiting to be entered.
  passwords = new Map<string, string>(); // email -> password
  confirmed = new Set<string>();
  signupCodes = new Map<string, string>();
  recoveryCodes = new Map<string, string>();
  // Supabase's "Minimum password length" (6 unless the project sets more).
  minPassword = 6;
  // Access tokens ended by /logout.
  loggedOut: string[] = [];
  teams: { id: string; name: string; owner_id: string; created_at: number }[] = [];
  members: { team_id: string; user_id: string; email: string; role: "owner" | "member" | "viewer" }[] = [];
  invites: { id: string; team_id: string; email: string | null; code: string; expires_at: number; redeemed_at: string | null; revoked_at: string | null; created_at: number; project_id?: string; max_uses?: number; uses?: number }[] = [];
  // A server without 20261219120000_invite_links.sql: no links, and no link columns.
  linksMissing = false;
  avatars = new Map<string, string>();
  projects: { id: string; team_id: string; name: string; repo_owner: string | null; repo_name: string | null; repo_key: string | null }[] = [];
  briefs: { id: string; project_id: string; run_id: string; title: string; status: string; author_id: string; author_name: string; branch: string | null; paths: string[]; updated_at: string; seq: number; outcome: string | null; finished_at: string | null }[] = [];
  reads = new Map<string, number>();
  areas: Record<string, unknown>[] = [];
  shares: Record<string, unknown>[] = [];
  sharedTaskViews = new Map<string, unknown>();
  registry: { id: string; project_id: string; run_id: string; task_id: string; owner_id: string; owner_name: string | null; title: string; status: string; paths: string[]; areas: string[]; updated_at: string; expires_at: string }[] = [];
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
  projectConfigs: { project_id: string; config: unknown }[] = [];
  // Remote and managed workspaces (migration …_project_workspaces.sql); workspacesMissing: an older server.
  workspaces = new Map<string, { project_id: string; kind: string; endpoint: string | null; quota_bytes: number; retention_days: number; cleanup_at_percent: number; status: string; last_error: string | null }>();
  // Managed workspaces: the storage bucket "workspaces", each path's content, and every stored content.
  storageObjects = new Map<string, Buffer>();
  workspaceFiles: { project_id: string; path: string; sha256: string; size: number; updated_by: string | null; updated_at: string }[] = [];
  workspaceBlobs: { project_id: string; sha256: string; size: number; state: "pending" | "stored" | "trash"; uploaded_by: string | null; created_at: number; released_at: number | null }[] = [];
  workspaceLimits = { total_bytes: 21474836480, max_file_bytes: 26214400 };
  workspaceRevocations: { project_id: string; user_id: string }[] = [];
  workspaceAdmins: { project_id: string; user_id: string }[] = [];
  workspaceTickets = new Map<string, { project_id: string; user_id: string; audience: string; expires_at: number }>();
  workspacesMissing = false;
  // Phase 4 (migration …_workspace_sync.sql): the ordered log per project and its head.
  workspaceEvents: { project_id: string; seq: number; op_id: string; kind: string; path: string | null; from_path: string | null; sha256: string | null; base: string | null; size: number | null; info: unknown; actor: string; created_at: string }[] = [];
  workspaceHeads = new Map<string, { seq: number; oldest: number }>();
  // "workspace_changed" announcements, as realtime.send would make them.
  broadcasts: { topic: string; event: string; payload: unknown }[] = [];
  // A server without the …_profile_avatars migration.
  avatarsMissing = false;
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

  // Leaving, handing over and deleting; lifecycleMissing: an older server.
  offers: { team_id: string; from: string; to: string }[] = [];
  deletionSessions = new Map<string, { user: string; kind: string; project: string; name: string; step: number }>();
  deletions: { id: string; owner: string; kind: string; project: string; name: string; hosting: number }[] = [];
  // How many hosted copies a deletion waits for (a worker takes them down).
  hostingLeft = 0;
  lifecycleMissing = false;
  private filesOf(project: string): string[] {
    return [...this.storageObjects.keys()].filter((n) => n.startsWith(`${project}/`));
  }
  private deletionRow(d: FakeSupabase["deletions"][number]) {
    const files = this.filesOf(d.project).length;
    const done = !files && !d.hosting;
    return { id: d.id, kind: d.kind, project: d.project, name: done ? null : d.name, state: done ? "deleted" : "deleting", hosting_left: d.hosting, files_left: files, stage: done ? "done" : d.hosting ? "hosting" : "files" };
  }

  fetch: FetchLike = async (url, init) => {
    if (this.offline) throw new Error("offline");
    this.requests.push({ method: init.method, url, headers: init.headers });
    const u = new URL(url);
    const body = typeof init.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const reply = (status: number, value: unknown) => {
      const text = value === undefined ? "" : JSON.stringify(value);
      return { ok: status < 300, status, text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer };
    };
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
    if (u.pathname === "/auth/v1/signup") {
      const email = String(body.email);
      const password = String(body.password ?? "");
      if (password.length < this.minPassword) return reply(422, { code: 422, error_code: "weak_password", msg: `Password should be at least ${this.minPassword} characters.`, weak_password: { reasons: ["length"] } });
      if (this.rateLimited) return reply(429, { code: 429, error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 42 seconds." });
      // As Supabase with "Confirm email" on: a confirmed address gets a made-up user and no email.
      if (this.confirmed.has(email)) return reply(200, { id: crypto.randomUUID(), email, identities: [] });
      if (!this.users.has(email)) this.users.set(email, crypto.randomUUID());
      this.passwords.set(email, password);
      const data = body.data as { display_name?: string } | undefined;
      if (data?.display_name) this.meta.set(email, data.display_name);
      this.signupCodes.set(email, "123456");
      return reply(200, { id: this.users.get(email), email, identities: [{ provider: "email" }] });
    }
    if (u.pathname === "/auth/v1/resend") {
      const email = String(body.email);
      if (body.type === "signup" && this.users.has(email) && !this.confirmed.has(email)) this.signupCodes.set(email, "123456");
      return reply(200, {});
    }
    if (u.pathname === "/auth/v1/recover") {
      const email = String(body.email);
      if (this.users.has(email)) this.recoveryCodes.set(email, "123456");
      return reply(200, {});
    }
    if (u.pathname === "/auth/v1/user" && init.method === "PUT") {
      const auth = this.tokens.get((init.headers.Authorization ?? "").replace(/^Bearer /, ""));
      if (!auth) return reply(401, { code: 401, msg: "invalid JWT" });
      const email = [...this.users].find(([, id]) => id === auth.userId)![0];
      if (typeof body.password === "string") {
        if (body.password.length < this.minPassword) return reply(422, { code: 422, error_code: "weak_password", msg: `Password should be at least ${this.minPassword} characters.` });
        this.passwords.set(email, body.password);
        return reply(200, { id: auth.userId, email, user_metadata: { display_name: this.meta.get(email) } });
      }
      this.meta.set(email, String((body.data as { display_name?: string }).display_name ?? ""));
      return reply(200, { id: auth.userId, email, user_metadata: { display_name: this.meta.get(email) } });
    }
    if (u.pathname === "/auth/v1/verify") {
      const email = String(body.email);
      // As Supabase: type "email" checks a sign-in code and a sign-up confirmation code.
      const codes = body.type === "email" ? (this.codes.has(email) ? this.codes : this.signupCodes) : body.type === "signup" ? this.signupCodes : body.type === "recovery" ? this.recoveryCodes : null;
      if (!codes || codes.get(email) !== body.token) return reply(403, { code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" });
      codes.delete(email);
      this.confirmed.add(email);
      return reply(200, this.issue(this.users.get(email)!, email));
    }
    // Sign-in with Google (PKCE): a code from googleCode, exchanged only with the verifier of its challenge.
    if (u.pathname === "/auth/v1/token" && u.searchParams.get("grant_type") === "pkce") {
      const pending = this.oauthCodes.get(String(body.auth_code));
      const challenge = crypto.createHash("sha256").update(String(body.code_verifier ?? "")).digest("base64url");
      if (!pending || pending.challenge !== challenge) return reply(400, { code: 400, error_code: "bad_code_verifier", msg: "code challenge does not match previously saved code verifier" });
      this.oauthCodes.delete(String(body.auth_code));
      return reply(200, this.issue(this.users.get(pending.email)!, pending.email));
    }
    if (u.pathname === "/auth/v1/token" && u.searchParams.get("grant_type") === "password") {
      const email = String(body.email);
      if (!this.users.has(email) || this.passwords.get(email) !== body.password) return reply(400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
      if (!this.confirmed.has(email)) return reply(400, { code: 400, error_code: "email_not_confirmed", msg: "Email not confirmed" });
      return reply(200, this.issue(this.users.get(email)!, email));
    }
    if (u.pathname === "/auth/v1/token") {
      if (this.rateLimited) return reply(429, { code: 429, error_code: "over_request_rate_limit", msg: "Request rate limit reached" });
      const userId = this.refreshTokens.get(String(body.refresh_token));
      if (!userId) return reply(400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
      this.refreshTokens.delete(String(body.refresh_token));
      const email = [...this.users].find(([, id]) => id === userId)![0];
      return reply(200, this.issue(userId, email));
    }
    // A workspace server checks a member's ticket with the publishable key only (no user session).
    if (u.pathname === "/rest/v1/rpc/check_workspace_ticket") {
      if (this.workspacesMissing) return pgError(404, "PGRST202", "Could not find the function public.check_workspace_ticket");
      const t = this.workspaceTickets.get(String(body.p_ticket));
      const project = t ? this.projects.find((x) => x.id === t.project_id) : undefined;
      const member = t && project ? this.members.find((m) => m.team_id === project.team_id && m.user_id === t.user_id) : undefined;
      const ws = t ? this.workspaces.get(t.project_id) : undefined;
      const ok = t && member && ws && ws.status !== "disabled" && ws.endpoint === t.audience && t.audience === String(body.p_audience).replace(/\/+$/, "") && t.project_id === body.p_project_id && t.expires_at > Date.now()
        && !this.workspaceRevocations.some((r) => r.project_id === t.project_id && r.user_id === t.user_id);
      const admin = ok && member.role === "member" && this.workspaceAdmins.some((a) => a.project_id === t.project_id && a.user_id === t.user_id);
      return reply(200, ok ? [{ user_id: t.user_id, role: member.role, expires_at: new Date(t.expires_at).toISOString(), can_configure: member.role === "owner" || admin }] : []);
    }
    const auth = this.tokens.get((init.headers.Authorization ?? "").replace(/^Bearer /, ""));
    if (!auth) return reply(401, { code: "PGRST301", message: "JWT invalid" });
    if (auth.expired) return reply(401, { code: "PGRST303", message: "JWT expired" });
    const me = auth.userId;
    const myEmail = [...this.users].find(([, id]) => id === me)![0];
    const isMember = (teamId: string) => this.members.some((m) => m.team_id === teamId && m.user_id === me);
    const isOwner = (teamId: string) => this.teams.some((t) => t.id === teamId && t.owner_id === me);
    // Managed workspaces, as private.workspace_role / workspace_writer decide.
    const wsRole = (projectId: unknown): string | null => {
      const pr = this.projects.find((x) => x.id === projectId);
      const m = pr ? this.members.find((x) => x.team_id === pr.team_id && x.user_id === me) : undefined;
      const w = pr ? this.workspaces.get(pr.id) : undefined;
      if (!pr || !m || !w || w.status === "disabled" || this.workspaceRevocations.some((r) => r.project_id === pr.id && r.user_id === me)) return null;
      return m.role;
    };
    const wsWriter = (projectId: unknown) => ["owner", "member"].includes(wsRole(projectId) ?? "");
    const objectName = (name: string) => /^([0-9a-f-]{36})\/blobs\/([0-9a-f]{64})$/.exec(name);
    const deletable = (name: string) => {
      const m = objectName(name);
      const b = m ? this.workspaceBlobs.find((x) => x.project_id === m[1] && x.sha256 === m[2]) : undefined;
      return Boolean(b && b.state === "trash" && (wsWriter(b.project_id) || (b.uploaded_by === me && !this.projects.some((x) => x.id === b.project_id)) || this.deletions.some((d) => d.owner === me && d.project === b.project_id)));
    };
    if (u.pathname.startsWith("/storage/v1/object/")) {
      if (this.workspacesMissing) return reply(404, { error: "Bucket not found" });
      const rest = decodeURIComponent(u.pathname.slice("/storage/v1/object/".length));
      if (init.method === "POST" && rest.startsWith("workspaces/")) {
        const name = rest.slice("workspaces/".length);
        const m = objectName(name);
        const b = m ? this.workspaceBlobs.find((x) => x.project_id === m[1] && x.sha256 === m[2]) : undefined;
        if (!m || !wsWriter(m[1]) || b?.state !== "pending") return reply(403, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" });
        if (this.storageObjects.has(name)) return reply(409, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
        const data = Buffer.from(init.body as Uint8Array);
        if (data.length > this.workspaceLimits.max_file_bytes) return reply(413, { statusCode: "413", error: "Payload too large", message: "The object exceeded the maximum allowed size" });
        this.storageObjects.set(name, data);
        return reply(200, { Key: `workspaces/${name}` });
      }
      if (init.method === "GET" && rest.startsWith("authenticated/workspaces/")) {
        const name = rest.slice("authenticated/workspaces/".length);
        const m = objectName(name);
        const data = this.storageObjects.get(name);
        if (!m || !data || (wsRole(m[1]) === null && !deletable(name))) return reply(400, { statusCode: "404", error: "not_found", message: "Object not found" });
        return { ok: true, status: 200, text: async () => data.toString("utf8"), arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer };
      }
      if (init.method === "DELETE" && rest === "workspaces") {
        const gone = ((body.prefixes as string[]) ?? []).filter((n) => this.storageObjects.has(n) && deletable(n));
        for (const n of gone) this.storageObjects.delete(n);
        return reply(200, gone.map((name) => ({ name, bucket_id: "workspaces" })));
      }
      return reply(400, { error: "not supported by the stand-in" });
    }
    if (u.pathname === "/auth/v1/logout") {
      // An expired or unknown token ends nothing, as on Supabase.
      const token = (init.headers.Authorization ?? "").replace(/^Bearer /, "");
      if (!auth || auth.expired) return reply(401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
      this.tokens.delete(token);
      this.loggedOut.push(token);
      return reply(204, undefined);
    }
    // Row deletes under the migration's row-level security: an owner removes members, a member
    // leaves (their own member row), an owner deletes the team or a shared project. A row the
    // policy does not allow is simply not deleted (an empty result), as in PostgREST.
    if (init.method === "DELETE") {
      const eq = (k: string) => (u.searchParams.get(k) ?? "").replace(/^eq\./, "");
      if (u.pathname === "/rest/v1/team_members") {
        const gone = this.members.filter((m) => m.team_id === eq("team_id") && m.user_id === eq("user_id") && m.role !== "owner" && (isOwner(m.team_id) || m.user_id === me));
        this.members = this.members.filter((m) => !gone.includes(m));
        return reply(200, gone.map(({ team_id, user_id, role }) => ({ team_id, user_id, role })));
      }
      // Deleting a project or a team directly is refused to everyone, its owner included (migration …_project_deletion.sql).
      if (u.pathname === "/rest/v1/teams" || u.pathname === "/rest/v1/shared_projects") return pgError(403, "42501", `permission denied for table ${u.pathname.split("/").pop()}`);
      return reply(404, { message: "not found" });
    }
    // Leaving, handing over and deleting (migrations 20261223100000 and 20261223110000), as far as the app needs them; the database's own tests are in apps/cloud.
    const nameOf = (id: string) => this.profiles.get(id) ?? "";
    if (this.lifecycleMissing && /project_deletion|deleted_projects|_ownership/.test(u.pathname)) return pgError(404, "PGRST202", "Could not find the function");
    switch (u.pathname.replace("/rest/v1/rpc/", "")) {
      case "transfer_team_ownership": return pgError(403, "42501", "permission denied for function transfer_team_ownership");
      case "offer_team_ownership": {
        const team = String(body.p_team_id);
        if (!isOwner(team)) return pgError(403, "42501", "not_team_owner");
        if (!this.members.some((m) => m.team_id === team && m.user_id === body.p_new_owner && m.role === "member")) return pgError(403, "42501", "not_an_editor");
        this.offers = [...this.offers.filter((o) => o.team_id !== team), { team_id: team, from: me, to: String(body.p_new_owner) }];
        return reply(200, null);
      }
      case "cancel_team_ownership_offer":
        this.offers = this.offers.filter((o) => !(o.team_id === body.p_team_id && o.from === me));
        return reply(200, true);
      case "list_ownership_offers":
        return reply(200, this.offers.filter((o) => o.from === me || o.to === me).map((o) => ({ team_id: o.team_id, team_name: this.teams.find((t) => t.id === o.team_id)?.name, direction: o.to === me ? "incoming" : "outgoing",
          user_id: o.to === me ? o.from : o.to, username: nameOf(o.to === me ? o.from : o.to), expires_at: "2030-01-01T00:00:00Z" })));
      case "respond_team_ownership": {
        const o = this.offers.find((x) => x.team_id === body.p_team_id && x.to === me);
        if (!o) return pgError(404, "P0002", "offer_not_found");
        this.offers = this.offers.filter((x) => x !== o);
        if (body.p_accept !== true) return reply(200, "declined");
        for (const m of this.members) if (m.team_id === o.team_id) m.role = m.user_id === me ? "owner" : m.user_id === o.from ? "member" : m.role;
        this.teams.find((t) => t.id === o.team_id)!.owner_id = me;
        this.deletionSessions.clear();
        return reply(200, "accepted");
      }
      case "delete_empty_team":
        if (!isOwner(String(body.p_team_id))) return pgError(403, "42501", "not_team_owner");
        if (this.projects.some((p) => p.team_id === body.p_team_id)) return pgError(400, "P0001", "team_has_projects");
        this.teams = this.teams.filter((t) => t.id !== body.p_team_id);
        this.members = this.members.filter((m) => m.team_id !== body.p_team_id);
        return reply(200, true);
      case "project_deletion_begin": {
        const shared = body.p_kind === "shared";
        const pr = this.projects.find((p) => p.id === body.p_project);
        if (shared && (!pr || !isOwner(pr.team_id))) return pgError(403, "42501", "not_project_owner");
        const session = crypto.randomUUID();
        const name = shared ? pr!.name : String(body.p_name);
        this.deletionSessions.set(session, { user: me, kind: String(body.p_kind), project: String(body.p_project), name, step: 1 });
        const blobs = this.workspaceBlobs.filter((b) => b.project_id === body.p_project);
        return reply(200, { session, name, expires_at: "2030-01-01T00:00:00Z", has: { members: shared ? this.members.filter((m) => m.team_id === pr!.team_id).length : 1, files: blobs.length, bytes: blobs.reduce((n, b) => n + b.size, 0), hosted: 0, secrets: 0 } });
      }
      case "project_deletion_acknowledge":
      case "project_deletion_confirm": {
        const s = this.deletionSessions.get(String(body.p_session));
        if (!s || s.user !== me) return pgError(400, "P0001", "confirmation_expired");
        const confirm = u.pathname.endsWith("confirm");
        if (s.step !== (confirm ? 2 : 1)) return pgError(400, "P0001", "confirmation_out_of_order");
        if (!confirm) { s.step = 2; return reply(200, "2030-01-01T00:00:00Z"); }
        if (body.p_name !== s.name) return pgError(400, "22023", "wrong_project_name");
        this.deletionSessions.delete(String(body.p_session));
        const team = this.projects.find((p) => p.id === s.project)?.team_id;
        this.projects = this.projects.filter((p) => p.id !== s.project);
        this.reservations = this.reservations.filter((x) => x.project_id !== s.project);
        for (const b of this.workspaceBlobs) if (b.project_id === s.project) b.state = "trash";
        if (team && !this.projects.some((p) => p.team_id === team)) {
          this.teams = this.teams.filter((t) => t.id !== team);
          this.members = this.members.filter((m) => m.team_id !== team);
        }
        const d = { id: crypto.randomUUID(), owner: me, kind: s.kind, project: s.project, name: s.name, hosting: this.hostingLeft };
        this.deletions.push(d);
        return reply(200, this.deletionRow(d));
      }
      case "project_deletion_cancel": return reply(200, this.deletionSessions.delete(String(body.p_session)));
      case "project_deletions": return reply(200, this.deletions.filter((d) => d.owner === me).map((d) => this.deletionRow(d)));
      case "deleted_projects": return reply(200, this.deletions.filter((d) => (body.p_projects as string[]).includes(d.project) && (d.kind === "shared" || d.owner === me)).map((d) => d.project));
      case "project_deletion_files":
      case "project_deletion_retry": {
        const d = this.deletions.find((x) => x.id === body.p_deletion && x.owner === me);
        if (!d) return pgError(404, "P0002", "unknown_deletion");
        const row = this.deletionRow(d);
        return reply(200, u.pathname.endsWith("retry") ? row : { files: this.filesOf(d.project).slice(0, 100).map((name) => ({ bucket: "workspaces", name })), deletion: row });
      }
    }
    if (init.method === "GET" && u.pathname === "/rest/v1/project_trees") {
      const ids = (/^in\.\((.*)\)$/.exec(u.searchParams.get("project_id") ?? "")?.[1] ?? "").split(",");
      return reply(200, [...this.trees].filter(([id]) => ids.includes(id) && this.projects.some((p) => p.id === id && isMember(p.team_id))).map(([project_id, t]) => ({ project_id, ...t })));
    }
    // Share: the list of Shares (members read) and the announcement (an editor records one; the real function checks much more).
    if (init.method === "GET" && u.pathname === "/rest/v1/area_shares") return reply(200, this.shares.filter((s) => this.projects.some((p) => p.id === s.project_id && isMember(p.team_id))));
    // A test sets what a project's shared task list shows (the rows as the database returns them).
    if (u.pathname === "/rest/v1/rpc/shared_task_view" && this.sharedTaskViews.has(String(body.p_project_id))) return reply(200, this.sharedTaskViews.get(String(body.p_project_id)));
    if (u.pathname === "/rest/v1/rpc/record_area_share") {
      const pr = this.projects.find((x) => x.id === body.p_project_id);
      if (!pr || !isMember(pr.team_id)) return pgError(403, "42501", "not_project_member");
      if (!this.areas.some((a) => a.project_id === pr.id && a.key === body.p_area_key)) return pgError(400, "22023", "unknown_area");
      const id = crypto.randomUUID();
      this.shares.unshift({ id, project_id: pr.id, area_key: body.p_area_key, user_id: me, user_name: "a_user", note: body.p_note, files: body.p_files, removed_count: body.p_removed, held_count: body.p_held, unnamed_count: body.p_unnamed, transport: body.p_transport, ref: body.p_ref, commit: body.p_commit, verified: body.p_verified, task_keys: body.p_task_keys, created_at: new Date(this.now).toISOString() });
      return reply(200, { status: "ok", id });
    }
    // Areas: the owner or a workspace admin saves a batch (the real function is all or none and checks more).
    if (u.pathname === "/rest/v1/rpc/upsert_project_areas") {
      const pr = this.projects.find((x) => x.id === body.p_project_id);
      if (!pr || !(isOwner(pr.team_id) || this.workspaceAdmins.some((a) => a.project_id === pr.id && a.user_id === me))) return pgError(403, "42501", "not_area_admin");
      for (const a of body.p_areas as Record<string, unknown>[]) this.areas = [...this.areas.filter((x) => !(x.project_id === pr.id && x.key === a.key)), { ...a, project_id: pr.id, version: 1 }];
      return reply(200, { status: "ok", count: (body.p_areas as unknown[]).length });
    }
    if (u.pathname === "/rest/v1/rpc/save_project_tree") return pgError(403, "42501", "project_tree_read_only");
    if (u.pathname === "/rest/v1/project_workspaces" || u.pathname === "/rest/v1/project_workspace_revocations" || u.pathname === "/rest/v1/project_workspace_admins" || u.pathname === "/rest/v1/workspace_files" || (/workspace|^\/rest\/v1\/rpc\/(sync_(put|delete|rename)_file|append_work_event)$/.test(u.pathname) && u.pathname.startsWith("/rest/v1/rpc/"))) {
      if (this.workspacesMissing) return pgError(404, "PGRST205", "Could not find the table 'public.project_workspaces' in the schema cache");
      const projectOf = (id: unknown) => this.projects.find((x) => x.id === id);
      const memberOf = (id: unknown) => { const pr = projectOf(id); return pr ? isMember(pr.team_id) : false; };
      const ownerOf = (id: unknown) => { const pr = projectOf(id); return pr ? isOwner(pr.team_id) : false; };
      // Phase 6: the owner, or an editor the owner authorized as workspace admin (not revoked).
      const configures = (id: unknown) => {
        const pr = projectOf(id);
        if (!pr) return false;
        if (isOwner(pr.team_id)) return true;
        return this.workspaceAdmins.some((a) => a.project_id === pr.id && a.user_id === me)
          && this.members.some((m) => m.team_id === pr.team_id && m.user_id === me && m.role === "member")
          && !this.workspaceRevocations.some((r) => r.project_id === pr.id && r.user_id === me);
      };
      if (u.pathname === "/rest/v1/rpc/set_workspace_admin") {
        const pr = projectOf(body.p_project_id);
        if (!pr || !isOwner(pr.team_id)) return pgError(403, "42501", "not_team_owner");
        if (body.p_allowed === true) {
          if (!this.members.some((m) => m.team_id === pr.team_id && m.user_id === body.p_user_id && m.role === "member")) return pgError(400, "22023", "not_an_editor");
          if (!this.workspaceAdmins.some((a) => a.project_id === pr.id && a.user_id === body.p_user_id)) this.workspaceAdmins.push({ project_id: pr.id, user_id: String(body.p_user_id) });
        } else this.workspaceAdmins = this.workspaceAdmins.filter((a) => !(a.project_id === pr.id && a.user_id === body.p_user_id));
        return reply(200, true);
      }
      if (init.method === "GET" && u.pathname === "/rest/v1/project_workspaces") return reply(200, [...this.workspaces.values()].filter((w) => memberOf(w.project_id)));
      if (init.method === "GET" && u.pathname === "/rest/v1/project_workspace_admins") return reply(200, this.workspaceAdmins.filter((a) => memberOf(a.project_id)));
      if (init.method === "GET" && u.pathname === "/rest/v1/project_workspace_revocations") return reply(200, this.workspaceRevocations.filter((r) => memberOf(r.project_id)));
      if (u.pathname === "/rest/v1/rpc/set_project_workspace") {
        if (!configures(body.p_project_id)) return pgError(403, "42501", "not_team_owner");
        const managed = body.p_kind === "managed";
        const endpoint = managed ? null : String(body.p_endpoint ?? "").replace(/\/+$/, "");
        if (!managed && !/^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(endpoint!) && !/^http:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$/.test(endpoint!)) return pgError(400, "23514", "new row violates check constraint");
        const quota = Number(body.p_quota_bytes ?? this.workspaces.get(String(body.p_project_id))?.quota_bytes ?? 1073741824);
        if (quota < 1048576 || quota > 5368709120) return pgError(400, "23514", "new row violates check constraint");
        const old = this.workspaces.get(String(body.p_project_id));
        const row = {
          project_id: String(body.p_project_id), kind: String(body.p_kind), endpoint, quota_bytes: quota,
          retention_days: Number(body.p_retention_days ?? old?.retention_days ?? 30), cleanup_at_percent: Number(body.p_cleanup_at_percent ?? old?.cleanup_at_percent ?? 80),
          status: managed ? "ready" : old && old.endpoint === endpoint && old.kind === body.p_kind ? old.status : "provisioning", last_error: managed ? null : old?.last_error ?? null,
        };
        this.workspaces.set(row.project_id, row);
        for (const [k, t] of this.workspaceTickets) if (t.project_id === row.project_id && t.audience !== endpoint) this.workspaceTickets.delete(k);
        return reply(200, row);
      }
      if (u.pathname === "/rest/v1/rpc/set_project_workspace_status") {
        if (!configures(body.p_project_id)) return pgError(403, "42501", "not_team_owner");
        const w = this.workspaces.get(String(body.p_project_id));
        if (w) { w.status = String(body.p_status); w.last_error = (body.p_error as string | null) ?? null; }
        return reply(200, Boolean(w));
      }
      if (u.pathname === "/rest/v1/rpc/issue_workspace_ticket") {
        if (!memberOf(body.p_project_id)) return pgError(403, "42501", "not_project_member");
        if (this.workspaceRevocations.some((r) => r.project_id === body.p_project_id && r.user_id === me)) return pgError(403, "42501", "workspace_access_revoked");
        const w = this.workspaces.get(String(body.p_project_id));
        if (!w || w.status === "disabled" || w.kind !== "remote" || !w.endpoint) return pgError(404, "P0002", "no_workspace");
        const ticket = crypto.randomBytes(32).toString("hex");
        const expires = Date.now() + 15 * 60_000;
        this.workspaceTickets.set(ticket, { project_id: w.project_id, user_id: me, audience: w.endpoint, expires_at: expires });
        return reply(200, { ticket, endpoint: w.endpoint, expires_at: new Date(expires).toISOString() });
      }
      if (init.method === "GET" && u.pathname === "/rest/v1/workspace_files") {
        const pid = (u.searchParams.get("project_id") ?? "").replace(/^eq\./, "");
        return reply(200, this.workspaceFiles.filter((f) => f.project_id === pid && wsRole(f.project_id) !== null));
      }
      const blobsOf = (pid: unknown) => this.workspaceBlobs.filter((b) => b.project_id === pid);
      const used = (pid: unknown) => blobsOf(pid).reduce((n, b) => n + b.size, 0);
      const inUse = (pid: unknown, sha: string) => this.workspaceFiles.some((f) => f.project_id === pid && f.sha256 === sha);
      const release = (pid: unknown, sha: string) => {
        const b = this.workspaceBlobs.find((x) => x.project_id === pid && x.sha256 === sha);
        if (b && b.released_at === null && !inUse(pid, sha)) b.released_at = Date.now();
      };
      if (u.pathname === "/rest/v1/rpc/workspace_usage") {
        if (wsRole(body.p_project_id) === null) return pgError(403, "42501", memberOf(body.p_project_id) && this.workspaceRevocations.some((r) => r.project_id === body.p_project_id && r.user_id === me) ? "workspace_access_revoked" : "not_project_member");
        const w = this.workspaces.get(String(body.p_project_id))!;
        const all = used(body.p_project_id);
        const current = blobsOf(body.p_project_id).filter((b) => inUse(b.project_id, b.sha256)).reduce((n, b) => n + b.size, 0);
        const percent = Math.round((1000 * all) / Math.max(w.quota_bytes, 1)) / 10;
        const cloud = this.workspaceBlobs.reduce((n, b) => n + b.size, 0);
        return reply(200, {
          quota_bytes: w.quota_bytes, used_bytes: all, current_bytes: current, history_bytes: all - current, files: this.workspaceFiles.filter((f) => f.project_id === body.p_project_id).length,
          percent, retention_days: w.retention_days, cleanup_at_percent: w.cleanup_at_percent,
          warning: all >= w.quota_bytes ? "full" : percent >= 95 ? "almost_full" : percent >= w.cleanup_at_percent ? "high" : null,
          cloud_used_bytes: cloud, cloud_total_bytes: this.workspaceLimits.total_bytes, cloud_warning: cloud >= this.workspaceLimits.total_bytes ? "full" : cloud >= this.workspaceLimits.total_bytes * 0.9 ? "almost_full" : null,
        });
      }
      if (u.pathname === "/rest/v1/rpc/begin_workspace_upload") {
        if (!wsWriter(body.p_project_id)) return pgError(403, "42501", "not_workspace_writer");
        const w = this.workspaces.get(String(body.p_project_id))!;
        if (w.kind !== "managed") return pgError(400, "22023", "not_managed");
        const size = Number(body.p_size);
        if (size > this.workspaceLimits.max_file_bytes) return reply(200, { status: "too_large", max_file_bytes: this.workspaceLimits.max_file_bytes });
        const b = this.workspaceBlobs.find((x) => x.project_id === body.p_project_id && x.sha256 === body.p_sha256);
        if (b?.state === "stored") return reply(200, { status: "exists" });
        if (b?.state === "pending") return reply(200, { status: "upload" });
        const others = blobsOf(body.p_project_id).filter((x) => x !== b).reduce((n, x) => n + x.size, 0);
        if (others + size > w.quota_bytes) return reply(200, { status: "full", used_bytes: others, quota_bytes: w.quota_bytes });
        if (this.workspaceBlobs.filter((x) => x !== b).reduce((n, x) => n + x.size, 0) + size > this.workspaceLimits.total_bytes) return reply(200, { status: "cloud_full" });
        if (b) Object.assign(b, { state: "pending", size, uploaded_by: me, created_at: Date.now(), released_at: null });
        else this.workspaceBlobs.push({ project_id: String(body.p_project_id), sha256: String(body.p_sha256), size, state: "pending", uploaded_by: me, created_at: Date.now(), released_at: null });
        return reply(200, { status: "upload" });
      }
      const appendEvent = (pid: string, opId: string, kind: string, f: { path?: string | null; from?: string | null; sha256?: string | null; base?: string | null; size?: number | null; info?: unknown }) => {
        const head = this.workspaceHeads.get(pid) ?? { seq: 0, oldest: 1 };
        head.seq++;
        this.workspaceHeads.set(pid, head);
        this.workspaceEvents.push({ project_id: pid, seq: head.seq, op_id: opId, kind, path: f.path ?? null, from_path: f.from ?? null, sha256: f.sha256 ?? null, base: f.base ?? null, size: f.size ?? null, info: f.info ?? null, actor: me, created_at: new Date().toISOString() });
        this.broadcasts.push({ topic: `teams:${pid}:briefs`, event: "workspace_changed", payload: { seq: head.seq } });
        return head.seq;
      };
      const opDone = (pid: string, opId: unknown) => this.workspaceEvents.find((e) => e.project_id === pid && e.op_id === opId);
      const badPath = (p: string) => !p || p.length > 400 || [...p].some((c) => c.charCodeAt(0) < 32 || c === "\\" || c === ":") || /(^|\/)\.{1,2}(\/|$)/.test(p) || /(^\/|\/$|\/\/)/.test(p) || p.split("/")[0]!.toLowerCase() === ".orqestra";
      const commitFile = (pid: string, opId: string, p: string, base: unknown, hash: unknown) => {
        if (!wsWriter(pid)) return pgError(403, "42501", "not_workspace_writer");
        if (badPath(p)) return pgError(400, "22023", "bad_workspace_path");
        if (builtinExclusion(p)) return pgError(400, "22023", "workspace_path_not_syncable");
        const b = this.workspaceBlobs.find((x) => x.project_id === pid && x.sha256 === hash);
        if (!b || b.state === "trash" || !this.storageObjects.has(`${pid}/blobs/${String(hash)}`)) return pgError(404, "P0002", "workspace_blob_missing");
        const current = this.workspaceFiles.find((f) => f.project_id === pid && f.path === p);
        if ((base === null && current) || (base !== null && current?.sha256 !== base)) return reply(200, { ok: false, current: current?.sha256 ?? null });
        if (this.workspaceFiles.some((f) => f.project_id === pid && (f.path.startsWith(`${p}/`) || p.startsWith(`${f.path}/`)))) return pgError(400, "22023", "workspace_path_clash");
        const before = current?.sha256 ?? null;
        if (current) Object.assign(current, { sha256: b.sha256, size: b.size, updated_by: me, updated_at: new Date().toISOString() });
        else this.workspaceFiles.push({ project_id: pid, path: p, sha256: b.sha256, size: b.size, updated_by: me, updated_at: new Date().toISOString() });
        b.state = "stored";
        b.released_at = null;
        if (before && before !== b.sha256) release(pid, before);
        return reply(200, { ok: true, seq: appendEvent(pid, opId, "file.put", { path: p, sha256: b.sha256, base: before, size: b.size }) });
      };
      const deleteFile = (pid: string, opId: string, p: string, base: unknown) => {
        if (!wsWriter(pid)) return pgError(403, "42501", "not_workspace_writer");
        const current = this.workspaceFiles.find((f) => f.project_id === pid && f.path === p);
        if (!current) return reply(200, { ok: true, seq: null });
        if (current.sha256 !== base) return reply(200, { ok: false, current: current.sha256 });
        this.workspaceFiles = this.workspaceFiles.filter((f) => f !== current);
        release(pid, current.sha256);
        return reply(200, { ok: true, seq: appendEvent(pid, opId, "file.delete", { path: p, base: current.sha256 }) });
      };
      if (u.pathname === "/rest/v1/rpc/commit_workspace_file") return commitFile(String(body.p_project_id), crypto.randomUUID(), String(body.p_path), body.p_base, body.p_sha256);
      if (u.pathname === "/rest/v1/rpc/delete_workspace_file") return deleteFile(String(body.p_project_id), crypto.randomUUID(), String(body.p_path), body.p_base);
      if (u.pathname === "/rest/v1/rpc/sync_put_file" || u.pathname === "/rest/v1/rpc/sync_delete_file" || u.pathname === "/rest/v1/rpc/sync_rename_file") {
        const pid = String(body.p_project_id);
        if (!wsWriter(pid)) return pgError(403, "42501", "not_workspace_writer");
        const done = opDone(pid, body.p_op_id);
        if (u.pathname.endsWith("sync_put_file")) {
          if (done) return done.kind === "file.put" && done.path === body.p_path && done.sha256 === body.p_sha256 ? reply(200, { ok: true, seq: done.seq, replayed: true }) : pgError(400, "22023", "workspace_op_reused");
          return commitFile(pid, String(body.p_op_id), String(body.p_path), body.p_base, body.p_sha256);
        }
        if (u.pathname.endsWith("sync_delete_file")) {
          if (done) return done.kind === "file.delete" && done.path === body.p_path ? reply(200, { ok: true, seq: done.seq, replayed: true }) : pgError(400, "22023", "workspace_op_reused");
          return deleteFile(pid, String(body.p_op_id), String(body.p_path), body.p_base);
        }
        const from = String(body.p_from);
        const to = String(body.p_to);
        if (badPath(from) || badPath(to) || builtinExclusion(from) || builtinExclusion(to) || from === to) return pgError(400, "22023", "workspace_path_not_syncable");
        if (done) return done.kind === "file.rename" && done.path === to && done.from_path === from ? reply(200, { ok: true, seq: done.seq, replayed: true }) : pgError(400, "22023", "workspace_op_reused");
        const current = this.workspaceFiles.find((f) => f.project_id === pid && f.path === from);
        if (!current || current.sha256 !== body.p_base) return reply(200, { ok: false, current: current?.sha256 ?? null, reason: "source_changed" });
        const target = this.workspaceFiles.find((f) => f.project_id === pid && f.path === to);
        if (target) return reply(200, { ok: false, current: target.sha256, reason: "target_exists" });
        if (this.workspaceFiles.some((f) => f.project_id === pid && f !== current && (f.path.startsWith(`${to}/`) || to.startsWith(`${f.path}/`)))) return pgError(400, "22023", "workspace_path_clash");
        Object.assign(current, { path: to, updated_by: me, updated_at: new Date().toISOString() });
        return reply(200, { ok: true, seq: appendEvent(pid, String(body.p_op_id), "file.rename", { path: to, from, sha256: current.sha256, base: current.sha256, size: current.size }) });
      }
      if (u.pathname === "/rest/v1/rpc/append_work_event") {
        const pid = String(body.p_project_id);
        const pr = projectOf(pid);
        const m = pr ? this.members.find((x) => x.team_id === pr.team_id && x.user_id === me) : undefined;
        if (!m) return pgError(403, "42501", "not_project_member");
        if (m.role === "viewer") return pgError(403, "42501", "project_read_only");
        const info = body.p_info as Record<string, unknown> | null;
        if (!["agent.activity", "task.progress", "review.status", "workspace.version"].includes(String(body.p_kind)) || !info || typeof info !== "object" || JSON.stringify(info).length > 1024) return pgError(400, "22023", "bad_work_event");
        const done = opDone(pid, body.p_op_id);
        if (done) return reply(200, { ok: true, seq: done.seq, replayed: true });
        return reply(200, { ok: true, seq: appendEvent(pid, String(body.p_op_id), String(body.p_kind), { info }) });
      }
      if (u.pathname === "/rest/v1/rpc/workspace_changes") {
        const pid = String(body.p_project_id);
        if (!memberOf(pid)) return pgError(403, "42501", "not_project_member");
        const files = wsRole(pid) !== null;
        const head = this.workspaceHeads.get(pid) ?? { seq: 0, oldest: 1 };
        const since = Number(body.p_since);
        if (!(since >= 0) || since > head.seq || (since < head.seq && since + 1 < head.oldest)) return reply(200, { head: head.seq, oldest: head.oldest, resync: true, files, events: [] });
        const limit = Math.max(1, Math.min(Number(body.p_limit ?? 500), 1000));
        const events = this.workspaceEvents.filter((e) => e.project_id === pid && e.seq > since && (files || !e.kind.startsWith("file."))).sort((a, b) => a.seq - b.seq).slice(0, limit)
          .map((e) => ({ seq: e.seq, op_id: e.op_id, kind: e.kind, path: e.path, from: e.from_path, sha256: e.sha256, base: e.base, size: e.size, info: e.info, actor: e.actor, at: e.created_at }));
        return reply(200, { head: head.seq, oldest: head.oldest, resync: false, files, events });
      }
      if (u.pathname === "/rest/v1/rpc/claim_workspace_cleanup") {
        if (!wsWriter(body.p_project_id)) return pgError(403, "42501", "not_workspace_writer");
        const w = this.workspaces.get(String(body.p_project_id))!;
        const now = Date.now();
        for (const b of blobsOf(body.p_project_id)) {
          if (b.state === "trash" || inUse(b.project_id, b.sha256)) continue;
          if ((b.state === "pending" && b.created_at < now - 86_400_000) || (b.released_at !== null && b.released_at < now - w.retention_days * 86_400_000)) b.state = "trash";
        }
        let live = blobsOf(body.p_project_id).filter((b) => b.state !== "trash").reduce((n, b) => n + b.size, 0);
        const need = Math.max(Number(body.p_need_bytes ?? 0), 0);
        if (live * 100 >= w.quota_bytes * w.cleanup_at_percent || live + need > w.quota_bytes) {
          const target = Math.min((w.quota_bytes * Math.max(w.cleanup_at_percent - 10, 0)) / 100, w.quota_bytes - need);
          for (const b of blobsOf(body.p_project_id).filter((x) => x.state === "stored" && x.released_at !== null && !inUse(x.project_id, x.sha256)).sort((x, y) => x.released_at! - y.released_at! || x.sha256.localeCompare(y.sha256))) {
            if (live <= target) break;
            b.state = "trash";
            live -= b.size;
          }
        }
        return reply(200, { names: blobsOf(body.p_project_id).filter((b) => b.state === "trash").map((b) => `${b.project_id}/blobs/${b.sha256}`).sort() });
      }
      if (u.pathname === "/rest/v1/rpc/finish_workspace_cleanup") {
        const before = this.workspaceBlobs.length;
        this.workspaceBlobs = this.workspaceBlobs.filter((b) => !(b.project_id === body.p_project_id && b.state === "trash" && (wsWriter(b.project_id) || b.uploaded_by === me) && !this.storageObjects.has(`${b.project_id}/blobs/${b.sha256}`)));
        return reply(200, before - this.workspaceBlobs.length);
      }
      if (u.pathname === "/rest/v1/rpc/claim_orphaned_workspace_blobs") {
        const orphans = this.workspaceBlobs.filter((b) => b.uploaded_by === me && !this.projects.some((x) => x.id === b.project_id));
        for (const b of orphans) b.state = "trash";
        return reply(200, { names: orphans.map((b) => `${b.project_id}/blobs/${b.sha256}`), projects: [...new Set(orphans.map((b) => b.project_id))] });
      }
      if (u.pathname === "/rest/v1/rpc/revoke_workspace_access" || u.pathname === "/rest/v1/rpc/restore_workspace_access") {
        if (!ownerOf(body.p_project_id)) return pgError(403, "42501", "not_team_owner");
        if (u.pathname.endsWith("revoke_workspace_access")) {
          if (body.p_user_id === me) return pgError(400, "22023", "cannot_revoke_self");
          if (!this.workspaceRevocations.some((r) => r.project_id === body.p_project_id && r.user_id === body.p_user_id)) this.workspaceRevocations.push({ project_id: String(body.p_project_id), user_id: String(body.p_user_id) });
          for (const [k, t] of this.workspaceTickets) if (t.project_id === body.p_project_id && t.user_id === body.p_user_id) this.workspaceTickets.delete(k);
        } else this.workspaceRevocations = this.workspaceRevocations.filter((r) => !(r.project_id === body.p_project_id && r.user_id === body.p_user_id));
        return reply(200, true);
      }
    }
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
      const wide = /project_id/.test(u.search);
      if (wide && this.linksMissing) return pgError(400, "42703", "column team_invitations.project_id does not exist");
      return reply(200, this.invites.filter((i) => isOwner(i.team_id)).map((i) => ({ id: i.id, team_id: i.team_id, email: i.email, expires_at: new Date(i.expires_at).toISOString(), redeemed_at: i.redeemed_at, revoked_at: i.revoked_at, ...(wide ? { project_id: i.project_id ?? null, max_uses: i.max_uses ?? 1, uses: i.uses ?? 0 } : {}) })));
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
    // Areas: the catalogue of named areas (members read).
    if (init.method === "GET" && u.pathname === "/rest/v1/project_areas") {
      return reply(200, this.areas.filter((a) => this.projects.some((p) => p.id === a.project_id && isMember(p.team_id))));
    }
    // Live Sync phase 3: the shared task register (members read; open entries only).
    if (init.method === "GET" && u.pathname === "/rest/v1/task_registry") {
      const memberOf = (projectId: string) => this.projects.some((p) => p.id === projectId && isMember(p.team_id));
      return reply(200, this.registry.filter((r) => memberOf(r.project_id) && ["planned", "waiting", "active"].includes(r.status) && Date.parse(r.expires_at) > Date.now()));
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
    if (u.pathname === "/rest/v1/project_configs") {
      const memberOf = (id: string) => this.projects.some((p) => p.id === id && isMember(p.team_id));
      if (init.method === "GET") return reply(200, this.projectConfigs.filter((c) => memberOf(c.project_id)));
      if (init.method === "POST" && memberOf(String(body.project_id))) {
        this.projectConfigs.push({ project_id: String(body.project_id), config: body.config });
        return reply(201, [{ project_id: body.project_id }]);
      }
      return pgError(403, "42501", 'new row violates row-level security policy for table "project_configs"');
    }
    if (init.method === "POST" && u.pathname === "/rest/v1/shared_projects") {
      const teamId = String(body.team_id);
      if (!isOwner(teamId)) return pgError(403, "42501", 'new row violates row-level security policy for table "shared_projects"');
      // A project without a repository (phase 6: files in 0rqestra Cloud or on a workspace server).
      const noRepo = body.repo_owner == null && body.repo_name == null;
      const repo_key = noRepo ? null : `github.com/${body.repo_owner}/${body.repo_name}`.toLowerCase();
      if (repo_key && this.projects.some((p) => p.team_id === teamId && p.repo_key === repo_key)) return pgError(409, "23505", "duplicate key value violates unique constraint");
      const row = { id: crypto.randomUUID(), team_id: teamId, name: String(body.name), repo_owner: noRepo ? null : String(body.repo_owner), repo_name: noRepo ? null : String(body.repo_name), repo_key };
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
    if (u.pathname === "/rest/v1/rpc/create_invite_link") {
      if (this.linksMissing) return pgError(404, "PGRST202", "Could not find the function public.create_invite_link in the schema cache");
      const project = this.projects.find((p) => p.id === body.p_project_id);
      if (!project || !isOwner(project.team_id)) return pgError(404, "P0002", "project_not_found");
      if (this.projects.filter((p) => p.team_id === project.team_id).length > 1) return pgError(403, "42501", "project_team_has_other_projects");
      const hours = Number(body.p_valid_hours ?? 72);
      const uses = Number(body.p_max_uses ?? 1);
      if (!(hours >= 1 && hours <= 168)) return pgError(400, "22023", "invalid_validity");
      if (!(uses >= 1 && uses <= 10)) return pgError(400, "22023", "invalid_uses");
      if (this.invites.filter((i) => i.team_id === project.team_id && i.project_id && !i.revoked_at && !i.redeemed_at && i.expires_at > this.now).length >= 20) return pgError(400, "54000", "too_many_links");
      const raw = crypto.randomBytes(12).toString("hex").toUpperCase();
      const inv = { id: crypto.randomUUID(), team_id: project.team_id, email: null, code: raw, expires_at: this.now + hours * 3600_000, redeemed_at: null, revoked_at: null, created_at: this.now, project_id: project.id, max_uses: uses, uses: 0 };
      this.invites.push(inv);
      return reply(200, [{ invitation_id: inv.id, code: raw.match(/.{6}/g)!.join("-"), project_id: project.id, expires_at: new Date(inv.expires_at).toISOString(), max_uses: uses }]);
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
      if (!inv.project_id && inv.email !== myEmail) return pgError(403, "42501", "invite_wrong_email");
      if (this.members.some((m) => m.team_id === inv.team_id && m.user_id === me)) return pgError(409, "23505", "already_member");
      this.members.push({ team_id: inv.team_id, user_id: me, email: myEmail, role: "member" });
      inv.uses = (inv.uses ?? 0) + 1;
      if (!inv.project_id || inv.uses >= (inv.max_uses ?? 1)) inv.redeemed_at = new Date(this.now).toISOString();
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
    if (this.avatarsMissing && /\/rpc\/(set_my_avatar|get_avatars)$/.test(u.pathname)) return pgError(404, "PGRST202", "Could not find the function public.set_my_avatar in the schema cache");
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

  // What Google sends back to the app after the person chose an account: a one-time code bound to the challenge. An
  // existing account with the same confirmed address is the same user (Supabase links a verified Google address).
  readonly oauthCodes = new Map<string, { email: string; challenge: string }>();
  googleCode(email: string, challenge: string): string {
    if (!this.users.has(email)) this.users.set(email, crypto.randomUUID());
    this.confirmed.add(email);
    const code = crypto.randomUUID();
    this.oauthCodes.set(code, { email, challenge });
    return code;
  }

  private issue(userId: string, email: string) {
    const access = crypto.randomUUID();
    const refresh = crypto.randomUUID();
    this.tokens.set(access, { userId });
    this.refreshTokens.set(refresh, userId);
    const name = this.meta.get(email);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: "bearer", user: { id: userId, email, user_metadata: name ? { display_name: name } : {} } };
  }
}
