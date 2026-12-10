import { createHash } from "node:crypto";
import type { PlanTask } from "./plan";
import { permissionsOf } from "./assignment";
import { callMismatches } from "./signatures";

// Specialist execution (Lightweight Manager, phase 7). Plain code, no AI: which tasks may run side by side, which
// files each running task holds, how changes made in parallel are integrated and checked together, how many requests
// each provider takes at once, and which earlier context a restarted task may reuse. Agents in a team run have no
// tools that write: they hand files over as text and the main process writes them (runner.ts). So the integration
// point is always here, in one process, and no agent needs its own copy of the project (no Git worktrees in team runs).

const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();

// ---- Which files a task writes, and which files it builds on --------------------------------------------------

export const writeSet = (task: PlanTask): string[] => (task.open ? [] : [...new Set([...task.deliverables, ...(task.extra ?? [])].map(norm))]);

const CODE = /\.(m?js|cjs|jsx|tsx?|mts|cts)$/i;
export const isCode = (p: string) => CODE.test(p);
const EXTENSIONS = ["", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts", ".json", "/index.js", "/index.ts", "/index.mjs", "/index.tsx", "/index.jsx"];

// The module specifiers a file names: import/export ... from, side-effect imports, require() and import().
const FROM = /(?:^|[\s;}])(?:import|export)\s+(?!type\s)(?:[^'";]*?\sfrom\s*)?["']([^"'\n]+)["']/g;
const CALL = /(?:^|[^\w$.])(?:require|import)\s*\(\s*["']([^"'\n]+)["']\s*\)/g;
export function importSpecifiers(content: string): string[] {
  const text = stripComments(content);
  const out: string[] = [];
  for (const re of [FROM, CALL]) for (const m of text.matchAll(re)) out.push(m[1]!);
  return [...new Set(out)];
}

// A relative specifier, resolved against the project's files (lower case); null when it names nothing there. Package
// imports ("react", "node:fs") are not the project's and are never checked.
export function resolveImport(from: string, spec: string, files: Set<string>): string | null {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const parts = norm(from).split("/").slice(0, -1);
  for (const piece of norm(spec).split("/")) {
    if (piece === "." || piece === "") continue;
    if (piece === "..") { if (!parts.length) return null; parts.pop(); } else parts.push(piece);
  }
  const base = parts.join("/");
  // TypeScript's ESM style names the compiled file ("./x.js") for the source "./x.ts".
  const bases = /\.js$/.test(base) ? [base, base.replace(/\.js$/, "")] : [base];
  for (const b of bases) for (const ext of EXTENSIONS) if (files.has(b + ext)) return b + ext;
  return null;
}

export const isRelative = (spec: string) => spec.startsWith("./") || spec.startsWith("../");

// The project files a code file imports (resolved, lower case).
export function importsOf(file: string, content: string, files: Set<string>): string[] {
  return importSpecifiers(content).map((s) => resolveImport(file, s, files)).filter((x): x is string => Boolean(x));
}

// The files a task builds on but does not write: the files its handoff names, and the files its existing deliverables
// import. Two tasks where one writes what the other builds on do not run at the same time (a functional dependency
// between different files, not only the same file).
export function readSet(task: PlanTask, read: (p: string) => string | null, files: Set<string>): string[] {
  if (task.open) return [];
  const writes = new Set(writeSet(task));
  const out = new Set<string>();
  for (const r of task.handoff?.references ?? []) if (r.file) out.add(norm(r.file));
  for (const f of writes) {
    if (!isCode(f)) continue;
    const content = read(f);
    if (content) for (const i of importsOf(f, content, files)) out.add(i);
  }
  return [...out].filter((f) => !writes.has(f));
}

// Why a task may not start next to the running ones: the same file, or a file one writes that the other builds on.
export function clashWith(task: { id: string; writes: string[]; reads: string[] }, running: { id: string; writes: string[]; reads: string[] }[]): { taskId: string; file: string; kind: "file" | "dependency" } | null {
  for (const r of running) {
    if (r.id === task.id) continue;
    const same = task.writes.find((f) => r.writes.includes(f));
    if (same) return { taskId: r.id, file: same, kind: "file" };
    const uses = task.reads.find((f) => r.writes.includes(f)) ?? r.reads.find((f) => task.writes.includes(f));
    if (uses) return { taskId: r.id, file: uses, kind: "dependency" };
  }
  return null;
}

// The files each running task holds. A task holds its write set from its start to its end, so no other task writes
// them meanwhile; a file it is given later (approved research names one) is claimed then, and a task that finds it
// held waits for the holder before it writes (whenFree). Single-threaded: a claim is atomic between awaits.
export class FileClaims {
  private readonly owner = new Map<string, string>();
  private readonly waiters: { paths: string[]; taskId: string; resolve: () => void }[] = [];
  // Who waits for whom, to never wait in a circle (A for B's file while B waits for A's).
  private readonly waitsOn = new Map<string, string>();

  holder(path: string): string | undefined {
    return this.owner.get(norm(path));
  }
  // Claims the paths for the task: the ones another task holds are returned and not claimed.
  claim(taskId: string, paths: string[]): string[] {
    const taken: string[] = [];
    for (const p of paths.map(norm)) {
      const h = this.owner.get(p);
      if (h && h !== taskId) taken.push(p);
      else this.owner.set(p, taskId);
    }
    return taken;
  }
  held(taskId: string): string[] {
    return [...this.owner].filter(([, t]) => t === taskId).map(([p]) => p);
  }
  release(taskId: string): void {
    for (const [p, t] of [...this.owner]) if (t === taskId) this.owner.delete(p);
    this.waitsOn.delete(taskId);
    for (const w of [...this.waiters]) {
      if (w.paths.every((p) => { const h = this.owner.get(p); return !h || h === w.taskId; })) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        this.claim(w.taskId, w.paths);
        this.waitsOn.delete(w.taskId);
        w.resolve();
      }
    }
  }
  // Resolves once every path is free (and claims them for the task). Returns false at once, without waiting, when
  // waiting would close a circle; the caller then relies on the version check before writing.
  async whenFree(taskId: string, paths: string[]): Promise<boolean> {
    const keys = paths.map(norm);
    const blocker = keys.map((p) => this.owner.get(p)).find((h) => h && h !== taskId);
    if (!blocker) { this.claim(taskId, keys); return true; }
    for (let at: string | undefined = blocker, n = 0; at && n < 50; at = this.waitsOn.get(at), n += 1) if (at === taskId) return false;
    this.waitsOn.set(taskId, blocker);
    await new Promise<void>((resolve) => this.waiters.push({ paths: keys, taskId, resolve }));
    return true;
  }
  // A stopped run: nobody waits any more.
  abort(): void {
    const all = this.waiters.splice(0);
    for (const w of all) w.resolve();
    this.waitsOn.clear();
  }
}

// ---- Integration: the combined result of the run's changes, checked in code -----------------------------------

export interface ExportInfo { names: Set<string>; hasDefault: boolean; open: boolean; module: "esm" | "cjs" | "none" }

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

// What a JavaScript or TypeScript module exports, as far as plain reading can tell. open: it re-exports another module
// or builds its exports dynamically, so a missing name cannot be told apart from one it provides.
export function exportsOf(content: string): ExportInfo {
  const text = stripComments(content);
  const names = new Set<string>();
  let hasDefault = false;
  let open = false;
  let esm = false;
  let cjs = false;
  for (const m of text.matchAll(/(?:^|[\s;}])export\s+(?:declare\s+)?(?:async\s+)?(?:function\s*\*?|class|const|let|var|enum|interface|type|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g)) { names.add(m[1]!); esm = true; }
  for (const m of text.matchAll(/(?:^|[\s;}])export\s+(?:const|let|var)\s*[{[]/g)) { void m; open = true; esm = true; }
  for (const m of text.matchAll(/(?:^|[\s;}])export\s+(?:type\s+)?\{([^}]*)\}(\s*from\s*["'][^"']+["'])?/g)) {
    esm = true;
    for (const part of m[1]!.split(",")) {
      const p = part.trim().replace(/^type\s+/, "");
      if (!p) continue;
      const alias = /\sas\s+([\w$]+)$/.exec(p)?.[1] ?? p;
      if (alias === "default") hasDefault = true; else names.add(alias);
    }
  }
  if (/(?:^|[\s;}])export\s+default\b/.test(text)) { hasDefault = true; esm = true; }
  if (/(?:^|[\s;}])export\s+\*\s+as\s+([\w$]+)/.test(text)) for (const m of text.matchAll(/(?:^|[\s;}])export\s+\*\s+as\s+([\w$]+)/g)) { names.add(m[1]!); esm = true; }
  if (/(?:^|[\s;}])export\s+\*\s+from/.test(text)) { open = true; esm = true; }
  for (const m of text.matchAll(/(?:^|[^\w$.])(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g)) { names.add(m[1]!); cjs = true; }
  const whole = /(?:^|[^\w$.])module\.exports\s*=\s*(\{?)/.exec(text);
  if (whole) {
    cjs = true;
    if (!whole[1]) open = true;
    else {
      // module.exports = { a, b: x, c() {} }: the keys at the object's top level.
      const start = whole.index + whole[0].length;
      let depth = 1;
      let i = start;
      for (; i < text.length && depth > 0; i += 1) { if (text[i] === "{") depth += 1; else if (text[i] === "}") depth -= 1; }
      const body = text.slice(start, i - 1);
      let level = 0;
      let piece = "";
      const pieces: string[] = [];
      for (const ch of body) {
        if ("{[(".includes(ch)) level += 1;
        if ("}])".includes(ch)) level -= 1;
        if (ch === "," && level === 0) { pieces.push(piece); piece = ""; } else piece += ch;
      }
      pieces.push(piece);
      for (const p of pieces) {
        const t = p.trim();
        if (t.startsWith("...")) { open = true; continue; }
        const key = /^(?:async\s+)?\*?\s*["']?([A-Za-z_$][\w$]*)["']?/.exec(t)?.[1];
        if (key) names.add(key);
      }
    }
  }
  return { names, hasDefault, open, module: esm ? "esm" : cjs ? "cjs" : "none" };
}

// The names a file takes from each module it imports: import { a, b as c }, import d (default), const { a } = require().
export function importedNames(content: string): { spec: string; names: string[]; wantsDefault: boolean }[] {
  const text = stripComments(content);
  const out: { spec: string; names: string[]; wantsDefault: boolean }[] = [];
  for (const m of text.matchAll(/(?:^|[\s;}])import\s+(?!type\s)(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']([^"'\n]+)["']/g)) {
    const names = (m[2] ?? "").split(",").map((p) => p.trim()).filter((p) => p && !p.startsWith("type ")).map((p) => p.split(/\s+as\s+/)[0]!.trim()).filter((p) => p !== "default");
    out.push({ spec: m[3]!, names, wantsDefault: Boolean(m[1]) || (m[2] ?? "").split(",").some((p) => p.trim().startsWith("default")) });
  }
  for (const m of text.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*["']([^"'\n]+)["']\s*\)/g)) {
    const names = m[1]!.split(",").map((p) => p.trim().split(/\s*:\s*/)[0]!.trim()).filter(Boolean);
    out.push({ spec: m[2]!, names, wantsDefault: false });
  }
  for (const m of text.matchAll(/(?:^|[\s;}])export\s+\{([^}]*)\}\s*from\s*["']([^"'\n]+)["']/g)) {
    const names = m[1]!.split(",").map((p) => p.trim().split(/\s+as\s+/)[0]!.trim()).filter((p) => p && p !== "default" && !p.startsWith("type "));
    out.push({ spec: m[2]!, names, wantsDefault: false });
  }
  return out;
}

export type CheckState = "passed" | "failed" | "blocked" | "not_run";
export interface IntegrationProblem { file: string; target: string | null; text: string; owner: string | null }
export interface IntegrationResult { state: CheckState; checked: number; problems: IntegrationProblem[]; note: string }

// The run's written files checked together, and every project file that imports one of them: each relative import
// must name a project file, and each name taken from a project module must be one it exports (when that can be told).
// owner: the task that should fix it: the importing file's task when this run wrote it (it uses the other's interface),
// else the task that wrote the imported file (its change broke an unchanged file).
export function integrationCheck(o: { files: string[]; read: (p: string) => string | null; written: Map<string, string> }): IntegrationResult {
  const all = new Set(o.files.map(norm));
  const real = new Map(o.files.map((f) => [norm(f), f]));
  const name = (p: string) => real.get(p) ?? p;
  const writtenCode = [...o.written.keys()].filter(isCode);
  if (!writtenCode.length) return { state: "not_run", checked: 0, problems: [], note: "No code files were written in this run." };
  const scope = new Set(writtenCode);
  // Reuse the same source inside this synchronous check for imports and exported names.
  const source = new Map<string, string | null>();
  const readScoped = (file: string): string | null => {
    if (source.has(file)) return source.get(file) ?? null;
    const content = o.read(file);
    if (scope.has(file)) source.set(file, content);
    return content;
  };
  // Unchanged project files that import a written file.
  for (const f of all) {
    if (scope.has(f) || !isCode(f)) continue;
    const c = o.read(f);
    if (c && importsOf(f, c, all).some((t) => o.written.has(t))) {
      scope.add(f);
      source.set(f, c);
    }
  }
  const problems: IntegrationProblem[] = [];
  let checked = 0;
  const cache = new Map<string, ExportInfo | null>();
  const exportsFor = (t: string) => { if (!cache.has(t)) { const c = readScoped(t); cache.set(t, c === null ? null : exportsOf(c)); } return cache.get(t)!; };
  for (const f of scope) {
    const content = readScoped(f);
    if (content === null) continue;
    const mine = o.written.get(f) ?? null;
    for (const spec of importSpecifiers(content).filter(isRelative)) {
      const target = resolveImport(f, spec, all);
      // An unchanged file's own imports are not this run's to check, except the ones that reach a written file.
      if (!mine && (!target || !o.written.has(target))) continue;
      checked += 1;
      if (!target) problems.push({ file: name(f), target: null, text: `${name(f)} imports "${spec}", which is not a file in the project.`, owner: mine });
    }
    for (const imp of importedNames(content)) {
      const target = resolveImport(f, imp.spec, all);
      if (!target || !isCode(target)) continue;
      if (!mine && !o.written.has(target)) continue;
      const ex = exportsFor(target);
      if (!ex || ex.open || ex.module === "none") continue;
      const owner = mine ?? o.written.get(target) ?? null;
      for (const n of imp.names) {
        checked += 1;
        if (!ex.names.has(n)) problems.push({ file: name(f), target: name(target), text: `${name(f)} uses ${n} from ${name(target)}, which does not export it (it exports ${[...ex.names].slice(0, 12).join(", ") || "no named values"}).`, owner });
      }
      if (imp.wantsDefault && ex.module === "esm" && !ex.hasDefault) {
        checked += 1;
        problems.push({ file: name(f), target: name(target), text: `${name(f)} imports the default export of ${name(target)}, which has none.`, owner });
      }
      // How the file calls what it takes: a result used from a function that returns nothing, or a wrong argument count.
      const targetSource = readScoped(target);
      if (targetSource !== null && imp.names.length) {
        for (const text of callMismatches({ file: name(f), importer: content, spec: imp.spec, targetFile: name(target), target: targetSource })) {
          problems.push({ file: name(f), target: name(target), text, owner });
        }
      }
    }
  }
  if (problems.length) return { state: "failed", checked, problems, note: `${problems.length} problem${problems.length === 1 ? "" : "s"} in how the run's files fit together.` };
  return checked ? { state: "passed", checked, problems: [], note: `${checked} import${checked === 1 ? "" : "s"} between the run's files and the project checked: all resolve.` } : { state: "not_run", checked: 0, problems: [], note: "The run's code files import nothing from the project, so there was nothing to check together." };
}

// ---- Provider concurrency ---------------------------------------------------------------------------------------

// How many requests a provider takes from one run at once. A subscription tool may refuse requests beyond its own
// limit; the run keeps below it, and lowers it for the rest of the run when the tool says it got too many.
export const DEFAULT_PROVIDER_CONCURRENCY: Record<string, number> = { claude: 4, codex: 4, gemini: 2, copilot: 2, kimi: 2 };
export const CONCURRENCY_ERROR = /too many (concurrent |parallel |simultaneous )?(requests|sessions|connections)|concurren(t|cy) (limit|request)|\b429\b|overloaded|rate.?limited/i;

export class ProviderGate {
  private readonly running = new Map<string, number>();
  private readonly lines = new Map<string, (() => void)[]>();
  private readonly lowered = new Map<string, number>();
  waits = 0;
  waitedMs = 0;
  peak = new Map<string, number>();
  constructor(private readonly limits: Partial<Record<string, number>> = {}, private readonly fallback = Number.POSITIVE_INFINITY) {}
  limit(tool: string): number {
    return Math.max(1, this.lowered.get(tool) ?? this.limits[tool] ?? DEFAULT_PROVIDER_CONCURRENCY[tool] ?? this.fallback);
  }
  // After the tool refused a request for concurrency: one fewer at once, never below one. Returns the new limit.
  lower(tool: string): number {
    const now = Math.max(1, Math.min(this.limit(tool), this.running.get(tool) ?? 1) - 1);
    this.lowered.set(tool, now);
    return now;
  }
  inUse(tool: string): number {
    return this.running.get(tool) ?? 0;
  }
  // Takes a free place at once (synchronously, so a request started right after sees the place taken), or false.
  tryAcquire(tool: string): boolean {
    if (this.inUse(tool) >= this.limit(tool)) return false;
    this.take(tool);
    return true;
  }
  // Waits for a free place with the tool; returns how long it waited (ms).
  async acquire(tool: string): Promise<number> {
    if (this.tryAcquire(tool)) return 0;
    const at = Date.now();
    this.waits += 1;
    await new Promise<void>((resolve) => { const l = this.lines.get(tool) ?? []; l.push(resolve); this.lines.set(tool, l); });
    this.take(tool);
    const ms = Date.now() - at;
    this.waitedMs += ms;
    return ms;
  }
  release(tool: string): void {
    this.running.set(tool, Math.max(0, this.inUse(tool) - 1));
    if (this.inUse(tool) < this.limit(tool)) this.lines.get(tool)?.shift()?.();
  }
  abort(): void {
    for (const l of this.lines.values()) for (const r of l.splice(0)) r();
  }
  private take(tool: string): void {
    this.running.set(tool, this.inUse(tool) + 1);
    this.peak.set(tool, Math.max(this.peak.get(tool) ?? 0, this.inUse(tool)));
  }
}

// ---- Context reuse for a task that starts again ----------------------------------------------------------------

// What an agent may reuse from an earlier start of the same task (a retry, a resume after the person answered, a redo
// after an integration problem): the project files it was given on request, while they are unchanged and the agent's
// access is the same. Never across tasks, runs or projects (one memo per run, keyed by task), never reads of granted
// folders (the access gate checks those at each use), and nothing after a restart (it is kept in memory only).
export interface MemoEntry { label: string; text: string; files: Record<string, string | null>; access: string }

export class ContextMemo {
  private readonly byTask = new Map<string, MemoEntry[]>();
  add(taskId: string, entry: MemoEntry): void {
    const list = (this.byTask.get(taskId) ?? []).filter((e) => e.label !== entry.label);
    list.push(entry);
    this.byTask.set(taskId, list.slice(-12));
  }
  // The entries still valid for this access and these file versions; stale ones are dropped for good.
  take(taskId: string, access: string, versions: (paths: string[]) => Map<string, string | null>): { reused: MemoEntry[]; dropped: number } {
    const list = this.byTask.get(taskId) ?? [];
    const reused: MemoEntry[] = [];
    let dropped = 0;
    for (const e of list) {
      const now = versions(Object.keys(e.files));
      const same = e.access === access && Object.entries(e.files).every(([p, v]) => now.get(p.toLowerCase()) === v);
      if (same) reused.push(e); else dropped += 1;
    }
    this.byTask.set(taskId, reused);
    return { reused, dropped };
  }
  size(taskId: string): number {
    return this.byTask.get(taskId)?.length ?? 0;
  }
}

// An agent's access as it is now: its permissions and the computer access it has in this project. A change (a
// permission taken away, a folder no longer granted) makes earlier context unusable.
export function accessFingerprint(agent: { role: string; permissions?: string[] }, computer: string | null | undefined): string {
  return createHash("sha256").update([...permissionsOf(agent)].sort().join(",") + "\n" + (computer ?? "")).digest("hex").slice(0, 16);
}

// ---- Where a prompt's characters go (token mapping) ------------------------------------------------------------

// The size of each part of a prompt, in characters, so a run can show where the specialists' input goes. The provider's
// own fixed context (its system prompt, tool definitions) is not in the prompt: it is what the provider reports beyond
// it (estimated in the report as input tokens minus prompt characters / 4).
export type PromptSection = "instructions" | "mission" | "codebase" | "toolResults" | "skills" | "retry" | "resume" | "changes" | "findings" | "checks";
export function sectionSizes(total: number, parts: Partial<Record<PromptSection, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  let used = 0;
  for (const [k, v] of Object.entries(parts)) if (v && v > 0) { out[k] = v; used += v; }
  out.instructions = (out.instructions ?? 0) + Math.max(0, total - used);
  return out;
}
