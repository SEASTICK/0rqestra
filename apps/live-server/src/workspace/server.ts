import http from "node:http";
import { isUuid, type Role } from "../protocol.js";
import { provisionProject, ProvisionError, type StorageProvisioner } from "./provision.js";
import { isOpId, MAX_FILE_BYTES, StoreError, type WorkspaceStore } from "./store.js";
import { TicketError, type TicketChecker } from "./tickets.js";

// The workspace server's HTTP API (one per managed deployment, or run by a project's owner).
//
//   GET    /healthz
//   POST   /v1/workspaces/<project>/provision      owner      {"quotaBytes": n}  (idempotent)
//   GET    /v1/workspaces/<project>                any member  quota, usage, your role
//   GET    /v1/workspaces/<project>/files          any member  every file with size and SHA-256
//   GET    /v1/workspaces/<project>/files/<path>   any member  the file (ETag: its SHA-256)
//   PUT    /v1/workspaces/<project>/files/<path>   owner/member  If-Match: <sha> | If-None-Match: *
//   DELETE /v1/workspaces/<project>/files/<path>   owner/member  If-Match: <sha>
//   GET    /v1/workspaces/<project>/events?since=n any member  the journal after version n (phase 4)
//   POST   /v1/workspaces/<project>/rename         owner/member  {"from", "to", "base", "opId"} (phase 4)
//   GET    /v1/workspaces/<project>/versions/<sha> any member  an earlier version by its SHA-256 (phase 6)
//
// PUT and DELETE may carry "X-Op-Id: <uuid>", the client's id for the operation: retrying it returns
// what the first attempt did (phase 4). Paths the built-in sync rules refuse are never stored.
//
// Every request carries "Authorization: Workspace <ticket>": the member's own ticket for this project
// and this server (tickets.ts). Viewers read only. Behind the TLS proxy only HTTPS requests are taken
// (X-Forwarded-Proto); the server itself listens on 127.0.0.1. Tickets are never logged.

export interface WorkspaceServerOptions {
  store: WorkspaceStore;
  tickets: TicketChecker;
  storage: StorageProvisioner;
  defaultQuotaBytes: number;
  maxQuotaBytes: number;
  // Only for tests and a local trial: accept plain HTTP.
  allowInsecure?: boolean;
  log?: (line: string) => void;
}

const WRITE: Role[] = ["owner", "member"];

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(text);
}

function readBody(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new HttpError(413, "too_large", `A file may be at most ${MAX_FILE_BYTES} bytes.`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const tag = (raw: string | string[] | undefined): string | null => {
  const v = Array.isArray(raw) ? raw[0] : raw;
  const m = typeof v === "string" ? /^\s*"?([0-9a-f]{64})"?\s*$/.exec(v) : null;
  return m ? m[1]! : null;
};

export function createWorkspaceServer(o: WorkspaceServerOptions): http.Server {
  const log = o.log ?? (() => undefined);
  const access = async (req: http.IncomingMessage, projectId: string, need: "read" | "write" | "owner") => {
    const auth = req.headers.authorization ?? "";
    const m = /^Workspace ([0-9a-f]{64})$/.exec(auth);
    if (!m) throw new HttpError(401, "unauthorized", "A workspace ticket is needed.");
    let a;
    try {
      a = await o.tickets.check(m[1]!, projectId);
    } catch (error) {
      if (error instanceof TicketError && error.code === "unavailable") throw new HttpError(503, "auth_unavailable", "Access cannot be checked right now. Try again shortly.");
      throw new HttpError(401, "unauthorized", "Your access to this workspace has ended or the ticket is not valid.");
    }
    // "owner": configuring the workspace, for the owner or an admin the owner authorized (phase 6).
    if (need === "owner" && a.role !== "owner" && !a.canConfigure) throw new HttpError(403, "forbidden", "Only the project's owner or a workspace admin can do that.");
    if (need === "write" && !WRITE.includes(a.role)) throw new HttpError(403, "forbidden", "Viewers can read the workspace but not change it.");
    return a;
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://workspace.local");
    if (url.pathname === "/healthz") return send(res, 200, { ok: true });
    if (!o.allowInsecure && req.headers["x-forwarded-proto"] !== "https") throw new HttpError(400, "https_required", "Connect over HTTPS.");
    const m = /^\/v1\/workspaces\/([^/]+)(\/provision|\/events|\/rename|\/versions\/[0-9a-f]{64}|\/files(?:\/(.*))?)?$/.exec(url.pathname);
    if (!m || !isUuid(m[1])) throw new HttpError(404, "not_found", "Not found.");
    const projectId = m[1]!.toLowerCase();
    const sub = m[2] ?? "";
    if (sub === "/provision" && req.method === "POST") {
      const who = await access(req, projectId, "owner");
      let body: Record<string, unknown>;
      try {
        body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}") as Record<string, unknown>;
      } catch {
        throw new HttpError(400, "bad_request", "Send JSON.");
      }
      const asked = Number(body.quotaBytes ?? o.defaultQuotaBytes);
      if (!Number.isFinite(asked) || asked < 1024 * 1024) throw new HttpError(400, "bad_quota", "The quota must be at least 1 MB.");
      const quota = Math.min(Math.floor(asked), o.maxQuotaBytes);
      const r = await provisionProject(o.storage, o.store, projectId, quota);
      log(`provision project=${projectId} by=${who.userId} created=${r.created} quota=${quota}`);
      return send(res, r.created ? 201 : 200, { ...r.info, created: r.created, storage: { kind: r.storage.kind, ready: r.storage.ready } });
    }
    if (sub === "" && req.method === "GET") {
      const who = await access(req, projectId, "read");
      return send(res, 200, { ...o.store.project(projectId), role: who.role });
    }
    if (sub === "/events" && req.method === "GET") {
      await access(req, projectId, "read");
      const since = Number(url.searchParams.get("since") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "500");
      if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new HttpError(400, "bad_request", "since and limit must be whole numbers.");
      return send(res, 200, o.store.changes(projectId, since, limit));
    }
    if (sub === "/rename" && req.method === "POST") {
      const who = await access(req, projectId, "write");
      let body: Record<string, unknown>;
      try {
        body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}") as Record<string, unknown>;
      } catch {
        throw new HttpError(400, "bad_request", "Send JSON.");
      }
      const base = typeof body.base === "string" && /^[0-9a-f]{64}$/.test(body.base) ? body.base : null;
      if (!base) throw new HttpError(428, "precondition_required", "Send base, the version you are moving.");
      const entry = await o.store.rename(projectId, body.from, body.to, base, who.userId, isOpId(body.opId) ? body.opId : null);
      return send(res, 200, entry, { ETag: `"${entry.sha256}"` });
    }
    if (sub.startsWith("/versions/") && req.method === "GET") {
      await access(req, projectId, "read");
      const data = o.store.readVersion(projectId, sub.slice("/versions/".length));
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(data.length), ETag: `"${sub.slice("/versions/".length)}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return res.end(data);
    }
    if (sub === "/files" && req.method === "GET") {
      await access(req, projectId, "read");
      return send(res, 200, { files: o.store.list(projectId) });
    }
    if (sub.startsWith("/files/")) {
      let rel: string;
      try {
        rel = decodeURIComponent(m[3] ?? "");
      } catch {
        throw new HttpError(400, "bad_path", "Refused path.");
      }
      if (req.method === "GET") {
        await access(req, projectId, "read");
        const { data, entry } = o.store.read(projectId, rel);
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(data.length), ETag: `"${entry.sha256}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        return res.end(data);
      }
      if (req.method === "PUT") {
        const who = await access(req, projectId, "write");
        const ifMatch = tag(req.headers["if-match"]);
        const fresh = req.headers["if-none-match"] === "*";
        if (!ifMatch && !fresh) throw new HttpError(428, "precondition_required", "Send If-Match with the version you changed, or If-None-Match: * for a new file.");
        const data = await readBody(req, MAX_FILE_BYTES);
        const opId = isOpId(req.headers["x-op-id"]) ? (req.headers["x-op-id"] as string) : null;
        const entry = await o.store.write(projectId, rel, data, fresh ? null : ifMatch, who.userId, opId);
        return send(res, 200, entry, { ETag: `"${entry.sha256}"` });
      }
      if (req.method === "DELETE") {
        const who = await access(req, projectId, "write");
        const ifMatch = tag(req.headers["if-match"]);
        if (!ifMatch) throw new HttpError(428, "precondition_required", "Send If-Match with the version you are removing.");
        const opId = isOpId(req.headers["x-op-id"]) ? (req.headers["x-op-id"] as string) : null;
        const r = await o.store.remove(projectId, rel, ifMatch, who.userId, opId);
        res.writeHead(204, { "Cache-Control": "no-store", "X-Workspace-Version": String(r.seq) });
        return res.end();
      }
    }
    throw new HttpError(405, "method_not_allowed", "Not allowed.");
  };

  return http.createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (res.headersSent) return res.destroy();
      if (error instanceof HttpError) return send(res, error.status, { error: error.code, message: error.message, ...error.extra });
      if (error instanceof StoreError) {
        const status = { not_found: 404, no_workspace: 404, bad_path: 400, conflict: 409, quota: 507, too_large: 413, too_many: 507 }[error.code];
        if (error.code === "conflict") {
          // The writer gets the current version, to compare and decide.
          const rel = (() => { try { return decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname.split("/files/")[1] ?? ""); } catch { return ""; } })();
          const projectId = new URL(req.url ?? "/", "http://x").pathname.split("/")[3] ?? "";
          let current: string | null = null;
          try { current = o.store.list(projectId).find((f) => f.path === rel)?.sha256 ?? null; } catch { /* none */ }
          return send(res, status, { error: error.code, message: error.message, current });
        }
        return send(res, status, { error: error.code, message: error.message });
      }
      if (error instanceof ProvisionError) return send(res, error.retryable ? 503 : 502, { error: "provision_failed", message: error.message, retryable: error.retryable });
      log(`error ${req.method} ${(req.url ?? "").split("?")[0]}: ${error instanceof Error ? error.message : String(error)}`);
      return send(res, 500, { error: "internal", message: "Something went wrong on the workspace server." });
    });
  });
}
