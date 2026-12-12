import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dockerCli } from "./docker";
import { EgressProxy } from "./egress-proxy";
import { clampLimits } from "./limits";
import { RunBox } from "./run-box";

// Against a real Docker: run with ORQ_CLOUD_DOCKER=1 (and the node:22-bookworm image pulled). The network test that
// installs from npm also needs ORQ_CLOUD_NETWORK=1. Skipped otherwise, so CI stays free of Docker and the network.
const on = process.env.ORQ_CLOUD_DOCKER === "1";
const network = process.env.ORQ_CLOUD_NETWORK === "1";
const docker = dockerCli();
const signal = () => new AbortController().signal;

describe.skipIf(!on)("a run's container (real Docker)", () => {
  const proxy = new EgressProxy();
  const boxes: RunBox[] = [];
  const folders: string[] = [];
  let port = 0;

  const box = async (runId: string, limits: Record<string, number> = {}) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "orq-cloud-"));
    folders.push(folder);
    proxy.open(runId, 50_000_000);
    const b = new RunBox({ runId, folder, limits: clampLimits({ memoryMb: 256, pids: 64, diskMb: 64, tmpMb: 32, commandMs: 60_000, ...limits }), docker, egress: { proxy, port }, diskEveryMs: 300 });
    boxes.push(b);
    await b.start();
    return { b, folder, run: b.runner() };
  };

  beforeAll(async () => {
    // The proxy listens where containers can reach it: on every address of the worker (the test machine); in
    // production only on the runs' gateway addresses (docs/molnkorning.md).
    port = (await proxy.listen("0.0.0.0")).port;
  });
  afterAll(async () => {
    for (const b of boxes) await b.stop();
    await proxy.close();
    for (const f of folders) fs.rmSync(f, { recursive: true, force: true });
  });

  it("runs commands as an ordinary user, with no capabilities, a read-only system and the limits it was given", async () => {
    const { run, folder } = await box("t-limits");
    const r = await run("id -u; cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || cat /sys/fs/cgroup/memory.max; grep CapEff /proc/self/status; touch /usr/x 2>&1 || echo READONLY; df -m /tmp | tail -1; echo hi > made.txt; node -e 'console.log(1+1)'; python3 -c 'print(6*7)'", { cwd: folder, timeoutMs: 30_000, signal: signal() });
    expect(r.code).toBe(0);
    const lines = r.output.trim().split("\n");
    expect(lines[0]).not.toBe("0");
    expect(lines[1]).toBe(String(256 * 1_048_576));
    expect(lines[2]).toMatch(/CapEff:\s+0+$/);
    expect(r.output).toContain("READONLY");
    expect(r.output).toMatch(/tmpfs\s+32\s/);
    expect(lines.slice(-2)).toEqual(["2", "42"]);
    expect(fs.readFileSync(path.join(folder, "made.txt"), "utf8")).toBe("hi\n");
  });

  it("has no network: not the internet, and not the proxy without a pass", async () => {
    const { run, folder } = await box("t-nonet");
    const gw = boxes.at(-1)!.proxyAddress;
    const r = await run(`curl -s -m 5 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/ || echo NO_ROUTE; curl -s -m 5 -o /dev/null -w ' %{http_code}' -x http://${gw}:${port} https://registry.npmjs.org/ || echo ' REFUSED'`, { cwd: folder, timeoutMs: 30_000, signal: signal() });
    expect(r.output).toContain("NO_ROUTE");
    expect(r.output).toMatch(/407|REFUSED/);
    expect(r.output).not.toMatch(/\b200\b/);
  });

  it("cannot reach another person's run, while the worker can (for previews)", async () => {
    const a = await box("t-iso-a");
    const b = await box("t-iso-b");
    await b.b.exec(["sh", "-c", "cd /tmp && python3 -m http.server 8000 >/dev/null 2>&1"], { detach: true });
    await new Promise((d) => setTimeout(d, 1000));
    const r = await a.run(`curl -s -m 3 -o /dev/null -w '%{http_code}' http://${b.b.ip}:8000/ || echo ' BLOCKED'; getent hosts ${b.b.name} || echo NO_NAME`, { cwd: a.folder, timeoutMs: 20_000, signal: signal() });
    expect(r.output).toContain("BLOCKED");
    expect(r.output).toContain("NO_NAME");
    const fromWorker = await fetch(`http://${b.b.ip}:8000/`);
    expect(fromWorker.status).toBe(200);
  }, 30_000);

  it("stops a command at its time limit, with everything it started", async () => {
    const { b, run, folder } = await box("t-time");
    const r = await run("sleep 300 & sleep 301", { cwd: folder, timeoutMs: 1500, signal: signal() });
    expect(r.ended).toMatch(/Stopped after 2 seconds|Stopped after 1 seconds/);
    const left = await b.exec(["sh", "-c", "ps -eo stat,args | grep -v '^Z' | grep -c 'sleep 30[01]$' || true"]);
    expect(left.output.trim()).toBe("0");
  });

  it("stops a run that fills its disk", async () => {
    const { b, run, folder } = await box("t-disk", { diskMb: 64 });
    const r = await run("dd if=/dev/zero of=big bs=1M count=200 2>/dev/null; sleep 5", { cwd: folder, timeoutMs: 30_000, signal: signal() });
    expect(r.ended).toMatch(/disk limit of 64 MB/);
    expect(b.overLimit).toMatch(/disk limit/);
    const next = await run("echo again", { cwd: folder, timeoutMs: 5000, signal: signal() });
    expect(next.output).toMatch(/disk limit/);
  });

  it("runs git inside the container, never in the worker", async () => {
    const { run, folder } = await box("t-git");
    fs.writeFileSync(path.join(folder, "a.txt"), "x");
    fs.chmodSync(path.join(folder, "a.txt"), 0o666);
    // A hook planted by a command would run inside the container, as the container's user.
    await run("git init -q && mkdir -p .git/hooks && printf '#!/bin/sh\\nid -u > hook-ran\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit", { cwd: folder, timeoutMs: 20_000, signal: signal() });
    expect((await run("git", { cwd: folder, timeoutMs: 20_000, signal: signal(), args: ["add", "--", "a.txt"] })).code).toBe(0);
    const c = await run("git", { cwd: folder, timeoutMs: 20_000, signal: signal(), args: ["-c", "user.name=t", "-c", "user.email=t@x", "commit", "-qm", "first"] });
    expect(c.code).toBe(0);
    expect(fs.readFileSync(path.join(folder, "hook-ran"), "utf8").trim()).not.toBe("0");
    const gh = await run("gh", { cwd: folder, timeoutMs: 5000, signal: signal(), args: ["pr", "view", "1"] });
    expect(gh.output).toMatch(/not available in cloud runs/);
  });

  it.skipIf(!network)("lets an approved command install from the package registry, and nothing else", async () => {
    const { run, folder } = await box("t-net");
    // A machine whose own outbound traffic is inspected (a test sandbox) can name its extra certificate authority.
    const ca = process.env.ORQ_CLOUD_TEST_CA;
    if (ca) fs.copyFileSync(ca, path.join(folder, "ca.pem"));
    const pre = ca ? "NODE_EXTRA_CA_CERTS=/work/ca.pem CURL_CA_BUNDLE=/work/ca.pem " : "";
    const r = await run(`${pre}npm view left-pad version`, { cwd: folder, timeoutMs: 60_000, signal: signal(), network: true });
    expect(r.output.trim()).toMatch(/^\d+\.\d+\.\d+$/m);
    const gh = await run(`${pre}curl -s -m 10 -o /dev/null -w '%{http_code}' https://github.com/ || echo ' REFUSED'`, { cwd: folder, timeoutMs: 30_000, signal: signal(), network: true });
    expect(gh.output).toMatch(/403|REFUSED/);
    const log = proxy.run("t-net")!.log;
    expect(log.some((e) => e.host === "registry.npmjs.org" && e.outcome === "allowed" && e.bytes > 0)).toBe(true);
    expect(log.some((e) => e.host === "github.com" && e.outcome === "host")).toBe(true);
  }, 120_000);
});
