import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EFFORT_NAME, MODEL_NAME } from "../providers/process";
import { MODEL_ID } from "../connections/openai-compatible";
import { isConnectionId, isToolId } from "../providers/types";
import { AGENT_KEY, type SkillStore } from "./skill-store";

// Saved agents (the Agents page): profiles the user names and configures once and places in any
// project's tree. A profile's id IS the agent's permanent key (agentKey), the same key skills are
// assigned to (skill-store.ts) and Computer access is given to per project (main/access). So saving an
// existing project agent keeps its identity and skills, and a tree node linked to a profile
// (node.profileId) picks up the profile's name, role, tool, model and instructions on its next run.
// Position, connections, priority, backups and project skill settings stay on the tree node.
// No credentials are stored here.

export const PROFILE_ROLE = /^[A-Za-z][A-Za-z ]{0,39}$/;
export const MAX_INSTRUCTIONS = 4000;
const MAX_PROFILES = 200;

export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  // The tool it runs on, as tree nodes keep it; null = no tool chosen yet.
  agent: { tool: string; model: string | null; effort: string | null } | null;
  // Display text for the tool and model (as on tree nodes).
  provider?: string;
  model?: string;
  instructions: string;
  createdAt: string;
  updatedAt: string;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").slice(0, max) : "");

// Checks a profile from the window. Returns the clean profile (without timestamps) or throws.
export type ProfileInput = Omit<AgentProfile, "id" | "createdAt" | "updatedAt"> & { id?: string };

export function parseProfile(raw: unknown): ProfileInput {
  const p = (raw ?? {}) as Record<string, unknown>;
  const id = p.id === undefined || p.id === null || p.id === "" ? undefined : p.id;
  if (id !== undefined && (typeof id !== "string" || !AGENT_KEY.test(id))) throw new Error("Unknown agent.");
  const name = text(p.name, 48).trim();
  if (!name) throw new Error("Give the agent a name.");
  if (typeof p.role !== "string" || !PROFILE_ROLE.test(p.role)) throw new Error("Choose a role.");
  const role = p.role;
  let agent: AgentProfile["agent"] = null;
  const a = p.agent as Record<string, unknown> | null | undefined;
  if (a && typeof a === "object") {
    const auto = a.tool === "auto";
    if (auto && role !== "Manager") throw new Error("Only a Manager can be set to Auto.");
    if (!auto && !isToolId(a.tool)) throw new Error("Choose an AI for this agent.");
    const model = a.model === null || a.model === undefined || a.model === "" ? null : a.model;
    const effort = a.effort === null || a.effort === undefined || a.effort === "" ? null : a.effort;
    const pattern = isConnectionId(a.tool) ? MODEL_ID : MODEL_NAME;
    if (model !== null && !(auto && model === "auto") && (typeof model !== "string" || !pattern.test(model))) throw new Error("Invalid model.");
    if (effort !== null && (typeof effort !== "string" || !EFFORT_NAME.test(effort))) throw new Error("Invalid effort.");
    agent = { tool: a.tool as string, model: model as string | null, effort: effort as string | null };
  }
  const provider = text(p.provider, 48).trim();
  const model = text(p.model, 80).trim();
  return { ...(id ? { id } : {}), name, role, agent, ...(agent && provider ? { provider } : {}), ...(agent && model ? { model } : {}), instructions: text(p.instructions, MAX_INSTRUCTIONS).trim() };
}

export class AgentProfileStore {
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  private read(): AgentProfile[] {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.dir, "profiles.json"), "utf8")) as unknown;
      return Array.isArray(v) ? v.filter((p): p is AgentProfile => Boolean(p) && typeof p.id === "string" && AGENT_KEY.test(p.id) && typeof p.name === "string" && typeof p.role === "string") : [];
    } catch {
      return [];
    }
  }
  private write(list: AgentProfile[]): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const target = path.join(this.dir, "profiles.json");
    const tmp = `${target}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 1));
    fs.renameSync(tmp, target);
  }

  list(): AgentProfile[] {
    return this.read();
  }

  get(id: string | undefined): AgentProfile | null {
    if (!id || !AGENT_KEY.test(id)) return null;
    return this.read().find((p) => p.id === id) ?? null;
  }

  // Creates a profile, or updates the one with this id. Saving a project agent passes its agentKey as
  // the id, so the profile is that same agent (its skills stay with it).
  save(raw: unknown): AgentProfile {
    const clean = parseProfile(raw);
    const all = this.read();
    const at = new Date(this.now()).toISOString();
    const existing = clean.id ? all.find((p) => p.id === clean.id) : undefined;
    if (!existing && all.length >= MAX_PROFILES) throw new Error(`You can save at most ${MAX_PROFILES} agents.`);
    const id = clean.id ?? `agent_${crypto.randomUUID().replace(/-/g, "")}`;
    const profile: AgentProfile = { ...clean, id, createdAt: existing?.createdAt ?? at, updatedAt: at };
    this.write(existing ? all.map((p) => (p.id === id ? profile : p)) : [...all, profile]);
    return profile;
  }

  // Removes the saved profile only. Its skill assignments stay under the key, because tree nodes that
  // used the profile keep that key and their skills.
  remove(id: unknown): boolean {
    if (typeof id !== "string" || !AGENT_KEY.test(id)) throw new Error("Unknown agent.");
    const all = this.read();
    if (!all.some((p) => p.id === id)) return false;
    this.write(all.filter((p) => p.id !== id));
    return true;
  }

  // An independent copy: a new key, the same settings, and its own copy of the skill assignments.
  duplicate(id: unknown, skills: SkillStore | null, name?: unknown): AgentProfile {
    const source = typeof id === "string" ? this.get(id) : null;
    if (!source) throw new Error("Unknown agent.");
    const copyName = text(name, 48).trim() || `${source.name.slice(0, 41)} (copy)`;
    const copy = this.save({ ...source, id: undefined, name: copyName });
    skills?.copyAssignments(source.id, copy.id, copy.name);
    return copy;
  }
}
