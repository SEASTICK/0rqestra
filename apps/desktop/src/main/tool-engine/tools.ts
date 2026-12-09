import fs from "node:fs";
import { GITHUB_REFUSAL } from "../github/agent-guard";
import path from "node:path";
import { hashOf, type WorkAreas } from "./areas";
import { GuardError, isSecretPath, SKIP_DIRS, type WorkspaceGuard } from "./guard";
import { classifyCommand, type Approver, type CommandRunner, type Permissions } from "./permissions";
import { parseArguments, type ToolSpec } from "./standard";

// The Tool Engine's tools: what an agent can do in the project folder. Each checks its arguments, the folder guard
// (guard.ts), the agent's area (areas.ts) and its permissions (permissions.ts), and answers the model in plain text.
// Nothing here throws to the loop: a refusal is an answer the model can act on.

export const READ_LIMIT = 200_000;
const NOTE_LIMIT = 600;
export const WRITE_LIMIT = 1_000_000;
const LIST_LIMIT = 400;
const SEARCH_FILES = 5000;
const SEARCH_HITS = 100;

export type BrowseFetch = (url: string, init: { signal: AbortSignal; redirect: "manual"; headers: Record<string, string> }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export interface TeamHooks {
  delegate(args: { title: string; instructions: string; role: string; areas: string[]; need: "light" | "standard" | "strong" }): Promise<string>;
  wait(ids: string[]): Promise<string>;
  review(args: { summary: string; files: string[] }): Promise<string>;
}

export interface ToolContext {
  agentId: string;
  agentName: string;
  guard: WorkspaceGuard;
  areas: WorkAreas;
  permissions: Permissions;
  approve: Approver;
  run: CommandRunner;
  fetch: BrowseFetch;
  signal: AbortSignal;
  // A short line for the person about what the agent is doing.
  step(line: string): void;
  // A file this agent wrote or deleted.
  changed(rel: string, kind: "write" | "delete"): void;
  // Files this agent created in this run (it may delete those without asking).
  created: Set<string>;
  team: TeamHooks | null;
  // Seconds a command may run.
  commandSeconds: number;
  // Why commands are off when the reason is not the person's switch (no sandbox in the customer app).
  commandsOff?: string;
  // What this agent has read and still has in view (path and lines → file hash): an unchanged file is not sent again.
  seen?: Map<string, string>;
  // Shares a short note with the other agents in this run.
  share?: (text: string) => void;
  // Orqestra's web search: numbered sources and what they say.
  search?: (query: string) => Promise<string>;
}

export interface ToolOutcome {
  content: string;
  finish?: { status: "done" | "blocked"; summary: string; approved?: boolean; problems?: string[] };
}

interface Tool {
  spec: ToolSpec;
  // Which permission it needs (read-only tools need none).
  needs?: keyof Pick<Permissions, "write" | "commands" | "browse" | "delegate">;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome>;
}

const str = (v: unknown, max = 10_000) => (typeof v === "string" ? v.slice(0, max) : "");
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const S = (description: string) => ({ type: "string", description });
const code = (s: string) => `\`${s.replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, 120)}\``;
const isBinary = (b: Buffer) => b.subarray(0, 4096).includes(0);

function readText(full: string): { text: string; hash: string } | { problem: string } {
  let st: fs.Stats;
  try {
    st = fs.statSync(full);
  } catch {
    return { problem: "does not exist" };
  }
  if (st.isDirectory()) return { problem: "is a folder; use list_files" };
  if (st.size > 5_000_000) return { problem: `is too large to read (${Math.round(st.size / 1_000_000)} MB)` };
  const buf = fs.readFileSync(full);
  if (isBinary(buf)) return { problem: "is not a text file" };
  return { text: buf.toString("utf8"), hash: hashOf(buf) };
}

function currentHash(full: string): string | null {
  try {
    return hashOf(fs.readFileSync(full));
  } catch {
    return null;
  }
}

function walk(root: string, start: string, each: (rel: string, full: string, dirent: fs.Dirent) => boolean | void, depth = 12): void {
  const stack: [string, number][] = [[start, 0]];
  while (stack.length) {
    const [dir, level] = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => b.name.localeCompare(a.name));
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (e.isSymbolicLink() || isSecretPath(rel)) continue;
      if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
      if (each(rel, full, e) === false) return;
      if (e.isDirectory() && level < depth) stack.push([full, level + 1]);
    }
  }
}

function writeChecked(ctx: ToolContext, rel: string, full: string, content: string): string | null {
  const area = ctx.areas.writeProblem(ctx.agentId, rel);
  if (area) return area;
  const stale = ctx.areas.staleProblem(ctx.agentId, rel, currentHash(full));
  if (stale) return stale;
  const existed = fs.existsSync(full);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const tmp = `${full}.orq-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, full);
  ctx.areas.read(ctx.agentId, rel, hashOf(Buffer.from(content, "utf8")));
  if (!existed) ctx.created.add(rel);
  ctx.changed(rel, "write");
  return null;
}

// The command an agent asked for, checked and, where needed, approved. Returns why it may not run, or null.
// Whether a command may run, and with network access: in the sandbox (isolation.ts) only a command the person
// approved (install, push, network) gets the network.
async function commandCheck(ctx: ToolContext, command: string, install: boolean): Promise<{ problem: string } | { network: boolean }> {
  const problem = await commandProblem(ctx, command, install);
  if (problem) return { problem };
  return { network: install || classifyCommand(command) !== "plain" };
}

async function commandProblem(ctx: ToolContext, command: string, install: boolean): Promise<string | null> {
  if (!ctx.permissions.commands) return ctx.commandsOff ?? "Running commands is off for this project. Ask the person to turn on Run commands, or do without.";
  const kind = classifyCommand(command);
  if (kind === "never") return "This command is never run by agents (it could harm the computer or reveal secrets).";
  if (kind === "github") return GITHUB_REFUSAL;
  if (install && kind !== "install" && kind !== "plain") return "install_dependencies is for installing packages only.";
  if (kind === "plain" && !install) return null;
  const why = install || kind === "install" ? { kind: "install" as const, title: `${ctx.agentName} wants to install packages` }
    : kind === "push" ? { kind: "push" as const, title: `${ctx.agentName} wants to publish or push` }
    : kind === "network" ? { kind: "command" as const, title: `${ctx.agentName} wants to run a command that uses the network` }
    : { kind: "command" as const, title: `${ctx.agentName} wants to run a command that reaches outside the project folder` };
  const ok = await ctx.approve({ kind: why.kind, agent: ctx.agentName, title: why.title, detail: command });
  return ok ? null : "The person did not approve this command. Do the work without it, or explain in finish why it is needed.";
}

function runResult(command: string, r: { code: number | null; output: string; ended: string | null; ms: number }): string {
  return `$ ${command}\n${r.ended ?? `exit code ${r.code}`} (${(r.ms / 1000).toFixed(1)} s)\n${r.output.trim() || "(no output)"}`;
}

// The test command for a project, from its files.
export function detectTests(root: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    if (pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test)) return "npm test";
  } catch {
    // No package.json.
  }
  const has = (f: string) => fs.existsSync(path.join(root, f));
  if (has("pytest.ini") || has("pyproject.toml") || has("setup.cfg") || has("tests")) return "python -m pytest -q";
  if (has("Cargo.toml")) return "cargo test";
  if (has("go.mod")) return "go test ./...";
  return null;
}

// What a test run says: the counts it printed and the lines about failures, so the model sees them first.
export function testSummary(output: string, code: number | null): string {
  const lines = output.split(/\r?\n/);
  const counts = lines.filter((l) => /\b\d+\s+(passed|failed|failing|passing|skipped|errors?)\b/i.test(l) || /^(Tests?|Test Files)\s/i.test(l.trim())).slice(-6);
  const failures = lines.filter((l) => /(FAIL|✗|×|AssertionError|Error:|panicked|FAILED|failed)/.test(l)).slice(0, 40);
  return [`Result: ${code === 0 ? "passed" : "FAILED"} (exit code ${code})`, ...(counts.length ? ["Counts:", ...counts.map((l) => l.trim())] : []), ...(code !== 0 && failures.length ? ["Failures:", ...failures.map((l) => l.trim().slice(0, 300))] : [])].join("\n");
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|\[?f[cd][0-9a-f]{2}:)/i;

function pageText(html: string): string {
  return html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
}

const BRANCH = /^[A-Za-z0-9._/-]{1,80}$/;

export const TOOLS: Tool[] = [
  {
    spec: { name: "list_files", description: "List the files and folders in the project folder, or in one folder of it. Skips node_modules, .git, build output and secrets.", parameters: obj({ path: S("A folder relative to the project folder; empty for the whole project."), depth: { type: "integer", description: "How many folder levels down (1 to 8, default 3)." } }) },
    async run(args, ctx) {
      const { rel, full } = ctx.guard.forRead(str(args.path, 500));
      const depth = Math.min(8, Math.max(1, typeof args.depth === "number" ? Math.floor(args.depth) : 3));
      const out: string[] = [];
      walk(ctx.guard.root, full, (r, _f, e) => {
        out.push(e.isDirectory() ? `${r}/` : r);
        return out.length < LIST_LIMIT;
      }, depth - 1);
      ctx.step(`› Looked for ${code(rel ? `files in ${rel}` : "files")}`);
      return { content: out.length ? `${out.sort().join("\n")}${out.length >= LIST_LIMIT ? "\n[... more: list a folder ...]" : ""}` : "(empty)" };
    },
  },
  {
    spec: { name: "read_file", description: "Read a text file in the project, with line numbers. Read a file before you change it.", parameters: obj({ path: S("The file, relative to the project folder."), start_line: { type: "integer" }, end_line: { type: "integer" } }, ["path"]) },
    async run(args, ctx) {
      const { rel, full } = ctx.guard.forRead(str(args.path, 500));
      const r = readText(full);
      if ("problem" in r) return { content: `${rel} ${r.problem}.` };
      ctx.areas.read(ctx.agentId, rel, r.hash);
      const lines = r.text.split("\n");
      const from = Math.max(1, typeof args.start_line === "number" ? Math.floor(args.start_line) : 1);
      const to = Math.min(lines.length, typeof args.end_line === "number" ? Math.floor(args.end_line) : from + 1999);
      const key = `${rel}:${from}-${to}`;
      if (ctx.seen?.get(key) === r.hash) {
        ctx.step(`› Read ${code(rel)}`);
        return { content: `${rel} lines ${from}-${to} are unchanged since you last read them; use that earlier output.` };
      }
      ctx.seen?.set(key, r.hash);
      let out = "";
      for (let i = from; i <= to && out.length < READ_LIMIT; i++) out += `${String(i).padStart(5)}  ${lines[i - 1]}\n`;
      ctx.step(`› Read ${code(rel)}`);
      const more = to < lines.length ? `\n[... ${lines.length - to} more lines: read from line ${to + 1} ...]` : "";
      return { content: `${rel} (${lines.length} lines)\n${out}${more}` };
    },
  },
  {
    spec: { name: "search_files", description: "Search the project's text files for a word or a regular expression. Returns matching lines with their file and line number.", parameters: obj({ pattern: S("What to look for."), regex: { type: "boolean", description: "Treat the pattern as a regular expression." }, path: S("Only in this folder (optional)."), glob: S("Only files whose name matches, like *.ts (optional).") }, ["pattern"]) },
    async run(args, ctx) {
      const pattern = str(args.pattern, 200);
      if (!pattern) return { content: "Give a pattern." };
      let re: RegExp;
      try {
        re = args.regex === true ? new RegExp(pattern, "i") : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      } catch {
        return { content: "That regular expression is not valid." };
      }
      const glob = str(args.glob, 100);
      const nameRe = glob ? new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i") : null;
      const { full: start } = ctx.guard.forRead(str(args.path, 500));
      const hits: string[] = [];
      let files = 0;
      walk(ctx.guard.root, start, (rel, full, e) => {
        if (!e.isFile() || (nameRe && !nameRe.test(e.name))) return;
        if (++files > SEARCH_FILES || hits.length >= SEARCH_HITS) return false;
        let buf: Buffer;
        try {
          if (fs.statSync(full).size > 1_000_000) return;
          buf = fs.readFileSync(full);
        } catch {
          return;
        }
        if (isBinary(buf)) return;
        buf.toString("utf8").split("\n").forEach((line, i) => {
          if (hits.length < SEARCH_HITS && re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 240)}`);
        });
      });
      ctx.step(`› Searched for ${code(pattern)}`);
      return { content: hits.length ? `${hits.join("\n")}${hits.length >= SEARCH_HITS ? "\n[... more matches: search more narrowly ...]" : ""}` : "No matches." };
    },
  },
  {
    spec: { name: "write_file", description: "Create a file, or replace a whole file you have read. Folders are made as needed. For small changes use edit_file.", parameters: obj({ path: S("The file, relative to the project folder."), content: S("The whole new content.") }, ["path", "content"]) },
    needs: "write",
    async run(args, ctx) {
      const content = typeof args.content === "string" ? args.content : null;
      if (content === null) return { content: "Give the file's content." };
      if (Buffer.byteLength(content) > WRITE_LIMIT) return { content: "That is too large for one file (1 MB). Split it." };
      const { rel, full } = ctx.guard.forWrite(args.path);
      const problem = writeChecked(ctx, rel, full, content);
      if (problem) return { content: problem };
      ctx.step(`› Wrote ${code(rel)}`);
      return { content: `Wrote ${rel} (${content.split("\n").length} lines).` };
    },
  },
  {
    spec: { name: "edit_file", description: "Change part of a file you have read: replace an exact piece of text with new text. The old text must occur exactly once, unless replace_all is true.", parameters: obj({ path: S("The file."), old_text: S("The exact text to replace, with enough lines around it to be unique."), new_text: S("The new text."), replace_all: { type: "boolean" } }, ["path", "old_text", "new_text"]) },
    needs: "write",
    async run(args, ctx) {
      const { rel, full } = ctx.guard.forWrite(args.path);
      const r = readText(full);
      if ("problem" in r) return { content: `${rel} ${r.problem}.` };
      const old = typeof args.old_text === "string" ? args.old_text : "";
      const next = typeof args.new_text === "string" ? args.new_text : "";
      if (!old) return { content: "Give the exact old text." };
      const count = r.text.split(old).length - 1;
      if (count === 0) return { content: `The old text is not in ${rel}. Read the file again and copy the text exactly.` };
      if (count > 1 && args.replace_all !== true) return { content: `The old text occurs ${count} times in ${rel}. Add lines around it to make it unique, or set replace_all.` };
      const content = args.replace_all === true ? r.text.split(old).join(next) : r.text.replace(old, () => next);
      const problem = writeChecked(ctx, rel, full, content);
      if (problem) return { content: problem };
      ctx.step(`› Edited ${code(rel)}`);
      return { content: `Edited ${rel}.` };
    },
  },
  {
    spec: { name: "delete_file", description: "Delete a file. Files you created in this task are deleted at once; any other file needs the person's approval.", parameters: obj({ path: S("The file.") }, ["path"]) },
    needs: "write",
    async run(args, ctx) {
      const { rel, full } = ctx.guard.forWrite(args.path);
      if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return { content: `${rel} is not a file.` };
      const area = ctx.areas.writeProblem(ctx.agentId, rel);
      if (area) return { content: area };
      if (!ctx.created.has(rel) && !(await ctx.approve({ kind: "delete", agent: ctx.agentName, title: `${ctx.agentName} wants to delete a file`, detail: rel }))) return { content: "The person did not approve deleting it." };
      fs.rmSync(full);
      ctx.created.delete(rel);
      ctx.changed(rel, "delete");
      ctx.step(`› Deleted ${code(rel)}`);
      return { content: `Deleted ${rel}.` };
    },
  },
  {
    spec: { name: "run_command", description: "Run a command in the project folder (a build, a script, a linter). It runs without keys in its environment. Commands that install, publish, use the network or reach outside the folder need the person's approval.", parameters: obj({ command: S("The command line."), timeout_seconds: { type: "integer", description: "At most 900." } }, ["command"]) },
    needs: "commands",
    async run(args, ctx) {
      const command = str(args.command, 2000).trim();
      if (!command) return { content: "Give a command." };
      const check = await commandCheck(ctx, command, false);
      if ("problem" in check) return { content: check.problem };
      ctx.step(`› Ran ${code(command)}`);
      const seconds = Math.min(900, Math.max(5, typeof args.timeout_seconds === "number" ? args.timeout_seconds : ctx.commandSeconds));
      return { content: runResult(command, await ctx.run(command, { cwd: ctx.guard.root, timeoutMs: seconds * 1000, signal: ctx.signal, network: check.network })) };
    },
  },
  {
    spec: { name: "install_dependencies", description: "Install packages (npm install, pip install, ...). Always asks the person first.", parameters: obj({ command: S("The install command, like npm install express."), reason: S("Why the project needs it.") }, ["command", "reason"]) },
    needs: "commands",
    async run(args, ctx) {
      const command = str(args.command, 1000).trim();
      const check = await commandCheck(ctx, command, true);
      if ("problem" in check) return { content: check.problem };
      ctx.step(`› Ran ${code(command)}`);
      return { content: runResult(command, await ctx.run(command, { cwd: ctx.guard.root, timeoutMs: 900_000, signal: ctx.signal, network: check.network })) };
    },
  },
  {
    spec: { name: "run_tests", description: "Run the project's tests and get the result: passed or failed, the counts and the failing lines. Without a command it finds the usual one (npm test, pytest, cargo test, go test).", parameters: obj({ command: S("The test command (optional).") }) },
    needs: "commands",
    async run(args, ctx) {
      const command = str(args.command, 1000).trim() || detectTests(ctx.guard.root);
      if (!command) return { content: "No test command was found. Give one, or add tests first." };
      const check = await commandCheck(ctx, command, false);
      if ("problem" in check) return { content: check.problem };
      ctx.step(`› Ran ${code(command)}`);
      const r = await ctx.run(command, { cwd: ctx.guard.root, timeoutMs: Math.max(ctx.commandSeconds, 600) * 1000, signal: ctx.signal, network: check.network });
      return { content: `${testSummary(r.output, r.ended ? null : r.code)}\n\n--- output ---\n${runResult(command, r)}` };
    },
  },
  {
    spec: { name: "git", description: "Use git in the project folder: status, diff, log, init, add, commit, create_branch. You never push: when the run is done, Orqestra publishes the work through its GitHub step.", parameters: obj({ action: { type: "string", enum: ["status", "diff", "log", "init", "add", "commit", "create_branch"] }, paths: { type: "array", items: { type: "string" }, description: "For add and diff." }, message: S("For commit."), branch: S("For create_branch.") }, ["action"]) },
    async run(args, ctx) {
      const action = str(args.action, 20);
      const paths = (Array.isArray(args.paths) ? args.paths : []).slice(0, 100).map((p) => ctx.guard.forRead(p).rel).filter(Boolean);
      const writes = ["init", "add", "commit", "create_branch"].includes(action);
      if (writes && !ctx.permissions.write) return { content: "You may only read here." };
      let argv: string[];
      if (action === "status") argv = ["status", "--short", "--branch"];
      else if (action === "diff") argv = ["diff", "--", ...paths];
      else if (action === "log") argv = ["log", "--oneline", "-n", "20"];
      else if (action === "init") argv = ["init"];
      else if (action === "add") {
        const outside = paths.map((p) => ctx.areas.writeProblem(ctx.agentId, p)).find(Boolean);
        if (!paths.length) return { content: "Name the files to add." };
        if (outside) return { content: outside };
        argv = ["add", "--", ...paths];
      } else if (action === "commit") {
        const message = str(args.message, 2000).trim();
        if (!message) return { content: "Give a commit message." };
        argv = ["commit", "-m", message];
      } else if (action === "create_branch") {
        const branch = str(args.branch, 80);
        if (!BRANCH.test(branch) || branch.startsWith("-") || branch.includes("..")) return { content: "That is not a valid branch name." };
        if (ctx.areas.areasOf(ctx.agentId)[0] !== "") return { content: "Only the lead agent may switch branches (it changes every file for everyone)." };
        argv = ["switch", "-c", branch];
      } else if (action === "push") return { content: GITHUB_REFUSAL };
      else return { content: "Unknown git action." };
      ctx.step(`› Ran ${code(`git ${argv.join(" ")}`)}`);
      const r = await ctx.run("git", { args: argv, cwd: ctx.guard.root, timeoutMs: 120_000, signal: ctx.signal });
      return { content: runResult(`git ${argv.join(" ")}`, r).slice(0, 30_000) };
    },
  },
  {
    spec: { name: "github", description: "Read GitHub through the gh tool the person signed in with: a pull request, its checks or an issue. Pull requests are opened by Orqestra's GitHub step after the run, never by agents.", parameters: obj({ action: { type: "string", enum: ["pr_view", "pr_checks", "issue_view"] }, number: { type: "integer" } }, ["action"]) },
    needs: "commands",
    async run(args, ctx) {
      const action = str(args.action, 20);
      const n = typeof args.number === "number" && Number.isInteger(args.number) && args.number > 0 ? String(args.number) : null;
      let argv: string[];
      if (action === "pr_view" || action === "pr_checks" || action === "issue_view") {
        if (!n) return { content: "Give the number." };
        argv = action === "pr_view" ? ["pr", "view", n] : action === "pr_checks" ? ["pr", "checks", n] : ["issue", "view", n];
      } else if (action === "pr_create") return { content: GITHUB_REFUSAL };
      else return { content: "Unknown GitHub action." };
      ctx.step(`› Ran ${code(`gh ${argv.slice(0, 3).join(" ")}`)}`);
      const r = await ctx.run("gh", { args: argv, cwd: ctx.guard.root, timeoutMs: 120_000, signal: ctx.signal });
      return { content: runResult(`gh ${argv.slice(0, 3).join(" ")}`, r).slice(0, 30_000) };
    },
  },
  {
    spec: { name: "browse", description: "Read a web page as text (documentation, an API reference). Pages on allowed sites are read at once; others need the person's approval. Nothing is sent but the address.", parameters: obj({ url: S("The full https:// address.") }, ["url"]) },
    needs: "browse",
    async run(args, ctx) {
      let url: URL;
      try {
        url = new URL(str(args.url, 2000));
      } catch {
        return { content: "That is not a full address." };
      }
      for (let hop = 0; hop < 4; hop++) {
        if (url.protocol !== "https:" && url.protocol !== "http:") return { content: "Only http and https pages can be read." };
        if (url.username || url.password) return { content: "Addresses with a sign-in in them are not read." };
        const host = url.hostname.toLowerCase();
        const allowed = ctx.permissions.allowedHosts.some((h) => host === h || host.endsWith(`.${h}`)) && !PRIVATE_HOST.test(host);
        if (!allowed && !(await ctx.approve({ kind: "browse", agent: ctx.agentName, title: `${ctx.agentName} wants to read a web page${PRIVATE_HOST.test(host) ? " on this computer or your network" : ""}`, detail: url.toString() }))) return { content: "The person did not approve reading that page." };
        let res: Awaited<ReturnType<BrowseFetch>>;
        try {
          res = await ctx.fetch(url.toString(), { signal: ctx.signal, redirect: "manual", headers: { accept: "text/html, text/plain, application/json" } });
        } catch {
          return { content: `${url.host} could not be reached.` };
        }
        const location = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && location) {
          url = new URL(location, url);
          continue;
        }
        const text = await res.text();
        ctx.step(`› Opened ${code(url.host + url.pathname)}`);
        const type = res.headers.get("content-type") ?? "";
        const body = /html/i.test(type) ? pageText(text) : text;
        return { content: `${url} (${res.status})\n${body.slice(0, 30_000)}${body.length > 30_000 ? "\n[... page cut ...]" : ""}` };
      }
      return { content: "Too many redirects." };
    },
  },
  {
    spec: { name: "delegate", description: "Give a subtask to a new agent, who works at the same time as you. Give it its own files or folders (areas); two agents working at the same time may not share one. It returns an id at once; collect the result with wait_for_agents.", parameters: obj({ title: S("A short name for the subtask."), instructions: S("Everything the agent needs to know: the goal, the files, how to check it."), role: S("Builder, Tester, Designer, Writer, Researcher, ..."), areas: { type: "array", items: { type: "string" }, description: "The files or folders it may change, like src/api or README.md." }, need: { type: "string", enum: ["light", "standard", "strong"], description: "How hard it is: decides the model." } }, ["title", "instructions", "areas"]) },
    needs: "delegate",
    async run(args, ctx) {
      if (!ctx.team) return { content: "You cannot delegate here." };
      const areas = (Array.isArray(args.areas) ? args.areas : []).slice(0, 20).map((a) => ctx.guard.relative(a));
      const need = args.need === "light" || args.need === "strong" ? args.need : "standard";
      return { content: await ctx.team.delegate({ title: str(args.title, 120) || "Subtask", instructions: str(args.instructions, 20_000), role: str(args.role, 40) || "Builder", areas, need }) };
    },
  },
  {
    spec: { name: "wait_for_agents", description: "Wait until the agents you gave subtasks to are done, and get each one's summary.", parameters: obj({ ids: { type: "array", items: { type: "string" }, description: "Which ones; all of yours when empty." } }) },
    needs: "delegate",
    async run(args, ctx) {
      if (!ctx.team) return { content: "You have no agents to wait for." };
      return { content: await ctx.team.wait((Array.isArray(args.ids) ? args.ids : []).filter((i): i is string => typeof i === "string").slice(0, 20)) };
    },
  },
  {
    spec: { name: "request_review", description: "Ask another agent, preferably on another model, to review the work: it reads the files, runs the tests and says whether it is approved and what is wrong.", parameters: obj({ summary: S("What was done and how to check it."), files: { type: "array", items: { type: "string" } } }, ["summary"]) },
    needs: "delegate",
    async run(args, ctx) {
      if (!ctx.team) return { content: "No reviewer is available here." };
      const files = (Array.isArray(args.files) ? args.files : []).slice(0, 50).map((f) => ctx.guard.relative(f)).filter(Boolean);
      return { content: await ctx.team.review({ summary: str(args.summary, 10_000), files }) };
    },
  },
  {
    spec: { name: "web_search", description: "Search the web through Orqestra for current or specific facts (a company's latest report, news, prices, versions, people in roles). Returns numbered sources with what they say. Use the exact name; cite sources; never swap the subject for a similarly named one.", parameters: obj({ query: S("What to find, with the exact name.") }, ["query"]) },
    async run(args, ctx) {
      const query = str(args.query, 300).trim();
      if (!query) return { content: "Give a search." };
      if (!ctx.search) return { content: "Web search is not available in this run. Say that current facts could not be checked." };
      ctx.step(`› Searched the web for ${code(query)}`);
      return { content: await ctx.search(query) };
    },
  },
  {
    spec: { name: "share_note", description: "Tell the other agents in this run something they need now: an interface or file layout you decided, a decision, or a pitfall you found. Short and concrete; not a progress report.", parameters: obj({ note: S("The note, at most a few sentences.") }, ["note"]) },
    async run(args, ctx) {
      const note = str(args.note, NOTE_LIMIT).trim();
      if (!note) return { content: "Write the note." };
      if (!ctx.share) return { content: "There is no one else in this run to share with." };
      ctx.share(note);
      ctx.step(`› Shared a note with the team`);
      return { content: "Shared. The other agents see it at their next step." };
    },
  },
  {
    spec: { name: "finish", description: "End your work with a summary for the person: what you did, what you checked and how, and what is not done or not checked. Reviewers also say whether they approve.", parameters: obj({ status: { type: "string", enum: ["done", "blocked"] }, summary: S("The summary."), approved: { type: "boolean", description: "Reviewers only." }, problems: { type: "array", items: { type: "string" }, description: "Reviewers only: what must be fixed." } }, ["status", "summary"]) },
    async run(args) {
      const summary = str(args.summary, 20_000).trim();
      if (!summary) return { content: "Write a summary." };
      const problems = (Array.isArray(args.problems) ? args.problems : []).filter((p): p is string => typeof p === "string").map((p) => p.slice(0, 500)).slice(0, 30);
      return { content: "Finished.", finish: { status: args.status === "blocked" ? "blocked" : "done", summary, ...(typeof args.approved === "boolean" ? { approved: args.approved } : {}), ...(problems.length ? { problems } : {}) } };
    },
  },
];

export function toolsFor(p: Permissions): Tool[] {
  return TOOLS.filter((t) => !t.needs || p[t.needs]);
}

// Runs one tool call. Never throws: a bad call, a refusal or an error is an answer for the model.
export async function runTool(tools: Tool[], name: string, rawArgs: string, ctx: ToolContext): Promise<ToolOutcome> {
  const tool = tools.find((t) => t.spec.name === name);
  if (!tool) return { content: `There is no tool called ${name}. Use one of: ${tools.map((t) => t.spec.name).join(", ")}.` };
  const args = parseArguments(rawArgs);
  if (!args) return { content: `The arguments for ${name} were not valid JSON. Send them again as one JSON object.` };
  try {
    return await tool.run(args, ctx);
  } catch (error) {
    if (error instanceof GuardError) return { content: error.message };
    return { content: `${name} failed: ${error instanceof Error ? error.message.replace(ctx.guard.root, ".").slice(0, 500) : String(error)}` };
  }
}
