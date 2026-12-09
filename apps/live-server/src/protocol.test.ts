import { describe, expect, it } from "vitest";
import { canPublish, parseClientMessage } from "./protocol.js";
import { ReplayBuffer } from "./replay.js";
import { redact } from "./log.js";

const P = "11111111-1111-4111-8111-111111111111";
const ID = "99999999-9999-4999-8999-999999999999";

describe("protocol", () => {
  it("accepts the minimal test event and trims its message", () => {
    expect(parseClientMessage(JSON.stringify({ type: "publish", projectId: P, event: { kind: "live.test", id: ID, payload: { message: "  hi  " } } }))).toEqual({
      ok: true,
      message: { type: "publish", projectId: P, event: { kind: "live.test", id: ID, payload: { message: "hi" } } },
    });
  });

  it("keeps the event id as ref on a refused event, so the sender can match the error", () => {
    expect(parseClientMessage(JSON.stringify({ type: "publish", projectId: P, event: { kind: "live.test", id: ID, payload: { message: "" } } }))).toMatchObject({ ok: false, ref: ID });
  });

  it("refuses tokens that are not JWT-shaped, and unknown fields", () => {
    expect(parseClientMessage(JSON.stringify({ type: "auth", token: "hello world" })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: "auth", token: "a.b.c", userId: "me" })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ type: "join", projectId: P, since: { epoch: "e", seq: -1 } })).ok).toBe(false);
  });

  it("lets owners and editors publish, viewers only receive", () => {
    expect(canPublish("owner", "live.test")).toBe(true);
    expect(canPublish("member", "live.test")).toBe(true);
    expect(canPublish("viewer", "live.test")).toBe(false);
  });
});

describe("replay buffer", () => {
  it("replays what it holds and asks for a resync when the gap is older than its history", () => {
    let now = 0;
    const b = new ReplayBuffer<{ id: string }>(3, 1000, () => now);
    for (let i = 1; i <= 5; i++) b.append(P, { id: String(i) });
    expect(b.since(P, 2)).toEqual({ kind: "replay", events: [3, 4, 5].map((seq) => ({ seq, at: 0, event: { id: String(seq) } })) });
    expect(b.since(P, 1)).toEqual({ kind: "resync" });
    expect(b.since(P, 5)).toEqual({ kind: "replay", events: [] });
    expect(b.since(P, 9)).toEqual({ kind: "resync" });
    now = 5000;
    expect(b.since(P, 4)).toEqual({ kind: "resync" });
  });
});

describe("log redaction", () => {
  it("removes secret fields and JWT-like strings", () => {
    expect(redact({ token: "x", error: "bad aaaaaaaaaaaa.bbbbbbbbbbbb.cccccccccccc here", user: "u" })).toEqual({ token: "[redacted]", error: "bad [redacted] here", user: "u" });
  });
});

describe("protocol, phase 2 events", () => {
  const status = { runId: "run_1", taskId: "t1", agentId: "builder-1", agentName: "Builder", role: "Builder", status: "working", title: "Add login", summary: "Form and session", attempt: 1, rev: 1700000000000 };
  const pub = (kind: string, payload: unknown) => parseClientMessage(JSON.stringify({ type: "publish", projectId: P, event: { kind, id: ID, payload } }));

  it("accepts agent status, activity and checklist changes with only the allowed fields", () => {
    expect(pub("agent.status", status)).toMatchObject({ ok: true, message: { event: { kind: "agent.status", id: ID, payload: status } } });
    expect(pub("activity", { action: "task_done", runId: "run_1", taskId: "t1", agentName: "Builder", title: "Add login" })).toMatchObject({ ok: true });
    expect(pub("activity", { action: "run_started", runId: "run_1", title: "Add login" })).toMatchObject({ ok: true });
    expect(pub("checklist.changed", { itemId: ID, version: 3 })).toMatchObject({ ok: true, message: { event: { payload: { itemId: ID, version: 3 } } } });
  });

  it("accepts the optional model, tool and family of an agent, and refuses them when malformed", () => {
    const withModel = { ...status, model: "claude-sonnet-5-5", provider: "orqestra-ai", family: "claude" };
    expect(pub("agent.status", withModel)).toMatchObject({ ok: true, message: { event: { payload: withModel } } });
    // Older clients send none of them, and that stays valid.
    expect(pub("agent.status", status)).toMatchObject({ ok: true });
    expect(pub("agent.status", { ...status, model: "x".repeat(121) })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, model: "a\nb" })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, model: "" })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, provider: "../bin" })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, family: "others" })).toMatchObject({ ok: false });
  });

  it("refuses any field that could carry output, conversations or file contents", () => {
    for (const extra of ["output", "text", "prompt", "files", "diff", "token"]) {
      expect(pub("agent.status", { ...status, [extra]: "x" })).toMatchObject({ ok: false, ref: ID });
      expect(pub("activity", { action: "task_done", runId: "r", title: "t", [extra]: "x" })).toMatchObject({ ok: false, ref: ID });
    }
    expect(pub("checklist.changed", { itemId: ID, version: 2, title: "secret" })).toMatchObject({ ok: false });
  });

  it("refuses multi-line or overlong text, unknown statuses and bad ids", () => {
    expect(pub("agent.status", { ...status, title: "line one\nline two" })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, summary: "x".repeat(301) })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, title: "x".repeat(161) })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, status: "thinking" })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, runId: "../etc" })).toMatchObject({ ok: false });
    expect(pub("agent.status", { ...status, rev: -1 })).toMatchObject({ ok: false });
    expect(pub("activity", { action: "deleted_everything", runId: "r", title: "t" })).toMatchObject({ ok: false });
    expect(pub("checklist.changed", { itemId: "nope", version: 1 })).toMatchObject({ ok: false });
    expect(pub("checklist.changed", { itemId: ID, version: 0 })).toMatchObject({ ok: false });
    expect(pub("agent.chat", { message: "hi" })).toMatchObject({ ok: false });
  });

  it("lets owners and editors publish work events, viewers only receive", () => {
    for (const kind of ["agent.status", "activity", "checklist.changed"] as const) {
      expect(canPublish("owner", kind)).toBe(true);
      expect(canPublish("member", kind)).toBe(true);
      expect(canPublish("viewer", kind)).toBe(false);
    }
  });
});
