import crypto from "node:crypto";

// Parallel agents never overwrite each other's work:
// 1. Areas. Each agent writes only inside its own area, a few folder or file paths ("" is the whole project). A
//    subtask's area must lie inside its parent's and may not overlap the area of any other agent working at the same
//    time; while a subtask works, nobody else (its parent included) writes in its area.
// 2. Versions. An existing file is changed only by an agent that has read it, and only if nobody has changed it since
//    (by content hash). Otherwise the agent is told to read it again, so a change made meanwhile by another agent, or
//    by the person, is never lost.

export const hashOf = (content: string | Buffer) => crypto.createHash("sha256").update(content).digest("hex");

// Two areas overlap when one contains the other.
export function overlaps(a: string, b: string): boolean {
  return a === "" || b === "" || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export const within = (rel: string, area: string) => area === "" || rel === area || rel.startsWith(`${area}/`);

export function cleanArea(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+|\/+$/g, "").replace(/\/\*+$/, "");
}

interface Holder {
  name: string;
  parent: string | null;
  areas: string[];
}

export class WorkAreas {
  private holders = new Map<string, Holder>();
  private seen = new Map<string, string>();

  private ancestors(id: string): Set<string> {
    const out = new Set<string>();
    let at = this.holders.get(id)?.parent ?? null;
    while (at && !out.has(at)) {
      out.add(at);
      at = this.holders.get(at)?.parent ?? null;
    }
    return out;
  }

  // Gives an agent its area. Returns a reason when it cannot have it.
  claim(id: string, name: string, parent: string | null, areas: string[]): string | null {
    const clean = [...new Set(areas.map(cleanArea))];
    if (!clean.length) return "Name the files or folders the subtask may change.";
    if (parent) {
      const p = this.holders.get(parent);
      if (!p) return "The parent agent is not working.";
      const outside = clean.find((a) => !p.areas.some((pa) => within(a, pa)));
      if (outside !== undefined) return `${outside || "The whole project"} is outside your own area.`;
    }
    const family = new Set([id, ...(parent ? [parent, ...this.ancestors(parent)] : [])]);
    for (const [other, h] of this.holders) {
      if (family.has(other)) continue;
      const clash = clean.find((a) => h.areas.some((b) => overlaps(a, b)));
      if (clash !== undefined) return `${clash || "The whole project"} overlaps the area of ${h.name}, who is working on it now. Choose other files, or wait for ${h.name} to finish.`;
    }
    this.holders.set(id, { name, parent, areas: clean });
    return null;
  }

  release(id: string): void {
    this.holders.delete(id);
    for (const key of [...this.seen.keys()]) if (key.startsWith(`${id}\n`)) this.seen.delete(key);
  }

  areasOf(id: string): string[] {
    return this.holders.get(id)?.areas ?? [];
  }

  // Why this agent may not write rel now, or null when it may.
  writeProblem(id: string, rel: string): string | null {
    const me = this.holders.get(id);
    if (!me) return "You are not working any more.";
    if (!me.areas.some((a) => within(rel, a))) return `${rel} is outside your area (${me.areas.map((a) => a || "the whole project").join(", ")}). Ask the agent that gave you this task, or report it in finish.`;
    const mine = this.ancestors(id);
    for (const [other, h] of this.holders) {
      if (other === id || mine.has(other)) continue;
      if (h.areas.some((a) => within(rel, a))) return `${rel} is in the area of ${h.name}, who is working on it now. Wait for ${h.name} with wait_for_agents, or leave it.`;
    }
    return null;
  }

  // The agent read this version of the file.
  read(id: string, rel: string, hash: string): void {
    this.seen.set(`${id}\n${rel}`, hash);
  }

  // Why the agent may not change an existing file with this content hash now, or null.
  staleProblem(id: string, rel: string, current: string | null): string | null {
    if (current === null) return null;
    const seen = this.seen.get(`${id}\n${rel}`);
    if (!seen) return `${rel} already exists. Read it first (read_file), then change it.`;
    if (seen !== current) return `${rel} was changed by someone else after you read it. Read it again, then make your change.`;
    return null;
  }
}
