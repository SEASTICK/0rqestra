// A short in-memory history per project, so a client that was briefly disconnected gets the events
// it missed when it joins again (it sends the epoch and the last sequence number it saw).
//
// The history is lost when the server restarts; the epoch changes then, and a client that comes back
// with an old epoch, or from further back than the history reaches, is told to resync: reload the
// project's state from Supabase, as the app already does on every reconnect. Phase 1 events are
// notifications only, never the source of truth.

export interface Stored<E> {
  seq: number;
  at: number;
  event: E;
}

export type ReplayResult<E> = { kind: "replay"; events: Stored<E>[] } | { kind: "resync" };

export class ReplayBuffer<E> {
  private readonly items = new Map<string, Stored<E>[]>();
  private readonly seqs = new Map<string, number>();

  constructor(
    private readonly limit: number,
    private readonly maxAgeMs: number,
    private readonly now: () => number,
  ) {}

  currentSeq(projectId: string): number {
    return this.seqs.get(projectId) ?? 0;
  }

  append(projectId: string, event: E): Stored<E> {
    const seq = this.currentSeq(projectId) + 1;
    this.seqs.set(projectId, seq);
    const list = this.items.get(projectId) ?? [];
    const stored = { seq, at: this.now(), event };
    list.push(stored);
    this.prune(list);
    this.items.set(projectId, list);
    return stored;
  }

  since(projectId: string, seq: number): ReplayResult<E> {
    const current = this.currentSeq(projectId);
    if (seq > current) return { kind: "resync" };
    if (seq === current) return { kind: "replay", events: [] };
    const list = this.items.get(projectId) ?? [];
    this.prune(list);
    const first = list[0];
    // The next event the client needs (seq + 1) must still be held.
    if (!first || first.seq > seq + 1) return { kind: "resync" };
    return { kind: "replay", events: list.filter((s) => s.seq > seq) };
  }

  findById(projectId: string, id: string): Stored<E> | undefined {
    return (this.items.get(projectId) ?? []).find((s) => (s.event as { id?: unknown }).id === id);
  }

  private prune(list: Stored<E>[]): void {
    const oldest = this.now() - this.maxAgeMs;
    while (list.length > this.limit || (list[0] && list[0].at < oldest)) list.shift();
  }
}
