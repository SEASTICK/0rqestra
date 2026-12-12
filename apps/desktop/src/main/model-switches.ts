// Models turned off per project (the chat's "Who answers" menu, one switch per model). One shared set of rules for
// the window (picker, Agents page), the chat's Auto (chat-service.ts) and the team engine (team-service.ts: routing,
// the per-request model choice and backup agents). It has no imports, so the window's bundle can use it as it is.
//
// The setting is a list of model ids per AI: { claude: ["haiku"] }. "auto" and "default" are never models that can be
// turned off. A model that is off stays listed (greyed) but is never picked: an explicit choice of it falls back to that
// AI's Auto, and Auto only ranks the models that are on. When every model of an AI is off, that AI is not used in the
// project at all.

export type ModelsOff = Record<string, string[]>;

const PROVIDER_KEY = /^(claude|codex|gemini|copilot|kimi|conn_[a-z0-9]{10,32})$/;
const MODEL_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const NOT_A_MODEL = new Set(["auto", "default"]);

// The setting as the window sends it (or as a project keeps it), checked: unknown AIs, bad ids and empty lists are dropped.
export function parseModelsOff(raw: unknown): ModelsOff {
  const out: ModelsOff = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [provider, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!PROVIDER_KEY.test(provider) || !Array.isArray(list)) continue;
    const ids = [...new Set(list.filter((m): m is string => typeof m === "string" && MODEL_KEY.test(m) && !NOT_A_MODEL.has(m)))].slice(0, 64);
    if (ids.length) out[provider] = ids;
  }
  return out;
}

export function isModelOff(off: ModelsOff | null | undefined, provider: string | null | undefined, model: string | null | undefined): boolean {
  if (!off || !provider || !model || NOT_A_MODEL.has(model)) return false;
  return (off[provider] ?? []).includes(model);
}

// The models of one AI that may be used (auto/default rows are kept).
export function modelsOn<T extends { id: string }>(off: ModelsOff | null | undefined, provider: string, models: readonly T[]): T[] {
  return models.filter((m) => !isModelOff(off, provider, m.id));
}

// True when every real model of an AI is off: the AI cannot be used in this project.
export function allModelsOff(off: ModelsOff | null | undefined, provider: string, models: readonly { id: string }[]): boolean {
  const real = models.filter((m) => !NOT_A_MODEL.has(m.id));
  return real.length > 0 && real.every((m) => isModelOff(off, provider, m.id));
}

// The setting with one model switched on or off.
export function switchModel(off: ModelsOff | null | undefined, provider: string, model: string, on: boolean): ModelsOff {
  const next: ModelsOff = { ...(off ?? {}) };
  const list = (next[provider] ?? []).filter((m) => m !== model);
  if (!on && !NOT_A_MODEL.has(model)) list.push(model);
  if (list.length) next[provider] = list; else delete next[provider];
  return next;
}

// What a chosen model becomes in this project: itself while it is on, else that AI's Auto.
export function modelOrAuto(off: ModelsOff | null | undefined, provider: string, model: string | null): string | null {
  return isModelOff(off, provider, model) ? "auto" : model;
}

// Provider statuses as Auto should see them: the models that are off taken out, and an AI with none left taken out.
export function statusesWithModelsOff<S extends { provider: string; models: { id: string }[] }>(statuses: readonly S[], off: ModelsOff | null | undefined): S[] {
  if (!off || !Object.keys(off).length) return [...statuses];
  return statuses.flatMap((s) => {
    if (!off[s.provider]) return [s];
    if (allModelsOff(off, s.provider, s.models)) return [];
    return [{ ...s, models: modelsOn(off, s.provider, s.models) }];
  });
}

// The models each AI offers to the engine's routing, without the ones that are off.
export function toolModelsWithModelsOff<M extends { id: string }>(toolModels: Partial<Record<string, M[]>>, off: ModelsOff | null | undefined): Partial<Record<string, M[]>> {
  if (!off || !Object.keys(off).length) return toolModels;
  return Object.fromEntries(Object.entries(toolModels).map(([tool, models]) => [tool, modelsOn(off, tool, models ?? [])]));
}

// A team agent as the engine should use it in this project: a model that is off becomes its AI's Auto (null, so routing
// or the AI's default picks), the models a task may ask for lose the ones that are off, and an agent whose AI has every
// model off (the models the window listed for it) is not ready, so it gets no task and is never a backup.
export function agentWithModelsOff<A extends { tool: string; model: string | null; models?: string[]; ready?: boolean }>(agent: A, off: ModelsOff | null | undefined): A {
  if (!off || !off[agent.tool]) return agent;
  const listed = agent.models ?? [];
  const models = listed.filter((m) => !isModelOff(off, agent.tool, m));
  const next: A = { ...agent, model: isModelOff(off, agent.tool, agent.model) ? null : agent.model };
  if (agent.models) next.models = models;
  if (listed.length && !models.length) next.ready = false;
  return next;
}
