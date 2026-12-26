import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeRelativePath } from "../team/plan";
import { inside, listFiles } from "../team/workspace";
import { detectKind, type AppKind } from "../sandbox/app-kind";
import { builtExecutable } from "../sandbox/desktop-launch";

// Products are what the team builds in a project's folder: web pages, apps and reports.
// The tree shows each product as a
// node, and the preview shows it through the orqestra-preview scheme below. Nothing here runs the
// agents' code: the preview is an isolated frame in the window, with no Node.js, no keys and no network.

export const PREVIEW_SCHEME = "orqestra-preview";
export const MAX_PRODUCTS = 12;
export const MAX_PREVIEW_BYTES = 20_000_000;

export interface Product {
  id: string;
  folder: string;
  entry: string;
  name: string;
  // "web": plain pages, shown straight from the files. "app": a Node.js project (package.json with a
  // "dev" or "start" script) that runs in the sandbox (main/sandbox) and is shown while it runs.
  // "document": a Markdown, PDF or Word report. Binary reports have a text preview and open in their original app.
  kind: "web" | "app" | "document";
  files: string[];
  updatedAt: number;
  // For an app: what kind it is (sandbox/app-kind.ts), and why. The window may choose another.
  appKind?: AppKind;
  appKindReason?: string;
  // An app that is only in the project's cloud workspace: it runs on Orqestra's servers, never on this computer.
  cloudOnly?: boolean;
}

const depth = (file: string) => file.split("/").length;
const byDepth = (a: string, b: string) => depth(a) - depth(b) || a.localeCompare(b);
const folderOf = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
const within = (file: string, folder: string) => folder === "" || file.startsWith(`${folder}/`);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

export function titleOf(html: string): string | null {
  const match = /<title[^>]*>([\s\S]{1,300}?)<\/title>/i.exec(html.slice(0, 20_000));
  if (!match) return null;
  // A template's title ({% block title %}Padel{% endblock %}, {{ title }}, <%= title %>, ${title}) keeps only its plain
  // text; one that is nothing but template code gives no name, and the folder names the product instead.
  const text = match[1]!.replace(/\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}|<%[\s\S]*?%>|\$\{[^}]*\}/g, " ")
    .replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e: string) => ENTITIES[e] ?? "").replace(/\s+/g, " ").trim()
    .replace(/^[\s·|•–—:-]+|[\s·|•–—:-]+$/g, "");
  return text ? text.slice(0, 60) : null;
}

// A package.json that the sandbox can start: it has a "dev" or "start" script.
function runnableApp(root: string, rel: string): { name: string | null } | null {
  try {
    const value = JSON.parse(fs.readFileSync(inside(root, rel), "utf8")) as { name?: unknown; scripts?: Record<string, unknown> };
    const scripts = value && typeof value.scripts === "object" && value.scripts ? value.scripts : {};
    if (!["dev", "start"].some((k) => typeof scripts[k] === "string" && (scripts[k] as string).trim())) return null;
    return { name: typeof value.name === "string" && value.name.trim() ? value.name.trim().slice(0, 60) : null };
  } catch {
    return null;
  }
}

const INPUT_FOLDERS = /^(canvas|sources?|notes|references?|refs|material|materials|kursmaterial|underlag|downloads?|node_modules|\.git|\.orqestra)$/i;

export function findProducts(root: string): Product[] {
  const files = listFiles(root, 500);
  const chosen: { folder: string; entry: string; kind: "web" | "app" | "document"; appName: string | null }[] = [];
  // Apps first: a page inside an app's folder (such as a Vite index.html) is part of that app.
  for (const pkg of files.filter((f) => f.split("/").pop() === "package.json").sort(byDepth)) {
    const folder = folderOf(pkg);
    if (chosen.some((c) => within(pkg, c.folder))) continue;
    const app = runnableApp(root, pkg);
    if (!app) continue;
    const page = files.find((f) => f === (folder ? `${folder}/index.html` : "index.html"));
    chosen.push({ folder, entry: page ?? pkg, kind: "app", appName: app.name });
    if (chosen.length >= MAX_PRODUCTS) break;
  }
  // A program the team built, with no package.json (a desktop app to launch on this computer).
  const exe = builtExecutable(files, process.platform, true);
  if (exe && chosen.length < MAX_PRODUCTS && !chosen.some((c) => within(exe, c.folder))) {
    const parts = exe.split("/");
    const folder = parts.slice(0, parts.findIndex((p) => /^(dist|release|out|build|bin)$/i.test(p))).join("/");
    chosen.push({ folder, entry: exe, kind: "app", appName: path.basename(exe, path.extname(exe)) });
  }
  const html = files.filter((f) => /\.html?$/i.test(f)).sort(byDepth);
  let entries = html.filter((f) => /^index\.html?$/i.test(f.split("/").pop()!));
  if (!entries.length && html.length) entries = [html[0]!];
  for (const entry of entries) {
    if (chosen.length >= MAX_PRODUCTS) break;
    const folder = folderOf(entry);
    // A page inside another product's folder is part of that product.
    if (chosen.some((c) => within(entry, c.folder))) continue;
    // A page folder that holds an app folder: the app is its own product, the page stays a page.
    chosen.push({ folder, entry, kind: "web", appName: null });
  }
  // Documents: reports in Markdown, PDF or Word, grouped by folder with a stable product id.
  // Folders of material the team reads (canvas/, sources/, notes/ …) are inputs, not products.
  const byFolder = new Map<string, string[]>();
  for (const f of files.filter((x) => /\.(md|pdf|docx)$/i.test(x))) {
    const folder = folderOf(f);
    const report = /\.(pdf|docx)$/i.test(f) || /(rapport|report|document|dokument|essay|uppsats)/i.test(path.basename(f));
    if ((!folder && !report) || INPUT_FOLDERS.test(folder.split("/")[0]!) || (!report && chosen.some(c => within(f, c.folder)))) continue;
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), f]);
  }
  for (const [folder, mds] of [...byFolder].sort((a, b) => depth(a[0]) - depth(b[0]))) {
    if (chosen.length >= MAX_PRODUCTS) break;
    if (chosen.some((c) => c.kind === "document" && c.folder && within(folder + "/", c.folder))) continue;
    const mtime = (rel: string) => { try { return fs.statSync(inside(root, rel)).mtimeMs; } catch { return 0; } };
    const canonical = /(^|\/)(rapport|report|index|main|document|dokument|essay|uppsats)\.md$/i;
    const source = mds.filter(m => /\.md$/i.test(m)).sort((a,b) => Number(canonical.test(b)) - Number(canonical.test(a)) || a.localeCompare(b))[0];
    const candidates = [...(source ? [source] : []), ...mds.filter(m => !/\.md$/i.test(m))];
    const entry = candidates.sort((a,b) => mtime(b) - mtime(a) || Number(/\.md$/i.test(b)) - Number(/\.md$/i.test(a)) || a.localeCompare(b))[0]!;
    chosen.push({ folder, entry, kind: "document", appName: null });
  }
  return chosen.map(({ folder, entry, kind, appName }) => {
    const own = files.filter((f) => within(f, folder) && !chosen.some((c) => c.folder !== folder && c.folder.length > folder.length && within(f, c.folder)));
    let updatedAt = 0;
    for (const f of own) {
      try {
        updatedAt = Math.max(updatedAt, fs.statSync(path.join(root, ...f.split("/"))).mtimeMs);
      } catch {
        // A file that disappeared meanwhile does not count.
      }
    }
    let name: string | null = null;
    if (kind === "document" && /\.md$/i.test(entry)) {
      try {
        name = /^#\s+(.+)$/m.exec(fs.readFileSync(inside(root, entry), "utf8").slice(0, 20_000))?.[1]?.trim().slice(0, 60) ?? null;
      } catch {
        name = null;
      }
    } else if (entry.endsWith(".html") || entry.endsWith(".htm")) {
      try {
        name = titleOf(fs.readFileSync(inside(root, entry), "utf8"));
      } catch {
        name = null;
      }
    }
    let kindInfo: { appKind?: AppKind; appKindReason?: string } = {};
    if (kind === "app") {
      const rel = (f: string) => (folder ? f.slice(folder.length + 1) : f);
      const read = (r: string) => { try { const full = inside(root, folder ? `${folder}/${r}` : r); return fs.statSync(full).size < 400_000 ? fs.readFileSync(full, "utf8") : null; } catch { return null; } };
      let pkg: unknown;
      try { pkg = entry.endsWith(".exe") || entry.endsWith(".AppImage") ? null : JSON.parse(read("package.json") ?? "null"); } catch { pkg = null; }
      const guess = detectKind({ packageJson: pkg, files: own.map(rel), read });
      kindInfo = { appKind: guess.kind, appKindReason: guess.reason };
    }
    return {
      ...kindInfo,
      id: kind === "document" && chosen.some(c => c.folder === folder && c.kind !== "document") ? `${folder || "root"}-document` : folder || "root",
      folder,
      entry,
      name: name ?? appName ?? (kind === "document" ? path.basename(entry, path.extname(entry)) : folder ? folder.split("/").pop()! : kind === "app" ? "App" : "Web page"),
      kind,
      files: own.slice(0, 200),
      updatedAt: Math.round(updatedAt),
    };
  });
}

// Each project gets its own host, so pages from different projects never share an origin or storage.
// Host names are lowercase, so the id is hashed rather than used as it is.
export function previewHost(projectId: string): string {
  return `p${crypto.createHash("sha256").update(projectId).digest("hex").slice(0, 31)}`;
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  wasm: "application/wasm",
};

export function contentType(file: string): string {
  const ext = file.includes(".") ? file.slice(file.lastIndexOf(".") + 1).toLowerCase() : "";
  return TYPES[ext] ?? "application/octet-stream";
}

// The page may use its own files and inline code, nothing from the network: no other site, no
// forms sent anywhere, and no way to reach the app around it (the frame has another origin).
export const PREVIEW_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'self' 'unsafe-inline' data:",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'self'",
].join("; ");

export const PREVIEW_HEADERS = {
  "Content-Security-Policy": PREVIEW_CSP,
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
};

export type PreviewAnswer = { status: 200; file: string; type: string } | { status: 400 | 404; reason: string };

// Maps a preview URL to a file inside the right project's folder, or refuses it.
export function resolvePreview(url: string, workspaceForHost: (host: string) => string | null): PreviewAnswer {
  if (!URL.canParse(url)) return { status: 400, reason: "Not a URL." };
  const parsed = new URL(url);
  if (parsed.protocol !== `${PREVIEW_SCHEME}:`) return { status: 400, reason: "Wrong scheme." };
  const root = workspaceForHost(parsed.hostname);
  if (!root) return { status: 404, reason: "Unknown project." };
  let rel: string;
  try {
    rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  } catch {
    return { status: 400, reason: "Bad path." };
  }
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  if (!safeRelativePath(rel)) return { status: 404, reason: "Not a project file." };
  try {
    const file = inside(root, rel);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_PREVIEW_BYTES) return { status: 404, reason: "Not a project file." };
    return { status: 200, file, type: contentType(rel) };
  } catch {
    return { status: 404, reason: "Not a project file." };
  }
}

// Where the preview shows pages and documents from. Team runs write to the project's folder in the app
// (staging); Work directly writes to the project's own folder on this computer when one allows changes.
// The preview showed only the app's folder, so pages the Manager changed directly never appeared there.
// Now the folder with the most recently changed page or document wins. Apps (kind "app") always come from
// the app's folder: they run in the sandbox from there.
export interface PreviewSource { root: string; products: Product[]; from: "app" | "direct" }
export function choosePreviewSource(appDir: string, directDir: string | null, find: (root: string) => Product[] = findProducts): PreviewSource {
  const app = find(appDir);
  if (!directDir || path.resolve(directDir) === path.resolve(appDir)) return { root: appDir, products: app, from: "app" };
  const shown = (list: Product[]) => list.filter((p) => p.kind !== "app");
  const newest = (list: Product[]) => Math.max(0, ...shown(list).map((p) => p.updatedAt));
  let direct: Product[];
  try { direct = find(directDir); } catch { return { root: appDir, products: app, from: "app" }; }
  if (newest(direct) <= newest(app)) return { root: appDir, products: app, from: "app" };
  return { root: directDir, products: [...app.filter((p) => p.kind === "app"), ...shown(direct).filter((p) => !app.some((a) => a.kind === "app" && a.id === p.id))].slice(0, MAX_PRODUCTS), from: "direct" };
}
