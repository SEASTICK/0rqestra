// The customer app (Orqestra, flavor "commercial") offers a subscription tool (Claude Code, Codex, ...) only when its AI
// company has approved it for a commercial app. None is approved yet (docs/orqestra-ai.md), so in the customer app
// each of them is replaced by an adapter that says so and never starts the tool. The person's own API keys and
// servers (connections) and, later, Orqestra AI work as usual. Orqestra Dev keeps every tool.
import { EventQueue, type AdapterSet, type ChatEvent, type ChatHandle, type ProviderAdapter, type ProviderId } from "./types";

export const SUBSCRIPTION_TOOLS = ["claude", "codex", "gemini", "copilot", "kimi"] as const satisfies readonly ProviderId[];
// Tools whose AI company approved signing in with a subscription in a commercial app. Add one only with that approval.
export const APPROVED_SUBSCRIPTIONS: readonly ProviderId[] = [];
export const NOT_OFFERED = "Signing in with a subscription is not part of Orqestra yet. Use Orqestra AI or your own API key in AI & Billing.";

export function notOffered(id: ProviderId, name: string): ProviderAdapter {
  return {
    id,
    status: async () => ({ provider: id, name, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: [], limits: [], problem: NOT_OFFERED }),
    chat: (): ChatHandle => {
      const queue = new EventQueue<ChatEvent>();
      queue.push({ type: "failed", reason: "not_installed", message: NOT_OFFERED, text: "" });
      queue.end();
      return { events: queue, stop: () => {} };
    },
  };
}

const NAMES: Record<(typeof SUBSCRIPTION_TOOLS)[number], string> = { claude: "Claude Code", codex: "Codex", gemini: "Antigravity CLI", copilot: "Copilot CLI", kimi: "Kimi Code CLI" };

export function customerAdapters<T extends AdapterSet>(set: T): AdapterSet {
  const out: AdapterSet = { ...set };
  for (const id of SUBSCRIPTION_TOOLS) if (!APPROVED_SUBSCRIPTIONS.includes(id)) out[id] = notOffered(id, NAMES[id]);
  return out;
}
