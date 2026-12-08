// Approvals for working directly with commands or Chrome, kept in the main process. The window asks the person
// (Allow / Deny, or the Environment toggles); only what is approved here reaches a tool. A single Allow covers one
// request and is used up by it; a standing approval holds until it is revoked. Revoking stops the work it allowed.

export type DirectNeeds = { commands: boolean; browser: boolean };
type Grant = DirectNeeds & { at: number };

// A single Allow must be used soon: the request it answers is sent right after the click.
const ONCE_MS = 10 * 60_000;

const covers = (grant: DirectNeeds, needs: DirectNeeds) => (grant.commands || !needs.commands) && (grant.browser || !needs.browser);

export class DirectApprovals {
  private readonly standingGrants = new Map<string, DirectNeeds>();
  private readonly onceGrants = new Map<string, Grant[]>();
  private readonly listeners = new Set<(projectId: string, left: DirectNeeds) => void>();

  constructor(private readonly now: () => number = Date.now) {}

  // `once`: this one request. `standing`: until revoked (the project's Environment toggles).
  allow(projectId: string, needs: DirectNeeds, scope: "once" | "standing"): void {
    if (!needs.commands && !needs.browser) return;
    if (scope === "standing") {
      const was = this.standing(projectId);
      this.standingGrants.set(projectId, { commands: was.commands || needs.commands, browser: was.browser || needs.browser });
      return;
    }
    const fresh = (this.onceGrants.get(projectId) ?? []).filter((g) => this.now() - g.at < ONCE_MS);
    this.onceGrants.set(projectId, [...fresh, { ...needs, at: this.now() }].slice(-4));
  }

  standing(projectId: string): DirectNeeds {
    return this.standingGrants.get(projectId) ?? { commands: false, browser: false };
  }

  // Whether a request that needs this may run now. A single Allow that covers it is used up.
  take(projectId: string, needs: DirectNeeds): boolean {
    if (!needs.commands && !needs.browser) return true;
    if (covers(this.standing(projectId), needs)) return true;
    const grants = (this.onceGrants.get(projectId) ?? []).filter((g) => this.now() - g.at < ONCE_MS);
    const i = grants.findIndex((g) => covers(g, needs));
    if (i < 0) { this.onceGrants.set(projectId, grants); return false; }
    grants.splice(i, 1);
    this.onceGrants.set(projectId, grants);
    return true;
  }

  // Takes back commands, Chrome or both: standing and unused single approvals alike. Listeners stop work that
  // needs what was taken back.
  revoke(projectId: string, what: Partial<DirectNeeds> = { commands: true, browser: true }): void {
    const was = this.standing(projectId);
    const left = { commands: was.commands && !what.commands, browser: was.browser && !what.browser };
    if (left.commands || left.browser) this.standingGrants.set(projectId, left);
    else this.standingGrants.delete(projectId);
    this.onceGrants.set(projectId, (this.onceGrants.get(projectId) ?? []).filter((g) => !(what.commands && g.commands) && !(what.browser && g.browser)));
    for (const fn of this.listeners) fn(projectId, left);
  }

  onRevoke(fn: (projectId: string, left: DirectNeeds) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

// What a send asks for, read from the request (never more than it says).
export function directNeeds(payload: { direct?: boolean; directCommands?: boolean; directBrowser?: boolean }): DirectNeeds {
  return { commands: payload.direct === true && payload.directCommands === true, browser: payload.direct === true && payload.directBrowser === true };
}
