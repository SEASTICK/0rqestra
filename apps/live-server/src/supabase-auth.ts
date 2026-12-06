import { isUuid, type Role } from "./protocol.js";

// Verifies a 0rqestra session and reads project access through Supabase itself, with the user's own
// token. The server holds no secret key: Supabase Auth checks the token's signature and session, and
// the project's row-level security decides what that user may see (only members see a shared
// project or its team's members), exactly as for the app.

export type AuthErrorCode = "invalid_session" | "session_expired" | "auth_unavailable";

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface VerifiedSession {
  userId: string;
  // Milliseconds since the epoch: when the access token stops being valid.
  expiresAt: number;
}

export interface Verifier {
  // Throws AuthError.
  verify(token: string): Promise<VerifiedSession>;
  // The caller's role in the shared project, or null when they are not a member (or it does not
  // exist). Throws AuthError when the token no longer works or Supabase cannot answer.
  projectRole(token: string, userId: string, projectId: string): Promise<Role | null>;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; text: () => Promise<string> }>;

const TIMEOUT_MS = 8_000;

// Reads a JWT's claims without trusting them. Only used to reject an expired token early and, after
// Supabase has accepted the token, to learn when it expires.
export function readClaims(token: string): { sub?: string; exp?: number; iss?: string } {
  const part = token.split(".")[1];
  if (!part) return {};
  try {
    const c = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
    return { ...(typeof c.sub === "string" ? { sub: c.sub } : {}), ...(typeof c.exp === "number" ? { exp: c.exp } : {}), ...(typeof c.iss === "string" ? { iss: c.iss } : {}) };
  } catch {
    return {};
  }
}

function parse(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { rows: v };
  } catch {
    return {};
  }
}

function refused(status: number, body: Record<string, unknown>): AuthError {
  const text = `${String(body.error_code ?? "")} ${String(body.code ?? "")} ${String(body.msg ?? "")} ${String(body.message ?? "")}`.toLowerCase();
  if (text.includes("expired")) return new AuthError("session_expired", "The session has expired.");
  return new AuthError("invalid_session", `Supabase refused the session (${status}).`);
}

export function supabaseVerifier(opts: { url: string; publishableKey: string; fetch?: FetchLike; now?: () => number }): Verifier {
  const base = opts.url.replace(/\/+$/, "");
  const now = opts.now ?? Date.now;
  const fetchImpl: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));

  async function get(path: string, token: string): Promise<{ status: number; body: Record<string, unknown> }> {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: "GET",
        headers: { apikey: opts.publishableKey, Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AuthError("auth_unavailable", "Supabase could not be reached.");
    }
    const body = parse(await response.text());
    if (response.status === 401 || response.status === 403) throw refused(response.status, body);
    if (response.status >= 400) throw new AuthError("auth_unavailable", `Supabase answered ${response.status}.`);
    return { status: response.status, body };
  }

  return {
    async verify(token) {
      const claims = readClaims(token);
      if (typeof claims.exp === "number" && claims.exp * 1000 <= now()) throw new AuthError("session_expired", "The session has expired.");
      // A token issued by another Supabase project (the other environment's app) is refused at once. Supabase Auth
      // would refuse it too (it checks the signature); this only saves the call and says why.
      if (claims.iss !== undefined && claims.iss.replace(/\/+$/, "") !== `${base}/auth/v1`) throw new AuthError("invalid_session", "The session belongs to another Orqestra environment.");
      const { body } = await get("/auth/v1/user", token);
      const id = body.id;
      if (!isUuid(id)) throw new AuthError("invalid_session", "Supabase did not return a user.");
      // The token was accepted by Supabase, so its claims can now be used.
      if (claims.sub !== undefined && claims.sub !== id) throw new AuthError("invalid_session", "The token does not match its user.");
      const expiresAt = typeof claims.exp === "number" ? claims.exp * 1000 : now() + 60_000;
      return { userId: id, expiresAt };
    },

    async projectRole(token, userId, projectId) {
      if (!isUuid(projectId) || !isUuid(userId)) return null;
      const project = await get(`/rest/v1/shared_projects?id=eq.${projectId}&select=team_id`, token);
      const projectRows = Array.isArray(project.body.rows) ? (project.body.rows as Record<string, unknown>[]) : [];
      const teamId = projectRows[0]?.team_id;
      if (!isUuid(teamId)) return null;
      const member = await get(`/rest/v1/team_members?team_id=eq.${teamId}&user_id=eq.${userId}&select=role`, token);
      const memberRows = Array.isArray(member.body.rows) ? (member.body.rows as Record<string, unknown>[]) : [];
      const role = memberRows[0]?.role;
      return role === "owner" || role === "member" || role === "viewer" ? role : null;
    },
  };
}
