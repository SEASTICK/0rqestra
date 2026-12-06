// The Live Sync wire protocol, version 1: JSON text frames over one WebSocket per app session.
//
// Client -> server
//   { type: "auth", token }                       first frame (and later, to hand over a renewed token)
//   { type: "join", projectId, since? }           subscribe to a shared project's channel
//   { type: "leave", projectId }
//   { type: "publish", projectId, event }         event: { kind, id, payload }, kinds below
//   { type: "ping" }                              application heartbeat, answered with "pong"
//
// Server -> client
//   { type: "ready", userId, epoch, expiresAt, features, environment }   (environment: "dev" | "commercial")
//                                                 features: what this server accepts beyond protocol 1's first
//                                                 form (FEATURES); a client sends optional fields only when listed
//   { type: "joined", projectId, role, epoch, seq, replayed }
//   { type: "state", projectId, agents, activity } after "joined": the latest agent.status per task and
//                                                 the recent activity events, so a client that joins or
//                                                 comes back sees the current work (phase 2)
//   { type: "resync", projectId }                 events may have been missed: reload state from Supabase
//   { type: "event", projectId, seq, event }      event also carries sender.userId and sentAt
//   { type: "ack", ref, projectId, seq }
//   { type: "revoked", projectId }                access to the project ended; the channel was left
//   { type: "error", code, message, ref?, projectId? }
//   { type: "pong" }
//
// Event kinds (phase 1 and 2). Only these fields are accepted; anything else is refused, so a client
// cannot use the channel to carry conversations, terminal output, model messages, file contents or
// secrets. The server adds sender.userId and sentAt.
//   live.test          { message }                               phase 1 test event
//   agent.status       { runId, taskId, agentId, agentName, role, status, title, summary, attempt, rev }
//                      + model?, provider?, family? (feature "agent.model"): what the agent runs on
//                      the current task of one agent; a higher rev replaces a lower one
//   activity           { action, runId, taskId?, agentName?, title }
//                      a task started, finished, failed or was blocked, or a run finished
//   checklist.changed  { itemId, version }                       re-read that checklist item from Supabase
//   bridge.message     { type, to, taskKey?, ref?, version, title, digest?, chain? }
//                      phase 8: a structured message between the agent teams of the project's members
//                      (status request, dependency, partial result, API contract, schema, shared types,
//                      decision, review result, conflict, handoff or review request). Delivered only to the
//                      members in "to" (never to the whole channel); never contents, chat or logs.
//
// The token is sent in the first frame, never in the URL, so it cannot end up in proxy or access logs.

export const PROTOCOL_VERSION = 1;
// Additions a client may use when the server lists them in "ready". Each one is optional for both sides, so an
// older client and an older server keep working with each other unchanged.
export const FEATURES = ["agent.model"] as const;
// The model families of the project view (apps/desktop/src/ui/project-tree.mjs), in their fixed order.
export const FAMILIES = ["claude", "openai", "gemini", "deepseek", "kimi", "mistral", "grok", "qwen", "llama", "copilot", "perplexity", "cohere"] as const;
export const MAX_MODEL_CHARS = 120;
export const LIVE_PATH = "/v1/live";
// Largest frame accepted; anything larger closes the connection (1009).
export const MAX_FRAME_BYTES = 16 * 1024;
export const MAX_TEST_MESSAGE_CHARS = 500;

export const CLOSE = {
  invalidSession: 4001,
  sessionExpired: 4002,
  identityChanged: 4003,
  authTimeout: 4008,
  tooManyErrors: 4009,
  authUnavailable: 1013,
} as const;

export type Role = "owner" | "member" | "viewer";

export interface TestEvent {
  kind: "live.test";
  id: string;
  payload: { message: string };
}

// The agent engine's task statuses (apps/desktop/src/main/team/runner.ts TaskStatus).
export const TASK_STATUSES = ["waiting", "working", "waiting_context", "reviewing", "done", "unverified", "failed", "blocked", "stopped"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const ACTIVITY_ACTIONS = ["run_started", "task_started", "task_done", "task_failed", "task_blocked", "task_stopped", "run_done", "run_failed", "run_stopped"] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export const MAX_TITLE_CHARS = 160;
export const MAX_SUMMARY_CHARS = 300;

export interface AgentStatusEvent {
  kind: "agent.status";
  id: string;
  payload: { runId: string; taskId: string; agentId: string; agentName: string; role: string; status: TaskStatus; title: string; summary: string; attempt: number; rev: number; model?: string; provider?: string; family?: string };
}
export interface ActivityEvent {
  kind: "activity";
  id: string;
  payload: { action: ActivityAction; runId: string; taskId?: string; agentName?: string; title: string };
}
export interface ChecklistChangedEvent {
  kind: "checklist.changed";
  id: string;
  payload: { itemId: string; version: number };
}
// Phase 8: structured cross-team messages (apps/desktop/src/main/teams/multiplayer/messages.ts).
export const BRIDGE_TYPES = ["status_request", "dependency", "partial_result", "api_contract", "schema", "shared_types", "decision", "review_result", "conflict", "handoff_request", "review_request"] as const;
export type BridgeType = (typeof BRIDGE_TYPES)[number];
export const MAX_BRIDGE_RECIPIENTS = 16;
export const MAX_BRIDGE_CHAIN = 3;
export interface BridgeMessageEvent {
  kind: "bridge.message";
  id: string;
  payload: { type: BridgeType; to: string[]; taskKey?: string; ref?: string; version: number; title: string; digest?: string; chain?: string[] };
}
export type LiveEvent = TestEvent | AgentStatusEvent | ActivityEvent | ChecklistChangedEvent | BridgeMessageEvent;
export type LiveEventKind = LiveEvent["kind"];

export interface Since {
  epoch: string;
  seq: number;
}

export type ClientMessage =
  | { type: "auth"; token: string }
  | { type: "join"; projectId: string; since?: Since }
  | { type: "leave"; projectId: string }
  | { type: "publish"; projectId: string; event: LiveEvent }
  | { type: "ping" };

export type ParseResult = { ok: true; message: ClientMessage } | { ok: false; reason: string; ref?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A Supabase access token is a JWT: three base64url parts.
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
// C0 controls and DEL, except tab and newline.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Obj, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));

function fail(reason: string, ref?: string): ParseResult {
  return ref ? { ok: false, reason, ref } : { ok: false, reason };
}

// Run, task and agent ids are the app's own short ids (letters, digits, "_" and "-").
const SHORT_ID = /^[A-Za-z0-9_-]{1,80}$/;
// A shared task's key (shared_tasks.key).
// A tool id of the app (providers and connections): lower-case letters, digits and "-".
const PROVIDER = /^[a-z][a-z0-9-]{0,39}$/;
const TASK_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

type FieldResult<T> = { value: T } | { reason: string };

// One line of text: trimmed, no control characters (no newlines or tabs either), at most max characters.
function text(v: unknown, name: string, max: number, required: boolean): FieldResult<string> {
  if (v === undefined && !required) return { value: "" };
  if (typeof v !== "string") return { reason: `${name} must be text` };
  const t = v.trim();
  if (required && !t) return { reason: `${name} is empty` };
  if ([...t].length > max) return { reason: `${name} is longer than ${max} characters` };
  if (CONTROL.test(t) || /[\n\t]/.test(t)) return { reason: `${name} contains control characters` };
  return { value: t };
}

function shortId(v: unknown, name: string): FieldResult<string> {
  return typeof v === "string" && SHORT_ID.test(v) ? { value: v } : { reason: `${name} is not a valid id` };
}

function int(v: unknown, name: string, min: number, max: number): FieldResult<number> {
  return Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max ? { value: v as number } : { reason: `${name} is out of range` };
}

// Collects the fields of a payload, stopping at the first one that is not valid.
function fields<T extends Record<string, unknown>>(checks: { [K in keyof T]: FieldResult<T[K]> }): { value: T } | { reason: string } {
  const out: Record<string, unknown> = {};
  for (const [k, r] of Object.entries(checks) as [string, FieldResult<unknown>][]) {
    if ("reason" in r) return { reason: r.reason };
    out[k] = r.value;
  }
  return { value: out as T };
}

type Parsed = { event: LiveEvent } | { reason: string };

function parsePayload(kind: string, id: string, p: Obj): Parsed {
  switch (kind) {
    case "live.test": {
      if (!onlyKeys(p, ["message"])) return { reason: "payload must be { message }" };
      const message = typeof p.message === "string" ? p.message.trim() : "";
      if (!message) return { reason: "message is empty" };
      if ([...message].length > MAX_TEST_MESSAGE_CHARS) return { reason: `message is longer than ${MAX_TEST_MESSAGE_CHARS} characters` };
      if (CONTROL.test(message)) return { reason: "message contains control characters" };
      return { event: { kind, id, payload: { message } } };
    }
    case "agent.status": {
      if (!onlyKeys(p, ["runId", "taskId", "agentId", "agentName", "role", "status", "title", "summary", "attempt", "rev", "model", "provider", "family"])) return { reason: "agent.status has unknown fields" };
      const r = fields<AgentStatusEvent["payload"]>({
        runId: shortId(p.runId, "runId"),
        taskId: shortId(p.taskId, "taskId"),
        agentId: shortId(p.agentId, "agentId"),
        agentName: text(p.agentName, "agentName", 48, true),
        role: text(p.role, "role", 40, true),
        status: (TASK_STATUSES as readonly unknown[]).includes(p.status) ? { value: p.status as TaskStatus } : { reason: "status is not a task status" },
        title: text(p.title, "title", MAX_TITLE_CHARS, true),
        summary: text(p.summary, "summary", MAX_SUMMARY_CHARS, false),
        attempt: int(p.attempt, "attempt", 0, 100),
        rev: int(p.rev, "rev", 0, Number.MAX_SAFE_INTEGER),
      });
      if ("reason" in r) return r;
      const payload: AgentStatusEvent["payload"] = r.value;
      if (p.model !== undefined) {
        const m = text(p.model, "model", MAX_MODEL_CHARS, true);
        if ("reason" in m) return m;
        payload.model = m.value;
      }
      if (p.provider !== undefined) {
        if (typeof p.provider !== "string" || !PROVIDER.test(p.provider)) return { reason: "provider is not a valid tool id" };
        payload.provider = p.provider;
      }
      if (p.family !== undefined) {
        if (!(FAMILIES as readonly unknown[]).includes(p.family)) return { reason: "family is not a known family" };
        payload.family = p.family as string;
      }
      return { event: { kind, id, payload } };
    }
    case "activity": {
      if (!onlyKeys(p, ["action", "runId", "taskId", "agentName", "title"])) return { reason: "activity has unknown fields" };
      if (!(ACTIVITY_ACTIONS as readonly unknown[]).includes(p.action)) return { reason: "action is not an activity" };
      const r = fields<{ runId: string; title: string }>({ runId: shortId(p.runId, "runId"), title: text(p.title, "title", MAX_TITLE_CHARS, true) });
      if ("reason" in r) return r;
      const payload: ActivityEvent["payload"] = { action: p.action as ActivityAction, ...r.value };
      if (p.taskId !== undefined) {
        const t = shortId(p.taskId, "taskId");
        if ("reason" in t) return t;
        payload.taskId = t.value;
      }
      if (p.agentName !== undefined) {
        const a = text(p.agentName, "agentName", 48, true);
        if ("reason" in a) return a;
        payload.agentName = a.value;
      }
      return { event: { kind, id, payload } };
    }
    case "checklist.changed": {
      if (!onlyKeys(p, ["itemId", "version"])) return { reason: "checklist.changed has unknown fields" };
      if (!isUuid(p.itemId)) return { reason: "itemId must be a UUID" };
      const v = int(p.version, "version", 1, 2_147_483_647);
      if ("reason" in v) return v;
      return { event: { kind, id, payload: { itemId: p.itemId, version: v.value } } };
    }
    case "bridge.message": {
      if (!onlyKeys(p, ["type", "to", "taskKey", "ref", "version", "title", "digest", "chain"])) return { reason: "bridge.message has unknown fields" };
      if (!(BRIDGE_TYPES as readonly unknown[]).includes(p.type)) return { reason: "type is not a bridge message type" };
      if (!Array.isArray(p.to) || p.to.length < 1 || p.to.length > MAX_BRIDGE_RECIPIENTS || !p.to.every(isUuid) || new Set(p.to).size !== p.to.length) return { reason: "to must list 1 to 16 member ids" };
      const r = fields<{ version: number; title: string }>({ version: int(p.version, "version", 0, 2_147_483_647), title: text(p.title, "title", MAX_TITLE_CHARS, true) });
      if ("reason" in r) return r;
      const payload: BridgeMessageEvent["payload"] = { type: p.type as BridgeType, to: [...(p.to as string[])], ...r.value };
      for (const k of ["taskKey", "ref"] as const) {
        if (p[k] === undefined) continue;
        if (typeof p[k] !== "string" || !TASK_KEY.test(p[k])) return { reason: `${k} is not a task key` };
        payload[k] = p[k];
      }
      if (p.digest !== undefined) {
        if (typeof p.digest !== "string" || !/^[0-9a-f]{16,64}$/.test(p.digest)) return { reason: "digest must be a hex digest" };
        payload.digest = p.digest;
      }
      if (p.chain !== undefined) {
        if (!Array.isArray(p.chain) || p.chain.length > MAX_BRIDGE_CHAIN || !p.chain.every(isUuid)) return { reason: "chain must list at most 3 member ids" };
        payload.chain = [...(p.chain as string[])];
      }
      return { event: { kind, id, payload } };
    }
    default:
      return { reason: "unknown event kind" };
  }
}

function parseEvent(raw: unknown): { event: LiveEvent } | { reason: string; ref?: string } {
  if (!isObj(raw)) return { reason: "event must be an object" };
  const ref = isUuid(raw.id) ? raw.id : undefined;
  const withRef = (reason: string) => (ref ? { reason, ref } : { reason });
  if (!onlyKeys(raw, ["kind", "id", "payload"])) return withRef("event has unknown fields");
  if (typeof raw.kind !== "string") return withRef("unknown event kind");
  if (!ref) return { reason: "event id must be a UUID" };
  if (!isObj(raw.payload)) return withRef("payload must be an object");
  const parsed = parsePayload(raw.kind, ref, raw.payload);
  return "reason" in parsed ? withRef(parsed.reason) : parsed;
}

export function parseClientMessage(raw: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return fail("not JSON");
  }
  if (!isObj(data) || typeof data.type !== "string") return fail("missing type");
  switch (data.type) {
    case "auth": {
      if (!onlyKeys(data, ["type", "token"])) return fail("auth has unknown fields");
      if (typeof data.token !== "string" || data.token.length > 8192 || !JWT.test(data.token)) return fail("token is not a session token");
      return { ok: true, message: { type: "auth", token: data.token } };
    }
    case "join": {
      if (!onlyKeys(data, ["type", "projectId", "since"])) return fail("join has unknown fields");
      if (!isUuid(data.projectId)) return fail("projectId must be a UUID");
      if (data.since === undefined || data.since === null) return { ok: true, message: { type: "join", projectId: data.projectId } };
      const s = data.since;
      if (!isObj(s) || !onlyKeys(s, ["epoch", "seq"]) || typeof s.epoch !== "string" || s.epoch.length > 64 || !Number.isSafeInteger(s.seq) || (s.seq as number) < 0) {
        return fail("since must be { epoch, seq }");
      }
      return { ok: true, message: { type: "join", projectId: data.projectId, since: { epoch: s.epoch, seq: s.seq as number } } };
    }
    case "leave": {
      if (!onlyKeys(data, ["type", "projectId"])) return fail("leave has unknown fields");
      if (!isUuid(data.projectId)) return fail("projectId must be a UUID");
      return { ok: true, message: { type: "leave", projectId: data.projectId } };
    }
    case "publish": {
      const ref = isObj(data.event) && isUuid(data.event.id) ? data.event.id : undefined;
      if (!onlyKeys(data, ["type", "projectId", "event"])) return fail("publish has unknown fields", ref);
      if (!isUuid(data.projectId)) return fail("projectId must be a UUID", ref);
      const parsed = parseEvent(data.event);
      if ("reason" in parsed) return fail(parsed.reason, parsed.ref);
      return { ok: true, message: { type: "publish", projectId: data.projectId, event: parsed.event } };
    }
    case "ping":
      return { ok: true, message: { type: "ping" } };
    default:
      return fail("unknown type");
  }
}

// Which roles may publish which event kinds. Everyone in the project (owner, editor, viewer) may
// receive. Publishing follows the existing model (supabase/migrations/…_project_roles.sql): a viewer
// sees the project but cannot change it, so live work events are for owners and editors only.
// A viewer may only ask other teams for their status (phase 8); everything else is for owners and editors.
export function canPublish(role: Role, kind: LiveEventKind, bridgeType?: BridgeType): boolean {
  switch (kind) {
    case "live.test":
    case "agent.status":
    case "activity":
    case "checklist.changed":
      return role === "owner" || role === "member";
    case "bridge.message":
      return role === "owner" || role === "member" || bridgeType === "status_request";
  }
}

// Who receives an event: everyone in the channel, except phase 8 bridge messages, which only their addressees get.
export function visibleTo(event: LiveEvent, userId: string): boolean {
  return event.kind !== "bridge.message" || event.payload.to.includes(userId);
}
