import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DockerState } from "./sandbox";

// Getting Docker ready, step by step and always on the user's click: start Docker Desktop when it is
// installed but not running, or download Docker's official installer, check who signed it, and run it
// (Windows asks for admin approval). Nothing here installs silently.
//
// The decisions are in DockerSetup, with the computer behind small functions so they are unit-tested;
// realSetupDeps() at the bottom is the computer.

export type SetupState = "ready" | "not_installed" | "not_running" | "starting" | "downloading" | "verifying" | "installing" | "failed";

export interface SetupView {
  state: SetupState;
  message: string | null;
  // 0–100 while downloading, else null.
  progress: number | null;
  // Install from inside 0rqestra (Windows); elsewhere the button opens Docker's install page.
  canInstall: boolean;
  restartNeeded: boolean;
  platform: NodeJS.Platform;
}

// Docker's own pages (docs.docker.com, docker.com/legal).
export const LICENSE_URL = "https://www.docker.com/legal/docker-subscription-service-agreement";
export const INSTALL_DOCS: Partial<Record<NodeJS.Platform, string>> = {
  win32: "https://docs.docker.com/desktop/setup/install/windows-install/",
  darwin: "https://docs.docker.com/desktop/setup/install/mac-install/",
  linux: "https://docs.docker.com/desktop/setup/install/linux/",
};
export const START_TIMEOUT_MS = 3 * 60_000;
const POLL_MS = 3000;

// The official installers (docs.docker.com/desktop/setup/install/windows-install). Only Windows is installed
// from inside the app for now.
export function installerUrl(platform: NodeJS.Platform, arch: string): string | null {
  if (platform !== "win32") return null;
  if (arch === "x64") return "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe";
  if (arch === "arm64") return "https://desktop.docker.com/win/main/arm64/Docker%20Desktop%20Installer.exe";
  return null;
}

// Every hop of the download stays on https and on Docker's own hosts.
export function trustedDownloadUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && (u.hostname === "docker.com" || u.hostname.endsWith(".docker.com")) && !u.username && !u.password;
}

export interface Signature { status: string; subject: string }

// Windows' own check of the file (Get-AuthenticodeSignature): the signature must be valid, and the
// certificate must belong to Docker Inc.
export function publisherOk(sig: Signature | null): boolean {
  if (!sig || sig.status !== "Valid") return false;
  return /(^|,\s*)O="?Docker,? Inc\.?"?\s*(,|$)/i.test(sig.subject);
}

export interface SetupDeps {
  platform: NodeJS.Platform;
  arch: string;
  check: () => Promise<DockerState>;
  startDesktop: () => Promise<void>;
  download: (url: string, dest: string, onProgress: (percent: number) => void) => Promise<void>;
  verify: (file: string) => Promise<Signature | null>;
  // Runs the installer with the OS's admin prompt; resolves with its exit code (null: the user said no).
  runInstaller: (file: string) => Promise<number | null>;
  tempDir: () => string;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

export class DockerSetup {
  private view: SetupView;
  private busy: Promise<SetupView> | null = null;
  private wasReady = false;
  private readonly listeners = new Set<(view: SetupView) => void>();
  private readonly readyListeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(private readonly d: SetupDeps) {
    this.now = d.now ?? Date.now;
    this.wait = d.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.view = { state: "not_installed", message: null, progress: null, canInstall: installerUrl(d.platform, d.arch) !== null, restartNeeded: false, platform: d.platform };
  }

  onChange(fn: (view: SetupView) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // Called once each time Docker becomes ready (the preview and the engine's checks use it at once).
  onReady(fn: () => void): () => void {
    this.readyListeners.add(fn);
    return () => this.readyListeners.delete(fn);
  }

  current(): SetupView {
    return { ...this.view };
  }

  private set(patch: Partial<SetupView>): SetupView {
    this.view = { ...this.view, ...patch };
    const view = this.current();
    for (const fn of this.listeners) fn(view);
    if (view.state === "ready" && !this.wasReady) for (const fn of this.readyListeners) fn();
    this.wasReady = view.state === "ready";
    return view;
  }

  // Reads Docker's state again (also while nothing is in progress, to notice Docker started by hand).
  async check(): Promise<SetupView> {
    if (this.busy) return this.current();
    const s = await this.d.check().catch(() => ({ state: "not_installed" as const, message: null }));
    return this.set({ state: s.state, message: s.state === "ready" ? null : s.message, progress: null, ...(s.state === "ready" ? { restartNeeded: false } : {}) });
  }

  start(): Promise<SetupView> {
    return this.once(() => this.startAndWait());
  }

  install(): Promise<SetupView> {
    return this.once(async () => {
      const url = installerUrl(this.d.platform, this.d.arch);
      if (!url) return this.set({ state: "failed", message: "Installing from inside 0rqestra works on Windows for now. Install Docker Desktop from Docker's page, then press Check again." });
      const before = await this.d.check().catch(() => ({ state: "not_installed" as const, message: null }));
      if (before.state === "ready") return this.set({ state: "ready", message: null });
      if (before.state === "not_running") return this.startAndWait();
      const dir = this.d.tempDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "Docker Desktop Installer.exe");
      try {
        fs.rmSync(file, { force: true });
        this.set({ state: "downloading", message: "Downloading Docker Desktop from docker.com…", progress: 0 });
        await this.d.download(url, file, (percent) => this.set({ progress: Math.max(0, Math.min(100, Math.round(percent))) }));
        this.set({ state: "verifying", message: "Checking that the installer is signed by Docker…", progress: null });
        const sig = await this.d.verify(file).catch(() => null);
        if (!publisherOk(sig)) {
          fs.rmSync(file, { force: true });
          return this.set({ state: "failed", message: "The downloaded installer is not signed by Docker Inc, so it was deleted and not run. Try again later, or install Docker Desktop from docker.com yourself." });
        }
        this.set({ state: "installing", message: "Docker's installer is open. Windows asks for your approval; then follow its steps (keep “Use WSL 2” on)." });
        const code = await this.d.runInstaller(file);
        if (code === null) return this.set({ state: "failed", message: "The installer did not get admin approval, so nothing was installed. Press Install Docker to try again." });
        const restart = code === 3010 || code === 1641;
        if (code !== 0 && !restart) return this.set({ state: "failed", message: `Docker's installer stopped (code ${code}). Nothing else was changed. Its window said why; press Install Docker to try again.` });
        if (restart) return this.set({ state: "not_running", restartNeeded: true, message: "Docker Desktop is installed. Windows needs a restart to finish setting up WSL 2. Restart, then open 0rqestra and press Start Docker." });
        return this.startAndWait(true);
      } catch (error) {
        return this.set({ state: "failed", message: `Docker Desktop could not be downloaded: ${error instanceof Error ? error.message : String(error)}`, progress: null });
      } finally {
        fs.rmSync(file, { force: true });
      }
    });
  }

  private async once(fn: () => Promise<SetupView>): Promise<SetupView> {
    if (this.busy) return this.busy;
    this.busy = fn().finally(() => { this.busy = null; });
    return this.busy;
  }

  private async startAndWait(justInstalled = false): Promise<SetupView> {
    this.set({ state: "starting", message: justInstalled ? "Installed. Starting Docker Desktop for the first time (accept its terms in its window)…" : "Starting Docker Desktop…", progress: null });
    try {
      await this.d.startDesktop();
    } catch (error) {
      return this.set({ state: "failed", message: `Docker Desktop could not be started: ${error instanceof Error ? error.message : String(error)}` });
    }
    const deadline = this.now() + START_TIMEOUT_MS;
    for (;;) {
      const s = await this.d.check().catch(() => ({ state: "not_running" as const, message: null }));
      if (s.state === "ready") return this.set({ state: "ready", message: null, restartNeeded: false });
      if (this.now() >= deadline) {
        return this.set({
          state: "failed",
          restartNeeded: justInstalled,
          message: justInstalled
            ? "Docker Desktop did not become ready within 3 minutes. If it asked you to sign out or restart Windows (to finish WSL 2), do that; otherwise open Docker Desktop to see what it needs, then press Check again."
            : "Docker Desktop did not become ready within 3 minutes. Open it to see what it needs (it may ask you to accept its terms or to update WSL), then press Check again.",
        });
      }
      await this.wait(POLL_MS);
    }
  }
}

// ---- The computer ----

const ps = (script: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ code: number | null; out: string }> =>
  new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out = (out + d.toString("utf8")).slice(-20_000); });
    child.stderr.on("data", (d: Buffer) => { out = (out + d.toString("utf8")).slice(-20_000); });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", () => { clearTimeout(timer); resolve({ code: null, out }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });

// Where Docker Desktop's program is after an install for all users or for this user only.
export function desktopExe(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env.ProgramFiles && path.join(env.ProgramFiles, "Docker", "Docker", "Docker Desktop.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "DockerDesktop", "Docker Desktop.exe"),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

async function download(url: string, dest: string, onProgress: (percent: number) => void): Promise<void> {
  let current = url;
  let response: Response | null = null;
  for (let hop = 0; hop < 6; hop++) {
    if (!trustedDownloadUrl(current)) throw new Error("the download left docker.com, so it was stopped.");
    response = await fetch(current, { redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (!next) throw new Error("docker.com sent an empty redirect.");
      current = new URL(next, current).toString();
      continue;
    }
    break;
  }
  if (!response || !response.ok || !response.body) throw new Error(`docker.com answered ${response?.status ?? "nothing"}.`);
  const total = Number(response.headers.get("content-length")) || 0;
  const out = fs.createWriteStream(dest);
  let got = 0;
  let last = -1;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
      const pct = total ? Math.floor((got / total) * 100) : -1;
      if (pct !== last && pct >= 0) { last = pct; onProgress(pct); }
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()));
  }
  if (total && got !== total) throw new Error("the download was cut off.");
}

export function realSetupDeps(o: { check: () => Promise<DockerState>; tempDir: () => string }): SetupDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    check: o.check,
    tempDir: o.tempDir,
    download,
    // The file's path goes in through the environment, never into the command text.
    async verify(file) {
      const r = await ps("$s = Get-AuthenticodeSignature -LiteralPath $env:ORQ_FILE; [pscustomobject]@{ status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress", { ORQ_FILE: file }, 60_000);
      try {
        const v = JSON.parse(r.out.trim().split(/\r?\n/).pop() ?? "") as { status?: unknown; subject?: unknown };
        return typeof v.status === "string" && typeof v.subject === "string" ? { status: v.status, subject: v.subject } : null;
      } catch {
        return null;
      }
    },
    // "install" with Docker's own window (no --quiet): the user sees each step and its license. -Verb RunAs
    // brings up Windows' approval prompt; saying no ends Start-Process with an error.
    async runInstaller(file) {
      const r = await ps("try { $p = Start-Process -FilePath $env:ORQ_FILE -ArgumentList 'install' -Verb RunAs -Wait -PassThru -ErrorAction Stop; Write-Output (\"exit=\" + $p.ExitCode) } catch { Write-Output 'exit=declined' }", { ORQ_FILE: file }, 60 * 60_000);
      const m = /exit=(-?\d+|declined)/.exec(r.out);
      if (!m || m[1] === "declined") return null;
      return Number(m[1]);
    },
    async startDesktop() {
      if (process.platform === "win32") {
        const exe = desktopExe();
        if (!exe) throw new Error("Docker Desktop's program was not found. Open it from the Start menu.");
        spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: false }).unref();
        return;
      }
      if (process.platform === "darwin") {
        spawn("open", ["-a", "Docker"], { detached: true, stdio: "ignore" }).unref();
        return;
      }
      spawn("systemctl", ["--user", "start", "docker-desktop"], { detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
    },
  };
}
