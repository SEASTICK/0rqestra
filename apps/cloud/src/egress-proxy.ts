import { randomBytes, timingSafeEqual } from "node:crypto";
import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";

// The only way out of a run's container. The container sits on an internal network with no route to the internet;
// the worker's egress proxy listens on that network's gateway address. It forwards HTTPS (CONNECT to port 443) to a
// fixed list of hosts, and only for a command the person approved for the network: such a command gets a one-time
// pass in its HTTPS_PROXY, which stops working the moment the command ends. A plain command, or a process an approved
// command left behind, has no pass and gets nowhere.
//
// Also refused: any other port, plain HTTP, hosts that resolve to private, loopback or link-local addresses (the
// cloud's metadata service among them), and more bytes than the run's egress limit.

export interface EgressRun {
  runId: string;
  // Bytes in both directions the run may still move.
  bytesLeft: number;
  log: EgressEntry[];
}

export interface EgressEntry {
  at: number;
  host: string;
  port: number;
  outcome: "allowed" | "no_pass" | "host" | "port" | "address" | "bytes" | "error";
  bytes: number;
}

const PRIVATE_V4 = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const;

const v4 = (ip: string) => ip.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;

// Whether an address is one the proxy must never connect to.
export function privateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = v4(ip);
    return PRIVATE_V4.some(([base, bits]) => (n >>> (32 - bits)) === (v4(base) >>> (32 - bits)));
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return privateAddress(mapped[1]!);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
  }
  return true;
}

export type Resolve = (host: string) => Promise<string[]>;
const systemResolve: Resolve = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);

interface Pass {
  runId: string;
  hosts: string[];
  secret: Buffer;
}

export class EgressProxy {
  private server: http.Server | null = null;
  private readonly runs = new Map<string, EgressRun>();
  private readonly passes = new Map<string, Pass>();
  private readonly sockets = new Map<string, Set<net.Socket>>();

  constructor(private readonly o: { resolve?: Resolve; connect?: (port: number, address: string) => net.Socket } = {}) {}

  async listen(host: string, port = 0): Promise<{ host: string; port: number }> {
    const server = http.createServer((_req, res) => {
      // Plain HTTP is never forwarded.
      res.writeHead(403, { "content-type": "text/plain" }).end("Only HTTPS to approved hosts.\n");
    });
    server.on("connect", (req, socket: net.Socket, head) => void this.tunnel(req, socket, head));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });
    this.server = server;
    const a = server.address() as net.AddressInfo;
    return { host: a.address, port: a.port };
  }

  async close(): Promise<void> {
    for (const set of this.sockets.values()) for (const s of set) s.destroy();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  open(runId: string, bytes: number): EgressRun {
    const run: EgressRun = { runId, bytesLeft: bytes, log: [] };
    this.runs.set(runId, run);
    return run;
  }

  // Ends a run: its passes stop working and its open connections are cut.
  end(runId: string): void {
    this.runs.delete(runId);
    for (const [id, p] of this.passes) if (p.runId === runId) this.passes.delete(id);
    for (const s of this.sockets.get(runId) ?? []) s.destroy();
    this.sockets.delete(runId);
  }

  // A pass for one approved command (or the worker's own clone) to the given hosts: user:password for the proxy URL.
  // Revoke it when the command ends.
  grant(runId: string, hosts: string[]): { id: string; secret: string } {
    if (!this.runs.has(runId)) throw new Error("Unknown run.");
    const id = randomBytes(9).toString("hex");
    const secret = randomBytes(24).toString("hex");
    this.passes.set(id, { runId, hosts: hosts.map((h) => h.toLowerCase()), secret: Buffer.from(secret) });
    return { id, secret };
  }

  revoke(id: string): void {
    this.passes.delete(id);
  }

  run(runId: string): EgressRun | undefined {
    return this.runs.get(runId);
  }

  private passFor(header: string | undefined): Pass | null {
    const m = header?.match(/^Basic\s+([A-Za-z0-9+/=]+)$/);
    if (!m) return null;
    const [id, secret] = Buffer.from(m[1]!, "base64").toString("utf8").split(":");
    const pass = id ? this.passes.get(id) : undefined;
    if (!pass || !secret) return null;
    const given = Buffer.from(secret);
    return given.length === pass.secret.length && timingSafeEqual(given, pass.secret) ? pass : null;
  }

  private async tunnel(req: http.IncomingMessage, socket: net.Socket, head: Buffer): Promise<void> {
    socket.on("error", () => {});
    const refuse = (run: EgressRun | null, host: string, port: number, outcome: EgressEntry["outcome"], status = 403) => {
      run?.log.push({ at: Date.now(), host, port, outcome, bytes: 0 });
      socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    };
    const target = String(req.url ?? "");
    const m = target.match(/^([A-Za-z0-9.-]{1,253}):(\d{1,5})$/);
    const pass = this.passFor(req.headers["proxy-authorization"] as string | undefined);
    const run = pass ? this.runs.get(pass.runId) ?? null : null;
    if (!m) return refuse(run, target.slice(0, 100), 0, "host", 400);
    const host = m[1]!.toLowerCase();
    const port = Number(m[2]);
    if (!pass || !run) return refuse(null, host, port, "no_pass", 407);
    if (!pass.hosts.includes(host)) return refuse(run, host, port, "host");
    if (port !== 443) return refuse(run, host, port, "port");
    if (run.bytesLeft <= 0) return refuse(run, host, port, "bytes");
    let address: string | undefined;
    try {
      const all = await (this.o.resolve ?? systemResolve)(host);
      if (!all.length || all.some(privateAddress)) return refuse(run, host, port, "address");
      address = all[0];
    } catch {
      return refuse(run, host, port, "error", 502);
    }
    const upstream = this.o.connect ? this.o.connect(port, address!) : net.connect(port, address!);
    const entry: EgressEntry = { at: Date.now(), host, port, outcome: "allowed", bytes: 0 };
    run.log.push(entry);
    const set = this.sockets.get(run.runId) ?? new Set<net.Socket>();
    this.sockets.set(run.runId, set);
    set.add(socket);
    set.add(upstream);
    const count = (n: number) => {
      entry.bytes += n;
      run.bytesLeft -= n;
      if (run.bytesLeft < 0) {
        entry.outcome = "bytes";
        socket.destroy();
        upstream.destroy();
      }
    };
    upstream.on("error", () => socket.destroy());
    upstream.on("close", () => { set.delete(upstream); socket.destroy(); });
    socket.on("close", () => { set.delete(socket); upstream.destroy(); });
    // A side that is done sending (half-close) is passed on, so the other side can finish too.
    upstream.on("end", () => socket.end());
    socket.on("end", () => upstream.end());
    upstream.once("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) { count(head.length); upstream.write(head); }
      socket.on("data", (b: Buffer) => { count(b.length); upstream.write(b); });
      upstream.on("data", (b: Buffer) => { count(b.length); socket.write(b); });
    });
  }
}
