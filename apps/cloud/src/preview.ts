import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { contentType, MAX_PREVIEW_BYTES, PREVIEW_HEADERS } from "../../desktop/src/main/preview/products";
import { safeRelativePath } from "../../desktop/src/main/team/plan";
import { inside } from "../../desktop/src/main/team/workspace";

// Previews of what a cloud run made, behind links that cannot be guessed and that run out:
// - files: a web page or report straight from the files (the same rules as the desktop app's preview: the page's own
//   files only, no other site, no forms, never through a link);
// - app: a server the run started in its container (npm run dev, python -m http.server), forwarded to while the run's
//   container is up. Only the worker can reach a container (each run's network is its own).
// In production every link gets its own origin (<token>.preview.<domain>), so one preview can never read another's
// cookies or storage; the prototype uses paths on one port (docs/molnkorning.md).

export type PreviewTarget = { kind: "files"; root: string } | { kind: "app"; host: string; port: number };

interface Link {
  target: PreviewTarget;
  expires: number;
}

const TOKEN = /^[a-f0-9]{32}$/;
// Request headers never passed on to a run's own server.
const DROP = new Set(["cookie", "authorization", "proxy-authorization", "x-forwarded-for", "forwarded"]);

export class PreviewServer {
  private readonly links = new Map<string, Link>();
  private server: http.Server | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  link(target: PreviewTarget, ttlMs = 60 * 60_000): string {
    const token = randomBytes(16).toString("hex");
    this.links.set(token, { target, expires: this.now() + ttlMs });
    return token;
  }

  revoke(token: string): void {
    this.links.delete(token);
  }

  // Ends every link to a run's container (when the run ends).
  revokeHost(host: string): void {
    for (const [t, l] of this.links) if (l.target.kind === "app" && l.target.host === host) this.links.delete(t);
  }

  async listen(host = "127.0.0.1", port = 0): Promise<number> {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((r) => this.server!.listen(port, host, r));
    return (this.server.address() as { port: number }).port;
  }

  async close(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const fail = (status: number, text: string): void => void res.writeHead(status, { ...PREVIEW_HEADERS, "content-type": "text/plain; charset=utf-8" }).end(`${text}\n`);
    const url = new URL(req.url ?? "/", "http://preview");
    const m = url.pathname.match(/^\/p\/([^/]+)(\/.*)?$/);
    if (!m || !TOKEN.test(m[1]!)) return fail(404, "Not found.");
    const link = this.links.get(m[1]!);
    if (!link || link.expires < this.now()) {
      this.links.delete(m[1]!);
      return fail(404, "This preview has ended.");
    }
    const rest = m[2] ?? "/";
    if (link.target.kind === "files") {
      if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Read only.");
      let rel: string;
      try {
        rel = decodeURIComponent(rest).replace(/^\/+/, "");
      } catch {
        return fail(400, "Bad path.");
      }
      if (rel === "" || rel.endsWith("/")) rel += "index.html";
      if (!safeRelativePath(rel)) return fail(404, "Not a project file.");
      try {
        const file = inside(link.target.root, rel);
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > MAX_PREVIEW_BYTES) return fail(404, "Not a project file.");
        res.writeHead(200, { ...PREVIEW_HEADERS, "content-type": contentType(rel), "content-length": st.size });
        if (req.method === "HEAD") return void res.end();
        fs.createReadStream(file).pipe(res);
      } catch {
        fail(404, "Not a project file.");
      }
      return;
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!DROP.has(k)) headers[k] = v;
    headers.host = `${link.target.host}:${link.target.port}`;
    const up = http.request({ host: link.target.host, port: link.target.port, method: req.method, path: `${rest}${url.search}`, headers, timeout: 30_000 }, (r) => {
      const out: http.OutgoingHttpHeaders = { ...r.headers };
      delete out["set-cookie"];
      res.writeHead(r.statusCode ?? 502, { ...out, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      r.pipe(res);
    });
    up.on("timeout", () => up.destroy());
    up.on("error", () => { if (!res.headersSent) fail(502, "The app is not answering."); else res.destroy(); });
    req.pipe(up);
  }
}
