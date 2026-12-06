import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { PlanTask } from "./plan";

// Selective repository navigation with Graphify (checklist item 5). Agents have no tools, so the runner
// queries the project's code graph in code and gives the discovery agent a short, bounded map: a few
// files with the symbols that matter, plus those files' current source to verify against. No model call
// decides this, and raw graph output never reaches a prompt.
//
// - Selected only for discovery: the task's agent has a Graphify skill (Capabilities) and either the
//   handoff names that skill or a Researcher's goal asks to find, locate or trace code. Manager chat and
//   small edits with known files never use it.
// - Reused while it matches the checkout: a stamp records HEAD and the size and time of every source
//   file (so a branch switch or an uncommitted edit counts). A stale graph is refreshed with
//   `graphify update` (code only, no model). Building the first graph is explicit, never automatic.
// - Absent, stale and not refreshable, or no Graphify installed: the task runs as before (handoff
//   references and context requests), and the run says why.

export const GRAPH_DIR = "graphify-out";
const STAMP = ".orqestra-stamp.json";
export const MAX_GRAPH_FILES = 5;
const MAX_SYMBOLS_PER_FILE = 4;
const QUERY_BUDGET = 1500;

export type GraphStatus = "used" | "absent" | "unavailable" | "refresh-failed" | "no-match";

export interface GraphContext {
  status: GraphStatus;
  // Files to read for this task (existing, relative to the project folder), most relevant first.
  files: string[];
  // One line per file: the symbols in it that matched and where.
  lines: string[];
  // Where those symbols are, for excerpts of the current source.
  spots?: { file: string; line: number }[];
  refreshed: boolean;
  ms: number;
  note: string;
}

export interface GraphProvider {
  context(workspace: string, question: string, options: { wantTests: boolean }): Promise<GraphContext>;
}

const DISCOVERY = /\b(find|locate|where|which (files?|modules?|functions?)|trace|depends? on|dependenc(y|ies)|affected|callers?|call sites?|tests? (for|that cover|covering)|look up)\b/i;
const TESTS = /\btests?\b/i;
const isGraphSkill = (s: { id: string; name?: string }) => /graphify/i.test(s.id) || /graphify/i.test(s.name ?? "");
export { isGraphSkill };

// Whether a task gets the repository map. `skills` are the skills its agent has.
export function wantsGraph(task: PlanTask, skills: { id: string; name?: string }[] = []): boolean {
  if (task.open) return false;
  const graphSkill = skills.find(isGraphSkill);
  if (!graphSkill) return false;
  if ((task.handoff?.skills ?? []).includes(graphSkill.id)) return true;
  return isDiscovery(task);
}

// A Researcher asked to find, locate or trace code: it may read project files on request (read-only),
// with or without a graph, since finding the code is its job.
export function isDiscovery(task: PlanTask): boolean {
  return !task.open && task.role === "Researcher" && DISCOVERY.test(`${task.title} ${task.goal}`);
}

export function graphQuestion(task: PlanTask): string {
  return `${task.title}. ${task.goal}`.replace(/\s+/g, " ").slice(0, 300);
}

export const isTest = (rel: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel);
const words = (text: string) => new Set(text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4));

// Graphify's query output, one `NODE label [src=path loc=Lnn ...]` line per symbol, into a bounded list.
// Files are ranked in code: a file the task names first, then by how many of the task's words its path
// and symbols share, then by how many matched symbols it has and how early the traversal reached it.
// Deduplicated, existing files only, tests left out unless the task is about tests.
export function parseQuery(output: string, exists: (rel: string) => boolean, wantTests: boolean, question = ""): { files: string[]; lines: string[]; spots: { file: string; line: number }[] } {
  const byFile = new Map<string, { symbols: string[]; lines: number[]; nodes: number; first: number; names: string }>();
  let order = 0;
  for (const line of output.split(/\r?\n/)) {
    const m = /^NODE\s+(.+?)\s+\[src=([^\s\]]+)(?:\s+loc=L(\d+))?/.exec(line.trim());
    if (!m) continue;
    const [, label, src, loc] = m;
    const rel = src!.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!wantTests && isTest(rel)) continue;
    if (!exists(rel)) continue;
    const f = byFile.get(rel) ?? { symbols: [], lines: [], nodes: 0, first: order++, names: "" };
    const name = label!.replace(/^\./, "");
    f.nodes += 1;
    f.names += ` ${name}`;
    if (name !== path.posix.basename(rel) && !f.symbols.some((s) => s.startsWith(`${name} `)) && f.symbols.length < MAX_SYMBOLS_PER_FILE) {
      f.symbols.push(loc ? `${name} L${loc}` : name);
      if (loc) f.lines.push(Number(loc));
    }
    byFile.set(rel, f);
  }
  const q = words(question);
  const named = question.toLowerCase();
  const score = (rel: string) => {
    const f = byFile.get(rel)!;
    const shared = [...words(`${rel} ${f.names}`)].filter((w) => q.has(w)).length;
    return (named.includes(rel.toLowerCase()) ? 100 : 0) + 3 * shared + Math.min(f.nodes, 5) - f.first / 100;
  };
  const files = [...byFile.keys()].sort((a, b) => score(b) - score(a)).slice(0, MAX_GRAPH_FILES);
  return {
    files,
    lines: files.map((f) => `- ${f}${byFile.get(f)!.symbols.length ? `: ${byFile.get(f)!.symbols.join(", ")}` : ""}`),
    spots: files.flatMap((f) => byFile.get(f)!.lines.map((line) => ({ file: f, line }))),
  };
}

// The tests that import the top files the graph found (the tests a change there affects), found in code
// by reading test files' imports, with their test titles as a compact excerpt.
export const MAX_RELATED_TESTS = 3;
export function relatedTests(read: (rel: string) => string | null, files: string[], all: string[]): { path: string; content: string }[] {
  const bases = files.filter((f) => !isTest(f)).slice(0, 2).map((f) => path.posix.basename(f).replace(/\.[cm]?[jt]sx?$/, ""));
  if (!bases.length) return [];
  const out: { path: string; content: string }[] = [];
  for (const rel of all.filter(isTest)) {
    if (out.length >= MAX_RELATED_TESTS || files.includes(rel)) continue;
    const text = read(rel);
    if (text === null) continue;
    if (!bases.some((b) => new RegExp(`from\\s+["'][^"']*\\/${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.js|\\.ts)?["']`).test(text))) continue;
    const titles = text.split(/\r?\n/).map((l, i) => ({ l, i })).filter(({ l }) => /\b(describe|it|test)\(/.test(l)).map(({ l, i }) => `L${i + 1}: ${l.trim().slice(0, 140)}`);
    out.push({ path: rel, content: `[test titles]\n${titles.slice(0, 12).join("\n")}`.slice(0, 600) });
  }
  return out;
}

// The source around each symbol the graph found, as the files are now: a few lines before and a screenful
// after, merged when they overlap, within a per-file and a total cap. Sized to fit the reviewer's
// source evidence too (prompts.ts REVIEW_SOURCE_CHARS), so the review can check the same lines.
export const EXCERPT_TOTAL_CHARS = 4_200;
const EXCERPT_FILE_CHARS = 1_500;
export function graphExcerpts(read: (rel: string) => string | null, files: string[], spots: { file: string; line: number }[]): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  let used = 0;
  for (const file of files) {
    if (used >= EXCERPT_TOTAL_CHARS) break;
    const text = read(file);
    if (text === null) continue;
    const all = text.split(/\r?\n/);
    const wanted = spots.filter((s) => s.file === file).map((s) => s.line).sort((a, b) => a - b);
    const ranges: [number, number][] = [];
    for (const line of wanted.length ? wanted : [1]) {
      const from = Math.max(1, line - 3), to = Math.min(all.length, line + 30);
      const last = ranges.at(-1);
      if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to); else ranges.push([from, to]);
    }
    const room = Math.min(EXCERPT_FILE_CHARS, EXCERPT_TOTAL_CHARS - used);
    let body = ranges.map(([a, b]) => `[lines ${a}-${b}]\n${all.slice(a - 1, b).join("\n")}`).join("\n...\n");
    if (body.length > room) body = `${body.slice(0, room)}\n[... cut to fit ...]`;
    used += body.length;
    out.push({ path: file, content: body });
  }
  return out;
}

// What the checkout looks like now: HEAD (when it is a git checkout) and every source file's size and
// modification time, so a branch switch or an uncommitted edit makes the graph stale.
export function fingerprint(root: string, head: string | null, max = 5000): string {
  const hash = crypto.createHash("sha256").update(head ?? "no-git");
  let count = 0;
  const walk = (dir: string, prefix: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (count >= max || e.isSymbolicLink() || e.name === GRAPH_DIR || e.name === ".git" || e.name === "node_modules") continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, rel);
      else if (e.isFile()) {
        try { const st = fs.statSync(full); hash.update(`${rel}\0${st.size}\0${Math.round(st.mtimeMs)}\n`); count += 1; } catch { /* gone meanwhile */ }
      }
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

type Run = (bin: string, args: string[], cwd: string, timeoutMs: number) => Promise<{ code: number; stdout: string }>;

const runProcess: Run = (bin, args, cwd, timeoutMs) => new Promise((resolve) => {
  execFile(bin, args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
    const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : -1) : 0;
    resolve({ code, stdout: String(stdout ?? "") });
  });
});

// The installed Graphify CLI. `run` is replaceable for tests.
export function cliGraph(options: { bin?: string; run?: Run; now?: () => number } = {}): GraphProvider {
  const bin = options.bin ?? "graphify";
  const run = options.run ?? runProcess;
  const now = options.now ?? Date.now;
  return {
    async context(workspace, question, { wantTests }) {
      const t0 = now();
      const done = (status: GraphStatus, note: string, rest: Partial<GraphContext> = {}): GraphContext => ({ status, files: [], lines: [], refreshed: false, note, ...rest, ms: now() - t0 });
      const graph = path.join(workspace, GRAPH_DIR, "graph.json");
      if (!fs.existsSync(graph)) return done("absent", `No code graph in this project yet. Build it once with Graphify ("graphify extract . --code-only" in the project folder); later runs reuse it.`);
      const headRun = await run("git", ["rev-parse", "HEAD"], workspace, 10_000);
      const head = headRun.code === 0 ? headRun.stdout.trim() : null;
      const stampFile = path.join(workspace, GRAPH_DIR, STAMP);
      let stamp: { fingerprint?: string } = {};
      try { stamp = JSON.parse(fs.readFileSync(stampFile, "utf8")) as { fingerprint?: string }; } catch { /* no stamp: built outside 0rqestra, refresh once */ }
      let print = fingerprint(workspace, head);
      let refreshed = false;
      if (stamp.fingerprint !== print) {
        // Code only and no clustering: a refresh never asks a model (clustering can name communities with one).
        const updated = await run(bin, ["update", ".", "--no-cluster"], workspace, 180_000);
        if (updated.code !== 0) return done(updated.code === -1 && !updated.stdout ? "unavailable" : "refresh-failed", "The code graph is out of date and could not be refreshed, so this task works from its handoff only.");
        refreshed = true;
        print = fingerprint(workspace, head);
        try { fs.writeFileSync(stampFile, JSON.stringify({ fingerprint: print, head, at: now() })); } catch { /* a stamp that cannot be written means a refresh next time */ }
      }
      const q = await run(bin, ["query", question, "--budget", String(QUERY_BUDGET), "--graph", path.join(GRAPH_DIR, "graph.json")], workspace, 30_000);
      if (q.code === 4 || (q.code === 0 && !q.stdout.trim())) return done("no-match", "The code graph had nothing for this task.", { refreshed });
      if (q.code !== 0 && q.code !== 3) return done("unavailable", "Graphify could not answer, so this task works from its handoff only.", { refreshed });
      const parsed = parseQuery(q.stdout, (rel) => { try { return fs.statSync(path.join(workspace, rel)).isFile(); } catch { return false; } }, wantTests, question);
      if (!parsed.files.length) return done("no-match", "The code graph found no current source files for this task.", { refreshed });
      return done("used", `${parsed.files.length} files from the code graph${refreshed ? " (refreshed first)" : ""}.`, { ...parsed, refreshed });
    },
  };
}

// The short instructions the discovery agent gets with the map (instead of the Graphify skill's own
// instructions, which are for agents that can run commands).
export function graphInstructions(ctx: GraphContext): string {
  return [
    "A code graph (Graphify) found these files and symbols for this task. Their current source is attached below.",
    ...ctx.lines,
    "Use the map to navigate only: verify every finding against the attached source before you rely on it, since the map can be incomplete.",
    "The excerpts cover the matched code and the tests that import it. Ask for a whole file only when a fact you need is not in them: whole files count against this task's 60,000-character limit.",
    "In your brief, give the next task only the files, symbols and facts it needs, each with why it matters.",
  ].join("\n");
}

export function wantsTests(task: PlanTask): boolean {
  return TESTS.test(`${task.title} ${task.goal}`);
}

// Reads a project file directly (no granted folder): the team workspace.
export const fileReader = (root: string) => (rel: string): string | null => { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return null; } };

// The code files under a folder, as relative paths, skipping what folder outlines skip (.git, dependencies,
// build output), links, the graph's own folder and .env files.
export function codeFiles(root: string, skip: Set<string>, max = 5000): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > 12 || out.length >= max) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= max || e.isSymbolicLink() || skip.has(e.name) || e.name === GRAPH_DIR || /^\.env(\.|$)/i.test(e.name)) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), rel, depth + 1);
      else if (e.isFile()) out.push(rel);
    }
  };
  walk(root, "", 0);
  return out;
}
