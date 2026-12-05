// Shared integration and verification (Lightweight Manager phase 8.6), on top of phase 7's integration check.
//
// Changes from several teams form one project. The shared verification runs against an identifiable project version
// (the workspace version plus a digest of the files the checks read), keeps phase 7's four states (passed, failed,
// blocked, not_run), and is invalidated as soon as a synchronized change touches a file a check depended on. A project
// counts as verified only when every required check passed at the current version: a missing or stale required check
// means "not verified", never "passed". Problems are assigned to the team whose task owns the file that must change; the
// Manager only coordinates the fix (it is a task for that team's specialists). Teams share compact results only.

import { createHash } from "node:crypto";
import { integrationCheck, type CheckState, type IntegrationProblem } from "../../team/execution";

export interface ProjectVersion { seq: number; digest: string }
export const projectVersion = (seq: number, files: Record<string, string>): ProjectVersion =>
  ({ seq, digest: createHash("sha256").update(Object.keys(files).sort().map((p) => `${p}@${files[p]}`).join("\n")).digest("hex").slice(0, 16) });

export interface SharedCheck {
  name: string;
  required: boolean;
  state: CheckState;
  // The files it read, with their versions when it ran.
  files: Record<string, string>;
  at: ProjectVersion | null;
  problems: { file: string; text: string; team: string | null }[];
}

export class SharedVerification {
  private readonly checks = new Map<string, SharedCheck>();
  invalidations = 0;

  define(name: string, required: boolean): void {
    if (!this.checks.has(name)) this.checks.set(name, { name, required, state: "not_run", files: {}, at: null, problems: [] });
  }

  record(name: string, r: { state: CheckState; files: Record<string, string>; at: ProjectVersion; problems?: SharedCheck["problems"] }): void {
    const c = this.checks.get(name);
    if (!c) throw new Error(`unknown check ${name}`);
    Object.assign(c, { state: r.state, files: { ...r.files }, at: r.at, problems: r.problems ?? [] });
  }

  // A synchronized change touched these files: every check that read one of them must run again.
  changed(paths: string[]): string[] {
    const hit: string[] = [];
    const set = new Set(paths.map((p) => p.toLowerCase()));
    for (const c of this.checks.values()) {
      if (c.state === "not_run") continue;
      if (Object.keys(c.files).some((f) => set.has(f.toLowerCase()))) {
        Object.assign(c, { state: "not_run" as const, at: null, problems: [] });
        hit.push(c.name);
        this.invalidations += 1;
      }
    }
    return hit.sort();
  }

  // Verified only when every required check passed, at the current version, on files that are still as they were.
  verified(current: ProjectVersion, fileNow: (path: string) => string | null): { verified: boolean; missing: string[]; failed: string[]; stale: string[] } {
    const missing: string[] = [];
    const failed: string[] = [];
    const stale: string[] = [];
    for (const c of this.checks.values()) {
      if (!c.required) continue;
      if (c.state === "failed") failed.push(c.name);
      else if (c.state !== "passed") missing.push(c.name);
      // A newer project version alone does not matter; a change to a file the check read does.
      else if (!c.at || c.at.seq > current.seq || Object.entries(c.files).some(([p, v]) => fileNow(p) !== v)) stale.push(c.name);
    }
    return { verified: !missing.length && !failed.length && !stale.length, missing, failed, stale };
  }

  // What is shared with the other teams: names, states, the version and short problems.
  compact(): { name: string; state: CheckState; at: number | null; problems: { file: string; team: string | null; text: string }[] }[] {
    return [...this.checks.values()].map((c) => ({ name: c.name, state: c.state, at: c.at?.seq ?? null, problems: c.problems.slice(0, 10).map((p) => ({ ...p, text: p.text.slice(0, 200) })) }));
  }
}

// Phase 7's integration check over the changes of every team: the files each team wrote, checked together. Each
// problem goes to the team that must fix it: the importing file's team when it wrote that file (it uses the other's
// interface), else the team that wrote the imported file (its change broke an unchanged file).
export function crossTeamIntegration(o: { files: string[]; read: (p: string) => string | null; writtenBy: Map<string, string> }): { state: CheckState; problems: { file: string; text: string; team: string | null }[]; checked: number } {
  const written = new Map<string, string>();
  for (const [file, team] of o.writtenBy) written.set(file.replace(/\\/g, "/").toLowerCase(), team);
  const r = integrationCheck({ files: o.files, read: o.read, written });
  return { state: r.state, checked: r.checked, problems: r.problems.map((p: IntegrationProblem) => ({ file: p.file, text: p.text, team: p.owner })) };
}

// Fix tasks per team for the failed integration: one per team, never for the Manager itself.
export function fixAssignments(problems: { file: string; text: string; team: string | null }[]): { team: string; files: string[]; summary: string }[] {
  const by = new Map<string, { files: Set<string>; texts: string[] }>();
  for (const p of problems) {
    if (!p.team) continue;
    const e = by.get(p.team) ?? { files: new Set(), texts: [] };
    e.files.add(p.file);
    e.texts.push(p.text);
    by.set(p.team, e);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([team, e]) => ({ team, files: [...e.files].sort(), summary: e.texts.slice(0, 5).join(" ") }));
}
