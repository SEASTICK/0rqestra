// Cross-team review coordination (Lightweight Manager phase 8.7), on top of phase 7.1's review architecture.
//
// Each team reviews with its own Reviewers. A review by another team is possible only when it is explicitly approved:
// the requesting person asks for it, and the receiving person accepts it, which is also their consent to use their own
// team and AI accounts. Until then nothing runs on the receiving side. The receiving app then chooses the reviewer
// itself, from its own team, by the same deterministic rule as phase 7.1 (qualified, least busy, then by name); the
// requesting team cannot pick it. A review never replaces a mandatory security review unless it is one, by a security
// reviewer. It covers the files at the versions it saw: a newer version of any of them makes it stale, so an old
// approval never approves new code. The reviewer gets the full evidence (phase 7.1's result: the compact variant was
// rejected after the A/B test); "full" is the only evidence mode accepted.

import { createHash } from "node:crypto";

export interface ReviewedFile { path: string; sha: string }
export interface CrossReviewRequest {
  id: string;
  projectId: string;
  taskKey: string;
  from: string;
  to: string;
  files: ReviewedFile[];
  security: boolean;
  evidence: "full";
  requestedByUser: boolean;
  acceptedByReceiver: boolean;
}

export interface ReviewerAgent { id: string; name: string; capabilities: string[]; permissions: string[]; busy: number; ready: boolean }

export const reviewKey = (taskKey: string, files: ReviewedFile[], security: boolean): string =>
  createHash("sha256").update([taskKey, security ? "security" : "review", ...files.map((f) => `${f.path}@${f.sha}`).sort()].join("\n")).digest("hex").slice(0, 24);

export type Admission =
  | { ok: true; reviewer: ReviewerAgent }
  | { ok: false; why: "not_requested" | "awaiting_acceptance" | "compact_evidence" | "duplicate" | "no_qualified_reviewer" | "self_review" | "same_project_only" };

// Run by the receiving app. existing: review keys already done or running in either team (shared via the registry).
export function admitCrossReview(req: CrossReviewRequest, receiverTeam: ReviewerAgent[], existing: Set<string>, ctx: { projectId: string; authorAgentIds: string[] }): Admission {
  if (req.projectId !== ctx.projectId) return { ok: false, why: "same_project_only" };
  if (!req.requestedByUser) return { ok: false, why: "not_requested" };
  if (!req.acceptedByReceiver) return { ok: false, why: "awaiting_acceptance" };
  if ((req.evidence as string) !== "full") return { ok: false, why: "compact_evidence" };
  if (existing.has(reviewKey(req.taskKey, req.files, req.security))) return { ok: false, why: "duplicate" };
  const need = req.security ? "security-review" : "review";
  const qualified = receiverTeam.filter((a) => a.ready && a.capabilities.includes(need) && a.permissions.includes("read"));
  const independent = qualified.filter((a) => !ctx.authorAgentIds.includes(a.id));
  if (!qualified.length) return { ok: false, why: "no_qualified_reviewer" };
  if (!independent.length) return { ok: false, why: "self_review" };
  const reviewer = [...independent].sort((a, b) => a.busy - b.busy || a.name.localeCompare(b.name))[0]!;
  return { ok: true, reviewer };
}

export interface ReviewResult { key: string; taskKey: string; by: string; approved: boolean; security: boolean; files: ReviewedFile[]; findings: string[] }

// Whether a review result still counts for the files as they are now.
export function reviewValid(r: ReviewResult, current: (path: string) => string | null): boolean {
  return r.files.every((f) => current(f.path) === f.sha);
}

// Whether a task may count as reviewed: a valid approval; and when a security review is required, a valid approving
// security review as well. A cross-team review counts only for what it is.
export function reviewSatisfied(o: { securityRequired: boolean; results: ReviewResult[]; current: (path: string) => string | null }): { ok: boolean; missing: ("review" | "security-review")[]; stale: string[] } {
  const valid = o.results.filter((r) => reviewValid(r, o.current));
  const stale = o.results.filter((r) => !reviewValid(r, o.current)).map((r) => r.key);
  const missing: ("review" | "security-review")[] = [];
  if (!valid.some((r) => r.approved)) missing.push("review");
  if (o.securityRequired && !valid.some((r) => r.approved && r.security)) missing.push("security-review");
  return { ok: missing.length === 0, missing, stale };
}

// What is shared with the requesting team: the outcome and the findings as short lines, never the reviewer's
// conversation or tool output.
export function sharedReviewResult(r: ReviewResult): { key: string; taskKey: string; approved: boolean; security: boolean; findings: string[] } {
  return { key: r.key, taskKey: r.taskKey, approved: r.approved, security: r.security, findings: r.findings.slice(0, 8).map((f) => f.replace(/\s+/g, " ").slice(0, 200)) };
}
