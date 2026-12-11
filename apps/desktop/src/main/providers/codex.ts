import type { ChildProcess } from "node:child_process";
import { codexUsage } from "./usage";
import { buildPrompt } from "./history";
import { code, stepPiece, workPrompt } from "./claude-code";
import path from "node:path";
import { EFFORT_NAME, findBinary, killTree, MODEL_NAME, onJsonLines, providerEnv, runShort, spawnTool, type ToolBinary } from "./process";
import { toolEnvironment } from "./tool-env";
import { withTextFiles, type Attachment } from "../attachments";
import { EventQueue, type ChatEvent, type ChatHandle, type ChatRequest, type ModelOption, type ProviderAdapter, type ProviderStatus, type RateLimit, type Usage } from "./types";

// Codex, signed in with the user's own ChatGPT plan, driven through `codex app-server` (JSON-RPC
// over stdio). Same methods as the Windows probe in docs/provider-runtime-results.md §4: an
// ephemeral thread, read-only sandbox, approvals never granted, and turn/interrupt to stop.

export interface CodexOptions {
  find?: () => ToolBinary | null;
  prefixArgs?: string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  requestTimeoutMs?: number;
}

type Json = Record<string, unknown>;
const APPROVALS = ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"];
// The only steps a Manager's turn may have (strict Manager role): the user's message, its own answer and reasoning.
export const MANAGER_ITEMS = new Set(["userMessage", "agentMessage", "reasoning"]);

class RpcProcess {
  readonly child: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, (message: Json) => void>();
  exited = false;
  stderr = "";
  onNotification: (method: string, params: Json) => void = () => {};
  onExit: () => void = () => {};

  constructor(spec: Parameters<typeof spawnTool>[0], private readonly timeoutMs: number) {
    this.child = spawnTool(spec);
    this.child.stdin?.on("error", () => {});
    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (d: string) => (this.stderr = (this.stderr + d).slice(-2000)));
    const done = () => {
      if (this.exited) return;
      this.exited = true;
      for (const settle of this.pending.values()) settle({ error: { message: "Codex stopped before answering." } });
      this.pending.clear();
      this.onExit();
    };
    this.child.on("error", done);
    this.child.on("close", done);
    if (this.child.stdout) onJsonLines(this.child.stdout, (message) => this.handle(message));
  }

  private handle(message: Json): void {
    const id = message.id;
    if (typeof id === "number" && message.method === undefined) {
      this.pending.get(id)?.(message);
      this.pending.delete(id);
    } else if (id !== undefined && typeof message.method === "string") {
      // A request from the server. Only approvals are expected, and nothing is ever granted.
      if (APPROVALS.includes(message.method)) this.send({ id, result: { decision: "decline" } });
      else this.send({ id, error: { code: -32601, message: `0rqestra does not handle ${message.method}` } });
    } else if (typeof message.method === "string") {
      this.onNotification(message.method, (message.params as Json) ?? {});
    }
  }

  send(message: Json): void {
    if (!this.exited) this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  request<T = Json>(method: string, params: Json): Promise<T> {
    if (this.exited) return Promise.reject(new Error("Codex is not running."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex did not answer ${method} in time.`));
      }, this.timeoutMs);
      this.pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) reject(new Error(String((message.error as Json).message ?? "Codex reported an error.")));
        else resolve(message.result as T);
      });
      this.send({ method, id, params });
    });
  }

  async initialize(): Promise<void> {
    await this.request("initialize", { clientInfo: { name: "orqestra", title: "0rqestra", version: "0.1" } });
    this.send({ method: "initialized", params: {} });
  }

  stop(): void {
    if (this.exited) return;
    this.child.stdin?.end();
    setTimeout(() => {
      if (!this.exited) killTree(this.child);
    }, 5000).unref();
  }
}

interface Account {
  account?: { type?: string; planType?: string } | null;
}

function limitsFrom(snapshot: unknown): RateLimit[] {
  const s = snapshot as { primary?: { usedPercent?: number; windowDurationMins?: number }; secondary?: { usedPercent?: number; windowDurationMins?: number } } | undefined;
  const out: RateLimit[] = [];
  const add = (w: { usedPercent?: number; windowDurationMins?: number } | undefined) => {
    if (!w || typeof w.usedPercent !== "number") return;
    const minutes = typeof w.windowDurationMins === "number" ? w.windowDurationMins : null;
    const label = minutes === null ? "Usage" : minutes <= 24 * 60 ? `${Math.round(minutes / 60)}-hour limit` : `${Math.round(minutes / 1440)}-day limit`;
    out.push({ label, usedPercent: w.usedPercent, windowMinutes: minutes });
  };
  add(s?.primary);
  add(s?.secondary);
  return out;
}

// A message with attachments for Codex: text files and the text of PDFs in the message, images as local
// image files.
export function codexInput(prompt: string, attachments: Attachment[]): unknown[] {
  return [
    { type: "text", text: withTextFiles(prompt, attachments, true) },
    ...attachments.filter((a) => a.kind === "image").map((a) => ({ type: "localImage", path: a.path })),
  ];
}

// Codex features a team agent never uses (phase 7.1, see CodexAdapter.textOnlyArgs).
export const TEXT_ONLY_DISABLED = ["plugins", "apps", "multi_agent", "image_generation", "computer_use", "browser_use", "in_app_browser", "goals", "skill_search", "tool_suggest", "realtime_conversation", "shell_tool", "unified_exec", "view_image", "web_search_request"];

// The --disable flags for the features `codex features list` shows (its first column), from TEXT_ONLY_DISABLED.
export function textOnlyFlags(featuresList: string): string[] {
  const known = new Set(featuresList.split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
  return TEXT_ONLY_DISABLED.filter((f) => known.has(f)).flatMap((f) => ["--disable", f]);
}

export class CodexAdapter implements ProviderAdapter {
  readonly id = "codex" as const;
  // Step 2: the fixed part as the thread's developer instructions (sent once per thread), and one kept thread per
  // session id (thread/start with ephemeral false, then thread/resume), deleted with thread/delete when the run ends.
  readonly takesStable = true;
  readonly takesSession = true;
  private readonly threads = new Map<string, string>();
  private readonly find: () => ToolBinary | null;

  constructor(private readonly options: CodexOptions = {}) {
    this.find = options.find ?? (() => findBinary("codex", this.options.env ?? toolEnvironment.env()));
  }

  // Read at each use, so a PATH change found by a later check reaches the tool (tool-env.ts).
  private env(): NodeJS.ProcessEnv {
    return providerEnv(this.options.env ?? toolEnvironment.env());
  }

  async endSession(id: string, cwd: string): Promise<void> {
    const threadId = this.threads.get(id);
    this.threads.delete(id);
    const bin = threadId ? this.find() : null;
    if (!threadId || !bin) return;
    const rpc = this.server(bin, cwd);
    try {
      await rpc.initialize();
      await rpc.request("thread/delete", { threadId });
    } catch { /* Codex removes old threads itself */ } finally {
      rpc.stop();
    }
  }

  private server(bin: ToolBinary, cwd?: string, extra: string[] = []): RpcProcess {
    return new RpcProcess({ bin, prefixArgs: [...(this.options.prefixArgs ?? []), ...extra], args: ["app-server"], cwd, env: this.env() }, this.options.requestTimeoutMs ?? 30_000);
  }

  // Phase 7.1: a team agent's request (raw text, no work folder) needs none of Codex's own tools. The features it would
  // otherwise bring from the person's ~/.codex/config.toml (plugins, apps, sub-agents, image generation, computer and
  // browser use, the shell) are turned off for that thread only, with Codex's own --disable flag: measured 19 088 -> 13 196
  // input tokens for the same one-word reply (2026-12-05), and nothing such an agent may not use is offered to it. Only
  // features the installed Codex lists are named (an unknown name would stop it); the list is read once.
  private textOnly: Promise<string[]> | null = null;
  private textOnlyArgs(bin: ToolBinary): Promise<string[]> {
    this.textOnly ??= runShort({ bin, prefixArgs: this.options.prefixArgs, args: ["features", "list"], env: this.env() }, 15_000).then((r) => {
      return r.error || r.code !== 0 ? [] : textOnlyFlags(r.stdout);
    }).catch(() => []);
    return this.textOnly;
  }

  async status(): Promise<ProviderStatus> {
    const base: ProviderStatus = {
      provider: "codex", name: "Codex", installed: false, version: null, signedIn: false, plan: null,
      subscription: false, models: [], limits: [], problem: null,
    };
    const bin = this.find();
    if (!bin) return { ...base, problem: "Codex is not installed." };
    const found = { binaryPath: bin.path, source: bin.source ?? null };
    const version = await runShort({ bin, prefixArgs: this.options.prefixArgs, args: ["--version"], env: this.env() });
    if (version.error || version.code !== 0) {
      return { ...base, ...found, installed: true, checkFailed: true, problem: `Codex was found but did not start (${version.error ?? `exit ${version.code}`}). Reinstall it, or run \`codex --version\` in a terminal to see the error.` };
    }
    const server = this.server(bin);
    try {
      await server.initialize();
      const account = await server.request<Account>("account/read", { refreshToken: false });
      const type = account?.account?.type ?? null;
      const models = await server.request<{ data?: Json[] }>("model/list", {}).catch(() => ({ data: [] as Json[] }));
      const limits = await server.request<{ rateLimits?: unknown }>("account/rateLimits/read", {}).catch(() => ({ rateLimits: undefined }));
      const options: ModelOption[] = (models?.data ?? [])
        .filter((m) => m.hidden !== true && typeof m.id === "string")
        .map((m) => ({
          id: String(m.id),
          label: String(m.displayName ?? m.id),
          efforts: ((m.supportedReasoningEfforts as { reasoningEffort?: string }[] | undefined) ?? [])
            .map((e) => e.reasoningEffort)
            .filter((e): e is string => typeof e === "string"),
          isDefault: m.isDefault === true,
        }));
      return {
        ...base,
        ...found,
        installed: true,
        authMethod: type === null ? null : type === "chatgpt" ? "subscription" : /api/i.test(type) ? "api_key" : "other",
        version: version.stdout.trim().split(/\s+/).pop() || null,
        signedIn: type !== null,
        plan: account?.account?.planType ?? null,
        subscription: type === "chatgpt",
        models: options,
        limits: limitsFrom(limits?.rateLimits),
        problem: type === null
          ? "Not signed in."
          : type !== "chatgpt"
            ? "Codex is signed in with an API key, not a ChatGPT plan. 0rqestra only uses subscriptions."
            : null,
      };
    } catch (error) {
      return { ...base, ...found, installed: true, checkFailed: true, version: version.stdout.trim().split(/\s+/).pop() || null, problem: `Could not talk to Codex: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      server.stop();
    }
  }

  chat(request: ChatRequest): ChatHandle {
    const queue = new EventQueue<ChatEvent>();
    const control = { stopped: false, stop: () => {} };
    void this.run(request, queue, control);
    return {
      events: queue,
      stop: () => {
        control.stopped = true;
        control.stop();
      },
    };
  }

  private async run(request: ChatRequest, queue: EventQueue<ChatEvent>, control: { stopped: boolean; stop: () => void }): Promise<void> {
    let text = "";
    let finalText = "";
    let usage: Usage | null = null;
    let limits: RateLimit[] = [];
    let finished = false;
    let server: RpcProcess | null = null;
    const finish = (event: ChatEvent) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      queue.push(event);
      queue.end();
      server?.stop();
    };
    const timeout = setTimeout(() => {
      if (server) killTree(server.child);
      finish({ type: "failed", reason: "timeout", message: "No answer within the time limit.", text });
    }, this.options.timeoutMs ?? 10 * 60_000);

    const bin = this.find();
    if (!bin) return finish({ type: "failed", reason: "not_installed", message: "Codex is not installed, or not on PATH.", text });
    if (request.model && !MODEL_NAME.test(request.model)) return finish({ type: "failed", reason: "provider_error", message: "Invalid model name.", text });
    if (request.effort && !EFFORT_NAME.test(request.effort)) return finish({ type: "failed", reason: "provider_error", message: "Invalid effort level.", text });

    let threadId: string | null = null;
    let turnId: string | null = null;
    server = this.server(bin, request.cwd, request.raw && !request.workFolder && !request.coordinatorOnly ? await this.textOnlyArgs(bin) : []);
    const rpc = server;
    rpc.onExit = () => {
      if (control.stopped) finish({ type: "cancelled", text });
      else finish({ type: "failed", reason: "crashed", message: `Codex stopped without an answer. ${rpc.stderr.trim().slice(-300)}`.trim(), text });
    };
    rpc.onNotification = (method, params) => {
      // Strict Manager role: in read-only mode Codex can still run commands that read files, search the web or call
      // tools. For the Manager any step but its own message and reasoning ends the turn at once, before its result
      // can reach an answer (manager-role.ts).
      if (request.coordinatorOnly && (method === "item/started" || method === "item/completed")) {
        const kind = (params.item as { type?: unknown } | undefined)?.type;
        if (typeof kind === "string" && !MANAGER_ITEMS.has(kind)) {
          if (threadId && turnId) void rpc.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
          killTree(rpc.child);
          return finish({ type: "failed", reason: "manager_role", message: `The Manager tried to use a tool (${kind.slice(0, 40)}), which it may not do with an agent team. Nothing it did was used; ask again, and the Manager hands the work to the team.`, text: "" });
        }
      }
      if (method === "item/agentMessage/delta") {
        const delta = typeof params.delta === "string" ? params.delta : typeof params.text === "string" ? params.text : "";
        if (delta) {
          text += delta;
          queue.push({ type: "delta", text: delta });
        }
      } else if (method === "item/completed") {
        const item = params.item as { type?: string; text?: string; command?: unknown; changes?: { path?: unknown }[] } | undefined;
        if (item?.type === "agentMessage" && typeof item.text === "string") finalText += (finalText ? "\n\n" : "") + item.text;
        // Working directly: one short line per command and per changed file, as with Claude Code.
        const line = request.workFolder ? codexStep(item, request.workFolder) : null;
        if (line) {
          const piece = stepPiece(text, line);
          text += piece;
          queue.push({ type: "delta", text: piece });
        }
      } else if (method === "thread/tokenUsage/updated") {
        // Sent again while the turn streams, with running totals: the latest one replaces the last.
        usage = codexUsage(params.tokenUsage) ?? usage;
      } else if (method === "account/rateLimits/updated") {
        limits = limitsFrom(params.rateLimits);
      } else if (method === "turn/completed") {
        const turn = params.turn as { id?: string; status?: string; error?: { message?: string; codexErrorInfo?: unknown } } | undefined;
        if (turnId && turn?.id && turn.id !== turnId) return;
        if (!text && finalText) {
          text = finalText;
          queue.push({ type: "delta", text: finalText });
        }
        if (turn?.status === "completed") finish({ type: "completed", text, usage, limits });
        else if (turn?.status === "interrupted") finish({ type: "cancelled", text });
        else {
          const info = JSON.stringify(turn?.error?.codexErrorInfo ?? "");
          const limit = /usageLimitExceeded/i.test(info);
          finish({ type: "failed", reason: limit ? "usage_limit" : "provider_error", message: turn?.error?.message ?? (limit ? "The ChatGPT plan's usage limit is reached." : "Codex could not finish the answer."), text });
        }
      } else if (method === "error" && params.willRetry === false) {
        const message = (params.error as { message?: string } | undefined)?.message ?? "Codex reported an error.";
        finish({ type: "failed", reason: /usageLimitExceeded|usage limit/i.test(JSON.stringify(params)) ? "usage_limit" : "provider_error", message, text });
      }
    };
    control.stop = () => {
      if (finished) return;
      if (threadId && turnId) void rpc.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
      setTimeout(() => {
        if (!finished) {
          killTree(rpc.child);
          finish({ type: "cancelled", text });
        }
      }, 5000).unref();
    };

    try {
      await rpc.initialize();
      const account = await rpc.request<Account>("account/read", { refreshToken: false });
      if (!account?.account?.type) return finish({ type: "failed", reason: "not_signed_in", message: "Codex is not signed in.", text });
      if (account.account.type !== "chatgpt") {
        return finish({ type: "failed", reason: "not_subscription", message: "Codex is not signed in with a ChatGPT plan, so nothing was sent.", text });
      }
      if (control.stopped) return finish({ type: "cancelled", text });
      const session = request.raw && !request.workFolder && request.session ? request.session : null;
      const kept = session?.resume ? this.threads.get(session.id) : undefined;
      const thread = kept
        ? await rpc.request<{ thread?: { id?: string }; model?: string }>("thread/resume", { threadId: kept, cwd: request.cwd, approvalPolicy: "never", approvalsReviewer: "user", sandbox: "read-only", ...(request.model && request.model !== "default" ? { model: request.model } : {}) })
        : await rpc.request<{ thread?: { id?: string }; model?: string }>("thread/start", {
        // Working directly: Codex's own sandbox lets it write inside the project's folder only, with no network;
        // anything outside it would need an approval, and approvals are never granted here.
        cwd: request.workFolder ?? request.cwd, approvalPolicy: "never", approvalsReviewer: "user", sandbox: request.workFolder ? "workspace-write" : "read-only", ephemeral: !session,
        ...(request.raw && request.stable && !request.workFolder ? { developerInstructions: request.stable } : {}),
        ...(request.model && request.model !== "default" ? { model: request.model } : {}),
      });
      threadId = thread?.thread?.id ?? kept ?? null;
      if (!threadId) return finish({ type: "failed", reason: "provider_error", message: "Codex did not start a conversation.", text });
      if (session) this.threads.set(session.id, threadId);
      queue.push({ type: "started", model: thread?.model ?? request.model });
      const turn = await rpc.request<{ turn?: { id?: string } }>("turn/start", {
        threadId,
        // Working directly with commands: Codex may write in the project folder and its .git (to commit), without
        // network: it never pushes, Orqestra publishes through its GitHub step (github/agent-guard.ts).
        ...(request.workFolder ? { sandboxPolicy: { type: "workspaceWrite", writableRoots: [request.workFolder, path.join(request.workFolder, ".git")], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } } : {}),
        input: codexInput(request.workFolder ? workPrompt(request.history, request.text, request.memory ?? [], true, false) : request.raw ? request.text : buildPrompt(request.history, request.text, request.team, request.teamNow, request.planMode ? "plan" : "auto", request.memory ?? [], request.manager, Boolean(request.coordinatorOnly), request), request.attachments ?? []), ...(request.effort ? { effort: request.effort } : {}),
      });
      turnId = turn?.turn?.id ?? null;
      if (control.stopped) control.stop();
    } catch (error) {
      finish({ type: "failed", reason: "provider_error", message: error instanceof Error ? error.message : String(error), text });
    }
  }
}

// A finished Codex step while working directly, as one short line ("› Ran npm test", "› Edited src/a.ts").
export function codexStep(item: { type?: string; command?: unknown; changes?: { path?: unknown }[] } | undefined, folder: string): string | null {
  if (!item) return null;
  if (item.type === "commandExecution") {
    const cmd = Array.isArray(item.command) ? item.command.join(" ") : typeof item.command === "string" ? item.command : "";
    return cmd ? `› Ran ${code(cmd.replace(/\s+/g, " ").slice(0, 100))}` : null;
  }
  if (item.type === "fileChange" && Array.isArray(item.changes)) {
    const files = item.changes.map((c) => (typeof c.path === "string" ? path.relative(folder, path.resolve(folder, c.path)).replace(/\\/g, "/") : "")).filter(Boolean);
    return files.length ? `› Edited ${files.slice(0, 4).map(code).join(", ")}${files.length > 4 ? ` and ${files.length - 4} more` : ""}` : null;
  }
  return null;
}
