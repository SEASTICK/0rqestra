import type { TeamsConfig } from "./teams-config";

// A small client for the parts of Supabase that Teams uses: Auth (email one-time code, refresh,
// sign-out) and the Data API (tables and database functions). It follows the HTTP API that
// supabase-js uses: the publishable key goes in the apikey header only, and a signed-in request
// carries the user's access token as "Authorization: Bearer". It runs in the main process only, so
// tokens never reach the window.

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  // Binary answers (Storage downloads).
  arrayBuffer?: () => Promise<ArrayBuffer>;
}>;

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  // Milliseconds since the epoch.
  expiresAt: number;
  // displayName comes from the account's profile (user metadata), set when the account is created.
  user: { id: string; email: string; displayName: string | null };
}

export class SupabaseError extends Error {
  constructor(
    message: string,
    readonly status: number,
    // Supabase's own code: an Auth error_code, a Postgres SQLSTATE, or our function's message code.
    readonly code: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 20_000;

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorFrom(status: number, body: unknown): SupabaseError {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  // Data API (PostgREST): { code, message, details, hint }. Auth: { error_code, msg } or { error, error_description }.
  const message = str(b.message) || str(b.msg) || str(b.error_description) || str(b.error) || `Supabase answered ${status}.`;
  const code = str(b.error_code) || (typeof b.code === "string" ? b.code : "") || str(b.error) || String(status);
  return new SupabaseError(message, status, code);
}

export function sessionFrom(body: unknown, now: number): AuthSession {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const user = (b.user && typeof b.user === "object" ? b.user : {}) as Record<string, unknown>;
  if (typeof b.access_token !== "string" || typeof b.refresh_token !== "string" || typeof user.id !== "string") {
    throw new SupabaseError("Supabase did not return a session.", 500, "no_session");
  }
  const expiresAt = typeof b.expires_at === "number" ? b.expires_at * 1000 : now + (typeof b.expires_in === "number" ? b.expires_in : 3600) * 1000;
  const meta = (user.user_metadata && typeof user.user_metadata === "object" ? user.user_metadata : {}) as Record<string, unknown>;
  const displayName = typeof meta.display_name === "string" && meta.display_name.trim() ? meta.display_name.trim().slice(0, 60) : null;
  return { accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt, user: { id: user.id, email: typeof user.email === "string" ? user.email : "", displayName } };
}

export class SupabaseApi {
  constructor(
    private readonly config: TeamsConfig,
    private readonly fetchImpl: FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  private async request(method: string, path: string, opts: { token?: string; body?: unknown; prefer?: string } = {}): Promise<unknown> {
    const headers: Record<string, string> = { apikey: this.config.publishableKey, Accept: "application/json" };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.prefer) headers.Prefer = opts.prefer;
    let response;
    try {
      response = await this.fetchImpl(`${this.config.url}${path}`, {
        method,
        headers,
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new SupabaseError("Could not reach the Teams server. Check the internet connection and try again.", 0, "network");
    }
    const body = parseJson(await response.text());
    if (!response.ok) throw errorFrom(response.status, body);
    return body;
  }

  // Sends a one-time code. Only createUser: true may create an account (with the display name in
  // its profile); otherwise Supabase refuses an unknown address with otp_disabled.
  async sendCode(email: string, opts: { createUser: boolean; displayName?: string; username?: string } = { createUser: false }): Promise<void> {
    const data = { ...(opts.displayName ? { display_name: opts.displayName } : {}), ...(opts.username ? { username: opts.username } : {}) };
    await this.request("POST", "/auth/v1/otp", {
      body: { email, create_user: opts.createUser, ...(opts.createUser && Object.keys(data).length ? { data } : {}) },
    });
  }

  // Whether the Auth server answers at all (used to tell "offline" apart from "signed out").
  async health(): Promise<void> {
    await this.request("GET", "/auth/v1/health");
  }

  // Saves the display name in the signed-in account's profile.
  async setDisplayName(token: string, displayName: string): Promise<void> {
    await this.request("PUT", "/auth/v1/user", { token, body: { data: { display_name: displayName } } });
  }

  // type "email": a code from sendCode or the code that confirms a new account (signUp,
  // resendSignupCode); Supabase checks both. "recovery": the code sent by sendPasswordReset.
  async verifyCode(email: string, token: string, type: "email" | "recovery" = "email"): Promise<AuthSession> {
    return sessionFrom(await this.request("POST", "/auth/v1/verify", { body: { type, email, token } }), this.now());
  }

  // Creates an account with a password. With "Confirm email" on (both projects), Supabase answers
  // without a session and emails a code that verifyCode checks; null then. With it off,
  // the session comes back at once.
  async signUp(email: string, password: string, data: Record<string, string>): Promise<AuthSession | null> {
    const body = await this.request("POST", "/auth/v1/signup", { body: { email, password, data } });
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    return typeof b.access_token === "string" ? sessionFrom(body, this.now()) : null;
  }

  // Sends the sign-up confirmation code again.
  async resendSignupCode(email: string): Promise<void> {
    await this.request("POST", "/auth/v1/resend", { body: { type: "signup", email } });
  }

  async signInWithPassword(email: string, password: string): Promise<AuthSession> {
    return sessionFrom(await this.request("POST", "/auth/v1/token?grant_type=password", { body: { email, password } }), this.now());
  }

  // Emails a password reset code (the "Reset password" template shows {{ .Token }}).
  async sendPasswordReset(email: string): Promise<void> {
    await this.request("POST", "/auth/v1/recover", { body: { email } });
  }

  async setPassword(token: string, password: string): Promise<void> {
    await this.request("PUT", "/auth/v1/user", { token, body: { password } });
  }

  async refresh(refreshToken: string): Promise<AuthSession> {
    return sessionFrom(await this.request("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: refreshToken } }), this.now());
  }

  // Ends this computer's session only.
  async signOut(accessToken: string): Promise<void> {
    await this.request("POST", "/auth/v1/logout?scope=local", { token: accessToken });
  }

  // ---- Storage (managed workspaces): the caller's session, under the bucket's storage policies ----

  private async storage(method: string, path: string, token: string, body?: Uint8Array | string, contentType?: string): Promise<{ status: number; data: Buffer }> {
    const headers: Record<string, string> = { apikey: this.config.publishableKey, Authorization: `Bearer ${token}` };
    if (contentType) headers["Content-Type"] = contentType;
    if (method === "POST") headers["x-upsert"] = "false";
    let response;
    try {
      response = await this.fetchImpl(`${this.config.url}/storage/v1${path}`, { method, headers, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(120_000) });
    } catch {
      throw new SupabaseError("Could not reach the Teams server. Check the internet connection and try again.", 0, "network");
    }
    const data = response.arrayBuffer ? Buffer.from(await response.arrayBuffer()) : Buffer.from(await response.text(), "utf8");
    return { status: response.status, data };
  }

  private static objectPath(name: string): string {
    return name.split("/").map(encodeURIComponent).join("/");
  }

  // Uploads an object; an object that already exists counts as uploaded (workspace contents are stored
  // by their SHA-256, so the same name always has the same content).
  async uploadObject(token: string, bucket: string, name: string, data: Buffer): Promise<void> {
    const r = await this.storage("POST", `/object/${bucket}/${SupabaseApi.objectPath(name)}`, token, new Uint8Array(data), "application/octet-stream");
    if (r.status < 300) return;
    const body = (parseJson(r.data.toString("utf8")) ?? {}) as Record<string, unknown>;
    if (r.status === 409 || /duplicate|already exists/i.test(String(body.error ?? body.message ?? ""))) return;
    throw errorFrom(r.status, body);
  }

  async downloadObject(token: string, bucket: string, name: string): Promise<Buffer> {
    const r = await this.storage("GET", `/object/authenticated/${bucket}/${SupabaseApi.objectPath(name)}`, token);
    if (r.status >= 300) throw errorFrom(r.status, parseJson(r.data.toString("utf8")));
    return r.data;
  }

  // Deletes objects; returns the names that were deleted (the storage policies decide which may go).
  async removeObjects(token: string, bucket: string, names: string[]): Promise<string[]> {
    if (!names.length) return [];
    const r = await this.storage("DELETE", `/object/${bucket}`, token, JSON.stringify({ prefixes: names }), "application/json");
    const body = parseJson(r.data.toString("utf8"));
    if (r.status >= 300) throw errorFrom(r.status, body);
    const rows = Array.isArray(body) ? body : [];
    return (rows as { name?: unknown }[]).map((x) => String(x.name ?? "")).filter(Boolean);
  }

  select<T>(token: string, table: string, query: string): Promise<T[]> {
    return this.request("GET", `/rest/v1/${table}?${query}`, { token }) as Promise<T[]>;
  }

  async insert<T>(token: string, table: string, row: Record<string, unknown>, select: string): Promise<T> {
    const rows = (await this.request("POST", `/rest/v1/${table}?select=${select}`, { token, body: row, prefer: "return=representation" })) as T[];
    if (!Array.isArray(rows) || rows.length !== 1) throw new SupabaseError("The row was not saved.", 403, "not_saved");
    return rows[0]!;
  }

  // Deletes the rows a query selects (row-level security decides which ones may go) and returns them.
  async remove<T>(token: string, table: string, query: string): Promise<T[]> {
    const rows = (await this.request("DELETE", `/rest/v1/${table}?${query}`, { token, prefer: "return=representation" })) as T[];
    return Array.isArray(rows) ? rows : [];
  }

  // A null token calls the function as an anonymous visitor (only username_available allows that).
  rpc<T>(token: string | null, fn: string, args: Record<string, unknown>): Promise<T> {
    return this.request("POST", `/rest/v1/rpc/${fn}`, { ...(token ? { token } : {}), body: args }) as Promise<T>;
  }
}
