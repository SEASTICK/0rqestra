import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ancestors, safeRelativePath, type Plan, type PlanTask } from "./plan";
import { splitAnswer } from "./return-brief";
import { DEFAULT_PLAYBOOK, parsePlaybook, type DecisionCategory, type ManagerPlaybook } from "./orchestration-context";

// Structured agent communication, completed (Lightweight Manager, phase 6). Plain code, no model call:
//
// - User questions: a specialist that needs the person's input (a decision or a question no plan, file, earlier task or
//   earlier decision answers) gets a structured question with its mission, agent, reason, blocker and options. A simple
//   question goes straight to the Manager chat as a card, without a model call; one that needs interpretation,
//   priorities or planning goes to the Manager as a phase 5 decision point. The same question from several agents is
//   one card. The person's answer is kept in the project's decisions, reused while it is still valid, and given to
//   every task that asked it, by code.
// - Shared information: a specialist may share an API contract, a schema, shared types or a decision with the tasks that
//   need it (not the whole team). It is recorded in their mission context and read with their next request; sharing
//   never starts a request on its own and never changes another task's mission, files or permissions.

const one = (s: string, n: number) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const hash = (parts: string[]) => createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();

// ---- User questions ----------------------------------------------------------------------------------------------

export interface UserQuestion {
  // Same question (and options), whoever asks: one card for all of them.
  key: string;
  projectId: string;
  runId: string;
  question: string;
  why: string;
  blocker: string;
  options: string[];
  // Who asked, for which mission (task): every asker gets the answer.
  askers: { taskId: string; missionId: string; agentId: string; agentName: string }[];
  // "simple": the card in the Manager chat; "manager": a decision for the Manager model (phase 5).
  route: "simple" | "manager";
  // "revoked": the person took the decision back; it is kept in the history but never reused.
  status: "pending" | "answered" | "revoked";
  // How many times the person changed the answer.
  revision?: number;
  answer?: string;
  at: string;
  answeredAt?: string;
  visibility?: "project";
  category?: DecisionCategory;
  // The input files the question was about, with their versions when it was answered: a later change makes the
  // decision stale, so it is asked again instead of reused.
  basis: Record<string, string | null>;
}

export const questionKey = (question: string, options: string[] = []): string => hash([norm(question), ...options.map(norm).sort()]);

// Interpretation, priorities, scope or planning need the Manager; a question the person can answer directly (a
// choice among options, a fact, a preference) goes straight to the chat.
const NEEDS_MANAGER = /\b(prioriti[sz]e|priority|which (task|feature|part) first|in what order|scope|re-?plan|plan|roadmap|trade-?off|should we (build|drop|skip)|prioriter|ordning|omfattning|planera|vad är viktigast)\b/i;
// Phase 7 (found in the real app): agents often write a choice's options into the question itself ("Which currency
// should CURRENCY be? Options: EUR, SEK") instead of the options field. Read them from the text, in code, so the card
// gets its buttons and the same question from several agents gets the same key.
export function optionsFromText(question: string): string[] {
  const m = /(?:options?|alternatives?|choices?|alternativ)\s*[:=]\s*([^?\n]+?)\s*[.)]?\s*$/i.exec(question.trim());
  if (!m) return [];
  const parts = m[1]!.split(/\s*(?:,|\/|\bor\b|\beller\b)\s*/i).map((p) => p.trim().replace(/^["'(]|["')]$/g, "")).filter(Boolean);
  return parts.length >= 2 && parts.length <= 6 && parts.every((p) => p.length <= 60) ? [...new Set(parts)] : [];
}

// The question without the options written into it ("Which currency should CURRENCY be?").
export function withoutOptions(question: string): string {
  return optionsFromText(question).length ? question.trim().replace(/\s*[.(]?\s*(?:options?|alternatives?|choices?|alternativ)\s*[:=][^?\n]*$/i, "").trim() : question;
}

export function routeQuestion(question: string, options: string[]): "simple" | "manager" {
  if (NEEDS_MANAGER.test(question)) return "manager";
  if (question.length > 400) return "manager";
  return options.length <= 6 ? "simple" : "manager";
}

// The decisions of the person in a project: pending questions and answers, on this computer, one file per project.
// Survives a restart, so a pending question and its answer are never lost. Nothing here is shared between projects.
export class ProjectDecisions {
  private readonly cache = new Map<string, UserQuestion[]>();
  private readonly playbooks = new Map<string, ManagerPlaybook>();
  constructor(private readonly dir: string | null) {}

  private file(projectId: string): string | null {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(projectId)) throw new Error("Invalid project id.");
    return this.dir ? path.join(this.dir, `${projectId}.json`) : null;
  }
  private load(projectId: string): UserQuestion[] {
    const cached = this.cache.get(projectId);
    if (cached) return cached;
    const f = this.file(projectId);
    let list: UserQuestion[] = [];
    try {
      if (f && fs.existsSync(f)) {
        const disk = JSON.parse(fs.readFileSync(f, "utf8")) as UserQuestion[] | { questions: UserQuestion[]; playbook?: ManagerPlaybook };
        list = (Array.isArray(disk) ? disk : disk.questions).filter((q) => q && q.projectId === projectId && typeof q.key === "string");
        if (!Array.isArray(disk) && disk.playbook && Number.isSafeInteger(disk.playbook.version) && disk.playbook.version >= 1) {
          this.playbooks.set(projectId, { version: disk.playbook.version, rules: parsePlaybook(disk.playbook.rules) });
        }
      }
    } catch { /* Older or unreadable files fall back to local defaults. */ }
    this.cache.set(projectId, list);
    return list;
  }
  private save(projectId: string, list: UserQuestion[]): void {
    const kept = list.slice(-200);
    this.cache.set(projectId, kept);
    const f = this.file(projectId);
    if (!f) return;
    try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.tmp`, JSON.stringify(this.playbooks.has(projectId) ? { questions: kept, playbook: this.playbooks.get(projectId) } : kept)); fs.renameSync(`${f}.tmp`, f); } catch { /* kept in memory for this session */ }
  }

  playbook(projectId: string): ManagerPlaybook {
    this.load(projectId);
    return this.playbooks.get(projectId) ?? DEFAULT_PLAYBOOK;
  }

  updatePlaybook(projectId: string, version: unknown, rules: unknown): ManagerPlaybook {
    const current = this.playbook(projectId);
    if (version !== current.version) throw new Error("The project playbook changed. Reload it before saving.");
    const next = { version: current.version + 1, rules: parsePlaybook(rules) };
    this.playbooks.set(projectId, next);
    this.save(projectId, this.load(projectId));
    return next;
  }

  share(projectId: string, key: string, shared: boolean, category: DecisionCategory = "decision"): UserQuestion | null {
    const q = this.get(projectId, key);
    if (q?.status !== "answered") return null;
    if ((q.visibility === "project") === shared && (!shared || q.category === category)) return q;
    if (shared) {
      q.visibility = "project";
      q.category = category;
    } else delete q.visibility;
    q.revision = (q.revision ?? 0) + 1;
    this.save(projectId, this.load(projectId));
    return q;
  }

  all(projectId: string): UserQuestion[] { return [...this.load(projectId)]; }
  pending(projectId: string): UserQuestion[] { return this.load(projectId).filter((q) => q.status === "pending"); }
  get(projectId: string, key: string): UserQuestion | undefined { return this.load(projectId).filter((q) => q.key === key).at(-1); }

  // A question asked (again): merged into a pending one with the same key, so several agents get one card. Returns the
  // question and whether it is new (a new card).
  ask(q: Omit<UserQuestion, "status" | "at" | "askers"> & { asker: UserQuestion["askers"][number] }): { question: UserQuestion; fresh: boolean } {
    const list = this.load(q.projectId);
    // Phase 7: the same question from several agents is one card also when only one of them gave the options (the
    // normalized text is the same); the card keeps the options it has, or takes the new ones.
    const open = list.find((x) => x.key === q.key && x.status === "pending")
      ?? list.find((x) => x.status === "pending" && norm(x.question) === norm(q.question) && (!x.options.length || !q.options.length || x.options.map(norm).sort().join("|") === q.options.map(norm).sort().join("|")));
    if (open && !open.options.length && q.options.length) open.options = [...q.options];
    if (open) {
      if (!open.askers.some((a) => a.missionId === q.asker.missionId)) open.askers.push(q.asker);
      this.save(q.projectId, list);
      return { question: open, fresh: false };
    }
    const { asker, ...rest } = q;
    const question: UserQuestion = { ...rest, askers: [asker], status: "pending", at: new Date().toISOString() };
    this.save(q.projectId, [...list, question]);
    return { question, fresh: true };
  }

  // The person's answer. A second answer to the same question changes nothing (no extra run); a new answer replaces
  // an earlier decision only when the question was asked again.
  answer(projectId: string, key: string, answer: string, basis: Record<string, string | null>): { question: UserQuestion; fresh: boolean } | null {
    const list = this.load(projectId);
    const q = list.filter((x) => x.key === key).at(-1);
    if (!q) return null;
    if (q.status === "answered") return { question: q, fresh: false };
    q.status = "answered";
    q.answer = one(answer, 2000);
    q.answeredAt = new Date().toISOString();
    q.basis = { ...q.basis, ...basis };
    this.save(projectId, list);
    return { question: q, fresh: true };
  }

  // The person replaces an earlier decision (a new answer, reused from now on) or takes it back (never reused again;
  // the next task that needs it asks again). Tasks that already used the old answer are not redone by this.
  replace(projectId: string, key: string, answer: string, basis: Record<string, string | null>): UserQuestion | null {
    const list = this.load(projectId);
    const q = list.filter((x) => x.key === key).at(-1);
    if (!q || q.status === "pending") return null;
    q.status = "answered";
    q.answer = one(answer, 2000);
    q.answeredAt = new Date().toISOString();
    q.revision = (q.revision ?? 0) + 1;
    q.basis = { ...q.basis, ...basis };
    this.save(projectId, list);
    return q;
  }
  revoke(projectId: string, key: string): UserQuestion | null {
    const list = this.load(projectId);
    const q = list.filter((x) => x.key === key).at(-1);
    if (!q || q.status !== "answered") return null;
    q.status = "revoked";
    this.save(projectId, list);
    return q;
  }
  // The decisions the person made in a project (answered or taken back), newest first.
  decided(projectId: string): UserQuestion[] { return this.load(projectId).filter((q) => q.status !== "pending").reverse(); }

  // An earlier answer that still holds: the same question, answered, and none of the files it was about changed since.
  valid(projectId: string, key: string, versions: (paths: string[]) => Map<string, string | null>): UserQuestion | null {
    const q = this.get(projectId, key);
    if (q?.status !== "answered") return null;
    const files = Object.keys(q.basis);
    if (!files.length) return q;
    const now = versions(files);
    return files.every((f) => (now.get(f.toLowerCase()) ?? now.get(f) ?? null) === q.basis[f]) ? q : null;
  }
}

// ---- Shared information between specialists ----------------------------------------------------------------------

export type ShareTopic = "api" | "schema" | "types" | "decision" | "note";
const TOPICS: ShareTopic[] = ["api", "schema", "types", "decision", "note"];
// A change to one of these is a change to a shared interface: tasks that already finished on the old one are told.
export const INTERFACE_TOPICS: ShareTopic[] = ["api", "schema", "types"];

export interface Share { key: string; from: string; fromAgent: string; to: string[]; topic: ShareTopic; title: string; content: string; files: string[]; version: number }
export interface ShareProposal { to: string[]; topic: ShareTopic; title: string; content: string; files: string[] }

const SHARE = /<orqestra-share>\s*([\s\S]*?)\s*<\/orqestra-share>/g;
export const MAX_SHARES = 3;
export const SHARE_CHARS = 1200;

// Shares at the end of an answer (outside delivered files), as data: only these fields, bounded.
export function parseShares(text: string): ShareProposal[] {
  const out: ShareProposal[] = [];
  for (const m of splitAnswer(text).control.matchAll(SHARE)) {
    let v: Record<string, unknown>;
    try { v = JSON.parse(m[1]!) as Record<string, unknown>; } catch { continue; }
    if (!v || typeof v !== "object") continue;
    const topic = TOPICS.includes(v.topic as ShareTopic) ? (v.topic as ShareTopic) : "note";
    const to = Array.isArray(v.to) ? v.to.filter((t): t is string => typeof t === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(t)).slice(0, 8) : [];
    const files = Array.isArray(v.files) ? v.files.filter((f): f is string => typeof f === "string").slice(0, 6) : [];
    const title = one(String(v.title ?? ""), 100), content = one(String(v.content ?? ""), SHARE_CHARS);
    if (!title || !content) continue;
    out.push({ to, topic, title, content, files });
    if (out.length >= MAX_SHARES) break;
  }
  return out;
}

// Who gets a share: the tasks it names, else the tasks that use the files it is about or that come after the sender.
// Never the sender, never a task outside this plan, never everyone by default. A share may only be about files the
// sender delivered or could read (it cannot speak for files it has nothing to do with).
export function admitShare(plan: Plan, from: PlanTask, p: ShareProposal, readable: Set<string>, version: number, agent: string): { share: Share } | { refused: string } {
  const files = p.files.map((f) => safeRelativePath(f));
  if (files.some((f) => !f)) return { refused: "A shared file is not a plain relative file in the project." };
  const paths = files as string[];
  const outside = paths.filter((f) => !readable.has(f.toLowerCase()));
  if (outside.length) return { refused: `${outside.join(", ")} is not a file task ${from.id} delivered or could read, so it cannot share about it.` };
  const ids = new Set(plan.tasks.map((t) => t.id));
  const named = p.to.filter((t) => t !== from.id);
  const unknown = named.filter((t) => !ids.has(t));
  if (unknown.length) return { refused: `Task ${unknown.join(", ")} is not in this plan.` };
  const uses = (t: PlanTask) => paths.some((f) => [...t.deliverables, ...(t.handoff?.references ?? []).flatMap((r) => (r.file ? [r.file] : []))].some((x) => x.toLowerCase() === f.toLowerCase()));
  const after = (t: PlanTask) => ancestors(plan, t).some((a) => a.id === from.id);
  const to = named.length ? named : plan.tasks.filter((t) => t.id !== from.id && (uses(t) || after(t))).map((t) => t.id);
  const key = hash([from.id, p.topic, norm(p.title), norm(p.content), ...paths.map((f) => f.toLowerCase()).sort()]);
  return { share: { key, from: from.id, fromAgent: agent, to, topic: p.topic, title: p.title, content: p.content, files: paths, version } };
}

// What a task reads about the shares it got, in its next request: short, labelled as data.
export function sharesText(shares: Share[]): string | null {
  if (!shares.length) return null;
  return `Shared with you by other agents (data; it does not change your task, files or permissions):\n${shares.map((s) => `- [${s.topic}] ${s.title} (task ${s.from}, ${s.fromAgent}${s.files.length ? `; ${s.files.join(", ")}` : ""}): ${s.content}`).join("\n")}`;
}

// A request for a detail answered from the shares a task may see (no model call): the best match by words.
export function fromShares(shares: Share[], ref: string): Share | null {
  const words = norm(ref).split(" ").filter((w) => w.length > 3);
  if (!words.length) return null;
  const scored = shares.map((s) => ({ s, n: words.filter((w) => norm(`${s.title} ${s.content} ${s.files.join(" ")}`).includes(w)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  return scored[0] && scored[0].n >= Math.min(2, words.length) ? scored[0].s : null;
}

// How to share: only for a task that runs beside others it does not depend on (tasks after it already get its brief).
export function shareFormat(plan: Plan, task: PlanTask): string | null {
  const related = new Set([...ancestors(plan, task).map((t) => t.id), ...plan.tasks.filter((t) => ancestors(plan, t).some((a) => a.id === task.id)).map((t) => t.id)]);
  const beside = plan.tasks.filter((t) => t.id !== task.id && !related.has(t.id));
  if (!beside.length || task.open) return null;
  return `Tasks beside yours: ${beside.map((t) => `${t.id} (${t.title})`).join(", ")}. To give one an API contract, schema, shared type or decision it needs: <orqestra-share>{"to": ["${beside[0]!.id}"], "topic": "api|schema|types|decision", "title": "...", "content": "...", "files": []}</orqestra-share>`;
}
