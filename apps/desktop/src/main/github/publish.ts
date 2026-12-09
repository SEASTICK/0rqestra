import type { GithubBroker, RepoLink } from "./broker";

// After a team run in a project linked to a GitHub repository, its files go to GitHub through the broker (broker.ts):
// committed on the run's work branch; then, at level 2, pushed with a pull request opened; at level 1 the person is
// asked once (a quiet card in the chat) and the same happens on their yes. Only a run that finished with every part
// done and checked is published; a failed or stopped run is not. Nothing is ever merged.

export type GithubEvent =
  | { type: "github"; state: "committed"; repo: string; branch: string; commit?: string; detail: string }
  | { type: "github"; state: "ask"; repo: string; branch: string; question: string }
  | { type: "github"; state: "pr"; repo: string; branch: string; url: string; detail: string }
  | { type: "github"; state: "refused"; repo: string; branch?: string; detail: string };

// The project's repository for the broker: the linked checkout (a new repository from the chat, or a Teams checkout),
// else the project's primary folder when that is a GitHub checkout. Never just any repository the project can read.
export function linkedRepo(config: { primary: string; locations: { id: string; kind: string; owner?: string; name?: string; path?: string | null; linked?: boolean }[] }): RepoLink | null {
  const gh = config.locations.filter((l) => l.kind === "github" && l.path && l.owner && l.name);
  const loc = gh.find((l) => l.linked) ?? gh.find((l) => l.id === config.primary);
  return loc ? { owner: loc.owner!, name: loc.name!, path: loc.path! } : null;
}

export interface FinishedRun { status: "done" | "failed" | "stopped"; files: { path: string }[] }

export class GithubPublisher {
  private pending = new Map<string, { repo: string; title: string; body: string }>();

  constructor(
    private readonly broker: GithubBroker,
    private readonly linkFor: (projectId: string) => RepoLink | null,
    private readonly runFolder: (projectId: string) => string,
  ) {}

  async afterRun(projectId: string, runId: string, goal: string, run: FinishedRun, emit: (e: GithubEvent) => void): Promise<void> {
    if (run.status !== "done" || !run.files.length) return;
    const link = this.linkFor(projectId);
    if (!link) return;
    const repo = `${link.owner}/${link.name}`;
    const b = await this.broker.branch(projectId, runId, link, goal);
    if (!b.ok) {
      // Level 0 (off) is the person's choice, not a problem to report.
      if ("refused" in b && !/level 0/.test(b.refused)) emit({ type: "github", state: "refused", repo, detail: b.refused });
      return;
    }
    const title = goal.replace(/\s+/g, " ").trim().slice(0, 120) || "Work by the Orqestra team";
    const files = run.files.map((f) => f.path);
    const c = await this.broker.commit(runId, this.runFolder(projectId), files, title);
    if (!c.ok) {
      emit({ type: "github", state: "refused", repo, ...(b.branch ? { branch: b.branch } : {}), detail: "refused" in c ? c.refused : c.needsApproval });
      await this.broker.finish(runId);
      return;
    }
    emit({ type: "github", state: "committed", repo, branch: b.branch!, ...(c.commit ? { commit: c.commit } : {}), detail: c.detail });
    const body = `${goal}\n\nFiles:\n${files.slice(0, 60).map((f) => `- ${f}`).join("\n")}\n\nMade by the Orqestra team; review and merge it yourself.`;
    this.pending.set(runId, { repo, title, body });
    await this.publish(runId, emit);
  }

  // The person's yes at level 1, for this run of this project only. It is used by the one push and pull request.
  async approve(runId: string, emit: (e: GithubEvent) => void, projectId?: string): Promise<boolean> {
    if (!this.pending.has(runId)) return false;
    if (projectId !== undefined && this.broker.state(runId)?.projectId !== projectId) return false;
    if (!this.broker.approve(runId)) return false;
    await this.publish(runId, emit);
    return true;
  }

  private async publish(runId: string, emit: (e: GithubEvent) => void): Promise<void> {
    const p = this.pending.get(runId)!;
    const branch = this.broker.state(runId)?.branch ?? "";
    const pushed = await this.broker.push(runId);
    if (!pushed.ok && "needsApproval" in pushed) { emit({ type: "github", state: "ask", repo: p.repo, branch, question: pushed.needsApproval }); return; }
    const pr = pushed.ok ? await this.broker.openPr(runId, p.title, p.body) : pushed;
    this.pending.delete(runId);
    if (pr.ok && pr.url) emit({ type: "github", state: "pr", repo: p.repo, branch, url: pr.url, detail: pr.detail });
    else emit({ type: "github", state: "refused", repo: p.repo, branch, detail: !pr.ok && "refused" in pr ? pr.refused : "The pull request was not opened." });
    await this.broker.finish(runId);
  }
}
