import fs from "node:fs";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import type { AppStatus } from "./sandbox";

// Desktop apps the team built (Electron, Tauri, a built program) cannot show inside a container's window,
// so they run on this computer, outside Docker, with the user's own permissions. That is less isolated
// than the preview, so:
//  - before the first launch of each project's app, the user confirms the exact command;
//  - only the project's own start script (npm run <script>) or its built executable can run, nothing else,
//    and a changed command needs a new confirmation;
//  - Stop ends the whole process tree.

export interface DesktopPlan {
  // What runs, in order: an install step when the packages are missing, then the app.
  steps: { command: "npm" | "exe"; args: string[] }[];
  cwd: string;
  // The exact text the confirmation shows, and what an approval is tied to.
  display: string;
}

const SCRIPT = /^[A-Za-z0-9:_.-]{1,60}$/;
const PREFERRED = ["start", "dev", "electron:dev", "electron:start", "tauri:dev", "tauri", "desktop"];

// Which script starts the desktop app: the first of the usual names whose command names Electron or Tauri;
// else "start" or "dev".
export function desktopScript(pkg: unknown): string | null {
  const scripts = pkg && typeof pkg === "object" ? (pkg as { scripts?: unknown }).scripts : null;
  if (!scripts || typeof scripts !== "object") return null;
  const s = scripts as Record<string, unknown>;
  const ok = (name: string) => SCRIPT.test(name) && typeof s[name] === "string" && (s[name] as string).trim() !== "";
  const named = PREFERRED.find((n) => ok(n) && /\b(electron|tauri)\b/.test(String(s[n])));
  if (named) return named;
  if (ok("tauri") && ok("dev")) return "dev";
  return ["start", "dev"].find(ok) ?? null;
}

// A program the team built: dist/, release/, out/, build/ or bin/ (an .exe on Windows, an AppImage on Linux).
// `nested`: also one folder down (a product folder in the project), as the product list looks for it.
export function builtExecutable(files: string[], platform: NodeJS.Platform = process.platform, nested = false): string | null {
  const ext = platform === "win32" ? "exe" : platform === "linux" ? "AppImage" : null;
  const re = ext ? new RegExp(`^${nested ? "([^/]+/)?" : ""}(dist|release|out|build|bin)/([^/]+/)?[^/]+\\.${ext}$`, "i") : null;
  if (!re) return null;
  return files.filter((f) => re.test(f) && !/(uninstall|setup|installer)/i.test(f)).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0] ?? null;
}

export function desktopPlan(folder: string, pkg: unknown, files: string[], platform: NodeJS.Platform = process.platform): DesktopPlan | { error: string } {
  if (pkg) {
    const script = desktopScript(pkg);
    if (!script) return { error: 'package.json has no "start" or "dev" script, so there is nothing to launch.' };
    const install = !fs.existsSync(path.join(folder, "node_modules"));
    const steps: DesktopPlan["steps"] = [...(install ? [{ command: "npm" as const, args: [files.includes("package-lock.json") ? "ci" : "install"] }] : []), { command: "npm", args: ["run", script] }];
    return { steps, cwd: folder, display: steps.map((s) => `npm ${s.args.join(" ")}`).join(", then ") };
  }
  const exe = builtExecutable(files, platform);
  if (!exe) return { error: "No start script or built program was found, so there is nothing to launch." };
  const full = path.join(folder, ...exe.split("/"));
  return { steps: [{ command: "exe", args: [full] }], cwd: path.dirname(full), display: full };
}

// The confirmations, per project and app, tied to the exact command (kept in a file in the app's data).
export class DesktopApprovals {
  private data: Record<string, string>;
  constructor(private readonly file: string | null) {
    try {
      this.data = file && fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>) : {};
    } catch {
      this.data = {};
    }
  }
  private key(projectId: string, productId: string) { return `${projectId}/${productId}`; }
  approved(projectId: string, productId: string, display: string): boolean { return this.data[this.key(projectId, productId)] === display; }
  approve(projectId: string, productId: string, display: string): void {
    this.data[this.key(projectId, productId)] = display;
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    }
  }
}

export interface DesktopLauncherOptions {
  // Starts one step; the command is "npm" (the project's script) or the executable's full path.
  spawn: (step: { command: "npm" | "exe"; args: string[] }, cwd: string) => ChildProcess;
  // Ends the process and every child it started.
  killTree: (child: ChildProcess) => void;
  approvals: DesktopApprovals;
  emit: (projectId: string, productId: string, status: AppStatus) => void;
  now?: () => number;
}

const MAX_LOG = 200;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

export type LaunchAnswer = { state: "needs_confirmation"; command: string; cwd: string } | { state: "started" } | { state: "failed"; message: string };

export class DesktopLauncher {
  private apps = new Map<string, { projectId: string; productId: string; child: ChildProcess | null; status: AppStatus; generation: number }>();
  private readonly now: () => number;
  constructor(private readonly o: DesktopLauncherOptions) {
    this.now = o.now ?? Date.now;
  }

  status(projectId: string): Record<string, AppStatus> {
    const out: Record<string, AppStatus> = {};
    for (const a of this.apps.values()) if (a.projectId === projectId) out[a.productId] = { ...a.status, log: [...a.status.log] };
    return out;
  }

  private entry(projectId: string, productId: string) {
    const key = `${projectId}/${productId}`;
    let e = this.apps.get(key);
    if (!e) {
      e = { projectId, productId, child: null, status: { state: "stopped", message: null, port: null, startedAt: null, log: [] }, generation: 0 };
      this.apps.set(key, e);
    }
    return e;
  }

  private set(e: ReturnType<DesktopLauncher["entry"]>, patch: Partial<AppStatus>) {
    e.status = { ...e.status, ...patch };
    this.o.emit(e.projectId, e.productId, { ...e.status, log: [...e.status.log] });
  }

  private line(e: ReturnType<DesktopLauncher["entry"]>, text: string) {
    for (const raw of text.split(/\r?\n/)) {
      const clean = raw.replace(ANSI, "").slice(0, 500);
      if (clean.trim()) e.status.log = [...e.status.log, clean].slice(-MAX_LOG);
    }
    this.o.emit(e.projectId, e.productId, { ...e.status, log: [...e.status.log] });
  }

  // Launches only with a confirmation of this exact command, given now (`confirmed`) or before.
  launch(projectId: string, productId: string, plan: DesktopPlan | { error: string }, confirmed: unknown): LaunchAnswer {
    const e = this.entry(projectId, productId);
    if ("error" in plan) {
      this.set(e, { state: "failed", message: plan.error });
      return { state: "failed", message: plan.error };
    }
    if (["preparing", "installing", "starting", "running"].includes(e.status.state)) return { state: "started" };
    if (!this.o.approvals.approved(projectId, productId, plan.display)) {
      if (confirmed !== plan.display) return { state: "needs_confirmation", command: plan.display, cwd: plan.cwd };
      this.o.approvals.approve(projectId, productId, plan.display);
    }
    const generation = ++e.generation;
    this.set(e, { state: "preparing", message: "Launching on this computer…", port: null, startedAt: null, log: [] });
    void this.runSteps(e, plan, generation);
    return { state: "started" };
  }

  private async runSteps(e: ReturnType<DesktopLauncher["entry"]>, plan: DesktopPlan, generation: number) {
    for (let i = 0; i < plan.steps.length; i++) {
      const step = plan.steps[i]!;
      const last = i === plan.steps.length - 1;
      if (e.generation !== generation) return;
      this.set(e, last ? { state: "starting", message: `Starting ${step.command === "npm" ? `npm ${step.args.join(" ")}` : path.basename(step.args[0]!)}…` } : { state: "installing", message: `Installing packages (npm ${step.args.join(" ")})…` });
      let child: ChildProcess;
      try {
        child = this.o.spawn(step, plan.cwd);
      } catch (error) {
        this.set(e, { state: "failed", message: `It could not be launched: ${error instanceof Error ? error.message : String(error)}` });
        return;
      }
      e.child = child;
      child.stdout?.on("data", (d: Buffer) => this.line(e, d.toString("utf8")));
      child.stderr?.on("data", (d: Buffer) => this.line(e, d.toString("utf8")));
      const outcome = await new Promise<{ code: number | null; error: string | null }>((resolve) => {
        let settled = false;
        child.on("error", (err) => { if (!settled) { settled = true; resolve({ code: null, error: err.message }); } });
        child.on("exit", (code) => { if (!settled) { settled = true; resolve({ code, error: null }); } });
        if (last) {
          // The app's process keeps running: it counts as running once it started without failing at once.
          setTimeout(() => { if (!settled && e.generation === generation) this.set(e, { state: "running", message: null, startedAt: this.now() }); }, 1500).unref?.();
        }
      });
      if (e.child === child) e.child = null;
      if (e.generation !== generation) return;
      if (outcome.error) { this.set(e, { state: "failed", message: `It could not be launched: ${outcome.error}` }); return; }
      if (!last && outcome.code !== 0) { this.set(e, { state: "failed", message: "Installing the packages failed. The log says why." }); return; }
      if (last) {
        this.set(e, outcome.code === 0 ? { state: "stopped", message: "The app was closed.", startedAt: null } : { state: "failed", message: `The app stopped (code ${outcome.code}). The log says why.`, startedAt: null });
        return;
      }
    }
  }

  stop(projectId: string, productId: string): void {
    const e = this.apps.get(`${projectId}/${productId}`);
    if (!e) return;
    e.generation += 1;
    if (e.child) this.o.killTree(e.child);
    e.child = null;
    this.set(e, { state: "stopped", message: null, startedAt: null });
  }

  stopProject(projectId: string): void {
    for (const e of [...this.apps.values()]) if (e.projectId === projectId) this.stop(e.projectId, e.productId);
  }

  stopAll(): void {
    for (const e of [...this.apps.values()]) if (e.child) this.o.killTree(e.child);
  }

  running(projectId: string, productId: string): boolean {
    const s = this.apps.get(`${projectId}/${productId}`)?.status.state;
    return s === "running" || s === "starting" || s === "installing" || s === "preparing";
  }
}
