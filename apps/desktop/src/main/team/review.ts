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
