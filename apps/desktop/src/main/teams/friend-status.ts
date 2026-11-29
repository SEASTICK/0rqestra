// Friends' status: Online, Idle, Away or Offline. Activity is measured inside 0rqestra only (input in
// its window, reported by the window), never from the rest of the computer. A person can also set
// themselves Away by hand; that stays until they go back to automatic. What friends receive is the
// state alone (and whether it was set by hand), nothing about what the person is doing.

export type FriendState = "online" | "idle" | "away";
export interface MyStatus { state: FriendState; manual: boolean }

export const IDLE_AFTER_MS = 5 * 60_000;
export const AWAY_AFTER_MS = 15 * 60_000;

export function autoState(sinceActivityMs: number): FriendState {
  if (!Number.isFinite(sinceActivityMs) || sinceActivityMs < IDLE_AFTER_MS) return "online";
  return sinceActivityMs < AWAY_AFTER_MS ? "idle" : "away";
}

const RANK: Record<FriendState, number> = { online: 0, idle: 1, away: 2 };

// One friend's status from their live sessions' presence metas: Away when any session was set Away by
// hand; otherwise the most active session. A session from an older app without a state counts as
// Online. No metas: null (Offline).
export function aggregate(metas: unknown[]): FriendState | null {
  if (!metas.length) return null;
  let best: FriendState | null = null;
  for (const raw of metas) {
    const m = (raw ?? {}) as { state?: unknown; manual?: unknown };
    const state: FriendState = m.state === "idle" || m.state === "away" ? m.state : "online";
    if (m.manual === true && state === "away") return "away";
    if (best === null || RANK[state] < RANK[best]) best = state;
  }
  return best;
}

type Timer = unknown;

// This person's own status on this computer. record() on activity in the window; tick() on a timer;
// onChange whenever the published status changes.
export class FriendActivity {
  private last: number;
  private manual: boolean;
  private status: MyStatus;

  constructor(private readonly opts: { now?: () => number; manualAway?: boolean; onChange: (status: MyStatus) => void; onManual?: (on: boolean) => void }) {
    const now = opts.now ?? Date.now;
    this.last = now();
    this.manual = opts.manualAway === true;
    this.status = this.compute();
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  private compute(): MyStatus {
    return this.manual ? { state: "away", manual: true } : { state: autoState(this.now() - this.last), manual: false };
  }

  current(): MyStatus {
    return this.status;
  }

  private update(): void {
    const next = this.compute();
    if (next.state === this.status.state && next.manual === this.status.manual) return;
    this.status = next;
    this.opts.onChange(next);
  }

  // Input in 0rqestra's window: an automatic Idle or Away goes back to Online; a manual Away stays.
  record(): void {
    this.last = this.now();
    this.update();
  }

  tick(): void {
    this.update();
  }

  setManualAway(on: boolean): void {
    if (this.manual === on) return;
    this.manual = on;
    // Going back to automatic counts as being here now.
    if (!on) this.last = this.now();
    this.opts.onManual?.(on);
    this.update();
  }

  // Polls tick() until stopped.
  start(setTimer: (fn: () => void, ms: number) => Timer = (fn, ms) => setInterval(fn, ms), everyMs = 30_000): () => void {
    const t = setTimer(() => this.tick(), everyMs);
    return () => clearInterval(t as ReturnType<typeof setInterval>);
  }
}
