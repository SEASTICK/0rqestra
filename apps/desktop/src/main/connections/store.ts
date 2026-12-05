import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CATALOG, findMethod, type CatalogMethod, type Wire } from "./catalog";
import { checkBaseUrl, discoverModels, isLocalUrl, MODEL_ID, OpenAICompatibleAdapter, type Endpoint, type FetchLike } from "./openai-compatible";
import { isConnectionId, PROVIDER_IDS, type ConnectionAdapters, type ConnectionId, type ConnectionRole, type ProviderAdapter, type ProviderId, type ProviderStatus } from "../providers/types";
import { systemFetch } from "../net/system-fetch";

// The connections the user added under Add AI, kept in the app's own folder on this computer.
//
// Stable ids: the subscription tools keep the ids agents were saved with before connections existed ("claude",
// "codex", "gemini"), so no saved agent, backup or Manager choice has to change; added connections get
// "conn_" and 16 random hex characters, which never change when the connection is edited.
//
// Keys: encrypted with the operating system's key store (Electron safeStorage) in a file of their own, never
// in connections.json, never sent to the window (it only learns whether a key is set), never logged, and never
// in a project or in Supabase. Without a key store, keys are refused (a local model without a key still works).

export const FILE_VERSION = 1;

export interface SecretBox {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

export interface LastTest {
  ok: boolean;
  at: number;
  message: string;
}

export interface StoredConnection {
  id: ConnectionId;
  vendor: string;
  method: string;
  name: string;
  baseUrl: string;
  wire: Wire;
  model: string;
  // Models found on the endpoint (or the provider's documented ones), offered in the agent picker.
  models: string[];
  createdAt: number;
  updatedAt: number;
  lastTest: LastTest | null;
}

interface ConnectionsFile {
  version: number;
  // The subscription tools, by the ids saved agents already use (kept so a later version can tell).
  builtIns: ProviderId[];
  connections: StoredConnection[];
}

export interface ConnectionView extends Omit<StoredConnection, "wire"> {
  vendorName: string;
  methodLabel: string;
  kind: CatalogMethod["kind"];
  wire: Wire;
  billing: "api" | "local";
  roles: ConnectionRole[];
  hasKey: boolean;
  keyRequired: boolean;
}

export interface SaveInput {
  id?: unknown;
  method: unknown;
  name: unknown;
  baseUrl: unknown;
  model: unknown;
  models?: unknown;
  // undefined: keep the saved key; null or "": remove it; a string: the new key.
  key?: unknown;
}

// A display name: 1 to 48 characters, none of them a control character.
const NAME = { test: (s: string) => s.length >= 1 && s.length <= 48 && [...s].every((ch) => ch.charCodeAt(0) >= 32) };
const KEY = /^[\x21-\x7e]{1,600}$/;

// Reads any earlier form of the file into the current one. There was no file before connections existed:
// that is version 0, and it becomes an empty list with the three subscription tools as built-ins, so their
// saved agents keep working. Entries that cannot be read are dropped, never guessed at.
export function migrateFile(raw: unknown): ConnectionsFile {
  const empty: ConnectionsFile = { version: FILE_VERSION, builtIns: [...PROVIDER_IDS], connections: [] };
  if (!raw || typeof raw !== "object") return empty;
  const v = raw as { version?: unknown; connections?: unknown };
  if (typeof v.version === "number" && v.version > FILE_VERSION) throw new Error("connections.json was written by a newer version of 0rqestra.");
  const list = Array.isArray(v.connections) ? v.connections : [];
  const connections: StoredConnection[] = [];
  for (const c of list as Record<string, unknown>[]) {
    if (!c || !isConnectionId(c.id) || typeof c.method !== "string") continue;
    const found = findMethod(c.method);
    if (!found || found.method.kind === "cli") continue;
    if (typeof c.name !== "string" || typeof c.baseUrl !== "string" || typeof c.model !== "string" || !MODEL_ID.test(c.model)) continue;
    connections.push({
      id: c.id, vendor: found.vendor.id, method: c.method, name: c.name, baseUrl: c.baseUrl, wire: found.method.wire ?? "chat", model: c.model,
      models: Array.isArray(c.models) ? c.models.filter((m): m is string => typeof m === "string" && MODEL_ID.test(m)).slice(0, 200) : [],
      createdAt: typeof c.createdAt === "number" ? c.createdAt : 0, updatedAt: typeof c.updatedAt === "number" ? c.updatedAt : 0,
      lastTest: c.lastTest && typeof (c.lastTest as LastTest).ok === "boolean" ? (c.lastTest as LastTest) : null,
    });
  }
  return { ...empty, connections };
}

function writeAtomic(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class ConnectionStore {
  private data: ConnectionsFile;
  private keys: Record<string, string>;

  constructor(private readonly dir: string, private readonly box: SecretBox) {
    this.data = migrateFile(this.readJson("connections.json"));
    const keys = this.readJson("connection-keys.json");
    this.keys = keys && typeof keys === "object" ? Object.fromEntries(Object.entries(keys as Record<string, unknown>).filter(([k, v]) => isConnectionId(k) && typeof v === "string")) as Record<string, string> : {};
  }

  private readJson(name: string): unknown {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")) as unknown;
    } catch {
      return null;
    }
  }

  private save(): void {
    writeAtomic(path.join(this.dir, "connections.json"), JSON.stringify(this.data, null, 2));
  }

  private saveKeys(): void {
    writeAtomic(path.join(this.dir, "connection-keys.json"), JSON.stringify(this.keys));
  }

  get builtIns(): ProviderId[] {
    return this.data.builtIns;
  }

  all(): StoredConnection[] {
    return this.data.connections.map((c) => ({ ...c, models: [...c.models] }));
  }

  get(id: string): StoredConnection | null {
    return this.data.connections.find((c) => c.id === id) ?? null;
  }

  hasKey(id: string): boolean {
    return typeof this.keys[id] === "string";
  }

  key(id: string): string | null {
    const sealed = this.keys[id];
    if (!sealed) return null;
    try {
      return this.box.decrypt(Buffer.from(sealed, "base64"));
    } catch {
      return null;
    }
  }

  setKey(id: ConnectionId, key: string | null): void {
    if (key === null) {
      delete this.keys[id];
    } else {
      if (!this.box.available()) throw new Error("This computer has no secure key storage available to 0rqestra, so the key was not saved.");
      this.keys[id] = this.box.encrypt(key).toString("base64");
    }
    this.saveKeys();
  }

  put(connection: StoredConnection): void {
    const i = this.data.connections.findIndex((c) => c.id === connection.id);
    if (i >= 0) this.data.connections[i] = connection;
    else this.data.connections.push(connection);
    this.save();
  }

  remove(id: string): boolean {
    const before = this.data.connections.length;
    this.data.connections = this.data.connections.filter((c) => c.id !== id);
    if (this.keys[id]) { delete this.keys[id]; this.saveKeys(); }
    if (this.data.connections.length === before) return false;
    this.save();
    return true;
  }

  // The file is written once on first start, so the migration is visible on disk.
  ensureWritten(): void {
    if (!fs.existsSync(path.join(this.dir, "connections.json"))) this.save();
  }
}

// Why a check failed: nothing answered; it answered but has no models; it lacks the chosen model; or the
// model was asked and failed. null when the model answered.
export type TestProblem = "unreachable" | "no_models" | "model_missing" | "model_failed" | "no_answer" | null;
export type TestResult = LastTest & { text: string; model: string | null; problem: TestProblem };

// Ollama: the preset, or any local endpoint on Ollama's port.
export function isOllama(c: { method: string; baseUrl: string }): boolean {
  if (c.method === "custom-ollama" || c.method === "llama-ollama") return true;
  try { return isLocalUrl(c.baseUrl) && new URL(c.baseUrl).port === "11434"; } catch { return false; }
}

export const TEST_TEXT ="Reply with one short sentence: say which model you are and that this is a 0rqestra connection test.";

export class ConnectionService implements ConnectionAdapters {
  private readonly adapters = new Map<string, OpenAICompatibleAdapter>();

  constructor(
    private readonly store: ConnectionStore,
    private readonly fetchImpl: FetchLike = systemFetch,
    private readonly now: () => number = Date.now,
    private readonly newId: () => ConnectionId = () => `conn_${crypto.randomBytes(8).toString("hex")}`,
  ) {}

  catalog() {
    return CATALOG;
  }

  private view(c: StoredConnection): ConnectionView {
    const found = findMethod(c.method)!;
    return {
      ...c,
      models: [...c.models],
      vendorName: found.vendor.name,
      methodLabel: found.method.label,
      kind: found.method.kind,
      billing: billingOf(found.method, c.baseUrl),
      roles: [...found.method.roles],
      hasKey: this.store.hasKey(c.id),
      keyRequired: found.method.keyRequired === true,
    };
  }

  list(): ConnectionView[] {
    return this.store.all().map((c) => this.view(c));
  }

  save(input: SaveInput): ConnectionView {
    if (!input || typeof input !== "object") throw new Error("Invalid connection.");
    const existing = input.id === undefined || input.id === null ? null : isConnectionId(input.id) ? this.store.get(input.id) : null;
    if (input.id !== undefined && input.id !== null && !existing) throw new Error("That connection no longer exists.");
    const found = typeof input.method === "string" ? findMethod(input.method) : null;
    if (!found || found.method.kind === "cli") throw new Error("Choose a provider and connection method.");
    if (!found.method.supported) throw new Error(found.method.note);
    if (existing && existing.method !== input.method) throw new Error("A connection keeps its provider. Add a new connection instead.");
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!NAME.test(name)) throw new Error("Give the connection a name (up to 48 characters).");
    const model = typeof input.model === "string" ? input.model.trim() : "";
    if (!MODEL_ID.test(model)) throw new Error("Enter a model id (letters, numbers and . _ - : / @).");
    let key: string | null | undefined;
    if (input.key === undefined) key = undefined;
    else if (input.key === null || input.key === "") key = null;
    else if (typeof input.key === "string" && KEY.test(input.key.trim())) key = input.key.trim();
    else throw new Error("The key has characters a key cannot have.");
    const willHaveKey = key === undefined ? Boolean(existing && this.store.hasKey(existing.id)) : key !== null;
    if (found.method.keyRequired && !willHaveKey) throw new Error(`${found.vendor.name} needs an API key.`);
    const rawUrl = typeof input.baseUrl === "string" && input.baseUrl.trim() ? input.baseUrl.trim() : found.method.baseUrl ?? "";
    // API providers use their official endpoint (or one of the official regions); only custom ones take any URL.
    if (found.method.kind === "api") {
      const allowed = [found.method.baseUrl, ...(found.method.baseUrls ?? []).map((b) => b.url)].filter(Boolean).map((u) => u!.replace(/\/+$/, ""));
      if (!allowed.includes(rawUrl.replace(/\/+$/, ""))) throw new Error(`Use ${found.vendor.name}'s official endpoint.`);
    }
    const baseUrl = checkBaseUrl(rawUrl, willHaveKey);
    const models = Array.isArray(input.models) ? input.models.filter((m): m is string => typeof m === "string" && MODEL_ID.test(m)) : existing?.models ?? found.method.models ?? [];
    const now = this.now();
    const changedEndpoint = !existing || existing.baseUrl !== baseUrl || existing.model !== model || key !== undefined;
    const connection: StoredConnection = {
      id: existing?.id ?? this.newId(), vendor: found.vendor.id, method: found.method.id, name, baseUrl, wire: found.method.wire ?? "chat", model,
      models: [...new Set([model, ...models])].slice(0, 200), createdAt: existing?.createdAt ?? now, updatedAt: now,
      // A test result only stays while the endpoint, model and key are the same as when it ran.
      lastTest: changedEndpoint ? null : existing?.lastTest ?? null,
    };
    if (key !== undefined) this.store.setKey(connection.id, key);
    this.store.put(connection);
    this.adapters.delete(connection.id);
    return this.view(connection);
  }

  remove(id: unknown): boolean {
    if (!isConnectionId(id)) throw new Error("Unknown connection.");
    this.adapters.delete(id);
    return this.store.remove(id);
  }

  private endpoint(c: StoredConnection): Endpoint {
    return { baseUrl: c.baseUrl, wire: c.wire, key: this.store.key(c.id) };
  }

  private statusOf(c: StoredConnection): ProviderStatus {
    const v = this.view(c);
    const missingKey = v.keyRequired && !v.hasKey;
    const unreadableKey = v.hasKey && this.store.key(c.id) === null;
    const problem = missingKey ? "Add the API key under Add AI." : unreadableKey ? "The saved key could not be unlocked on this computer. Enter it again under Add AI." : null;
    return {
      provider: c.id, name: c.name, installed: true, version: null, signedIn: !problem, plan: v.billing === "api" ? "API key, billed per use" : "Local model",
      // The user added this connection and was shown how it is billed; it is ready when nothing is missing.
      subscription: !problem,
      models: c.models.map((m) => ({ id: m, label: m, efforts: [], isDefault: m === c.model })),
      limits: [], problem, authMethod: v.billing === "api" ? "api_key" : "other", billing: v.billing,
      connection: { id: c.id, vendor: c.vendor, method: c.method, roles: v.roles },
    };
  }

  adapter(id: ConnectionId): ProviderAdapter | null {
    const c = this.store.get(id);
    if (!c) return null;
    let adapter = this.adapters.get(id);
    if (!adapter) {
      adapter = new OpenAICompatibleAdapter({
        id,
        endpoint: () => this.endpoint(this.store.get(id) ?? c),
        status: () => this.statusOf(this.store.get(id) ?? c),
        fetch: this.fetchImpl,
      });
      this.adapters.set(id, adapter);
    }
    return adapter;
  }

  async statuses(): Promise<ProviderStatus[]> {
    return this.store.all().map((c) => this.statusOf(c));
  }

  // A check in two steps: is a server there and does it have the model (GET /models, for a local or
  // self-hosted endpoint), then one short real request to that model. Each failure says what to do next.
  // The result is kept and shown on the connection.
  async test(id: unknown, model?: unknown): Promise<TestResult> {
    if (!isConnectionId(id)) throw new Error("Unknown connection.");
    const adapter = this.adapter(id);
    const c0 = this.store.get(id);
    if (!adapter || !c0) throw new Error("That connection no longer exists.");
    const chosen = typeof model === "string" && MODEL_ID.test(model) ? model : c0.model;
    const at = this.now();
    let result: TestResult = { ok: false, at, message: "No answer.", text: "", model: null, problem: "no_answer" };
    const found = findMethod(c0.method);
    const ollama = isOllama(c0);
    if (found?.method.kind === "custom") {
      const listed = await discoverModels(this.endpoint(c0), this.fetchImpl);
      if (listed.unreachable) {
        result = { ...result, problem: "unreachable", message: ollama
          ? `Ollama is not answering at ${c0.baseUrl}. Start Ollama (open the Ollama app, or run "ollama serve"), then check again.`
          : `${listed.problem} Start the server, or check the base URL, then check again.` };
      } else if (listed.listed && !listed.models.length) {
        result = { ...result, problem: "no_models", message: ollama
          ? `Ollama is running but has no models yet. Run "ollama pull llama3.2" (or another model), then press Find models.`
          : "The server is running but lists no models. Load a model on the server, then press Find models." };
      } else if (listed.listed && !listed.models.includes(chosen)) {
        result = { ...result, problem: "model_missing", model: chosen, message: `${chosen} is not on this server.${ollama ? ` Run "ollama pull ${chosen}", or` : ""} choose one of: ${listed.models.slice(0, 6).join(", ")}.` };
      }
      if (listed.models.length) this.store.put({ ...c0, models: [...new Set([c0.model, ...listed.models])].slice(0, 200) });
    }
    if (result.problem === "no_answer") {
      const handle = adapter.chat({ provider: id, model: chosen, effort: null, history: [], text: TEST_TEXT, cwd: "", raw: true });
      for await (const event of handle.events) {
        if (event.type === "started") result.model = event.model;
        if (event.type === "completed") result = { ...result, ok: true, message: "Connected.", text: event.text.slice(0, 400), problem: null };
        if (event.type === "failed") result = { ...result, ok: false, problem: "model_failed", message: `${chosen} did not answer: ${event.message} Try again, or choose another model.` };
      }
    }
    const c = this.store.get(id);
    if (c) this.store.put({ ...c, lastTest: { ok: result.ok, at: result.at, message: result.message } });
    return result;
  }

  // Models on an endpoint, for a saved connection or for one being set up (its key is used for this call only).
  async discover(input: { id?: unknown; method?: unknown; baseUrl?: unknown; key?: unknown }): Promise<{ models: string[]; problem: string | null }> {
    const saved = isConnectionId(input?.id) ? this.store.get(input.id) : null;
    const found = saved ? findMethod(saved.method) : typeof input?.method === "string" ? findMethod(input.method) : null;
    if (!found || found.method.kind === "cli") throw new Error("Choose a provider first.");
    const key = typeof input.key === "string" && input.key.trim() ? input.key.trim() : saved ? this.store.key(saved.id) : null;
    if (key !== null && !KEY.test(key)) throw new Error("The key has characters a key cannot have.");
    const rawUrl = typeof input.baseUrl === "string" && input.baseUrl.trim() ? input.baseUrl.trim() : saved?.baseUrl ?? found.method.baseUrl ?? "";
    const baseUrl = checkBaseUrl(rawUrl, key !== null);
    const result = await discoverModels({ baseUrl, wire: found.method.wire ?? "chat", key }, this.fetchImpl);
    if (saved && result.models.length) this.store.put({ ...saved, models: [...new Set([saved.model, ...result.models])].slice(0, 200) });
    return result;
  }
}

export function billingOf(method: CatalogMethod, baseUrl: string): "api" | "local" {
  if (method.billing === "api") return "api";
  return isLocalUrl(baseUrl) ? "local" : "api";
}
