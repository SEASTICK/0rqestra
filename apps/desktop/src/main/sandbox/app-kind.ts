// What kind of app the team built, read from the project's own files (no code runs): it decides how the
// preview shows it. The user can change it when the guess is wrong.
//
//   web           a website or web app: runs in its container, shown in the preview frame.
//   api           a backend with no pages: runs in its container; the preview shows its state, port, log and
//                 a small endpoint tester.
//   mobile-web    a mobile project that also runs on the web (Expo web, Ionic, Capacitor, a PWA): runs in its
//                 container, shown in a phone-sized frame.
//   mobile-native a mobile project that only runs on a phone or an emulator: the preview says how.
//   desktop       an Electron or Tauri app, or a built executable: runs on this computer, outside Docker,
//                 only after the user confirmed the exact command.
//   unknown       nothing to go on.

export type AppKind = "web" | "api" | "mobile-web" | "mobile-native" | "desktop" | "unknown";
export const APP_KINDS: AppKind[] = ["web", "api", "mobile-web", "mobile-native", "desktop", "unknown"];

export interface KindInput {
  packageJson: unknown;
  // The product's files, relative to its folder, with "/".
  files: string[];
  // Small text files read on request (an OpenAPI file, a Dockerfile); null when absent.
  read?: (rel: string) => string | null;
}

export interface KindGuess {
  kind: AppKind;
  // One short line for the preview: why this kind was chosen.
  reason: string;
}

const deps = (pkg: unknown): Record<string, unknown> => {
  if (!pkg || typeof pkg !== "object") return {};
  const p = pkg as Record<string, unknown>;
  const all: Record<string, unknown> = {};
  for (const key of ["dependencies", "devDependencies", "peerDependencies"]) {
    const v = p[key];
    if (v && typeof v === "object") Object.assign(all, v);
  }
  return all;
};

const scriptsOf = (pkg: unknown): Record<string, string> => {
  const s = pkg && typeof pkg === "object" ? (pkg as { scripts?: unknown }).scripts : null;
  const out: Record<string, string> = {};
  if (s && typeof s === "object") for (const [k, v] of Object.entries(s)) if (typeof v === "string") out[k] = v;
  return out;
};

const has = (d: Record<string, unknown>, ...names: string[]) => names.some((n) => n in d);
const hasPrefix = (d: Record<string, unknown>, prefix: string) => Object.keys(d).some((n) => n.startsWith(prefix));
const exe = (f: string) => /(^|\/)(dist|release|out|build|bin)\/[^/]+\.(exe|appimage)$/i.test(f);

const WEB_FRAMEWORKS = ["vite", "next", "nuxt", "react-scripts", "@angular/core", "@sveltejs/kit", "svelte", "astro", "gatsby", "remix", "@remix-run/react", "vue", "react-dom", "parcel", "webpack-dev-server", "solid-js", "preact", "lit"];
const SERVERS = ["express", "fastify", "koa", "@hapi/hapi", "hapi", "@nestjs/core", "restify", "hono", "@trpc/server", "apollo-server", "@apollo/server", "graphql-yoga", "polka", "micro"];

export function detectKind({ packageJson, files, read }: KindInput): KindGuess {
  const d = deps(packageJson);
  const scripts = scriptsOf(packageJson);
  const all = Object.values(scripts).join(" ");
  const fileSet = new Set(files);
  const anyFile = (re: RegExp) => files.some((f) => re.test(f));

  // Desktop first: an Electron or Tauri app also has web pages (its windows), but they cannot run alone.
  if (has(d, "electron") || /\belectron\b/.test(all) || anyFile(/(^|\/)electron-builder\.(json|ya?ml)$/)) return { kind: "desktop", reason: "It uses Electron, so it is a desktop app." };
  if (has(d, "@tauri-apps/cli", "@tauri-apps/api") || anyFile(/(^|\/)src-tauri\/tauri\.conf\.json$/) || /\btauri\b/.test(all)) return { kind: "desktop", reason: "It uses Tauri, so it is a desktop app." };

  // Mobile: React Native or Expo; web-capable when it can render to the web.
  if (has(d, "expo") || fileSet.has("app.json") && /"expo"\s*:/.test(read?.("app.json") ?? "")) {
    const web = has(d, "react-native-web") || /expo (start|export) .*--web|expo start --web|expo export:web/.test(all) || "web" in scripts;
    return web ? { kind: "mobile-web", reason: "An Expo app with web support: shown in a phone-sized frame." } : { kind: "mobile-native", reason: "An Expo app without web support: it runs on a phone or an emulator." };
  }
  if (has(d, "react-native")) {
    return has(d, "react-native-web") ? { kind: "mobile-web", reason: "A React Native app with react-native-web: shown in a phone-sized frame." } : { kind: "mobile-native", reason: "A React Native app: it runs on a phone or an emulator." };
  }
  if (hasPrefix(d, "@ionic/") || hasPrefix(d, "@capacitor/") || anyFile(/(^|\/)(capacitor\.config\.(json|ts|js)|ionic\.config\.json)$/)) return { kind: "mobile-web", reason: "An Ionic or Capacitor app: shown in a phone-sized frame." };
  if (anyFile(/(^|\/)(manifest\.webmanifest|manifest\.json)$/) && (has(d, "vite-plugin-pwa", "workbox-webpack-plugin", "next-pwa") || anyFile(/(^|\/)(sw|service-worker)\.(js|ts)$/))) return { kind: "mobile-web", reason: "A progressive web app: shown in a phone-sized frame." };
  // Native project folders without a package.json script to run on the web.
  if (!packageJson && anyFile(/(^|\/)(android\/app\/build\.gradle|ios\/[^/]+\.xcodeproj\/project\.pbxproj|pubspec\.yaml)$/)) return { kind: "mobile-native", reason: "A native mobile project: it runs on a phone or an emulator." };

  // Web: a framework that serves pages, or an index.html.
  if (has(d, ...WEB_FRAMEWORKS)) return { kind: "web", reason: "A web app: shown in the preview." };
  const pages = anyFile(/(^|\/)(index\.html|public\/index\.html|views\/[^/]+\.(html|ejs|pug|hbs))$/);
  // An API: a server framework and no pages of its own.
  if (has(d, ...SERVERS) || anyFile(/(^|\/)(openapi|swagger)\.(json|ya?ml)$/)) {
    return pages ? { kind: "web", reason: "A server with pages: shown in the preview." } : { kind: "api", reason: "A server without pages: the preview shows its state, log and an endpoint tester." };
  }
  if (pages) return { kind: "web", reason: "It has web pages: shown in the preview." };
  if (!packageJson && files.some(exe)) return { kind: "desktop", reason: "A built program for this computer." };
  if (fileSet.has("Dockerfile")) {
    const text = read?.("Dockerfile") ?? "";
    if (/^\s*EXPOSE\s+\d+/im.test(text)) return { kind: "api", reason: "A Dockerfile that opens a port: treated as a server." };
  }
  if (Object.keys(scripts).some((k) => k === "dev" || k === "start")) return { kind: "api", reason: "It has a start script but no pages: treated as a server." };
  return { kind: "unknown", reason: "0rqestra could not tell what kind of app this is. Choose it below." };
}

// The script the container runs for each kind: a web-capable mobile project prefers its "web" script.
export function scriptOrder(kind: AppKind): string[] {
  return kind === "mobile-web" ? ["web", "dev", "start"] : ["dev", "start"];
}

export function isAppKind(value: unknown): value is AppKind {
  return typeof value === "string" && (APP_KINDS as string[]).includes(value);
}

// ---- Routes of an API, read from the code or an OpenAPI file (best effort, never run) ----

export interface Route { method: string; path: string }
const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
const MAX_ROUTES = 60;

export function routesFromOpenApi(text: string): Route[] {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    // A YAML file: read the "paths:" block by its indentation.
    const out: Route[] = [];
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((l) => /^paths:\s*$/.test(l));
    if (start < 0) return [];
    let current: string | null = null;
    for (const line of lines.slice(start + 1)) {
      if (/^\S/.test(line)) break;
      const p = /^ {2}['"]?(\/[^'":]*)['"]?:\s*$/.exec(line);
      if (p) { current = p[1]!; continue; }
      const m = /^ {4}(get|post|put|patch|delete|head|options):\s*$/i.exec(line);
      if (m && current) out.push({ method: m[1]!.toUpperCase(), path: current });
    }
    return out.slice(0, MAX_ROUTES);
  }
  const paths = doc && typeof doc === "object" ? (doc as { paths?: unknown }).paths : null;
  if (!paths || typeof paths !== "object") return [];
  const out: Route[] = [];
  for (const [p, ops] of Object.entries(paths)) {
    if (!p.startsWith("/") || !ops || typeof ops !== "object") continue;
    for (const m of Object.keys(ops)) if (METHODS.includes(m.toLowerCase())) out.push({ method: m.toUpperCase(), path: p });
  }
  return out.slice(0, MAX_ROUTES);
}

// app.get("/x"), router.post('/y'), fastify.put(`/z`) … in plain JavaScript or TypeScript.
export function routesFromCode(text: string): Route[] {
  const out: Route[] = [];
  const re = /\b[A-Za-z_$][\w$]*\.(get|post|put|patch|delete)\(\s*(['"`])(\/[^'"`\s]{0,200})\2/g;
  for (const m of text.matchAll(re)) {
    out.push({ method: m[1]!.toUpperCase(), path: m[3]! });
    if (out.length >= MAX_ROUTES) break;
  }
  return out;
}

export function findRoutes(files: string[], read: (rel: string) => string | null): Route[] {
  const spec = files.find((f) => /(^|\/)(openapi|swagger)\.(json|ya?ml)$/i.test(f) && !f.includes("node_modules/"));
  if (spec) {
    const text = read(spec);
    const routes = text ? routesFromOpenApi(text) : [];
    if (routes.length) return routes;
  }
  const seen = new Set<string>();
  const out: Route[] = [];
  for (const f of files.filter((x) => /\.(m?js|cjs|ts)$/.test(x) && !/(^|\/)(node_modules|dist|build|test|tests|__tests__)\//.test(x) && !/\.(test|spec)\./.test(x)).slice(0, 80)) {
    const text = read(f);
    if (!text) continue;
    for (const r of routesFromCode(text)) {
      const key = `${r.method} ${r.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
      if (out.length >= MAX_ROUTES) return out;
    }
  }
  return out;
}

// ---- The endpoint tester: a request to the app's own port, nothing else ----

export const TEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export interface EndpointRequest { method: string; path: string; body: string }

// The address for a request from the tester. Only a path on the app itself: no scheme, no host, no
// "//" (another host), no backslashes; the port is the app's own, never the window's choice.
export function endpointUrl(port: number, request: { method?: unknown; path?: unknown }): { url: string; method: string } {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("The app is not running.");
  const method = typeof request.method === "string" ? request.method.toUpperCase() : "";
  if (!(TEST_METHODS as readonly string[]).includes(method)) throw new Error("Choose GET, POST, PUT, PATCH or DELETE.");
  const p = typeof request.path === "string" ? request.path.trim() : "";
  if (!p.startsWith("/") || p.startsWith("//") || /[\\\s]/.test(p) || p.length > 2000 || /^\/[^/]*@/.test(p)) throw new Error("The path must start with / and stay on the app, for example /api/items.");
  const url = new URL(`http://127.0.0.1:${port}${p}`);
  if (url.hostname !== "127.0.0.1" || url.port !== String(port)) throw new Error("The path must stay on the app.");
  return { url: url.toString(), method };
}
