// Orqestra's approvals for access that leaves the plain chat: commands and Chrome when working directly, and web
// search, which sends words from the message to a search service outside this computer. They are kept in the main
// process. The window asks the person (Allow / Always allow / Deny, or the settings); only what is approved here
// reaches a tool. A single Allow covers one request and is used up by it: it names that request's id, so an Allow that
// was never used cannot be taken by another message, team task or agent. A standing approval holds until it is
// revoked. Revoking stops the work it allowed.
//
// Commands and Chrome are asked by the window before it sends (it sees the words "run the tests", "open Chrome").
// Web search is asked by main while the reply waits (ask/answer below): only main knows when a model or an agent
// the Manager delegated to wants to search, and the reply then continues by itself after the answer.

export type DirectNeeds = { commands: boolean; browser: boolean; web?: boolean };
type Grant = DirectNeeds & { at: number; requestId: string };
export type PermissionAnswer = "once" | "standing" | "deny";

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

// A single Allow must be used soon: the request it answers is sent right after the click.
const ONCE_MS = 10 * 60_000;

const any = (n: DirectNeeds) => n.commands || n.browser || n.web === true;
const covers = (grant: DirectNeeds, needs: DirectNeeds) =>
  (grant.commands || !needs.commands) && (grant.browser || !needs.browser) && (grant.web === true || needs.web !== true);
const union = (a: DirectNeeds, b: DirectNeeds): DirectNeeds => ({ commands: a.commands || b.commands, browser: a.browser || b.browser, web: a.web === true || b.web === true });

// Standing approvals that outlive the app: only web search is kept (commands and Chrome are asked again after a
// restart). The store holds project ids only.
export interface StandingStore { load(): string[]; save(projectIds: string[]): void }

export class DirectApprovals {
  private readonly standingGrants = new Map<string, DirectNeeds>();
  private readonly onceGrants = new Map<string, Grant[]>();
  private readonly listeners = new Set<(projectId: string, left: DirectNeeds) => void>();
  // Questions a running reply waits on (web search), by request id, and what the person answered for that request.
  private readonly asking = new Map<string, { projectId: string; needs: DirectNeeds; done: Promise<boolean>; resolve: (ok: boolean) => void }>();
  private readonly answered = new Map<string, { projectId: string; needs: DirectNeeds; ok: boolean }>();

  constructor(private readonly now: () => number = Date.now, private readonly store: StandingStore | null = null) {
    for (const id of store?.load() ?? []) if (typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id)) this.standingGrants.set(id, { commands: false, browser: false, web: true });
  }

  // `once`: the one request with this id. `standing`: until revoked (settings).
  allow(projectId: string, needs: DirectNeeds, scope: "once" | "standing", requestId?: string): void {
    if (!any(needs)) return;
    if (scope === "standing") {
      this.standingGrants.set(projectId, union(this.standing(projectId), needs));
      if (needs.web) this.persist();
      return;
    }
    if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return;
    const fresh = (this.onceGrants.get(projectId) ?? []).filter((g) => this.now() - g.at < ONCE_MS && g.requestId !== requestId);
    this.onceGrants.set(projectId, [...fresh, { commands: needs.commands, browser: needs.browser, web: needs.web === true, at: this.now(), requestId }].slice(-4));
  }

  standing(projectId: string): DirectNeeds {
    return this.standingGrants.get(projectId) ?? { commands: false, browser: false, web: false };
  }

  // Projects where web search is always allowed (the settings list them, each can be revoked).
  standingWeb(): string[] {
    return [...this.standingGrants].filter(([, g]) => g.web).map(([id]) => id);
  }

  // Whether the request with this id may run now. A single Allow given for that request, and covering it, is used up.
  take(projectId: string, needs: DirectNeeds, requestId: string): boolean {
    if (!any(needs)) return true;
    if (covers(this.standing(projectId), needs)) return true;
    const grants = (this.onceGrants.get(projectId) ?? []).filter((g) => this.now() - g.at < ONCE_MS);
    const i = grants.findIndex((g) => g.requestId === requestId && covers(g, needs));
    if (i < 0) { this.onceGrants.set(projectId, grants); return false; }
    grants.splice(i, 1);
    this.onceGrants.set(projectId, grants);
    return true;
  }

  // A running reply needs access it was not given up front (web search). Already allowed (standing, or answered
  // for this request): yes at once. Denied for this request: no, without asking again. Otherwise `show` puts the
  // question in the chat and the reply waits for answer() or cancel(). One question per request at a time.
  async ask(projectId: string, requestId: string, needs: DirectNeeds, show: () => void): Promise<boolean> {
    if (!any(needs) || covers(this.standing(projectId), needs)) return true;
    const before = this.answered.get(requestId);
    if (before && before.projectId === projectId) {
      if (!before.ok) return false;
      if (covers(before.needs, needs)) return true;
    }
    const open = this.asking.get(requestId);
    if (open) return open.done;
    let resolve!: (ok: boolean) => void;
    const done = new Promise<boolean>((r) => { resolve = r; });
    this.asking.set(requestId, { projectId, needs, done, resolve });
    show();
    return done;
  }

  // The person's answer to the question a reply waits on. Only an open question for that project is answered.
  answer(projectId: string, requestId: string, answer: PermissionAnswer): boolean {
    const open = this.asking.get(requestId);
    if (!open || open.projectId !== projectId) return false;
    this.asking.delete(requestId);
    if (answer === "standing") this.allow(projectId, open.needs, "standing");
    const was = this.answered.get(requestId);
    this.answered.set(requestId, { projectId, needs: answer === "deny" ? open.needs : union(was?.ok ? was.needs : { commands: false, browser: false }, open.needs), ok: answer !== "deny" });
    open.resolve(answer !== "deny");
    return true;
  }

  // The reply ended (finished or stopped): an open question is answered no, and what was answered for it is forgotten.
  finish(requestId: string): void {
    const open = this.asking.get(requestId);
    this.asking.delete(requestId);
    this.answered.delete(requestId);
    open?.resolve(false);
  }

  // Takes back commands, Chrome, web search or all: standing and unused single approvals alike. Listeners stop work
  // that needs what was taken back.
  revoke(projectId: string, what: Partial<DirectNeeds> = { commands: true, browser: true, web: true }): void {
    const was = this.standing(projectId);
    const left = { commands: was.commands && !what.commands, browser: was.browser && !what.browser, web: was.web === true && !what.web };
    if (any(left)) this.standingGrants.set(projectId, left);
    else this.standingGrants.delete(projectId);
    if (what.web && was.web) this.persist();
    this.onceGrants.set(projectId, (this.onceGrants.get(projectId) ?? []).filter((g) => !(what.commands && g.commands) && !(what.browser && g.browser) && !(what.web && g.web)));
    if (what.web) for (const [id, a] of this.answered) if (a.projectId === projectId && a.ok) this.answered.delete(id);
    for (const fn of this.listeners) fn(projectId, left);
  }

  onRevoke(fn: (projectId: string, left: DirectNeeds) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private persist(): void {
    try { this.store?.save(this.standingWeb()); } catch { /* the approval still holds until the app quits */ }
  }
}

// What a send asks for, read from the request (never more than it says). Web search is never asked up front.
export function directNeeds(payload: { direct?: boolean; directCommands?: boolean; directBrowser?: boolean }): DirectNeeds {
  return { commands: payload.direct === true && payload.directCommands === true, browser: payload.direct === true && payload.directBrowser === true };
}
