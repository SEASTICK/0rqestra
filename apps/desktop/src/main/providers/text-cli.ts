import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPrompt } from "./history";
import { findBinary, killTree, MODEL_NAME, providerEnv, runShort, spawnTool, type ToolBinary } from "./process";
import { toolEnvironment } from "./tool-env";
import { withTextFiles } from "../attachments";
import { EventQueue, type ChatEvent, type ChatHandle, type ChatRequest, type ModelOption, type ProviderAdapter, type ProviderId, type ProviderStatus } from "./types";

// A tool that answers one prompt in plain text and is signed in with the person's own subscription: GitHub Copilot
// (Copilot CLI, GitHub account) and Kimi (Kimi Code CLI, Kimi account). One adapter, one spec per tool.
//
// What is known and what is not (both CLIs were read from their own documentation and package, 2026-12-01, and
// neither was run on a computer with an account):
// - The command lines are the documented ones: `copilot -p <prompt> -s --no-ask-user …` and
//   `kimi -p <prompt> --output-format text`. The answer is read as plain text from stdout (no event format is
//   assumed), and what the tool writes while it works is shown as it arrives.
// - Neither has a "who am I" command that costs nothing. Sign-in is therefore read from what the tool stores
//   locally when that is known (Copilot's config), and otherwise proven by a chat that worked ("Test" in AI
//   accounts). A chat that fails with a sign-in message clears it again.
// - No API key or token from the environment reaches the tool (only the account sign-in), and the tool starts in
//   an empty folder. Copilot's tools are all switched off by name. Kimi Code has no such switch, so it gets the
//   same empty folder, no approvals, an idle limit, and an instruction to answer in text only.

export interface TextCliSpec {
  id: Extract<ProviderId, "copilot" | "kimi">;
  name: string;
  binary: string;
  // Environment variables that would sign the tool in some other way than the account (tokens, keys, gateways).
  blockedEnv: RegExp;
  chatArgs(model: string | null, prompt: string): string[];
  models: ModelOption[];
  // What the tool's own config says about the sign-in: the account name, false for "signed out", null for unknown.
  localLogin(env: NodeJS.ProcessEnv): { who: string | null } | false | null;
  notSignedIn: RegExp;
  quota: RegExp;
  signInText: string;
  // When the tool's own default model fails with this message (and nothing was answered), the chat is tried once
  // more with the fallback model, and the model that worked is remembered for next time.
  fallback?: { when: RegExp; model: string };
  // Something else the tool needs on this computer, checked before it is used: a sentence to show, or null.
  requirement?: (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string | null;
  // Cleans the tool's own decoration from the answer (Kimi Code puts a bullet before each paragraph).
  cleanAnswer?: (text: string) => string;
}

export interface TextCliOptions {
  find?: () => ToolBinary | null;
  prefixArgs?: string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  // Where "a chat worked" is remembered between starts (a small JSON file). Optional.
  stateFile?: string;
  // Written by the sign-in window when the tool's own login command finished without an error.
  signInMarker?: string;
  // For tests: the system the requirement check assumes (default: this computer's).
  platform?: NodeJS.Platform;
}

export const MAX_TEXT_PROMPT_CHARS = 24_000;
// Terminal colour codes in a tool's output; matching them needs the escape character.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const home = (env: NodeJS.ProcessEnv) => env.USERPROFILE ?? env.HOME ?? os.homedir();

// Tool names Copilot CLI documents for --excluded-tools (shell, files, subagents, web, skills, questions).
const COPILOT_TOOLS = ["bash", "powershell", "list_bash", "list_powershell", "read_bash", "read_powershell", "stop_bash", "stop_powershell", "write_bash", "write_powershell", "apply_patch", "create", "edit", "view", "list_agents", "read_agent", "task", "write_agent", "ask_user", "glob", "grep", "rg", "skill", "web_fetch"];

export const COPILOT: TextCliSpec = {
  id: "copilot",
  name: "GitHub Copilot",
  binary: "copilot",
  blockedEnv: /^(COPILOT_GITHUB_TOKEN|GH_TOKEN|GITHUB_TOKEN|COPILOT_PROVIDER_.*|COPILOT_ALLOW_ALL)$/,
  models: [{ id: "default", label: "Default", efforts: [], isDefault: true }, { id: "auto", label: "Auto (Copilot picks)", efforts: [], isDefault: false }],
  chatArgs: (model, prompt) => [
    `--prompt=${prompt}`, "--silent", "--no-color", "--no-ask-user", "--stream", "on", "--disable-builtin-mcps",
    `--excluded-tools=${COPILOT_TOOLS.join(",")}`, "--deny-tool=shell", "--deny-tool=write", "--deny-tool=url", "--deny-tool=memory",
    ...(model && model !== "default" ? [`--model=${model}`] : []),
  ],
  // ~/.copilot/config.json (or $COPILOT_HOME) lists the accounts that signed in: "logged_in_users" and "last_logged_in_user".
  localLogin: (env) => {
    const dir = env.COPILOT_HOME || path.join(home(env), ".copilot");
    for (const file of ["config.json", "settings.json"]) {
      try {
        const raw = fs.readFileSync(path.join(dir, file), "utf8").split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join("\n");
        const json = JSON.parse(raw) as { logged_in_users?: { login?: unknown }[]; last_logged_in_user?: { login?: unknown } };
        const last = typeof json.last_logged_in_user?.login === "string" ? json.last_logged_in_user.login : null;
        const first = json.logged_in_users?.find((u) => typeof u?.login === "string")?.login;
        if (last || first) return { who: (last ?? first) as string };
        if (Array.isArray(json.logged_in_users)) return false;
      } catch {
        /* not this file */
      }
    }
    return null;
  },
  notSignedIn: /not (logged|signed) in|\/login|copilot login|authenticat|unauthori[sz]ed|\b401\b|no (active )?copilot subscription|not have access to copilot|copilot (is )?not enabled/i,
  quota: /rate.?limit|quota|premium requests?|usage limit|too many requests|\b429\b|exceeded/i,
  signInText: "In the window that opens, follow the GitHub sign-in (a browser opens, or a code to enter at github.com/login/device). Then close it.",
};

export const KIMI: TextCliSpec = {
  id: "kimi",
  name: "Kimi",
  binary: "kimi",
  blockedEnv: /^(KIMI_.*|MOONSHOT_.*)$/,
  models: [
    { id: "default", label: "Default", efforts: [], isDefault: true },
    { id: "kimi-code/kimi-for-coding", label: "Kimi for Coding", efforts: [], isDefault: false },
  ],
  // Kimi Code's default (kimi-code/k3, highest effort) is not open to every membership. It then only says
  // "Prompt turn ended with reason: failed", so the model that every Kimi Code membership has is tried instead.
  fallback: { when: /turn ended with reason:\s*failed|model.*(not (available|found|supported)|unavailable)/i, model: "kimi-code/kimi-for-coding" },
  chatArgs: (model, prompt) => ["--prompt", prompt, "--output-format", "text", ...(model && model !== "default" ? ["--model", model] : [])],
  // `kimi login` keeps the sign-in in Kimi Code's home folder (KIMI_CODE_HOME, else ~/.kimi-code; the older Kimi CLI
  // used ~/.kimi or KIMI_SHARE_DIR). Its exact file is not documented, so a non-empty credentials file in either
  // counts; a missing one proves nothing, and a chat that worked (Test) is what settles it.
  localLogin: (env) => {
    const dirs = [env.KIMI_CODE_HOME || path.join(home(env), ".kimi-code"), env.KIMI_SHARE_DIR || path.join(home(env), ".kimi")];
    for (const dir of dirs) {
      try {
        const folder = path.join(dir, "credentials");
        if (fs.readdirSync(folder).some((f) => /\.json$/i.test(f) && fs.statSync(path.join(folder, f)).size > 0)) return { who: null };
      } catch {
        /* not here */
      }
    }
    return null;
  },
  // Kimi Code on Windows runs its commands in Git Bash, so it needs Git for Windows (or KIMI_SHELL_PATH to a bash.exe).
  requirement: (env, platform) => (platform === "win32" && !gitBash(env) ? "Kimi Code needs Git for Windows on this computer (it uses Git Bash). Install Git from git-scm.com, then choose Check again." : null),
  // Kimi Code starts each paragraph of its reply with a bullet.
  cleanAnswer: (text) => text.replace(/^[ \t]*[•●⏺][ \t]?/gm, ""),
  notSignedIn: /not (logged|signed) in|\/login|kimi login|authenticat|unauthori[sz]ed|\b401\b|api key|credential|no (provider|model)|please (log|sign) in/i,
  quota: /rate.?limit|quota|usage limit|too many requests|\b429\b|insufficient|exceeded|membership/i,
  signInText: "In the window that opens, follow the Kimi sign-in (a browser opens with a code to confirm). Then close it.",
};

// Git Bash for Kimi Code on Windows: KIMI_SHELL_PATH, Git's usual install folders, or next to git.exe on PATH.
export function gitBash(env: NodeJS.ProcessEnv): string | null {
  const candidates = [env.KIMI_SHELL_PATH ?? ""];
  for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")]) {
    if (base) candidates.push(path.join(base, "Git", "bin", "bash.exe"));
  }
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path");
  for (const dir of (pathKey ? env[pathKey] ?? "" : "").split(";").filter(Boolean)) {
    if (/[\\/]git[\\/](cmd|bin)[\\/]?$/i.test(dir)) candidates.push(path.join(dir, "..", "bin", "bash.exe"));
  }
  return candidates.find((c) => c && fs.existsSync(c)) ?? null;
}

export function classifyText(spec: TextCliSpec, message: string): { reason: Extract<ChatEvent, { type: "failed" }>["reason"]; message: string } {
  const clean = message.replace(ANSI, "").replace(/\s+/g, " ").trim();
  if (spec.quota.test(clean)) return { reason: "usage_limit", message: clean.slice(0, 300) || `Your ${spec.name} usage limit is reached.` };
  if (spec.notSignedIn.test(clean)) return { reason: "not_signed_in", message: `${spec.name} is not signed in. Open AI & Billing and choose Sign in.` };
  return { reason: "provider_error", message: clean.slice(0, 400) || `${spec.name} could not answer.` };
}

export class TextCliAdapter implements ProviderAdapter {
  readonly id: TextCliSpec["id"];
  private readonly find: () => ToolBinary | null;

  constructor(private readonly spec: TextCliSpec, private readonly options: TextCliOptions = {}) {
    this.id = spec.id;
    this.find = options.find ?? (() => findBinary(spec.binary, this.options.env ?? toolEnvironment.env()));
  }

  private baseEnv(): NodeJS.ProcessEnv {
    const clean = providerEnv(this.options.env ?? toolEnvironment.env());
    for (const k of Object.keys(clean)) if (this.spec.blockedEnv.test(k)) delete clean[k];
    return { ...clean, NO_COLOR: "1" };
  }

  // "A chat worked" is remembered, because neither tool has a free command that says who is signed in.
  private verified(): boolean {
    try {
      return Boolean(this.options.stateFile && (JSON.parse(fs.readFileSync(this.options.stateFile, "utf8")) as Record<string, unknown>)[this.spec.id] === true);
    } catch {
      return false;
    }
  }

  private remember(on: boolean): void {
    if (!this.options.stateFile) return;
    try {
      let all: Record<string, unknown> = {};
      try {
        all = JSON.parse(fs.readFileSync(this.options.stateFile, "utf8")) as Record<string, unknown>;
      } catch {
        /* first time */
      }
      all[this.spec.id] = on;
      fs.writeFileSync(this.options.stateFile, JSON.stringify(all));
    } catch {
      /* kept for this run only */
    }
  }

  private savedModel(): string | null {
    try {
      const v = this.options.stateFile ? (JSON.parse(fs.readFileSync(this.options.stateFile, "utf8")) as Record<string, unknown>)[`${this.spec.id}:model`] : null;
      return typeof v === "string" && MODEL_NAME.test(v) ? v : null;
    } catch {
      return null;
    }
  }

  private saveModel(model: string | null): void {
    if (!this.options.stateFile) return;
    try {
      let all: Record<string, unknown> = {};
      try {
        all = JSON.parse(fs.readFileSync(this.options.stateFile, "utf8")) as Record<string, unknown>;
      } catch {
        /* first time */
      }
      if (model) all[`${this.spec.id}:model`] = model;
      else delete all[`${this.spec.id}:model`];
      fs.writeFileSync(this.options.stateFile, JSON.stringify(all));
    } catch {
      /* kept for this run only */
    }
  }

  async status(): Promise<ProviderStatus> {
    const { spec } = this;
    const base: ProviderStatus = { provider: spec.id, name: spec.name, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: spec.models, limits: [], problem: null };
    const bin = this.find();
    if (!bin) return { ...base, problem: `${spec.name} (${spec.binary}) is not installed.` };
    const found = { binaryPath: bin.path, source: bin.source ?? null };
    const version = await runShort({ bin, prefixArgs: this.options.prefixArgs, args: ["--version"], env: this.baseEnv(), cwd: os.tmpdir() });
    const versionText = /\d+\.\d+\.\d+/.exec(`${version.stdout}\n${version.stderr}`)?.[0] ?? null;
    if (version.error && /ENOENT|EACCES|spawn/i.test(version.error)) {
      return { ...base, ...found, installed: true, checkFailed: true, problem: `${spec.name} was found but did not start (${version.error}). Reinstall it, or run \`${spec.binary} --version\` in a terminal to see the error.` };
    }
    const needs = spec.requirement?.(this.options.env ?? toolEnvironment.env(), this.options.platform ?? process.platform) ?? null;
    if (needs) return { ...base, ...found, installed: true, version: versionText, checkFailed: true, problem: needs };
    const local = spec.localLogin(this.options.env ?? toolEnvironment.env());
    const verified = this.verified();
    const marked = Boolean(this.options.signInMarker && fs.existsSync(this.options.signInMarker));
    const signedIn = verified || marked || Boolean(local);
    return {
      ...base, ...found, installed: true, version: versionText, signedIn, subscription: signedIn,
      plan: local && local.who ? `@${local.who}` : null,
      authMethod: signedIn ? "subscription" : null,
      problem: signedIn ? null : local === false ? `${spec.name} is not signed in. Choose Sign in.` : `Sign in with ${spec.name}, then press Test: it cannot be checked without sending a message.`,
    };
  }

  chat(request: ChatRequest): ChatHandle {
    const queue = new EventQueue<ChatEvent>();
    const control = { stopped: false, stop: () => {} };
    void this.run(request, queue, control);
    return { events: queue, stop: () => { control.stopped = true; control.stop(); } };
  }

  private async run(request: ChatRequest, queue: EventQueue<ChatEvent>, control: { stopped: boolean; stop: () => void }): Promise<void> {
    const { spec } = this;
    let text = "";
    const fail = (reason: Extract<ChatEvent, { type: "failed" }>["reason"], message: string) => {
      queue.push({ type: "failed", reason, message, text });
      queue.end();
    };
    const bin = this.find();
    if (!bin) return fail("not_installed", `${spec.name} (${spec.binary}) is not installed, or not on PATH.`);
    if (request.model && !MODEL_NAME.test(request.model)) return fail("provider_error", "Invalid model name.");
    const needs = spec.requirement?.(this.options.env ?? toolEnvironment.env(), this.options.platform ?? process.platform) ?? null;
    if (needs) return fail("not_installed", needs);
    if ((request.attachments ?? []).some((a) => a.kind === "image")) return fail("provider_error", `${spec.name} cannot take pictures here yet. Choose Claude Code or Codex for those.`);
    const body = request.raw ? request.text : buildPrompt(request.history, request.text, request.team, request.teamNow, request.planMode ? "plan" : "auto", request.memory ?? [], undefined, Boolean(request.coordinatorOnly), request);
    const prompt = `${withTextFiles(body, request.attachments ?? [], true)}\n\n(Answer in text only. Do not use tools: do not read files, run commands or search the web.)`;
    if (prompt.length > MAX_TEXT_PROMPT_CHARS) return fail("provider_error", `This message is too long to send to ${spec.name}. Choose Claude Code for it, or shorten it.`);
    if (control.stopped) {
      queue.push({ type: "cancelled", text });
      queue.end();
      return;
    }
    const asked = request.model && request.model !== "default" ? request.model : null;
    const first = asked ?? this.savedModel();
    let child: ReturnType<typeof spawnTool>;
    try {
      child = spawnTool({ bin, prefixArgs: this.options.prefixArgs, args: spec.chatArgs(first, prompt), cwd: request.cwd, env: this.baseEnv() });
    } catch (error) {
      return fail("crashed", `${spec.name} could not be started: ${error instanceof Error ? error.message : String(error)}`);
    }
    let usedModel = first;
    let finished = false;
    let stderr = "";
    let lastOutput = Date.now();
    const idleMs = this.options.idleMs ?? 180_000;
    const finish = (event: ChatEvent) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearInterval(watchdog);
      queue.push(event);
      queue.end();
      child.stdin?.end();
    };
    const timeout = setTimeout(() => { killTree(child); finish({ type: "failed", reason: "timeout", message: "No answer within the time limit.", text }); }, this.options.timeoutMs ?? 10 * 60_000);
    const watchdog = setInterval(() => {
      if (!finished && Date.now() - lastOutput >= idleMs) {
        killTree(child);
        finish({ type: "failed", reason: "provider_error", text, message: `${spec.name} stopped answering (nothing for ${Math.round(idleMs / 1000)} seconds). It may be waiting for an approval that cannot be given here.` });
      }
    }, Math.min(2000, Math.max(50, Math.floor(idleMs / 4))));
    watchdog.unref?.();
    control.stop = () => { killTree(child); finish({ type: "cancelled", text }); };
    const attach = () => {
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      lastOutput = Date.now();
      text += d;
      queue.push({ type: "delta", text: d });
    });
    child.stderr?.on("data", (d: string) => { lastOutput = Date.now(); stderr = (stderr + d).slice(-4000); });
    child.on("error", (error) => finish({ type: "failed", reason: "crashed", message: error.message, text }));
    child.on("close", (code) => {
      if (control.stopped) return finish({ type: "cancelled", text });
      const plain = text.replace(ANSI, "");
      const answer = (spec.cleanAnswer ? spec.cleanAnswer(plain) : plain).trim();
      const fb = spec.fallback;
      const failedLine = fb ? `${stderr}\n${answer}`.split(/\r?\n/).some((l) => fb.when.test(l)) : false;
      const realAnswer = fb ? answer.split(/\r?\n/).filter((l) => !fb.when.test(l)).join("\n").trim() : answer;
      if (fb && !asked && usedModel !== fb.model && failedLine && !realAnswer) {
        // The default model is not open to this account: try the fallback once, in the same chat.
        usedModel = fb.model;
        stderr = "";
        text = "";
        lastOutput = Date.now();
        try {
          child = spawnTool({ bin, prefixArgs: this.options.prefixArgs, args: spec.chatArgs(fb.model, prompt), cwd: request.cwd, env: this.baseEnv() });
        } catch (error) {
          return finish({ type: "failed", reason: "crashed", message: `${spec.name} could not be started: ${error instanceof Error ? error.message : String(error)}`, text });
        }
        attach();
        return;
      }
      if (code === 0 && answer) {
        this.remember(true);
        if (!asked) this.saveModel(usedModel);
        return finish({ type: "completed", text: answer, usage: null, limits: [] });
      }
      const c = classifyText(spec, `${stderr}\n${answer}`);
      if (c.reason === "not_signed_in") {
        this.remember(false);
        if (this.options.signInMarker) try { fs.rmSync(this.options.signInMarker, { force: true }); } catch { /* status says signed in until it is gone */ }
      }
      if (code === 0 && !answer) return finish({ type: "failed", reason: "provider_error", message: `${spec.name} answered with nothing.`, text });
      finish({ type: "failed", reason: c.reason === "provider_error" && code !== null && code !== 0 ? "crashed" : c.reason, message: c.reason === "provider_error" ? `${spec.name} stopped without an answer (exit ${code}). ${c.message}`.trim() : c.message, text });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end();
    };
    attach();
  }
}

// Where the sign-in window marks a finished `kimi login` (see accounts/terminal.ts).
export function kimiSignInMarker(userData: string): string {
  return path.join(userData, "kimi-signed-in.marker");
}
