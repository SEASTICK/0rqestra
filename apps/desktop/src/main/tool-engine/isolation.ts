import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The sandbox for agents' commands (run_command, run_tests, install_dependencies). The path checks in guard.ts only
// cover the file tools; a command can run any program, and that program could read or write anything the person
// can. So every such command runs inside the operating system's own sandbox:
//
// - macOS: sandbox-exec with a profile written here. Writes only in the project folder and its own home; no
//   reading of the home folder except the project and installed developer tools (nvm, volta, pyenv, ...); no
//   network unless the person approved the command for it.
// - Linux: bubblewrap (bwrap). The same rules, plus its own process, IPC and network namespaces: the computer's
//   other processes are not visible, and without approval there is no network at all.
// - Elsewhere (Windows), or when neither works: Docker, when it is installed and running: a locked container that
//   sees only the project folder (no capabilities, no new privileges, limited memory and processes).
//
// Every command also gets its own empty home folder (HOME, USERPROFILE), so tools put their caches and settings
// there instead of reading the person's. git and gh (fixed programs with fixed arguments, tools.ts) are not run in
// the sandbox: they need the person's own sign-in to push.
//
// Not covered: a sandbox is only as good as the operating system's; sandbox-exec is deprecated by Apple (it still
// works); Docker on Windows depends on Docker Desktop's own settings.

export type SandboxKind = "macos" | "bubblewrap" | "docker";

export interface SandboxSpec {
  // The project folder (its real path): the only place the command may write besides temporary folders.
  folder: string;
  // A fresh, empty folder that is the command's home.
  home: string;
  // The command line, run with /bin/sh -c (or inside the container).
  command: string;
  // Network access: only for a command the person approved (install, push, network).
  network: boolean;
}

export interface Sandbox {
  kind: SandboxKind;
  // What a person reads: which sandbox, in a few words.
  label: string;
  // The program and its arguments that run `spec.command` in the sandbox.
  wrap(spec: SandboxSpec): { file: string; args: string[] };
}

// Folders in the home folder that hold developer tools (not secrets), readable inside the sandbox on macOS and Linux
// so `node`, `python` and the like installed there still work.
export const TOOL_DIRS = [
  ".nvm", ".volta", ".fnm", ".asdf", ".pyenv", ".rbenv", ".rustup", ".cargo", ".bun", ".deno", ".sdkman", ".local/bin", ".local/share/pnpm",
  ".local/share/fnm", ".local/share/mise", ".local/share/uv", ".local/pipx", "go", ".dotnet", "Library/pnpm", ".npm-global",
];

// Program folders on PATH that lie in the home folder (a node or python installed there, anywhere) stay readable.
// A `bin` folder deep enough in (like ~/hostedtoolcache/node/22/arm64/bin) brings its tool folder with it, for the
// tool's lib; a shallow one (~/.local/bin) only itself, so ~/.local, ~/.claude and the like stay closed. Never the
// home folder itself, and never a path through a folder that holds secrets or personal files.
export function pathToolDirs(realHome: string, pathVar: string | undefined, sep = ":"): string[] {
  const out = new Set<string>();
  const home = realHome.replace(/\/+$/, "");
  for (const entry of (pathVar ?? "").split(sep)) {
    const p = entry.trim().replace(/\/+$/, "");
    if (!p.startsWith(`${home}/`)) continue;
    const parent = path.posix.dirname(p);
    const depth = parent.slice(home.length).split("/").filter(Boolean).length;
    const dir = path.posix.basename(p) === "bin" && depth >= 2 ? parent : p;
    const parts = dir.slice(home.length + 1).split("/");
    if (parts.some((x) => [".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker", ".config", ".claude", ".codex", ".gemini", "Library", "Documents", "Desktop", "Downloads"].includes(x))) continue;
    out.add(dir);
  }
  return [...out];
}

const QUOTE = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

// The macOS sandbox profile. Rules later in the profile take precedence over earlier ones. Paths here are always
// macOS paths (posix), whatever computer builds the profile.
export function macProfile(spec: SandboxSpec, realHome: string, extraRead: string[] = []): string {
  const lines = ["(version 1)", "(allow default)"];
  if (!spec.network) lines.push("(deny network*)", '(allow network* (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))');
  // Reading: nothing in the person's home folder, except developer tools and the project. Facts about folders
  // (file-read-metadata: that a folder exists, not what is in it) stay readable, so the project can be reached.
  lines.push(`(deny file-read* (subpath ${QUOTE(realHome)}))`);
  lines.push(`(allow file-read-metadata (subpath ${QUOTE(realHome)}))`);
  lines.push(`(allow file-read* ${[...TOOL_DIRS.map((d) => path.posix.join(realHome, d)), ...extraRead].map((d) => `(subpath ${QUOTE(d)})`).join(" ")})`);
  // Writing: only the project and the command's own home (its TMPDIR is in there too), and the usual devices.
  lines.push("(deny file-write*)");
  const writable = [spec.folder, spec.home].map((p) => `(subpath ${QUOTE(p)})`).join(" ");
  lines.push(`(allow file-read* file-write* ${writable})`);
  lines.push('(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/tty") (regex #"^/dev/fd/"))');
  return lines.join("\n");
}

export function bwrapArgs(spec: SandboxSpec, realHome: string, extraRead: string[] = []): string[] {
  const args = ["--die-with-parent", "--new-session", "--unshare-all", ...(spec.network ? ["--share-net"] : [])];
  args.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run", "--tmpfs", "/var/tmp");
  // The person's home is replaced by an empty one; developer tools are put back, read-only.
  if (realHome && realHome !== "/") {
    args.push("--tmpfs", realHome);
    for (const d of [...TOOL_DIRS.map((t) => path.posix.join(realHome, t)), ...extraRead]) args.push("--ro-bind-try", d, d);
  }
  args.push("--bind", spec.home, spec.home, "--bind", spec.folder, spec.folder, "--chdir", spec.folder, "/bin/sh", "-c", spec.command);
  return args;
}

export const DOCKER_IMAGE = "node:22-bookworm";

export function dockerArgs(spec: SandboxSpec): string[] {
  return [
    "run", "--rm", "-i", "--network", spec.network ? "bridge" : "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--pids-limit", "512", "--memory", "2g", "--cpus", "2", "--label", "dev.orqestra.command=1",
    "-v", `${spec.folder}:/work`, "-w", "/work", "-e", "HOME=/tmp/home", DOCKER_IMAGE, "sh", "-c", `mkdir -p /tmp/home && ${spec.command}`,
  ];
}

function works(file: string, args: string[]): boolean {
  try {
    const r = spawnSync(file, args, { timeout: 20_000, stdio: "ignore", windowsHide: true });
    return r.status === 0;
  } catch {
    return false;
  }
}

// Docker that is running and runs Linux containers (Docker Desktop on Windows can be switched to Windows containers).
function linuxDocker(docker: string): boolean {
  try {
    const r = spawnSync(docker, ["info", "--format", "{{.OSType}}"], { timeout: 20_000, encoding: "utf8", windowsHide: true });
    return r.status === 0 && r.stdout.trim() === "linux";
  } catch {
    return false;
  }
}

function existing(paths: string[]): string | null {
  return paths.find((p) => fs.existsSync(p)) ?? null;
}

// The sandbox this computer can use, checked by running a harmless command in it once. null: none works.
export function detectSandbox(o: { platform?: NodeJS.Platform; docker?: string | null } = {}): Sandbox | null {
  const platform = o.platform ?? process.platform;
  const realHome = (() => {
    try { return fs.realpathSync.native(os.homedir()); } catch { return os.homedir(); }
  })();
  const tools = platform === "win32" ? [] : pathToolDirs(realHome, process.env.PATH);
  if (platform === "darwin") {
    const exec = existing(["/usr/bin/sandbox-exec"]);
    if (exec) {
      const box: Sandbox = { kind: "macos", label: "the macOS sandbox", wrap: (s) => ({ file: exec, args: ["-p", macProfile(s, realHome, tools), "/bin/sh", "-c", s.command] }) };
      const probe = fs.mkdtempSync(path.join(os.tmpdir(), "orq-probe-"));
      try {
        const w = box.wrap({ folder: probe, home: probe, command: "true", network: false });
        if (works(w.file, w.args)) return box;
      } finally {
        fs.rmSync(probe, { recursive: true, force: true });
      }
    }
  }
  if (platform === "linux") {
    const bwrap = existing(["/usr/bin/bwrap", "/usr/local/bin/bwrap"]);
    if (bwrap) {
      const box: Sandbox = { kind: "bubblewrap", label: "bubblewrap", wrap: (s) => ({ file: bwrap, args: bwrapArgs(s, realHome, tools) }) };
      const probe = fs.mkdtempSync(path.join(os.tmpdir(), "orq-probe-"));
      try {
        const w = box.wrap({ folder: probe, home: probe, command: "true", network: false });
        if (works(w.file, w.args)) return box;
      } finally {
        fs.rmSync(probe, { recursive: true, force: true });
      }
    }
  }
  const docker = o.docker;
  if (docker && linuxDocker(docker)) {
    return { kind: "docker", label: "a Docker container", wrap: (s) => ({ file: docker, args: dockerArgs(s) }) };
  }
  return null;
}

// Whether commands may run, and in what: the customer app requires a sandbox; Orqestra Dev uses one when there is one
// and otherwise runs commands as before (the person's own computer and choice).
export type SandboxPolicy = "required" | "preferred";

export function commandsAllowed(policy: SandboxPolicy, sandbox: Sandbox | null): { ok: true } | { ok: false; reason: string } {
  if (sandbox || policy === "preferred") return { ok: true };
  return {
    ok: false,
    reason: process.platform === "win32"
      ? "Commands need a sandbox, and on Windows that is Docker Desktop, which is not installed or not running. Agents can still read and write files."
      : "Commands need a sandbox, and none works on this computer (on Linux, install bubblewrap). Agents can still read and write files.",
  };
}
