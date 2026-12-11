import { describe, expect, it } from "vitest";
import { applyItems, diff, flatten, type BaseEntry, type RemoteItem, type WindowProject } from "./sync-items";

const hash = (body: unknown) => JSON.stringify(body);
const project = (over: Partial<WindowProject> = {}): WindowProject => ({ id: "p1", name: "Garden", graph: { nodes: [] }, messages: [{ id: "m1", role: "user", text: "hi" }], chats: [{ id: "c0", title: "Chat" }], chatId: "c0", ...over });
const baseOf = (projects: WindowProject[]) => new Map<string, BaseEntry>([...flatten(projects).items].map(([id, i]) => [id, { kind: i.kind, hash: hash(i.body) }]));

describe("sync items", () => {
  it("turns a project into project, chat and message items", () => {
    const f = flatten([project()]);
    expect([...f.items.keys()]).toEqual(["p1", "p1/c0", "p1/c0/m1"]);
    expect(f.items.get("p1")!.body).not.toHaveProperty("messages");
    expect(f.items.get("p1/c0/m1")!.body).toMatchObject({ seq: 0 });
  });

  it("leaves out the untouched starter project, empty chats, bad ids and messages still being written", () => {
    const f = flatten([
      { id: "s", name: "My first project", graph: { nodes: [{ id: "manager" }], edges: [] }, messages: [], chats: [{ id: "c0", title: "New chat" }], chatId: "c0" },
      project({ id: "../x" }),
      project({ id: "p2", messages: [{ id: "m1", kind: "assistant", status: "streaming", text: "" }] }),
    ]);
    expect([...f.items.keys()]).toEqual(["p2", "p2/c0"]);
    expect(f.skipped).toEqual([{ id: "../x", reason: "id" }]);
    expect([...f.unsettled]).toEqual(["p2/c0/m1"]);
  });

  it("sends only what changed and deletes a removed project once", () => {
    const before = [project(), project({ id: "p2" })];
    const base = baseOf(before);
    const changes = diff(base, flatten([project({ name: "Renamed" })]), 5, hash);
    expect(changes.map((c) => [c.id, c.deleted ? "delete" : "upsert"])).toEqual([["p1", "upsert"], ["p2", "delete"]]);
  });

  it("does not delete a message that is being rewritten", () => {
    const base = baseOf([project()]);
    const changes = diff(base, flatten([project({ messages: [{ id: "m1", kind: "assistant", status: "streaming" }] })]), 5, hash);
    expect(changes).toEqual([]);
  });

  it("merges items from another device and keeps the open chat", () => {
    const remote: RemoteItem[] = [
      { id: "p1/c1", kind: "chat", body: { title: "Other", updatedAt: 9 }, deleted: false, at: 1, rev: 1 },
      { id: "p1/c1/m5", kind: "message", body: { id: "m5", role: "user", text: "yo", seq: 0 }, deleted: false, at: 1, rev: 2 },
      { id: "p1/c0/m2", kind: "message", body: { id: "m2", role: "assistant", text: "ok", seq: 1 }, deleted: false, at: 1, rev: 3 },
      { id: "p9", kind: "project", body: { name: "New", graph: { nodes: [] } }, deleted: false, at: 1, rev: 4 },
    ];
    const out = applyItems([project()], remote);
    const p1 = out.find((p) => p.id === "p1")!;
    expect(p1.chatId).toBe("c0");
    expect(p1.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(p1.messages[1]).not.toHaveProperty("seq");
    expect(p1.chats!.find((c) => c.id === "c1")!.messages!.map((m) => m.id)).toEqual(["m5"]);
    expect(out.map((p) => p.name)).toEqual(["Garden", "New"]);
  });

  it("removes a deleted project but only empties Ask anything", () => {
    const general = project({ id: "general", name: "Ask anything" });
    const out = applyItems([project(), general], [
      { id: "p1", kind: "project", body: null, deleted: true, at: 1, rev: 1 },
      { id: "general", kind: "project", body: null, deleted: true, at: 1, rev: 2 },
    ]);
    expect(out.map((p) => p.id)).toEqual(["general"]);
    expect(out[0]!.messages).toEqual([]);
  });
});
