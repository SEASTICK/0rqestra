// Where a hosted project is reached, and how traffic gets to it. Pure functions: the address of a project, the table the
// gateway uses to find its container, and the reverse proxy's configuration. Nothing here opens a port or edits a server.
//
// The URL scheme is a setting, so a project's address can change from a free `sslip.io` name to a domain of our own without
// rebuilding the hosting engine:
//   domain   <label>.<domain>               (for example <label>.orqestra-sites.se)
//   sslip    <label>.<ip-with-dashes>.sslip.io   (no domain needed; for Dev and tests)
// The label comes from the project id and a short hash of it, so it is stable, unique and a valid DNS name.
//
// The reverse proxy never talks to a project directly. It sends every hosted name to ONE local gateway (the part that
// checks who may open the project), and the gateway looks the project up in the route table. A project that nobody has
// let anyone into is therefore never reachable just because it runs.

import { createHash } from "node:crypto";
import type { HostStatus } from "./controller";

export type UrlConfig = { mode: "domain"; domain: string } | { mode: "sslip"; ip: string };

// The app's own domain: hosted projects run code from outside and must never share it (cookies reach every subdomain).
const APP_DOMAIN = "orqestra.se";
const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

export function checkUrlConfig(cfg: UrlConfig): string | null {
  if (cfg.mode === "sslip") return IPV4.test(cfg.ip) ? null : "The address must be an IPv4 address like 201.0.0.1.";
  if (!DOMAIN.test(cfg.domain) || cfg.domain.length > 120) return "The domain is not a valid name.";
  if (cfg.domain === APP_DOMAIN || cfg.domain.endsWith(`.${APP_DOMAIN}`)) return `Hosted projects never run on ${APP_DOMAIN} or under it.`;
  return null;
}

// A valid DNS label for a project: its name in lower case, plus eight characters of a hash of the exact id (so `A_b` and
// `a-b` never get the same name).
export function labelFor(project: string): string {
  const slug = project.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  const hash = createHash("sha256").update(project).digest("hex").slice(0, 8);
  return slug ? `${slug}-${hash}` : `p-${hash}`;
}

export function hostFor(project: string, cfg: UrlConfig): string {
  const problem = checkUrlConfig(cfg);
  if (problem) throw new Error(problem);
  return cfg.mode === "domain" ? `${labelFor(project)}.${cfg.domain}` : `${labelFor(project)}.${cfg.ip.replaceAll(".", "-")}.sslip.io`;
}

export function urlFor(project: string, cfg: UrlConfig): string {
  return `https://${hostFor(project, cfg)}/`;
}

export type Route =
  | { project: string; kind: "container"; upstream: { host: string; port: number } }
  | { project: string; kind: "files"; root: string }
  // Paused for being idle: the gateway starts it before it forwards anything.
  | { project: string; kind: "asleep" };

// host -> where the gateway sends the request. Only projects that are running, being updated, or starting again after a crash get a route.
export function routeTable(statuses: HostStatus[], cfg: UrlConfig): Map<string, Route> {
  const out = new Map<string, Route>();
  for (const s of statuses) {
    const c = s.current;
    if (s.asleep) out.set(hostFor(s.project, cfg), { project: s.project, kind: "asleep" });
    // A project that stopped on its own and waits to start again keeps its address: a visitor is told it is not answering, not that nothing is here.
    if (!c || (s.state !== "running" && s.state !== "updating" && s.state !== "starting")) continue;
    const host = hostFor(s.project, cfg);
    if (c.kind === "container" && c.address) out.set(host, { project: s.project, kind: "container", upstream: { host: c.address, port: c.port } });
    else if (c.kind === "files" && c.root) out.set(host, { project: s.project, kind: "files", root: c.root });
  }
  return out;
}

export interface CaddyOptions {
  // The local gateway's port (127.0.0.1 only).
  gatewayPort: number;
  // Domain mode: a wildcard certificate for `*.<domain>` on the machine (for example Cloudflare's origin certificate).
  // Without it Caddy gets a certificate for each name itself (sslip mode).
  tls?: { cert: string; key: string };
  // The names to serve in sslip mode (one certificate each). Domain mode serves the whole wildcard.
  hosts?: string[];
}

const SAFE_PATH = /^\/[A-Za-z0-9._/-]{1,200}$/;
const SAFE_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

// Caddyfile text. Every value that goes into it is checked first, so a project name can never add a line to it.
export function caddyfile(cfg: UrlConfig, o: CaddyOptions): string {
  const problem = checkUrlConfig(cfg);
  if (problem) throw new Error(problem);
  if (!Number.isInteger(o.gatewayPort) || o.gatewayPort < 1024 || o.gatewayPort > 65535) throw new Error("Invalid gateway port.");
  if (o.tls && (!SAFE_PATH.test(o.tls.cert) || !SAFE_PATH.test(o.tls.key) || o.tls.cert.includes("..") || o.tls.key.includes(".."))) throw new Error("Invalid certificate path.");
  let names: string[];
  if (cfg.mode === "domain") names = [`*.${cfg.domain}`];
  else {
    names = [...new Set(o.hosts ?? [])].sort();
    for (const h of names) if (!SAFE_HOST.test(h) || !h.endsWith(".sslip.io")) throw new Error(`Invalid host: ${h}`);
  }
  if (names.length === 0) return "# No hosted project has a name yet.\n";
  return [
    "# Written by 0rqestra hosting. Every name goes to the local gateway, which decides who may open which project.",
    `${names.join(", ")} {`,
    ...(o.tls ? [`\ttls ${o.tls.cert} ${o.tls.key}`] : []),
    `\treverse_proxy 127.0.0.1:${o.gatewayPort}`,
    "}",
    "",
  ].join("\n");
}
