// Account sync, the part both halves of the app share: turning the window's projects into sync items (one per
// project, conversation and message) and back. No Node or Electron here: the window uses it too (it is bundled
// by scripts/build-ui.mjs).
//
// A project in the window keeps its open conversation in `messages` and the others in `chats[].messages`
// (ui/chats.mjs). As items:
//   "<project>"                    the project without its conversations (name, team, memory, settings)
//   "<project>/<chat>"             a conversation's title
//   "<project>/<chat>/<message>"   one message, with its place in the conversation (`seq`)

export type SyncKind = "project" | "chat" | "message";

export interface SyncItem {
  id: string;
  kind: SyncKind;
  body: Record<string, unknown>;
}

export interface RemoteItem {
  id: string;
  kind: SyncKind;
  body: Record<string, unknown> | null;
  deleted: boolean;
  at: number;
  rev: number;
}

export interface SyncChange {
  id: string;
  kind: SyncKind;
  at: number;
  // The item's revision this device last agreed with the server (0: none). A change on top of the latest
  // revision applies whatever the clock says; see sync_push.
  base: number;
  body?: Record<string, unknown>;
  deleted?: true;
}

type Json = Record<string, unknown>;
interface ChatEntry {
  id: string;
  title?: string;
  named?: boolean;
  updatedAt?: number;
  messages?: Json[];
}
export interface WindowProject extends Json {
  id: string;
  name: string;
  messages: Json[];
  chats?: ChatEntry[];
  chatId?: string;
}

// The same rule as the server (sync_push): letters, digits and _ . : - in each part, and no part of only dots.
const SEGMENT = /^[A-Za-z0-9_.:-]{1,100}$/;
export const validSegment = (s: unknown): s is string => typeof s === "string" && SEGMENT.test(s) && !/^\.+$/.test(s);

// The server's size limits (private.sync_limit). An item over its limit stays on this device.
export const MAX_BYTES: Record<SyncKind, number> = { project: 1_048_576, chat: 16_384, message: 524_288 };
export const MAX_CHANGES_PER_PUSH = 500;

const encoder = new TextEncoder();
export const sizeOf = (body: unknown): number => encoder.encode(JSON.stringify(body)).length;

// A message still being written is synced when it is finished, not at every word.
export function settled(message: Json): boolean {
  if (message.kind === "assistant" && message.status === "streaming") return false;
  const planning = message.planning as { status?: unknown } | undefined;
  if (planning && planning.status === "running") return false;
  return true;
}

// The project "My first project" that every new install starts with, still untouched. It is not synced, so a
// second device does not add a second empty one to the account.
export function untouchedStarter(project: WindowProject): boolean {
  if (project.name !== "My first project" || project.sharedProjectId) return false;
  if (project.messages.length) return false;
  return !(project.chats ?? []).some((c) => (c.messages?.length ?? 0) > 0);
}

// Conversations of a project with their messages, the open one included.
function conversations(project: WindowProject): ChatEntry[] {
  const open = project.chatId ?? "c0";
  const chats = Array.isArray(project.chats) && project.chats.length ? project.chats : [{ id: open, title: "Chat" }];
  const list = chats.map((c) => (c.id === open ? { ...c, messages: project.messages } : c));
  if (!list.some((c) => c.id === open)) list.push({ id: open, title: "Chat", messages: project.messages });
  return list;
}

export interface Flattened {
  items: Map<string, SyncItem>;
  // Items that cannot be synced (an id the server refuses, or too large), by id, with the reason.
  skipped: { id: string; reason: "id" | "size" }[];
  // Messages still being written: their ids, so they are neither pushed nor deleted yet.
  unsettled: Set<string>;
}

export function flatten(projects: readonly WindowProject[]): Flattened {
  const items = new Map<string, SyncItem>();
  const skipped: Flattened["skipped"] = [];
  const unsettled = new Set<string>();
  const add = (item: SyncItem) => {
    if (sizeOf(item.body) > MAX_BYTES[item.kind]) skipped.push({ id: item.id, reason: "size" });
    else items.set(item.id, item);
  };
  for (const project of projects) {
    if (!validSegment(project.id)) {
      skipped.push({ id: String(project.id), reason: "id" });
      continue;
    }
    if (untouchedStarter(project)) continue;
    const rest: Json = { ...project };
    delete rest.messages;
    delete rest.chats;
    delete rest.chatId;
    add({ id: project.id, kind: "project", body: rest });
    for (const chat of conversations(project)) {
      if (!validSegment(chat.id)) {
        skipped.push({ id: `${project.id}/${String(chat.id)}`, reason: "id" });
        continue;
      }
      const chatId = `${project.id}/${chat.id}`;
      const messages = chat.messages ?? [];
      // An empty conversation is not synced (the window keeps one open "New chat" in every project).
      if (!messages.length && !chat.named) continue;
      add({ id: chatId, kind: "chat", body: { title: chat.title ?? "Chat", ...(chat.named ? { named: true } : {}), ...(typeof chat.updatedAt === "number" ? { updatedAt: chat.updatedAt } : {}) } });
      messages.forEach((message, seq) => {
        const id = `${chatId}/${String(message.id)}`;
        if (!validSegment(message.id)) {
          skipped.push({ id, reason: "id" });
          return;
        }
        if (!settled(message)) {
          unsettled.add(id);
          return;
        }
        add({ id, kind: "message", body: { ...message, seq } });
      });
    }
  }
  return { items, skipped, unsettled };
}

// What the device last agreed with the server, per item: its kind and a hash of its body (the bodies
// themselves are in the window's own storage; keeping them twice is not needed to see what changed).
export interface BaseEntry {
  kind: SyncKind;
  hash: string;
  // The item's revision on the server (missing in state saved before revisions were kept).
  rev?: number;
}

// What changed between the items last agreed with the server (`base`) and the window's items now. An item
// missing now was deleted here, unless it is a message still being written (it was rewritten, not removed) or
// it lives inside something deleted in the same change (the server deletes those along with it).
export function diff(base: ReadonlyMap<string, BaseEntry>, now: Flattened, at: number, hash: (body: unknown) => string): SyncChange[] {
  const changes: SyncChange[] = [];
  for (const [id, item] of now.items) {
    const before = base.get(id);
    if (!before || before.hash !== hash(item.body)) changes.push({ id, kind: item.kind, at, base: before?.rev ?? 0, body: item.body });
  }
  const skipped = new Set(now.skipped.map((s) => s.id));
  const deleted: string[] = [];
  for (const [id, item] of base) {
    if (now.items.has(id) || now.unsettled.has(id) || skipped.has(id)) continue;
    if (deleted.some((d) => id.startsWith(`${d}/`))) continue;
    deleted.push(id);
    changes.push({ id, kind: item.kind, at, base: item.rev ?? 0, deleted: true });
  }
  // Projects first, then conversations, then messages, as the server expects parents before children.
  const order: Record<SyncKind, number> = { project: 0, chat: 1, message: 2 };
  return changes.sort((a, b) => order[a.kind] - order[b.kind] || a.id.localeCompare(b.id));
}

// The first sync of a device into an account takes the account's copy of an item both have. For a project
// both have (in practice "general", which every install starts with), the project memory of both is kept.
export function mergeMemory(remote: Record<string, unknown>, local: Record<string, unknown>): Record<string, unknown> {
  const mine = Array.isArray(local.memory) ? local.memory : [];
  if (!mine.length) return remote;
  const theirs = Array.isArray(remote.memory) ? remote.memory : [];
  const key = (m: unknown) => (m && typeof m === "object" && "text" in m ? String((m as Json).text) : JSON.stringify(m));
  const seen = new Set(theirs.map(key));
  const extra = mine.filter((m) => !seen.has(key(m)));
  return extra.length ? { ...remote, memory: [...theirs, ...extra] } : remote;
}

// Applies items from the server to the window's projects. Deleted items are removed; new and changed ones are
// put in place. The open conversation stays open (if it still exists), and messages keep their order (`seq`,
// then the id for two devices that added one at the same place).
export function applyItems(projects: readonly WindowProject[], remote: readonly RemoteItem[]): WindowProject[] {
  if (!remote.length) return projects as WindowProject[];
  const byProject = new Map<string, RemoteItem[]>();
  for (const item of remote) {
    const projectId = item.id.split("/")[0]!;
    byProject.set(projectId, [...(byProject.get(projectId) ?? []), item]);
  }
  let out = [...projects];
  for (const [projectId, items] of byProject) {
    const own = items.find((i) => i.id === projectId);
    const index = out.findIndex((p) => p.id === projectId);
    if (own?.deleted) {
      if (index >= 0 && projectId !== "general") out.splice(index, 1);
      else if (index >= 0) out[index] = { ...out[index]!, messages: [], chats: [{ id: "c0", title: "New chat" }], chatId: "c0" };
      continue;
    }
    let project: WindowProject | null = index >= 0 ? out[index]! : null;
    if (!project) {
      if (!own?.body) continue; // Conversations of a project this window does not have yet arrive with it.
      project = { ...(own.body as Json), id: projectId, name: String(own.body.name ?? "Project"), messages: [], chats: [], chatId: "" } as WindowProject;
    } else if (own?.body) {
      project = { ...project, ...(own.body as Json), id: projectId, messages: project.messages, chats: project.chats, chatId: project.chatId } as WindowProject;
    }
    const chats = new Map<string, ChatEntry>(conversations(project).map((c) => [c.id, { ...c, messages: [...(c.messages ?? [])] }]));
    if (!project.chatId) chats.clear();
    for (const item of items) {
      const parts = item.id.split("/");
      if (item.kind === "chat") {
        const chatId = parts[1]!;
        if (item.deleted) chats.delete(chatId);
        else {
          const current = chats.get(chatId);
          chats.set(chatId, { ...(current ?? { messages: [] }), id: chatId, title: String(item.body?.title ?? current?.title ?? "Chat"), ...(item.body?.named ? { named: true } : {}), ...(typeof item.body?.updatedAt === "number" ? { updatedAt: item.body.updatedAt } : {}) });
        }
      } else if (item.kind === "message") {
        const [, chatId, messageId] = parts as [string, string, string];
        const chat = chats.get(chatId) ?? (item.deleted ? null : { id: chatId, title: "Chat", messages: [] });
        if (!chat) continue;
        const messages = (chat.messages ?? []).filter((m) => String(m.id) !== messageId);
        if (!item.deleted && item.body) messages.push(item.body);
        chat.messages = sortMessages(messages);
        chats.set(chatId, chat);
      }
    }
    const list = [...chats.values()];
    const open = project.chatId && chats.has(project.chatId) ? project.chatId : (list.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]?.id ?? "c0");
    const openChat = chats.get(open);
    const next: WindowProject = {
      ...project,
      chatId: open,
      messages: (openChat?.messages ?? []).map(stripSeq),
      chats: list.length
        ? list.map((c) => (c.id === open ? { id: c.id, title: c.title ?? "Chat", ...(c.named ? { named: true } : {}), ...(typeof c.updatedAt === "number" ? { updatedAt: c.updatedAt } : {}) } : { ...c, messages: (c.messages ?? []).map(stripSeq) }))
        : [{ id: open, title: "New chat" }],
    };
    if (index >= 0) out[index] = next;
    else out = [...out, next];
  }
  return out;
}

// Messages from the server carry their place as `seq`; the window does not keep it, but a message the window
// already had keeps its place when it has none.
function sortMessages(messages: Json[]): Json[] {
  return messages
    .map((m, i) => ({ m, key: typeof m.seq === "number" ? m.seq : i }))
    .sort((a, b) => a.key - b.key || String(a.m.id).localeCompare(String(b.m.id)))
    .map((x) => x.m);
}

function stripSeq(message: Json): Json {
  if (!("seq" in message)) return message;
  const rest = { ...message };
  delete rest.seq;
  return rest;
}
