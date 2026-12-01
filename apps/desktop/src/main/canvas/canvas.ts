import fs from "node:fs";
import path from "node:path";

// Canvas LMS (for example Chalmers' chalmers.instructure.com) through its REST API, with the person's own
// access token (Account → Settings → New access token). The token is sent only to that Canvas address,
// never to a file's storage host after a redirect, and it is kept encrypted on this computer (canvas-ipc).

export const DEFAULT_CANVAS = "https://chalmers.instructure.com";
export const MAX_PAGES = 20;
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

export interface CanvasCourse { id: number; name: string; code: string | null; term: string | null }
export interface CanvasItem {
  // "file:<id>" or "assignment:<id>"
  key: string;
  kind: "file" | "assignment";
  name: string;
  folder: string | null;
  size: number | null;
  updatedAt: string | null;
}

export type Fetch = (url: string, init?: { headers?: Record<string, string>; redirect?: "manual" | "follow" }) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

// "https://chalmers.instructure.com/" or "chalmers.instructure.com" → "https://chalmers.instructure.com".
export function canvasBase(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("Write your school's Canvas address, for example chalmers.instructure.com.");
  let text = raw.trim();
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("That is not a web address.");
  }
  if (url.protocol !== "https:") throw new Error("Canvas must be reached over https.");
  if (url.username || url.password) throw new Error("Write only the address, without a name or password.");
  return `https://${url.host.toLowerCase()}`;
}

export function validToken(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Paste the access token from Canvas.");
  const token = raw.trim();
  if (!/^[A-Za-z0-9~_.-]{20,200}$/.test(token)) throw new Error("That does not look like a Canvas access token. Create one under Account → Settings → New access token.");
  return token;
}

// The next page from a Link header: <https://…&page=2>; rel="next".
export function nextLink(header: string | null, base: string): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (m && m[1]!.startsWith(`${base}/`)) return m[1]!;
  }
  return null;
}

// A name that is safe as one file name on Windows, macOS and Linux.
export function safeName(raw: string, fallback = "file"): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what must go
  const name = raw.normalize("NFC").replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "").replace(/[. ]+$/, "").slice(0, 120);
  if (!name || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) return fallback;
  return name;
}

// Canvas HTML (an assignment's description) as plain readable text with paragraphs and list items.
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n- ")
    .replace(/<\s*\/\s*(p|div|h[1-6]|li|tr|ul|ol)\s*>/gi, "\n")
    .replace(/<\s*h([1-6])[^>]*>/gi, (_, n: string) => `\n${"#".repeat(Number(n))} `)
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export class CanvasClient {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchFn: Fetch = fetch as unknown as Fetch) {}

  private async get(url: string): Promise<{ data: unknown; next: string | null }> {
    if (!url.startsWith(`${this.base}/`)) throw new Error("Refused a Canvas address outside your school's Canvas.");
    const res = await this.fetchFn(url, { headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" } }).catch(() => {
      throw new Error(`Could not reach Canvas at ${this.base}. Check the address and your internet connection.`);
    });
    if (res.status === 401) throw new Error("Canvas did not accept the access token. Create a new one under Account → Settings and connect again.");
    if (res.status === 403) throw Object.assign(new Error("Canvas does not let you see this."), { forbidden: true });
    if (!res.ok) throw new Error(`Canvas answered ${res.status}.`);
    return { data: await res.json(), next: nextLink(res.headers.get("link"), this.base) };
  }

  private async all(first: string): Promise<unknown[]> {
    const out: unknown[] = [];
    let url: string | null = first;
    for (let page = 0; url && page < MAX_PAGES; page += 1) {
      const { data, next } = await this.get(url);
      if (Array.isArray(data)) out.push(...data);
      url = next;
    }
    return out;
  }

  async me(): Promise<{ name: string }> {
    const { data } = await this.get(`${this.base}/api/v1/users/self`);
    const v = (data ?? {}) as { name?: unknown; short_name?: unknown };
    return { name: String(v.short_name || v.name || "you").slice(0, 80) };
  }

  async courses(): Promise<CanvasCourse[]> {
    const rows = await this.all(`${this.base}/api/v1/courses?enrollment_state=active&include[]=term&per_page=100`);
    return rows.flatMap((r) => {
      const c = r as { id?: unknown; name?: unknown; course_code?: unknown; term?: { name?: unknown } | null; access_restricted_by_date?: unknown };
      if (typeof c.id !== "number" || typeof c.name !== "string" || c.access_restricted_by_date) return [];
      return [{ id: c.id, name: c.name.slice(0, 160), code: typeof c.course_code === "string" ? c.course_code.slice(0, 60) : null, term: typeof c.term?.name === "string" ? c.term.name.slice(0, 60) : null }];
    });
  }

  // A course's files (from Files, or from its modules when the Files page is closed to students) and its
  // assignments (their descriptions are saved as text).
  async items(courseId: unknown): Promise<CanvasItem[]> {
    if (typeof courseId !== "number" || !Number.isInteger(courseId) || courseId <= 0) throw new Error("Choose a course.");
    const files = new Map<number, CanvasItem>();
    const folders = new Map<number, string>();
    const addFile = (raw: unknown) => {
      const f = raw as { id?: unknown; display_name?: unknown; filename?: unknown; size?: unknown; updated_at?: unknown; folder_id?: unknown; locked_for_user?: unknown };
      if (typeof f.id !== "number" || f.locked_for_user === true) return;
      const name = typeof f.display_name === "string" ? f.display_name : typeof f.filename === "string" ? f.filename : `file-${f.id}`;
      files.set(f.id, { key: `file:${f.id}`, kind: "file", name: name.slice(0, 200), folder: typeof f.folder_id === "number" ? folders.get(f.folder_id) ?? null : null, size: typeof f.size === "number" ? f.size : null, updatedAt: typeof f.updated_at === "string" ? f.updated_at : null });
    };
    try {
      for (const raw of await this.all(`${this.base}/api/v1/courses/${courseId}/folders?per_page=100`)) {
        const d = raw as { id?: unknown; full_name?: unknown };
        if (typeof d.id === "number" && typeof d.full_name === "string") folders.set(d.id, d.full_name.replace(/^course files\/?/i, "") || null as unknown as string);
      }
      for (const raw of await this.all(`${this.base}/api/v1/courses/${courseId}/files?per_page=100&sort=name`)) addFile(raw);
    } catch (error) {
      if (!(error as { forbidden?: boolean }).forbidden) throw error;
    }
    // Files that are only reachable through the course's modules.
    try {
      for (const raw of await this.all(`${this.base}/api/v1/courses/${courseId}/modules?include[]=items&per_page=50`)) {
        const m = raw as { name?: unknown; items?: { type?: unknown; content_id?: unknown; url?: unknown }[] };
        for (const item of m.items ?? []) {
          if (item.type !== "File" || typeof item.content_id !== "number" || files.has(item.content_id) || typeof item.url !== "string") continue;
          try {
            const { data } = await this.get(item.url);
            addFile(data);
            const added = files.get(item.content_id);
            if (added && !added.folder && typeof m.name === "string") added.folder = m.name.slice(0, 120);
          } catch {
            /* a file the student cannot open */
          }
        }
      }
    } catch (error) {
      if (!(error as { forbidden?: boolean }).forbidden) throw error;
    }
    const out = [...files.values()];
    try {
      for (const raw of await this.all(`${this.base}/api/v1/courses/${courseId}/assignments?per_page=100&order_by=due_at`)) {
        const a = raw as { id?: unknown; name?: unknown; updated_at?: unknown; description?: unknown };
        if (typeof a.id !== "number" || typeof a.name !== "string") continue;
        out.push({ key: `assignment:${a.id}`, kind: "assignment", name: a.name.slice(0, 200), folder: "Assignments", size: typeof a.description === "string" ? a.description.length : 0, updatedAt: typeof a.updated_at === "string" ? a.updated_at : null });
      }
    } catch (error) {
      if (!(error as { forbidden?: boolean }).forbidden) throw error;
    }
    return out;
  }

  // Downloads the chosen items into `target`/<course>/, keeping Canvas' folders. Returns what was saved
  // (relative to target) and what could not be.
  async download(courseId: number, courseName: string, keys: string[], target: string, progress: (done: number, total: number, name: string) => void = () => {}): Promise<{ saved: string[]; failed: { name: string; why: string }[]; dir: string }> {
    const items = await this.items(courseId);
    const chosen = items.filter((i) => keys.includes(i.key));
    const dir = path.join(target, "canvas", safeName(courseName, `course-${courseId}`));
    fs.mkdirSync(dir, { recursive: true });
    const saved: string[] = [];
    const failed: { name: string; why: string }[] = [];
    let done = 0;
    for (const item of chosen) {
      progress(done, chosen.length, item.name);
      try {
        const sub = (item.folder ?? "").split("/").filter(Boolean).map((p) => safeName(p, "folder")).slice(0, 4);
        const folder = path.join(dir, ...sub);
        fs.mkdirSync(folder, { recursive: true });
        let file: string;
        let body: Buffer;
        if (item.kind === "assignment") {
          const { data } = await this.get(`${this.base}/api/v1/courses/${courseId}/assignments/${item.key.slice(11)}`);
          const a = data as { name?: string; description?: string | null; due_at?: string | null; points_possible?: number | null; html_url?: string };
          const text = [`# ${a.name ?? item.name}`, a.due_at ? `Due: ${a.due_at}` : null, typeof a.points_possible === "number" ? `Points: ${a.points_possible}` : null, a.html_url ? `Canvas: ${a.html_url}` : null, "", htmlToText(a.description ?? "") || "(No description in Canvas.)"].filter((l) => l !== null).join("\n");
          file = path.join(folder, `${safeName(item.name, "assignment")}.md`);
          body = Buffer.from(`${text}\n`, "utf8");
        } else {
          if (item.size && item.size > MAX_FILE_BYTES) throw new Error(`larger than ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB`);
          const { data } = await this.get(`${this.base}/api/v1/files/${item.key.slice(5)}`);
          const url = (data as { url?: unknown }).url;
          if (typeof url !== "string" || !url) throw new Error("Canvas gave no download link");
          body = await this.fetchFile(url);
          file = path.join(folder, safeName(item.name));
        }
        const rel = path.relative(target, file);
        if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("unsafe name");
        fs.writeFileSync(file, body);
        saved.push(rel.replace(/\\/g, "/"));
      } catch (error) {
        failed.push({ name: item.name, why: error instanceof Error ? error.message : String(error) });
      }
      done += 1;
    }
    progress(done, chosen.length, "");
    return { saved, failed, dir };
  }

  // A file's bytes. The token goes only to the Canvas address; after a redirect to the file's storage
  // (another host), the request is made without it (the link itself carries the permission).
  private async fetchFile(first: string): Promise<Buffer> {
    let url = first;
    for (let hop = 0; hop < 6; hop += 1) {
      const own = url.startsWith(`${this.base}/`);
      if (!/^https:\/\//.test(url)) throw new Error("not an https link");
      const res = await this.fetchFn(url, { redirect: "manual", headers: own ? { Authorization: `Bearer ${this.token}` } : {} });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) throw new Error("a redirect without a target");
        url = new URL(location, url).toString();
        continue;
      }
      if (!res.ok) throw new Error(`download answered ${res.status}`);
      const length = Number(res.headers.get("content-length") ?? 0);
      if (length > MAX_FILE_BYTES) throw new Error("too large");
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_FILE_BYTES) throw new Error("too large");
      return buf;
    }
    throw new Error("too many redirects");
  }
}
