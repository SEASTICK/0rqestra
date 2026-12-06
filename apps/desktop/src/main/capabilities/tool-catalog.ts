import type { ComputerGate } from "../access/access-service";
import type { ToolId } from "../providers/types";

export const CAPABILITY_ID = /^[a-zA-Z0-9_-]{1,80}$/;

export interface CapabilityScope {
  projectId: string;
  taskId: string;
  agentKey: string;
  provider: ToolId;
  role?: string;
  capabilities?: readonly string[];
}

export interface ConnectedCapability {
  id: string;
  name: string;
  description: string;
  origin: "plugin" | "mcp";
  kind: "tool" | "resource";
  available: boolean;
  version?: string;
}

export interface CapabilityResult { ok: boolean; text: string }

// An optional application-controlled integration attached to a provider adapter. An implementation
// supplies only the entries explicitly assigned/permitted for this scope. It must recheck its
// own grant at use and redact private credentials in its results. No global provider discovery.
export interface SpecialistIntegration {
  catalog(scope: CapabilityScope): ConnectedCapability[];
  schema(scope: CapabilityScope, id: string): unknown;
  use(scope: CapabilityScope, id: string): Promise<CapabilityResult>;
}

export interface CapabilityEntry {
  ref: string;
  id: string;
  name: string;
  description: string;
  origin: "app" | "plugin" | "mcp";
  kind: "tool" | "resource";
  available: boolean;
  permission: "run" | "read";
  version?: string;
}

const safeText = (value: string, limit: number) => value.replace(/\s+/g, " ").trim().slice(0, limit);
export const FIXED_CHECK_SCHEMA = { type: "object", properties: {}, additionalProperties: false } as const;

export function catalogFor(options: {
  mayRead: boolean; mayRun: boolean; computer?: ComputerGate | undefined; agentKey?: string | undefined;
  integration?: SpecialistIntegration | undefined; scope?: CapabilityScope | undefined;
}): CapabilityEntry[] {
  const local: CapabilityEntry[] = options.mayRun ? (options.computer?.checks?.(options.agentKey) ?? [])
    .filter(({ id }) => CAPABILITY_ID.test(id))
    .map(({ id, label }) => ({ ref: `/tools/${id}`, id, name: safeText(label, 100),
      description: "Approved project check with fixed arguments.", origin: "app", kind: "tool", available: true, permission: "run" })) : [];
  if (!options.integration || !options.scope || (!options.mayRead && !options.mayRun)) return local;
  let external: ConnectedCapability[];
  try { external = options.integration.catalog(options.scope); } catch { return local; }
  const known = new Set(local.map(({ ref }) => ref));
  for (const entry of external.slice(0, 100)) {
    if (!CAPABILITY_ID.test(entry.id) || !["plugin", "mcp"].includes(entry.origin)) continue;
    if (entry.kind === "tool" ? !options.mayRun : entry.kind !== "resource" || !options.mayRead) continue;
    const ref = entry.kind === "tool" ? `/tools/${entry.id}` : `/resources/connectors/${entry.id}`;
    if (known.has(ref)) continue;
    known.add(ref);
    local.push({ ref, id: entry.id, name: safeText(entry.name, 100), description: safeText(entry.description, 200),
      origin: entry.origin, kind: entry.kind, available: entry.available === true,
      permission: entry.kind === "tool" ? "run" : "read", ...(entry.version ? { version: safeText(entry.version, 48) } : {}) });
  }
  return local;
}

export function searchCapabilities<T extends { id: string; name: string; description?: string; required?: boolean }>(entries: T[], query: string, limit = 8): T[] {
  const q = query.trim().toLowerCase().slice(0, 120);
  return entries.map((entry) => {
    const id = entry.id.toLowerCase(), name = entry.name.toLowerCase(), description = entry.description?.toLowerCase() ?? "";
    return { entry, score: !q || id === q || name === q ? 3 : id.includes(q) || name.includes(q) ? 2 : description.includes(q) ? 1 : 0 };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || Number(Boolean(b.entry.required)) - Number(Boolean(a.entry.required)) || a.entry.id.localeCompare(b.entry.id))
    .slice(0, limit).map(({ entry }) => entry);
}
