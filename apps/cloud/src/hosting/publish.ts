// What a page of files shows to the people who may see it: a folder of its own, made from the project's version, holding only
// files approved for that. The version's folder (the workspace copy, and whatever a build left in it) is never served.
//
// Approved means:
//  - a folder a build made or a person named (dist, build, public, `dir` in orqestra.json): its web files;
//  - a project that has public/index.html and no folder named: public/;
//  - a page at the project's root: index.html, what it refers to (and what that refers to), and the media in the usual asset
//    folders. A file that nothing on the page names is not published.
// Never: hidden files and folders, node_modules, package and configuration files, keys, source maps, TypeScript, and anything
// that is, or lies behind, a symbolic link. A build is untrusted code and can make a link to anywhere on the worker.

import fs from "node:fs";
import path from "node:path";

export const PUBLISH_DIR = ".orq-public";

const MEDIA = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "svg", "woff", "woff2", "ttf", "otf", "mp3", "ogg", "wav", "m4a", "mp4", "webm", "wasm", "glb", "gltf", "bin", "hdr", "ktx2", "fnt"]);
const WEB = new Set([...MEDIA, "html", "htm", "css", "js", "mjs", "json", "webmanifest", "txt", "xml", "csv", "pdf"]);
const READABLE = new Set(["html", "htm", "css", "js", "mjs", "json", "webmanifest", "svg"]);
const PRIVATE_NAME = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|(?:ts|js)config(?:\..+)?\.json|orqestra\.json|composer\.(?:json|lock)|.*(?:secret|credential|service-?account).*)$/i;
const ASSET_DIRS = ["assets", "images", "img", "fonts", "audio", "sounds", "media"];
const MAX_FILES = 20_000;
const MAX_READ = 2 * 1024 * 1024;

const extension = (rel: string): string => path.posix.extname(rel).slice(1).toLowerCase();

export function publishable(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.some((p) => p === "node_modules" || (p.startsWith(".") && p !== ".well-known"))) return false;
  return WEB.has(extension(rel)) && !PRIVATE_NAME.test(parts[parts.length - 1]!);
}

// The path under `root` if every step of it is a real folder or file, not a link: what it is, else null.
function real(root: string, rel: string): "file" | "folder" | null {
  let at = root;
  let stat: fs.Stats | null = null;
  for (const part of rel.split("/")) {
    if (part === "" || part === "." ) continue;
    if (part === "..") return null;
    at = path.join(at, part);
    try {
      stat = fs.lstatSync(at);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink()) return null;
  }
  return !stat || stat.isDirectory() ? "folder" : stat.isFile() ? "file" : null;
}

function walk(root: string, rel: string, out: string[]): void {
  for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory() && entry.name !== "node_modules" && (!entry.name.startsWith(".") || entry.name === ".well-known")) walk(root, next, out);
    else if (entry.isFile() && publishable(next)) out.push(next);
    if (out.length > MAX_FILES) throw new Error("too many files");
  }
}

// Every text in a file that could be an address of another file of the project: what is in quotes, in url(...), and unquoted src and href.
function mentions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/"([^"\n<>]{1,200})"|'([^'\n<>]{1,200})'|`([^`\n<>$]{1,200})`|url\(\s*([^"')\s]{1,200})\s*\)|(?:src|href)=([^\s"'>]{1,200})/g)) {
    const found = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]!;
    // A srcset names several.
    for (const piece of found.split(",")) out.push(piece.trim().split(/\s+/)[0] ?? "");
  }
  return out;
}

// From these pages, what they name, and what that names.
function referred(root: string, starts: string[]): string[] {
  const seen = new Set<string>();
  const queue = [...starts];
  const add = (candidate: string): void => {
    let rel = path.posix.normalize(candidate);
    if (rel.startsWith("..") || rel.startsWith("/")) return;
    if (real(root, rel) === "folder") rel = path.posix.join(rel, "index.html");
    if (publishable(rel) && real(root, rel) === "file") queue.push(rel);
  };
  while (queue.length && seen.size <= MAX_FILES) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!READABLE.has(extension(file)) || fs.statSync(path.join(root, file)).size > MAX_READ) continue;
    for (const mention of mentions(fs.readFileSync(path.join(root, file), "utf8"))) {
      let address = mention.split(/[?#]/)[0]!;
      if (!address || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(address)) continue;
      try {
        address = decodeURIComponent(address);
      } catch {
        continue;
      }
      // As the browser would read it from this file, and as a script loaded by a page at the root would.
      if (address.startsWith("/")) add(address.slice(1));
      else {
        add(path.posix.join(path.posix.dirname(file), address));
        add(address);
      }
    }
  }
  return [...seen];
}

// Makes the folder that is served for this version and returns it, or says why there is none. Made again on every start.
export function publishStatic(versionDir: string, staticDir: string): { ok: true; root: string } | { ok: false; error: string } {
  const target = path.join(versionDir, PUBLISH_DIR);
  // Whatever is there now, a link a build made included, goes; rmSync removes a link and not what it points at.
  fs.rmSync(target, { recursive: true, force: true });
  const rel = path.posix.normalize(staticDir).replace(/\/$/, "");
  if (rel.startsWith("..") || rel.startsWith("/") || (rel !== "." && real(versionDir, rel) !== "folder")) {
    return { ok: false, error: `The folder to serve (${staticDir}) must be a folder inside the project. Did the build make it?` };
  }
  const named = rel !== "." ? rel : real(versionDir, "public/index.html") === "file" ? "public" : null;
  const source = path.join(versionDir, named ?? ".");
  let files: string[] = [];
  try {
    if (named) walk(source, "", files);
    else {
      const pages = real(source, "index.html") === "file" ? ["index.html"] : fs.readdirSync(source).filter((n) => /\.html?$/i.test(n) && publishable(n) && real(source, n) === "file");
      const media: string[] = [];
      for (const dir of ASSET_DIRS) if (real(source, dir) === "folder") walk(source, dir, media);
      files = [...new Set([...referred(source, pages), ...media.filter((f) => MEDIA.has(extension(f)))])];
    }
  } catch {
    return { ok: false, error: "The folder to serve has too many files or could not be read." };
  }
  fs.mkdirSync(target);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
  return { ok: true, root: target };
}
