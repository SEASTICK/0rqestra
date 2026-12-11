import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { UsageLine } from "./budget";
import type { Reasoning } from "./router";
import type { EngineMessage, ModelErrorKind } from "./standard";

// The run journal: everything a Tool Engine run needs to go on where it was after a restart, a run limit, a provider
// error or a pause, written after every step. What it keeps:
// - every agent: who it is, who started it, its model, its conversation so far (the AI company's carried reasoning
//   included, unchanged), and how it ended;
// - the tool calls that were started and not finished (written before the call runs), so a call that may have had an
//   effect is never run again on its own: the agent is told it was interrupted and checks first;
// - the files changed, the notes the agents shared, and the money, tokens, turns and time used.
//
// The run keeps its id, so the gateway's money limit for the run (run_id) counts what was spent before the restart.
// A turn that was in flight when the app stopped is the one thing lost: the gateway settles it, and it is asked again.
//
// The store is an interface: files on this computer now (FileJournalStore), a database table with the same shape
// when runs move to the cloud.

export const JOURNAL_VERSION = 1;

export type JournalAgentStatus = "working" | "done" | "blocked" | "failed" | "stopped" | "limit";

export interface JournalEnd {
  status: Exclude<JournalAgentStatus, "working">;
  summary: string;
  approved?: boolean;
  problems?: string[];
  failure?: { kind: ModelErrorKind; message: string };
}

export interface JournalAgent {
  id: string;
  name: string;
  role: string;
  kind: "lead" | "worker" | "reviewer";
  taskId: string;
  model: string;
  reasoning: Reasoning | null;
  parentId: string | null;
  title: string | null;
  instructions: string;
  write: boolean;
  delegate: boolean;
  areas: string[];
  messages: EngineMessage[];
  status: JournalAgentStatus;
  end?: JournalEnd;
  // Its parent has read its result (wait_for_agents): it is not handed back again.
  collected?: boolean;
  started?: number;
  delegatedModels: string[];
  reviewed?: boolean;
  // Tool calls started and not finished (ids), written before each call runs.
  pending: string[];
  // How many of the run's shared notes it has been given.
  notesSeen?: number;
}

export interface RunJournal {
  version: number;
  runId: string;
  goal: string;
  createdAt: number;
  updatedAt: number;
  // running: the run was going on (or the app stopped while it was); the rest are how it ended.
  status: "running" | "done" | "blocked" | "limit" | "stopped" | "failed";
  summary?: string;
  agents: JournalAgent[];
  agentCount: number;
  agentCap: number | null;
  files: { path: string; kind: "write" | "delete"; agent: string }[];
  notes: { agentId: string; name: string; text: string }[];
  unavailableFamilies: string[];
  usage: UsageLine[];
  budget: { turns: number; tokens: number; micros: number; elapsedMs: number };
}

export interface JournalStore {
  load(runId: string): Promise<RunJournal | null>;
  save(journal: RunJournal): Promise<void>;
}

const RUN_ID = /^[A-Za-z0-9-]{1,64}$/;

export function validRunId(id: unknown): id is string {
  return typeof id === "string" && RUN_ID.test(id);
}

// A journal read back is checked before it is used: a damaged or foreign file is never resumed.
export function parseJournal(raw: unknown): RunJournal | null {
  if (!raw || typeof raw !== "object") return null;
  const j = raw as Partial<RunJournal>;
  if (j.version !== JOURNAL_VERSION || !validRunId(j.runId) || typeof j.goal !== "string" || !Array.isArray(j.agents) || !j.budget) return null;
  const ids = new Set<string>();
  for (const a of j.agents) {
    if (!a || typeof a.id !== "string" || ids.has(a.id) || !Array.isArray(a.messages) || !Array.isArray(a.areas) || !Array.isArray(a.pending)) return null;
    if (a.parentId !== null && !ids.has(a.parentId)) return null;
    ids.add(a.id);
  }
  if (!j.agents.some((a) => a.kind === "lead" && a.parentId === null)) return null;
  return j as RunJournal;
}

// Journals as JSON files, one per run, written whole to a new file and then renamed over the old one, so a crash in
// the middle of a write leaves the previous step's journal.
export class FileJournalStore implements JournalStore {
  constructor(private readonly dir: string) {}

  private path(runId: string): string {
    if (!validRunId(runId)) throw new Error("Invalid run id.");
    return join(this.dir, `${runId}.json`);
  }

  async load(runId: string): Promise<RunJournal | null> {
    try {
      return parseJournal(JSON.parse(await readFile(this.path(runId), "utf8")));
    } catch {
      return null;
    }
  }

  async save(journal: RunJournal): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const target = this.path(journal.runId);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify(journal), { mode: 0o600 });
    await rename(temp, target);
  }
}

export class MemoryJournalStore implements JournalStore {
  readonly saved = new Map<string, string>();
  writes = 0;

  async load(runId: string): Promise<RunJournal | null> {
    const raw = this.saved.get(runId);
    return raw ? parseJournal(JSON.parse(raw)) : null;
  }

  async save(journal: RunJournal): Promise<void> {
    this.writes += 1;
    this.saved.set(journal.runId, JSON.stringify(journal));
  }
}

// What an agent is told about tool calls of its last step that did not finish before the run stopped.
export const INTERRUPTED = "Interrupted: Orqestra stopped while this call was running, so its effect is unknown. Check the current state (read the file, list the folder, check what the command would have changed) before you do it again.";
export const NOT_RUN = "Not run: Orqestra stopped before this call started. Call it again if it is still needed.";

// Mends an agent's conversation where it stopped: every tool call of its last step gets an answer, so the
// conversation is valid to send again, and nothing that may already have happened is done again without the agent
// knowing.
export function mendConversation(messages: EngineMessage[], pending: string[]): EngineMessage[] {
  const out = [...messages];
  let last = -1;
  for (let i = out.length - 1; i >= 0; i--) if (out[i]!.role === "assistant") { last = i; break; }
  if (last < 0) return out;
  const turn = out[last] as Extract<EngineMessage, { role: "assistant" }>;
  const answered = new Set(out.slice(last + 1).filter((m): m is Extract<EngineMessage, { role: "tool" }> => m.role === "tool").map((m) => m.toolCallId));
  const started = new Set(pending);
  for (const call of turn.toolCalls) {
    if (answered.has(call.id)) continue;
    out.push({ role: "tool", toolCallId: call.id, name: call.name, content: started.has(call.id) ? INTERRUPTED : NOT_RUN });
  }
  return out;
}
