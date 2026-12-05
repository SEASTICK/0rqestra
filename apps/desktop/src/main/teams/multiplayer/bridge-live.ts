// Phase 8.9 on the wire: structured cross-team messages through the Live Event Server ("bridge.message", delivered by
// the server only to the addressees). This turns a received event into a CrossTeamMessage, checks it (messages.ts) with
// the project's membership as Supabase reported it, and keeps the accepted ones per project for the window. Sending
// builds the compact payload. Nothing here calls an AI or acts on a message: routine messages are applied by the rules
// that own them, and work requests wait for the person.

import { CrossTeamInbox, checkMessage, messageId, type CrossTeamMessage, type Disposition, type InboxDecision, type Membership, type MessageKind } from "./messages";

export interface BridgeWireEvent { projectId: string; id: string; senderId: string; payload: Record<string, unknown> }

// The event id on the wire: the message's content id in UUID form, so a duplicate send is one event at the server too.
export const wireId = (id: string): string => {
  const h = id.padEnd(32, "0").slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export function toPayload(m: CrossTeamMessage): Record<string, unknown> {
  return {
    type: m.kind, to: [...m.to], version: m.version, title: m.title,
    ...(m.taskKey ? { taskKey: m.taskKey } : {}), ...(m.ref ? { ref: m.ref } : {}), ...(m.digest ? { digest: m.digest } : {}), ...(m.chain.length ? { chain: [...m.chain] } : {}),
  };
}

export function buildMessage(o: { projectId: string; from: string; to: string[]; kind: MessageKind; taskKey?: string | null; ref?: string | null; version: number; title: string; digest?: string | null; chain?: string[] }): CrossTeamMessage {
  const m = { projectId: o.projectId, from: o.from, to: [...new Set(o.to)].sort(), kind: o.kind, taskKey: o.taskKey ?? null, ref: o.ref ?? null, version: o.version, title: o.title.replace(/\s+/g, " ").trim().slice(0, 160), digest: o.digest ?? null, chain: o.chain ?? [] };
  return { id: messageId(m), ...m };
}

export interface BridgeEntry { message: CrossTeamMessage; disposition: Disposition; at: number }

export class BridgeLive {
  private readonly inboxes = new Map<string, CrossTeamInbox>();
  private readonly entries = new Map<string, BridgeEntry[]>();
  refused = 0;
  constructor(private readonly deps: {
    me: () => string | null;
    membership: (projectId: string) => Membership | null;
    myTasks: (projectId: string) => Set<string>;
    callsLeft: (projectId: string) => number;
    now?: () => number;
    onChange?: (projectId: string) => void;
  }) {}

  receive(e: BridgeWireEvent): InboxDecision | { accepted: false; why: string } {
    const me = this.deps.me();
    const project = this.deps.membership(e.projectId);
    if (!me || !project) return { accepted: false, why: "not_member" };
    const p = e.payload;
    const raw = { projectId: e.projectId, from: e.senderId, to: p.to, kind: p.type, taskKey: p.taskKey ?? null, ref: p.ref ?? null, version: p.version, title: p.title, digest: p.digest ?? null, chain: p.chain ?? [] };
    const id = typeof raw.title === "string" && Array.isArray(raw.to) ? messageId(raw as Omit<CrossTeamMessage, "id">) : "";
    // The wire id must be the content's id: a message altered on the way does not match.
    if (wireId(id) !== e.id) { this.refused += 1; return { accepted: false, why: "id" }; }
    const checked = checkMessage({ id, ...raw }, project);
    if (!checked.ok) { this.refused += 1; return { accepted: false, why: checked.reason }; }
    let inbox = this.inboxes.get(e.projectId);
    if (!inbox) this.inboxes.set(e.projectId, (inbox = new CrossTeamInbox(me, () => this.deps.myTasks(e.projectId), () => this.deps.callsLeft(e.projectId))));
    const d = inbox.receive(checked.message);
    if (d.accepted) {
      const list = this.entries.get(e.projectId) ?? [];
      list.push({ message: checked.message, disposition: d.disposition!, at: (this.deps.now ?? Date.now)() });
      this.entries.set(e.projectId, list.slice(-100));
      this.deps.onChange?.(e.projectId);
    }
    return d;
  }

  view(projectId: string): BridgeEntry[] {
    return [...(this.entries.get(projectId) ?? [])];
  }

  // Access to the project ended: nothing of it stays.
  forget(projectId: string): void {
    this.inboxes.delete(projectId);
    this.entries.delete(projectId);
  }
}
