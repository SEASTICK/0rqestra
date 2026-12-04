import { isUuid, type Role } from "../protocol.js";
import type { FetchLike } from "../supabase-auth.js";

// Checks a member's workspace ticket with Supabase (public.check_workspace_ticket, callable with the
// publishable key). The server holds no secret and never sees a member's Supabase session: the ticket
// is bound to one member, one project and this server's public address, and Supabase answers only
// while that member still has access. An answer may be reused for a few seconds (TTL), so removing a
// member or revoking their access takes effect within that time.

export interface TicketAccess { userId: string; role: Role; expiresAt: number; canConfigure?: boolean }

export class TicketError extends Error {
  constructor(readonly code: "unauthorized" | "unavailable", message: string) {
    super(message);
  }
}

export interface TicketChecker {
  check(ticket: string, projectId: string): Promise<TicketAccess>;
}

export function supabaseTickets(opts: { url: string; publishableKey: string; audience: string; fetch?: FetchLike; ttlMs?: number; now?: () => number }): TicketChecker {
  const base = opts.url.replace(/\/+$/, "");
  const audience = opts.audience.replace(/\/+$/, "");
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? 5_000;
  const fetchImpl = (opts.fetch ?? ((url, init) => fetch(url, init))) as (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; text: () => Promise<string> }>;
  const cache = new Map<string, { at: number; access: TicketAccess | null }>();
  return {
    async check(ticket, projectId) {
      if (!/^[0-9a-f]{64}$/.test(ticket) || !isUuid(projectId)) throw new TicketError("unauthorized", "A valid workspace ticket is needed.");
      const key = `${ticket}:${projectId}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < ttl) {
        if (!hit.access || hit.access.expiresAt <= now()) throw new TicketError("unauthorized", "The workspace ticket is not valid (any more).");
        return hit.access;
      }
      let response;
      try {
        response = await fetchImpl(`${base}/rest/v1/rpc/check_workspace_ticket`, {
          method: "POST",
          headers: { apikey: opts.publishableKey, Authorization: `Bearer ${opts.publishableKey}`, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ p_ticket: ticket, p_audience: audience, p_project_id: projectId }),
          signal: AbortSignal.timeout(8_000),
        });
      } catch {
        throw new TicketError("unavailable", "Supabase could not be reached.");
      }
      if (response.status >= 400) throw new TicketError("unavailable", `Supabase answered ${response.status}.`);
      let rows: unknown;
      try {
        rows = JSON.parse(await response.text());
      } catch {
        throw new TicketError("unavailable", "Supabase gave an unreadable answer.");
      }
      const row = Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined) : undefined;
      const role = row?.role;
      const expiresAt = typeof row?.expires_at === "string" ? Date.parse(row.expires_at) : NaN;
      const access = row && isUuid(row.user_id) && (role === "owner" || role === "member" || role === "viewer") && Number.isFinite(expiresAt) ? { userId: row.user_id as string, role: role as Role, expiresAt, canConfigure: role === "owner" || row.can_configure === true } : null;
      if (cache.size > 5_000) cache.clear();
      cache.set(key, { at: now(), access });
      if (!access || access.expiresAt <= now()) throw new TicketError("unauthorized", "The workspace ticket is not valid (any more).");
      return access;
    },
  };
}
