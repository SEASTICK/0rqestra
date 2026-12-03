import fs from "node:fs";
import path from "node:path";

// Automatic project joining (Universal Workspace). When the invited person presses Accept & Join
// Project, 0rqestra does the rest without asking for a folder, repository, branch or server:
//
//   membership  accept the invitation (idempotent) and confirm the membership and role on the server
//   workspace   read how the project keeps its files (a GitHub repository, or files in 0rqestra only)
//   provision   reuse this computer's valid copy, else clone it into the folder for repositories
//               (shared-checkout.ts: an existing clone is used as it is, never reset or overwritten)
//   open        the window adds the project with the person's own Manager and agent tree and opens it
//
// A join waits instead of failing when a sign-in is missing (0rqestra or GitHub) and resumes by itself
// once the sign-in is there. Nothing is made for the project on this computer until its workspace is
// ready: a failed connection leaves no empty project, link or folder behind. Joins are kept in a small
// file, so a join that waited for a sign-in, or was interrupted by quitting, resumes after a restart.

export type JoinState = "working" | "needs_sign_in" | "needs_github" | "failed" | "joined";
export type JoinStep = "membership" | "workspace" | "provision" | "open";

export interface JoinRecord {
  // The invitation id (the join's key).
  inviteId: string;
  // Known once the invitation was accepted.
  sharedProjectId: string | null;
  projectName: string;
  state: JoinState;
  step: JoinStep;
  // What is happening or what is needed, in words for the person.
  message: string;
  // Whether Retry can help (false for a withdrawn invitation).
  retryable: boolean;
  role: "owner" | "member" | "viewer" | null;
  localProjectId: string | null;
  workspace: { kind: "github" | "files" | "managed" | "remote"; path: string | null; reused: boolean } | null;
  // The account the join belongs to (another account on this computer does not see or resume it).
  userId: string | null;
  startedAt: string;
  updatedAt: string;
}

export type JoinView = Omit<JoinRecord, "userId">;

const KEY = /^[0-9a-f-]{36}$/i;
const STATES: JoinState[] = ["working", "needs_sign_in", "needs_github", "failed", "joined"];
const STEPS: JoinStep[] = ["membership", "workspace", "provision", "open"];

function parse(raw: unknown): JoinRecord | null {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (typeof v.inviteId !== "string" || !KEY.test(v.inviteId)) return null;
  if (!STATES.includes(v.state as JoinState) || !STEPS.includes(v.step as JoinStep)) return null;
  const ws = v.workspace as Record<string, unknown> | null | undefined;
  return {
    inviteId: v.inviteId,
    sharedProjectId: typeof v.sharedProjectId === "string" && KEY.test(v.sharedProjectId) ? v.sharedProjectId : null,
    projectName: typeof v.projectName === "string" ? v.projectName.slice(0, 80) : "Shared project",
    state: v.state as JoinState,
    step: v.step as JoinStep,
    message: typeof v.message === "string" ? v.message.slice(0, 600) : "",
    retryable: v.retryable !== false,
    role: v.role === "owner" || v.role === "member" || v.role === "viewer" ? v.role : null,
    localProjectId: typeof v.localProjectId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v.localProjectId) ? v.localProjectId : null,
    workspace: ws && (ws.kind === "github" || ws.kind === "files" || ws.kind === "managed" || ws.kind === "remote") ? { kind: ws.kind, path: typeof ws.path === "string" ? ws.path : null, reused: ws.reused === true } : null,
    userId: typeof v.userId === "string" ? v.userId : null,
    startedAt: typeof v.startedAt === "string" ? v.startedAt : new Date(0).toISOString(),
    updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date(0).toISOString(),
  };
}

// The joins on this computer: in a file next to the Teams links, or in memory (tests without a file).
export class JoinStore {
  private memory: JoinRecord[] = [];

  constructor(private readonly file: string | null) {}

  all(): JoinRecord[] {
    if (!this.file) return this.memory.map((r) => ({ ...r }));
    try {
      const v = JSON.parse(fs.readFileSync(this.file, "utf8")) as { joins?: unknown };
      return Array.isArray(v.joins) ? v.joins.map(parse).filter((r): r is JoinRecord => r !== null) : [];
    } catch {
      return [];
    }
  }

  private write(list: JoinRecord[]): void {
    if (!this.file) {
      this.memory = list.map((r) => ({ ...r }));
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, joins: list }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get(inviteId: string): JoinRecord | null {
    return this.all().find((r) => r.inviteId === inviteId) ?? null;
  }

  put(record: JoinRecord): JoinRecord {
    const next = { ...record, updatedAt: new Date().toISOString() };
    this.write([...this.all().filter((r) => r.inviteId !== record.inviteId), next].slice(-50));
    return next;
  }

  remove(inviteId: string): void {
    const all = this.all();
    if (all.some((r) => r.inviteId === inviteId)) this.write(all.filter((r) => r.inviteId !== inviteId));
  }
}

// Whether a failed clone needs a GitHub sign-in (or access) rather than a plain retry. The texts come
// from gitProblem (shared-checkout.ts).
export function needsGithub(problem: string): boolean {
  return /could not sign in to GitHub|was not found with your GitHub sign-in/i.test(problem);
}

export function joinView(r: JoinRecord): JoinView {
  const { userId: _userId, ...view } = r;
  void _userId;
  return view;
}
