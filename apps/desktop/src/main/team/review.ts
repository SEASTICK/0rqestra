// Reviewer optimization (Lightweight Manager, phase 7.1). Plain code, no AI: answering a reviewer's request for more,
// and when reviews (or a provider) hold the run back.

// ---- A reviewer's request for more ----------------------------------------------------------------------------

// Phase 7.1 decision: a compact review context (the author's long details listed instead of repeated) was built and A/B
// tested against the full context with real reviewers. It found the same defects but cost more tokens in all (the
// reviewer fetched the listed items with an extra request, each paying the provider's fixed context again), so it was
// removed and the full context stays. What is kept: a reviewer that asks for a file is answered, in code.

// A reviewer's request answered from what the author was given (#n) or from a project file it may read. Never anything
// outside the task's readable files; never a model call.
export function answerReviewerNeed(ref: string, provided: string[], readable: (path: string) => string | null): string {
  const item = /^#(\d{1,3})$/.exec(ref.trim());
  if (item) {
    const p = provided[Number(item[1]) - 1];
    return p ? `Item #${item[1]} the author was given:\n${p}` : `Not given: there is no item #${item[1]}.`;
  }
  const content = readable(ref.trim());
  return content === null ? `Not given: ${ref} is not a file this review may read.` : `You asked for ${ref}:\n${content}`;
}

// ---- Capacity: what held the run back --------------------------------------------------------------------------

export interface ReviewStats { reviews: number; waits: number; waitMs: number; execMs: number; maxQueue: number; reviewers: number; peakAuthors: number; securityWaitMs: number }
export interface Bottleneck { kind: "review" | "security-review" | "provider"; message: string }

// A bottleneck worth telling the person about: reviews waited for a reviewer on average more than this, or a provider
// limit made requests wait. Measured, never guessed; each kind is said once per run.
export const REVIEW_WAIT_NOTICE_MS = 5000;

export function bottlenecks(r: ReviewStats, provider: { waits: number; waitMs: number }, names: { reviewers: string[] }): Bottleneck[] {
  const out: Bottleneck[] = [];
  if (r.waits && r.waitMs / r.waits >= REVIEW_WAIT_NOTICE_MS) {
    const avg = Math.round(r.waitMs / r.waits / 1000);
    out.push({ kind: "review", message: `Reviews waited ${avg} s on average for a free reviewer (${r.waits} of ${r.reviews} reviews; ${r.reviewers} code reviewer${r.reviewers === 1 ? "" : "s"} for up to ${r.peakAuthors} agents working at once${names.reviewers.length ? `: ${names.reviewers.join(", ")}` : ""}). Another agent with the review capability would let reviews run side by side.` });
  }
  if (r.securityWaitMs >= REVIEW_WAIT_NOTICE_MS) out.push({ kind: "security-review", message: `Security reviews waited ${Math.round(r.securityWaitMs / 1000)} s in all for the security reviewer, which held back the final result.` });
  if (provider.waits) out.push({ kind: "provider", message: `Requests waited ${Math.round(provider.waitMs / 1000)} s in all for a provider's limit of requests at once (${provider.waits} time${provider.waits === 1 ? "" : "s"}).` });
  return out;
}

// ---- Provider performance --------------------------------------------------------------------------------------

// A request with no output for this long is reported as slow (still working: the provider's process is alive). The
// adapters' own time limits still decide when a request is stuck and ended; this changes nothing about the request.
export const SLOW_FIRST_OUTPUT_MS = 60_000;

// ---- Review matched to risk (engine speed-up, fix 5) -------------------------------------------------------------

// How many reviewers a delivered version needs: 0 for pure docs, styling and config; 1 for normal code; 2 for code that
// runs on a server or touches a database, sign-in, files, the network or secrets, and for work a review rejected before.
// The plan may raise the level (a planned security review), never lower it below what the files say. One function, so the
// rule can be tuned; the delivery check and the integration check run whatever the level.
export type ReviewLevel = 0 | 1 | 2;
export interface ReviewRisk { level: ReviewLevel; why: string }

const DOCS = /\.(md|markdown|txt|rst)$|(^|\/)(readme|license|changelog|contributing)(\.[a-z]+)?$/i;
const STYLE = /\.(css|scss|sass|less)$/i;
const CONFIG = /(^|\/)(tsconfig[^/]*\.json|jsconfig\.json|\.gitignore|\.gitattributes|\.editorconfig|\.npmrc|\.nvmrc|\.prettierrc(\.json)?|\.prettierignore|\.eslintignore)$|\.(json|ya?ml|toml)$/i;
const HTML = /\.html?$/i;
const IMAGE = /\.(svg|png|jpe?g|gif|ico|webp)$/i;
// Server, API, database and sign-in work, by path.
const RISKY_PATH = /(^|[/._-])(server|api|routes?|router|db|database|sql|sqlite|auth|login|session|token|secret|password|middleware|migrations?|schema)([/._-]|$)/i;
// Code that touches files, the network, processes, the environment or secrets, or builds code from text.
const RISKY_CODE = new RegExp([
  String.raw`(from\s+|require\(\s*|import\(\s*)["'](node:)?(fs|fs\/promises|net|http|https|http2|dgram|tls|child_process|worker_threads|crypto|sqlite|os|vm)["']`,
  String.raw`["'](express|fastify|koa|hapi|pg|mysql2?|mongodb|mongoose|better-sqlite3|sqlite3|redis|ioredis|axios|node-fetch|jsonwebtoken|bcrypt|bcryptjs)["']`,
  String.raw`\bprocess\.env\b`, String.raw`\bfetch\s*\(`, String.raw`\bXMLHttpRequest\b`, String.raw`\bWebSocket\b`, String.raw`\bDatabaseSync\b`,
  String.raw`\beval\s*\(`, String.raw`\bnew\s+Function\s*\(`, String.raw`\blocalStorage\b|\bdocument\.cookie\b`,
].join("|"));
// package.json scripts that only call known tools on the project's own files run nothing new; an install hook, a shell
// operator, or a command that downloads or deletes does.
const INSTALL_HOOKS = /^(pre|post)?(install|prepare|prepublish(only)?|uninstall)$/i;
const SAFE_SCRIPT = /^(node|npm|npx|tsc|tsx|ts-node|vite|vitest|jest|mocha|eslint|prettier|nodemon|http-server|serve)(\s+[\w@./:=,*+-]+)*$/;

function packageRisk(content: string): ReviewRisk {
  let pkg: { scripts?: Record<string, unknown> };
  try { pkg = JSON.parse(content) as typeof pkg; } catch { return { level: 1, why: "package.json that is not valid JSON" }; }
  const scripts = Object.entries(pkg.scripts ?? {}).filter((e): e is [string, string] => typeof e[1] === "string");
  if (scripts.some(([name]) => INSTALL_HOOKS.test(name))) return { level: 2, why: "package.json with an install hook (runs code when packages are installed)" };
  const unsafe = scripts.filter(([, cmd]) => !SAFE_SCRIPT.test(cmd.trim()));
  if (unsafe.some(([, cmd]) => /\b(curl|wget|rm|del|sudo|chmod|powershell|bash|sh)\b|[;&|`$<>]/.test(cmd))) return { level: 2, why: `package.json script that runs shell commands (${unsafe[0]![0]})` };
  if (unsafe.length) return { level: 1, why: `package.json script that runs more than known tools (${unsafe[0]![0]})` };
  return { level: 0, why: "package.json whose scripts only call known tools" };
}

function fileRisk(path: string, content: string): ReviewRisk {
  const p = path.replace(/\\/g, "/");
  if (/(^|\/)package\.json$/i.test(p)) return packageRisk(content);
  if (DOCS.test(p) || STYLE.test(p) || IMAGE.test(p) || CONFIG.test(p)) return { level: 0, why: "docs, styling or config" };
  if (HTML.test(p)) return /<script\b|\son[a-z]+\s*=|javascript:/i.test(content) ? { level: RISKY_CODE.test(content) ? 2 : 1, why: "a page with script" } : { level: 0, why: "a static page without script" };
  if (RISKY_PATH.test(p)) return { level: 2, why: `server, database or sign-in code (${p})` };
  if (RISKY_CODE.test(content)) return { level: 2, why: `code that touches files, the network or secrets (${p})` };
  return { level: 1, why: "code" };
}

export function reviewLevel(o: { files: { path: string; content: string }[]; planned?: string[]; rejectedBefore?: boolean; risk?: "high" | null }): ReviewRisk {
  if (o.rejectedBefore) return { level: 2, why: "an earlier review rejected this task" };
  if (o.planned?.includes("security-review") || o.risk === "high") return { level: 2, why: "the plan asks for a security review" };
  let worst: ReviewRisk = { level: 0, why: "docs, styling or config" };
  for (const f of o.files) {
    const r = fileRisk(f.path, f.content);
    if (r.level > worst.level) worst = r;
    if (worst.level === 2) break;
  }
  if (!o.files.length) return { level: 1, why: "no files to judge" };
  return worst;
}
