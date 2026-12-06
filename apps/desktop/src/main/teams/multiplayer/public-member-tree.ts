import { isCapability } from "../../team/assignment";

const record = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

// The wire tree is a visual projection. Providers, skills, prompts, local identifiers and May grants stay local.
export function publicMemberTree(value: unknown): { nodes: unknown[]; edges: unknown[] } | null {
  const graph = record(value);
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return null;
  const nodes = graph.nodes.slice(0, 500).flatMap((raw) => {
    const n = record(raw);
    if (typeof n.id !== "string" || !n.id || n.id.length > 100) return [];
    return [{ id: n.id,
      ...(typeof n.name === "string" ? { name: n.name.slice(0, 48) } : {}),
      ...(typeof n.role === "string" ? { role: n.role.slice(0, 40) } : {}),
      ...(typeof n.x === "number" && Number.isFinite(n.x) ? { x: n.x } : {}),
      ...(typeof n.y === "number" && Number.isFinite(n.y) ? { y: n.y } : {}),
      ...(typeof n.available === "boolean" ? { available: n.available } : {}),
      ...(Array.isArray(n.capabilities) ? { capabilities: n.capabilities.filter(isCapability).slice(0, 8) } : {}),
    }];
  });
  const ids = new Set(nodes.map(({ id }) => id));
  const edges = graph.edges.slice(0, 2000).flatMap((raw) => {
    const { id, from, to } = record(raw);
    return typeof from === "string" && typeof to === "string" && ids.has(from) && ids.has(to)
      ? [{ from, to, ...(typeof id === "string" ? { id: id.slice(0, 120) } : {}) }] : [];
  });
  return { nodes, edges };
}
