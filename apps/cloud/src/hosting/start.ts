// Starts hosting on the worker: reads its settings, and joins the request loop, the controller and the gateway. Everything is off
// unless ORQ_HOSTING=1, so a worker that is installed or updated with this code changes nothing until someone turns hosting on.
//
//   ORQ_HOSTING=1
//   ORQ_HOSTING_SECRET          at least 32 characters; shared with the backend that signs entry grants (never in git)
//   ORQ_HOSTING_DOMAIN          projects are <name>.<domain> (never orqestra.se or under it), or
//   ORQ_HOSTING_SSLIP_IP        projects are <name>.<ip-with-dashes>.sslip.io (Dev and tests)
//   ORQ_HOSTING_RELAY           wss://<live server>/v1/hosting: projects are seen inside the app by their members only, and get no address of their own
//   ORQ_HOSTING_GATEWAY_PORT    the gateway's port on 127.0.0.1 (default 8830); the reverse proxy sends every hosted name to it
//   ORQ_HOSTING_MAX_PROJECTS    projects running at once (default 3, at most 10)
//   ORQ_HOSTING_IDLE_MINUTES    pause a project nobody used for this long; the next visit starts it (default 15, 0: never)

import fs from "node:fs";
import path from "node:path";
import type { Docker } from "../docker";
import type { EgressProxy } from "../egress-proxy";
import type { IptablesRun } from "../firewall";
import { supabaseHeaders, type SupabaseAuth } from "../queue";
import type { RegistryMirror } from "../registry-mirror";
import { boxBuilder } from "./builder";
import { HostingController } from "./controller";
import { HostingGateway } from "./gateway";
import { serveMembers } from "./members";
import { checkUrlConfig, routeTable, urlFor, type UrlConfig } from "./routing";
import { HostingService, SupabaseHostingBackend } from "./service";
import { StorageClient } from "../production";
import { StorageHostingSource, type StorageLike } from "./source";
import { WorkspaceHostingSource } from "./workspace-source";

export interface HostingConfig {
  gatewayPort: number;
  secret: string;
  url: UrlConfig;
  // The relay in the Live server that the members' apps come through.
  relay?: string;
  maxProjects: number;
  idleMinutes: number;
}

// The settings, `null` when hosting is off, or the names of the ones that are missing or wrong (never their values).
export function readHostingConfig(env: NodeJS.ProcessEnv): { config: HostingConfig | null } | { problems: string[] } {
  if ((env.ORQ_HOSTING ?? "").trim() !== "1") return { config: null };
  const problems: string[] = [];
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = (env[name] ?? "").trim();
    if (raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) problems.push(name);
    return n;
  };
  const secret = env.ORQ_HOSTING_SECRET ?? "";
  if (secret.length < 32) problems.push("ORQ_HOSTING_SECRET");
  const domain = (env.ORQ_HOSTING_DOMAIN ?? "").trim().toLowerCase();
  const ip = (env.ORQ_HOSTING_SSLIP_IP ?? "").trim();
  let url: UrlConfig = { mode: "sslip", ip: "" };
  if (domain && ip) problems.push("ORQ_HOSTING_DOMAIN (not together with ORQ_HOSTING_SSLIP_IP)");
  else if (domain) {
    url = { mode: "domain", domain };
    if (checkUrlConfig(url)) problems.push("ORQ_HOSTING_DOMAIN");
  } else if (ip) {
    url = { mode: "sslip", ip };
    if (checkUrlConfig(url)) problems.push("ORQ_HOSTING_SSLIP_IP");
  } else problems.push("ORQ_HOSTING_DOMAIN or ORQ_HOSTING_SSLIP_IP");
  const relay = (env.ORQ_HOSTING_RELAY ?? "").trim();
  // Encrypted, or on this machine (tests).
  if (relay && !/^(?:wss:\/\/[a-z0-9.-]+|ws:\/\/127\.0\.0\.1)(?::\d{1,5})?\/v1\/hosting$/.test(relay)) problems.push("ORQ_HOSTING_RELAY");
  const gatewayPort = int("ORQ_HOSTING_GATEWAY_PORT", 8830, 1024, 65535);
  const maxProjects = int("ORQ_HOSTING_MAX_PROJECTS", 3, 1, 10);
  const idleMinutes = int("ORQ_HOSTING_IDLE_MINUTES", 15, 0, 1440);
  return problems.length ? { problems } : { config: { gatewayPort, secret, url, ...(relay ? { relay } : {}), maxProjects, idleMinutes } };
}

export interface HostingStartOptions {
  config: HostingConfig;
  auth: SupabaseAuth;
  store: StorageLike;
  docker: Docker;
  // The worker's own folder (mode 0700): versions of hosted projects, temporary copies and the saved state live under it.
  workRoot: string;
  worker: string;
  runtime?: string;
  // The worker's egress proxy and package mirror, and its firewall: with them an install builds in a box that can read packages from the
  // mirror and nothing else. Without them (a test machine) builds have no network at all.
  build?: { egress: { proxy: EgressProxy; port: number }; mirror?: { mirror: RegistryMirror; port: number }; firewall?: IptablesRun };
  // How often the loop looks for requests (default 3 seconds).
  pollMs?: number;
  log: (line: string) => void;
}

export async function startHosting(o: HostingStartOptions): Promise<{ stop: () => Promise<void>; gatewayPort: number; service: HostingService; gateway: HostingGateway }> {
  const { config, log } = o;
  const root = path.join(o.workRoot, "hosting");
  const workdir = path.join(o.workRoot, "hosting-tmp");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  // A copy left by a worker that was killed half-way through a deploy is not worth keeping.
  fs.rmSync(workdir, { recursive: true, force: true });
  fs.mkdirSync(workdir, { recursive: true, mode: 0o700 });
  // The service is made after the controller and the controller asks it for secrets, so it is reached through this.
  let service: HostingService | null = null;
  const controller = new HostingController({
    secretsFor: (key) => (service ? service.secretsFor(key) : Promise.resolve(null)),
    docker: o.docker,
    root,
    maxProjects: config.maxProjects,
    worker: o.worker,
    ...(o.runtime ? { runtime: o.runtime } : {}),
    ...(o.build ? { builder: boxBuilder({ docker: o.docker, ...o.build, ...(o.runtime ? { runtime: o.runtime } : {}), owner: o.worker }) } : {}),
    ...(config.idleMinutes > 0 ? { idleStopMs: config.idleMinutes * 60_000 } : {}),
    onEvent: (e) => log(`hosting ${e.project}: ${e.type}${e.version ? ` v${e.version}` : ""}: ${e.detail.replace(/\s+/g, " ").slice(0, 200)}`),
  });
  const backend = new SupabaseHostingBackend(o.auth);
  // The Cloud workspaces' own bucket: this worker may read a stored content there only while it holds a deploy of that project (20261222140000).
  const workspaceBlobs = new StorageClient({ ...o.auth, bucket: "workspaces", fresh: true });
  service = new HostingService({
    controller,
    backend,
    // A shared project is built from its workspace (the files its members are editing), anything else from the person's own cloud copy.
    source: new WorkspaceHostingSource({
      ticketFor: (request) => backend.workspaceTicket(request, o.worker),
      // Both kinds of workspace: a workspace server by ticket, a Cloud workspace by its file list and the contents stored under their SHA-256.
      open: (request) => backend.workspaceOpen(request, o.worker),
      readBlob: (project, sha256) => workspaceBlobs.get(`${project}/blobs/${sha256}`),
      fallback: new StorageHostingSource(o.store),
    }),
    worker: o.worker,
    // Seen through the relay only: there is no address to give anyone.
    urlOf: (key) => (config.relay ? null : urlFor(key, config.url)),
    workdir,
    stateFile: path.join(o.workRoot, "hosting-state.json"),
    onError: (what, e) => log(`hosting error (${what}): ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`),
  });
  const gateway = new HostingGateway({
    routes: () => routeTable(service.statuses(), config.url),
    ownerOf: (key) => service.ownerOf(key),
    keyFor: (owner, project) => service.knownKey(owner, project),
    // The gateway knows a project by this worker's name for it; the database by its own id.
    check: (q) => {
      const project = service.projectOf(q.project);
      return project ? backend.check({ ...q, project }) : Promise.resolve({ allow: false, epoch: 0, reason: "unknown" });
    },
    secret: config.secret,
    onUse: (key) => controller.touch(key),
    wake: (key) => controller.wake(key),
    onEvent: (e) => log(`hosting gateway ${e.host}: ${e.type}: ${e.detail}`),
  });
  const resumed = await service.resume();
  if (resumed.restored || resumed.removed) log(`hosting: took back ${resumed.restored} project(s) and removed ${resumed.removed} container(s) nobody remembers`);
  const gatewayPort = await gateway.listen("127.0.0.1", config.gatewayPort);
  const stopLoop = service.start(o.pollMs ?? 3_000);
  const stopGateway = gateway.supervise();
  // The worker's own session, as it is now (it is renewed all the time).
  const stopMembers = config.relay ? serveMembers({ url: config.relay, getToken: async () => supabaseHeaders(o.auth).authorization!.replace("Bearer ", ""), gateway, log }) : null;
  log(`hosting ready: gateway on 127.0.0.1:${gatewayPort}, ${config.url.mode === "domain" ? `*.${config.url.domain}` : `sslip.io names under ${config.url.ip}`}`);
  return {
    gatewayPort,
    service,
    gateway,
    // The projects keep running: stopping the worker does not stop what it hosts, and the next start takes them back.
    stop: async () => {
      stopLoop();
      stopMembers?.();
      stopGateway();
      await gateway.close();
    },
  };
}
