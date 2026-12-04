import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolEngine } from "./engine";
import { bwrapArgs, commandsAllowed, detectSandbox, dockerArgs, macProfile, pathToolDirs, TOOL_DIRS } from "./isolation";
import { sandboxedRunner } from "./permissions";
import type { ModelClient, ToolCall } from "./standard";

// The sandbox for agents' commands. The pure parts are checked everywhere; the real sandbox is run where this
// computer has one (bubblewrap on Linux, sandbox-exec on macOS); elsewhere those tests are skipped, and say so.

let dir: string;
let outside: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-box-")));
  outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-out-")));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe("the sandbox's rules", () => {
  const spec = { folder: "/Users/ann/code/app", home: "/private/var/folders/x/T/orq-home-1", command: "npm test", network: false };

  it("macOS: no network, nothing read in the home folder but tools and the project, writes only in the project and its own home", () => {
    const p = macProfile(spec, "/Users/ann");
    expect(p).toContain("(deny network*)");
    expect(p).toContain('(deny file-read* (subpath "/Users/ann"))');
    expect(p).toContain('(subpath "/Users/ann/.nvm")');
    // Only facts about folders in the home folder, not what is in them.
    expect(p).toContain('(allow file-read-metadata (subpath "/Users/ann"))');
    expect(p).not.toContain("(literal \"/Users/ann\")");
    expect(p).toContain("(deny file-write*)");
    expect(p).toContain('(allow file-read* file-write* (subpath "/Users/ann/code/app") (subpath "/private/var/folders/x/T/orq-home-1"))');
    // The order matters: the allowances come after the denials.
    expect(p.indexOf("(deny file-write*)")).toBeLessThan(p.indexOf("(allow file-read* file-write*"));
    expect(macProfile({ ...spec, network: true }, "/Users/ann")).not.toContain("deny network");
    // A path with a quote cannot break out of the profile.
    expect(macProfile({ ...spec, folder: '/Users/ann/a"b' }, "/Users/ann")).toContain('(subpath "/Users/ann/a\\"b")');
  });

  it("Linux: its own namespaces, an empty home, the project the only writable folder", () => {
    const a = bwrapArgs({ ...spec, folder: "/home/ann/app", home: "/tmp/orq-home-1" }, "/home/ann");
    expect(a.slice(0, 3)).toEqual(["--die-with-parent", "--new-session", "--unshare-all"]);
    expect(a).not.toContain("--share-net");
    expect(a.join(" ")).toContain("--ro-bind / / --dev /dev --proc /proc --tmpfs /tmp");
    expect(a.join(" ")).toContain("--tmpfs /home/ann");
    expect(a.join(" ")).toContain("--bind /home/ann/app /home/ann/app --chdir /home/ann/app /bin/sh -c npm test");
    expect(bwrapArgs({ ...spec, network: true }, "/home/ann")).toContain("--share-net");
  });

  it("programs installed in the home folder (on PATH) stay readable, but not the home folder or folders with secrets", () => {
    const PATH = "/usr/bin:/Users/runner/hostedtoolcache/node/22.1.0/arm64/bin:/Users/runner/bin:/Users/runner/.local/bin:/Users/runner/.ssh/bin:/Users/runner/Library/x/bin:/Users/runner/.claude/x/refuse:/opt/homebrew/bin";
    expect(pathToolDirs("/Users/runner", PATH)).toEqual(["/Users/runner/hostedtoolcache/node/22.1.0/arm64", "/Users/runner/bin", "/Users/runner/.local/bin"]);
    expect(macProfile(spec, "/Users/runner", ["/Users/runner/hostedtoolcache/node/22.1.0/arm64"])).toContain('(subpath "/Users/runner/hostedtoolcache/node/22.1.0/arm64")');
  });

  it("Docker: a locked container with only the project folder", () => {
    const a = dockerArgs({ ...spec, folder: "C:\\Users\\ann\\app" });
    expect(a).toEqual(expect.arrayContaining(["--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "-v", "C:\\Users\\ann\\app:/work"]));
    expect(dockerArgs({ ...spec, network: true })).toEqual(expect.arrayContaining(["--network", "bridge"]));
  });

  it("the customer app runs no command without a sandbox; Orqestra Dev does as before", () => {
    expect(commandsAllowed("required", null)).toMatchObject({ ok: false, reason: expect.stringContaining("sandbox") });
    expect(commandsAllowed("preferred", null)).toEqual({ ok: true });
  });

  it("an agent is told why commands are off, and its command is refused, when a sandbox is required and there is none", async () => {
    let n = 0;
    const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `c${++n}`, name, arguments: JSON.stringify(args) });
    const seen: string[] = [];
    let step = 0;
    const client: ModelClient = {
      name: "fake",
      async turn(r) {
        seen.push(r.system);
        const last = [...r.messages].reverse().find((m) => m.role === "tool");
        if (last && last.role === "tool") seen.push(last.content);
        const calls = step++ === 0 ? [call("run_command", { command: "echo hi" })] : [call("finish", { status: "done", summary: "ok" })];
        return { text: "", toolCalls: calls, finish: "tool_calls", usage: null };
      },
    };
    let ran = false;
    await new ToolEngine({ folder: dir, goal: "x", client, models: [{ id: "m", abilities: { tools: true, vision: false, pdf: false, reasoning: false } }], commands: true, browse: false, sandbox: null, sandboxPolicy: "required", run: async () => { ran = true; return { code: 0, output: "", ended: null, ms: 1 }; } }).run();
    expect(ran).toBe(false);
    // The command tool is not even offered; the agent is told why.
    expect(seen[0]).toContain("not run commands (Commands need a sandbox");
  });
});

const box = detectSandbox();
const native = box && box.kind !== "docker" ? box : null;

describe.skipIf(!native)(`commands in the real sandbox (${native?.label ?? "none on this computer"})`, () => {
  const run = (command: string, network = false) => sandboxedRunner(native!)(command, { cwd: dir, timeoutMs: 30_000, signal: new AbortController().signal, network });

  it("writes in the project folder, but nowhere else", async () => {
    const r = await run(`echo inside > made.txt && (echo out > ${JSON.stringify(path.join(outside, "x.txt"))} && echo WROTE-OUTSIDE || echo REFUSED-OUTSIDE)`);
    expect(fs.readFileSync(path.join(dir, "made.txt"), "utf8").trim()).toBe("inside");
    expect(r.output).toContain("REFUSED-OUTSIDE");
    expect(fs.existsSync(path.join(outside, "x.txt"))).toBe(false);
  });

  it("cannot read the person's home folder, and gets its own empty home", async () => {
    const realHome = fs.realpathSync.native(os.homedir());
    fs.writeFileSync(path.join(outside, "secret.txt"), "s3cret");
    const r = await run(`ls -A ${JSON.stringify(realHome)} 2>/dev/null; echo HOME=$HOME; cat ${JSON.stringify(path.join(outside, "secret.txt"))} 2>/dev/null || echo NO-READ`);
    const lines = r.output.trim().split("\n");
    // Linux: an empty home with only developer tools put back, read-only; macOS: listing it is refused (no lines).
    const tools = new Set(TOOL_DIRS.map((d) => d.split("/")[0]));
    expect(lines.slice(0, -2).filter((l) => !tools.has(l))).toEqual([]);
    expect(lines.at(-2)).not.toBe(`HOME=${realHome}`);
    // Another temporary folder is not the project's: on Linux it is not even there; on macOS temp folders can be read.
    if (native!.kind === "bubblewrap") expect(lines.at(-1)).toBe("NO-READ");
  });

  it("has no network unless the command was approved for it", async () => {
    const probe = `node -e "require('net').connect(443,'1.1.1.1').on('connect',()=>{console.log('NET-OPEN');process.exit(0)}).on('error',(e)=>{console.log('NET-ERR',e.code);process.exit(0)});setTimeout(()=>{console.log('NET-TIMEOUT');process.exit(0)},5000)"`;
    const r = await run(probe);
    expect(r.output).not.toContain("NET-OPEN");
    expect(r.output).toMatch(/NET-(ERR|TIMEOUT)/);
  });

  it("gets no keys from this computer's environment", async () => {
    process.env.ORQ_TEST_API_KEY = "sk-test-not-real";
    try {
      const r = await run("env");
      expect(r.output).not.toContain("sk-test-not-real");
    } finally {
      delete process.env.ORQ_TEST_API_KEY;
    }
  });
});
