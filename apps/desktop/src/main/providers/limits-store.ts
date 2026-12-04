import fs from "node:fs";
import { isProviderId, PROVIDER_IDS, TOOL_DISPLAY, type ChatEvent, type ChatHandle, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus, type RateLimit } from "./types";

// The last usage windows each tool reported in a reply. Claude Code reports them only while it
// answers, so the window shows the latest values with their time; Codex can also be asked directly.

export class LimitsStore {
  private blocked = new Map<ProviderId, number>();
  private latest = new Map<ProviderId, { limits: RateLimit[]; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  private file: string | null = null;

  // Keeps the last values on disk, so Claude's percentages are still there after a restart (Claude Code
  // reports them only during a reply). A missing or damaged file just means there is nothing yet.
  persistTo(file: string): void {
    this.file = file;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { limits?: unknown; at?: unknown }>;
      const blocks = (saved as unknown as { __blocked?: Record<string, unknown> }).__blocked;
      for (const id of PROVIDER_IDS) {
        const until = blocks?.[id];
        if (typeof until === "number" && Number.isFinite(until) && until > this.now()) this.blocked.set(id, until);
        const v = saved[id];
        if (v && Array.isArray(v.limits) && typeof v.at === "number" && !this.latest.has(id)) {
          const limits = (v.limits as RateLimit[]).filter((l) => l && typeof l.label === "string" && typeof l.usedPercent === "number" && Number.isFinite(l.usedPercent));
          if (limits.length) this.latest.set(id, { limits, at: v.at });
        }
      }
    } catch {
      /* nothing saved yet */
    }
  }

  record(provider: ProviderId, limits: RateLimit[]): void {
    const cleared = this.blocked.delete(provider);
    if (!limits.length) { if (cleared) this.flush(); return; }
    const old = this.latest.get(provider)?.limits ?? [];
    // A reply can report only the window that limits right now: keep the other window's last value.
    const merged = [...old.filter((o) => !limits.some((l) => l.label === o.label)), ...limits];
    this.latest.set(provider, { limits: merged, at: this.now() });
    this.flush();
  }

  // Ett verkligt kvotfel räcker även när leverantören inte skickar procenttal.
  // Utan känd återställning gör Auto ett nytt försök efter fem minuters nedkylning.
  exhausted(provider: ProviderId, resetsAt?: number | null): void {
    this.blocked.set(provider, typeof resetsAt === "number" && Number.isFinite(resetsAt) && resetsAt * 1000 > this.now() ? resetsAt * 1000 : this.now() + 5 * 60_000);
    this.flush();
  }

  private flush(): void {
    if (this.file) {
      try { fs.writeFileSync(this.file, JSON.stringify({ ...Object.fromEntries(this.latest), __blocked: Object.fromEntries(this.blocked) })); }
      catch { /* Inställningen finns kvar i denna session. */ }
    }
  }

  // How much of its tightest open window each tool has left, in percent (windows that already started
  // over do not count). A tool that never reported limits is missing: unknown, not empty.
  left(nowMs: number = this.now()): Partial<Record<ProviderId, number>> {
    const out: Partial<Record<ProviderId, number>> = {};
    for (const [id, { limits }] of this.latest) {
      const open = limits.filter((l) => !(typeof l.resetsAt === "number" && l.resetsAt > 0 && l.resetsAt * 1000 <= nowMs));
      if (open.length) out[id] = Math.max(0, Math.min(100, Math.round(Math.min(...open.map((l) => 100 - l.usedPercent)))));
    }
    return { ...out, ...this.blockedLeft(nowMs) };
  }

  blockedLeft(nowMs: number = this.now()): Partial<Record<ProviderId, number>> {
    return Object.fromEntries([...this.blocked].filter(([, until]) => until > nowMs).map(([id]) => [id, 0]));
  }

  get(provider: ProviderId): { limits: RateLimit[]; at: number } | null {
    return this.latest.get(provider) ?? null;
  }

  // Statuses with the newest limits: what the tool reported in its status check when it has some,
  // otherwise the last ones seen in a reply, with their time.
  merge(statuses: ProviderStatus[]): ProviderStatus[] {
    return statuses.map((status) => {
      // Connections (Add AI) report no usage windows; only the subscription tools have them.
      const seen = isProviderId(status.provider) ? this.latest.get(status.provider) : undefined;
      if (status.limits.length || !seen) return { ...status, limitsAt: null };
      return { ...status, limits: seen.limits, limitsAt: seen.at };
    });
  }
}

// The one store the whole app reads: chat Auto, the Planner and team runs balance the subscriptions with it.
export const sharedLimits = new LimitsStore();

// Short text for a prompt: "Claude 15% left, ChatGPT (Codex) 80% left". Null when nothing is known.
export function usageLeftText(left: Partial<Record<ProviderId, number>>): string | null {
  const names = TOOL_DISPLAY;
  const parts = (Object.keys(left) as ProviderId[]).map((id) => `${names[id]} ${left[id]}% left`);
  return parts.length ? parts.join(", ") : null;
}

// Makes an adapter tell the store about the limits in each completed reply (chat, planning and team runs).
export function recordLimits<T extends ProviderAdapter>(adapter: T, store: LimitsStore): T {
  const chat = adapter.chat.bind(adapter);
  adapter.chat = (request: ChatRequest): ChatHandle => {
    const handle = chat(request);
    async function* events(): AsyncGenerator<ChatEvent> {
      for await (const event of handle.events) {
        if (event.type === "completed" && isProviderId(adapter.id)) store.record(adapter.id, event.limits);
        if (event.type === "failed" && event.reason === "usage_limit" && isProviderId(adapter.id)) store.exhausted(adapter.id, event.resetsAt);
        yield event;
      }
    }
    return { events: events(), stop: () => handle.stop() };
  };
  return adapter;
}
