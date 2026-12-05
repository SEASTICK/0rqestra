// Stage 2 of task-specific handoffs: what an agent hands back, and how it asks for something it is
// missing. Both are short JSON blocks at the end of the agent's answer. The runner checks them: it
// adds what it observed itself (labelled "runner") and marks the agent's own claims as
// "agent-reported", since nothing an agent says it ran was seen by the app.

export interface Finding {
  id: string;
  title: string;
  detail: string;
  // The tasks this finding matters for, or ["all"].
  for: string[];
}

export interface Verified {
  text: string;
  source: "runner" | "agent-reported";
}

export interface ReturnBrief {
  taskId: string;
  summary: string;
  decisions: string[];
  findings: Finding[];
  // Deliverables and other evidence, by reference (file paths or short notes).
  evidence: string[];
  verified: Verified[];
  unresolved: string[];
  // False when the agent gave no brief; the runner then built one from what it observed.
  given: boolean;
}

// "computer" reads a file or lists a folder the user granted on this computer; "check" runs a command
// the user approved; "search" searches the granted folders read-only. All are checked against the agent's
// permission at the moment of use.
export type NeedKind = "file" | "finding" | "decision" | "question" | "computer" | "check" | "search";

export interface ContextNeed {
  kind: NeedKind;
  // For a decision or a question to the person: the choices the agent sees (phase 6), at most 4.
  options?: string[];
  // A file path, a finding id (t1.f2), or the decision or question in a few words.
  ref: string;
  // For a question: the earlier task that should answer it.
  task: string | null;
  why: string;
}

const MAX_ITEMS = 10;
// A delivered file in an agent's answer. Its content is a payload, kept verbatim and never read for
// control tags: a file may quote <orqestra-need> or <orqestra-brief> (tests of this parser do).
// A block ends at a closing tag on a line of its own (the answer format), so a file that quotes the tag
// inside a line (a test fixture, a template string) stays whole.
// An edit block (edits.ts) is a payload in the same way: SEARCH/REPLACE pairs for an existing file.
const OPEN_BLOCK = /<orqestra-(file|edit) path="([^"]{1,200})">\r?\n/g;
// Older or looser answers (the closing tag right after the content, on the same line): used only when an
// answer has no block in the answer format.
const LOOSE_FILE_BLOCK = /<orqestra-file path="([^"]{1,200})">\r?\n?([\s\S]*?)\r?\n?<\/orqestra-file>/g;

export interface AnswerEdit { path: string; body: string }

// An answer split into its delivered files and edits (verbatim) and its control text: everything outside
// the blocks, where requests for context and the brief are read. Blocks are read in order, each up to the
// first closing tag of its own kind on a line of its own, so one kind may quote the other.
export function splitAnswer(text: string): { control: string; files: { path: string; content: string }[]; edits: AnswerEdit[] } {
  const files: { path: string; content: string }[] = [];
  const edits: AnswerEdit[] = [];
  let control = "";
  let pos = 0;
  for (;;) {
    OPEN_BLOCK.lastIndex = pos;
    const open = OPEN_BLOCK.exec(text);
    if (!open) break;
    const kind = open[1]!;
    const start = open.index + open[0].length;
    // An empty edit block (a listed file left unchanged) closes right after the opening line.
    const empty = new RegExp(`</orqestra-${kind}>[ \\t]*(?=\\r?\\n|$)`, "y");
    empty.lastIndex = start;
    const close = new RegExp(`\\r?\\n</orqestra-${kind}>[ \\t]*(?=\\r?\\n|$)`, "g");
    close.lastIndex = start;
    const end = (kind === "edit" ? empty.exec(text) : null) ?? close.exec(text);
    if (!end) break;
    const content = text.slice(start, end.index);
    if (kind === "file") files.push({ path: open[2]!, content });
    else edits.push({ path: open[2]!, body: content });
    control += text.slice(pos, open.index);
    pos = end.index + end[0].length;
  }
  if (!files.length && !edits.length) {
    for (const match of text.matchAll(LOOSE_FILE_BLOCK)) files.push({ path: match[1]!, content: match[2]! });
    return { control: text.replace(LOOSE_FILE_BLOCK, ""), files, edits };
  }
  return { control: control + text.slice(pos), files, edits };
}

const BRIEF = /<orqestra-brief>\s*([\s\S]*?)\s*<\/orqestra-brief>/;
const NEED = /<orqestra-need>\s*([\s\S]*?)\s*<\/orqestra-need>/;
const TASK_ID = /^[A-Za-z0-9_-]{1,24}$/;

function oneLine(value: unknown, max: number): string {
  const s = typeof value === "string" ? value : "";
  const clean = [...s].map((c) => (c.charCodeAt(0) < 32 ? " " : c)).join("").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function texts(value: unknown, max = 400): string[] {
  return Array.isArray(value) ? value.map((v) => oneLine(v, max)).filter(Boolean).slice(0, MAX_ITEMS) : [];
}

// The brief at the end of a worker's answer, or null when there is none (or it cannot be read).
export function parseBrief(text: string, taskId: string, taskIds: string[]): Omit<ReturnBrief, "given"> | null {
  const match = BRIEF.exec(splitAnswer(text).control);
  if (!match) return null;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(match[1]!) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const rawFindings = Array.isArray(value.findings) ? value.findings.slice(0, MAX_ITEMS) : [];
  const findings: Finding[] = rawFindings.map((f: unknown, i: number) => {
    const v = (typeof f === "string" ? { title: f } : f ?? {}) as Record<string, unknown>;
    const title = oneLine(v.title ?? v.detail, 160);
    const forTasks = Array.isArray(v.for) ? v.for.filter((t): t is string => typeof t === "string" && (t === "all" || taskIds.includes(t))) : [];
    return { id: `${taskId}.f${i + 1}`, title, detail: oneLine(v.detail ?? v.title, 1500), for: forTasks.length ? forTasks : ["all"] };
  }).filter((f) => f.title);
  return {
    taskId,
    summary: oneLine(value.summary, 400),
    decisions: texts(value.decisions),
    findings,
    evidence: texts(value.evidence, 200),
    verified: texts(value.verified).map((t) => ({ text: t, source: "agent-reported" as const })),
    unresolved: texts(value.unresolved),
  };
}

// Requests for missing context, or an empty list. A request replaces the files in that answer.
export function parseNeeds(text: string): ContextNeed[] {
  const match = NEED.exec(splitAnswer(text).control);
  if (!match) return [];
  let value: unknown;
  try {
    value = JSON.parse(match[1]!);
  } catch {
    return [];
  }
  const list = Array.isArray(value) ? value : [value];
  // Up to 6 per answer (a search and a few line ranges), still within the task's request rounds.
  return list.slice(0, 6).map((v: unknown) => {
    const n = (v ?? {}) as Record<string, unknown>;
    const kind = (["file", "finding", "decision", "question", "computer", "check", "search"] as const).find((k) => k === n.kind) ?? "question";
    const options = Array.isArray(n.options) ? n.options.map((o) => oneLine(o, 120)).filter(Boolean).slice(0, 4) : [];
    return { kind, ref: oneLine(n.ref, 300), task: typeof n.task === "string" && TASK_ID.test(n.task) ? n.task : null, why: oneLine(n.why, 300), ...(options.length ? { options } : {}) };
  }).filter((n) => n.ref);
}

// The brief the runner keeps: the agent's own (claims labelled agent-reported) plus what the
// runner saw itself. Without a brief from the agent, it is built from the runner's observations.
export function completeBrief(parsed: Omit<ReturnBrief, "given"> | null, taskId: string, fallbackSummary: string, deliverables: string[], observed: string[]): ReturnBrief {
  const base = parsed ?? { taskId, summary: fallbackSummary, decisions: [], findings: [], evidence: [], verified: [], unresolved: [] };
  const evidence = [...new Set([...deliverables, ...base.evidence])].slice(0, MAX_ITEMS + deliverables.length);
  return {
    ...base,
    summary: base.summary || fallbackSummary,
    evidence,
    verified: [...observed.map((text) => ({ text, source: "runner" as const })), ...base.verified],
    given: parsed !== null,
  };
}

const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

// A brief for a reader: a later task (onlyFor: its id) or the Manager. A later task gets what affects
// its work: the outcome, decisions, the findings tagged for it (the others by id, to ask for) and
// what is still open. What the app verified goes to the reviewer and the Manager, not to every task.
export function briefText(brief: ReturnBrief, label: string, onlyFor: string | null = null): string {
  const relevant = onlyFor ? brief.findings.filter((f) => f.for.includes("all") || f.for.includes(onlyFor)) : brief.findings;
  const others = onlyFor ? brief.findings.filter((f) => !relevant.includes(f)) : [];
  const parts = [`${label}: ${brief.summary}`];
  if (brief.decisions.length) parts.push(`Decisions:\n${bullets(brief.decisions)}`);
  if (relevant.length) parts.push(`Findings:\n${bullets(relevant.map((f) => `${f.id} ${f.title}${f.detail && f.detail !== f.title ? `: ${f.detail}` : ""}`))}`);
  if (others.length) parts.push(`Other findings you can ask for by id: ${others.map((f) => `${f.id} (${f.title})`).join("; ")}`);
  if (!onlyFor && brief.evidence.length) parts.push(`Evidence: ${brief.evidence.join(", ")}`);
  if (!onlyFor && brief.verified.length) parts.push(`Verified:\n${bullets(brief.verified.map((v) => `${v.text} [${v.source === "runner" ? "checked by the app" : "agent-reported, not checked by the app"}]`))}`);
  if (brief.unresolved.length) parts.push(`Unresolved:\n${bullets(brief.unresolved)}`);
  return parts.join("\n");
}

// For the reviewer: only what the author claims and the app could not check, and what is open.
// The app's own checks are listed separately, in the verification results.
export function claimsText(brief: ReturnBrief): string {
  const claims = brief.verified.filter((v) => v.source === "agent-reported");
  const parts: string[] = [];
  if (claims.length) parts.push(bullets(claims.map((v) => `${v.text} [agent-reported, not checked by the app]`)));
  if (brief.decisions.length) parts.push(`Decisions the author made:\n${bullets(brief.decisions)}`);
  if (brief.unresolved.length) parts.push(`Still open:\n${bullets(brief.unresolved)}`);
  return parts.join("\n");
}

// How every worker ends its answer: a short brief, and how to ask for missing context. A task no
// other task builds on only needs the outcome; one that others use also tags its findings for them.
export function answerFormat(dependents: { id: string; title: string }[]): string {
  const brief = dependents.length
    ? '<orqestra-brief>{"summary": "...", "decisions": [], "findings": [{"title": "...", "detail": "...", "for": ["t2"]}], "verified": [], "unresolved": []}</orqestra-brief>'
    : '<orqestra-brief>{"summary": "...", "verified": [], "unresolved": []}</orqestra-brief>';
  return [
    `End with a brief (leave out empty lists): ${brief}`,
    ...(dependents.length ? [`Tasks that use your result: ${dependents.map((d) => `${d.id} (${d.title})`).join(", ")}. Tag each finding with the ids it matters for, or "all".`] : []),
    'Missing something this task needs? Instead of files, answer only: <orqestra-need>[{"kind": "file|finding|decision|question", "ref": "...", "task": "t1 (for a question)", "why": "..."}]</orqestra-need> (if folders on this computer are granted to you, also kind "computer" for "<folder id>/path" and "check").',
  ].join("\n");
}
