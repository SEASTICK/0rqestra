import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { EgressProxy, privateAddress } from "./egress-proxy";
import { CLOUD_CEILING, CLOUD_DEFAULTS, clampLimits } from "./limits";

// The proxy against a local echo server standing in for the internet: names resolve to a public-looking address and
// every connection is sent to the echo server.
const servers: net.Server[] = [];
const proxies: EgressProxy[] = [];
afterEach(async () => {
  for (const p of proxies.splice(0)) await p.close();
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
});

async function setup(resolveTo = "93.184.216.34") {
  const echo = net.createServer((s) => s.on("data", (b) => s.write(b)));
  servers.push(echo);
  await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
  const echoPort = (echo.address() as net.AddressInfo).port;
  const proxy = new EgressProxy({ resolve: async () => [resolveTo], connect: () => net.connect(echoPort, "127.0.0.1") });
  proxies.push(proxy);
  const { port } = await proxy.listen("127.0.0.1");
  return { proxy, port };
}

// Sends CONNECT and, once through, `payload`; returns the status line and what came back.
function connect(port: number, target: string, auth: { id: string; secret: string } | null, payload = "ping"): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1");
    let buf = "";
    let status = 0;
    s.on("data", (b) => {
      buf += b.toString();
      if (!status && buf.includes("\r\n\r\n")) {
        status = Number(buf.split(" ")[1]);
        buf = buf.slice(buf.indexOf("\r\n\r\n") + 4);
        if (status === 200) s.write(payload);
      }
      if (status === 200 && buf.length >= payload.length) { s.end(); }
    });
    s.on("close", () => resolve({ status, body: buf }));
    s.on("error", () => resolve({ status, body: buf }));
    const header = auth ? `Proxy-Authorization: Basic ${Buffer.from(`${auth.id}:${auth.secret}`).toString("base64")}\r\n` : "";
    s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${header}\r\n`);
  });
}

describe("the egress proxy", () => {
  it("forwards HTTPS to an approved host only while the command's pass is valid", async () => {
    const { proxy, port } = await setup();
    proxy.open("r1", 1_000_000);
    const pass = proxy.grant("r1", ["registry.npmjs.org"]);
    expect(await connect(port, "registry.npmjs.org:443", pass)).toEqual({ status: 200, body: "ping" });
    proxy.revoke(pass.id);
    expect((await connect(port, "registry.npmjs.org:443", pass)).status).toBe(407);
    expect(proxy.run("r1")!.log.map((e) => e.outcome)).toEqual(["allowed"]);
  });

  it("refuses without a pass, with a wrong secret, to other hosts and ports, and plain HTTP", async () => {
    const { proxy, port } = await setup();
    proxy.open("r1", 1_000_000);
    const pass = proxy.grant("r1", ["registry.npmjs.org"]);
    expect((await connect(port, "registry.npmjs.org:443", null)).status).toBe(407);
    expect((await connect(port, "registry.npmjs.org:443", { id: pass.id, secret: "x".repeat(48) })).status).toBe(407);
    expect((await connect(port, "github.com:443", pass)).status).toBe(403);
    expect((await connect(port, "registry.npmjs.org:22", pass)).status).toBe(403);
    expect((await connect(port, "registry.npmjs.org", pass)).status).toBe(400);
    const plain = await fetch(`http://127.0.0.1:${port}/`, { headers: { host: "registry.npmjs.org" } });
    expect(plain.status).toBe(403);
    expect(proxy.run("r1")!.log.map((e) => e.outcome)).toEqual(["host", "port", "host"]);
  });

  it("never connects to private, loopback or metadata addresses, whatever the name resolves to", async () => {
    for (const ip of ["169.254.169.254", "10.0.0.5", "127.0.0.1", "192.168.1.1", "::1", "fd00::1", "::ffff:10.1.2.3"]) {
      const { proxy, port } = await setup(ip);
      proxy.open("r", 1_000_000);
      const pass = proxy.grant("r", ["registry.npmjs.org"]);
      expect((await connect(port, "registry.npmjs.org:443", pass)).status, ip).toBe(403);
      expect(proxy.run("r")!.log[0]!.outcome).toBe("address");
    }
    expect(privateAddress("104.16.3.34")).toBe(false);
    expect(privateAddress("2606:4700::6810:322")).toBe(false);
  });

  it("cuts a run off at its byte limit, and ends every pass and connection when the run ends", async () => {
    const { proxy, port } = await setup();
    proxy.open("r1", 10);
    const pass = proxy.grant("r1", ["registry.npmjs.org"]);
    const r = await connect(port, "registry.npmjs.org:443", pass, "x".repeat(50));
    expect(r.body.length).toBeLessThan(50);
    expect(proxy.run("r1")!.log[0]!.outcome).toBe("bytes");
    expect((await connect(port, "registry.npmjs.org:443", pass)).status).toBe(403);
    proxy.end("r1");
    expect((await connect(port, "registry.npmjs.org:443", pass)).status).toBe(407);
    expect(() => proxy.grant("r1", ["registry.npmjs.org"])).toThrow(/Unknown run/);
  });

  it("keeps one run's pass from opening another run's budget", async () => {
    const { proxy, port } = await setup();
    proxy.open("a", 1_000_000);
    proxy.open("b", 0);
    const passB = proxy.grant("b", ["registry.npmjs.org"]);
    expect((await connect(port, "registry.npmjs.org:443", passB)).status).toBe(403);
    expect(proxy.run("a")!.log).toEqual([]);
  });
});

describe("cloud limits", () => {
  it("never go past the ceiling, whatever is asked, and fall back on bad values", () => {
    expect(clampLimits(undefined)).toEqual(CLOUD_DEFAULTS);
    const huge = clampLimits({ cpus: 64, memoryMb: 1e9, diskMb: 1e9, runMs: 1e12, budgetMicros: 1e12, pids: -5, tmpMb: "x", commandMs: Number.NaN });
    expect(huge).toMatchObject({ cpus: CLOUD_CEILING.cpus, memoryMb: CLOUD_CEILING.memoryMb, diskMb: CLOUD_CEILING.diskMb, runMs: CLOUD_CEILING.runMs, budgetMicros: CLOUD_CEILING.budgetMicros, pids: 32, tmpMb: CLOUD_DEFAULTS.tmpMb, commandMs: CLOUD_DEFAULTS.commandMs });
    expect(clampLimits({ cpus: 0.333, memoryMb: 512.7 })).toMatchObject({ cpus: 0.33, memoryMb: 512 });
  });
});
