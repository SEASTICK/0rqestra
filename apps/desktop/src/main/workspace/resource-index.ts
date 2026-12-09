import { SKIP } from "../access/folder-info";
import { isTest } from "../team/graph";
import { listFiles } from "../team/workspace";
import path from "node:path";
import { matchingLines } from "../access/access-service";
import { importSpecifiers, isCode, resolveImport } from "../team/execution";
import { WORKSPACE_FILES, type VirtualResources, type WorkspaceFileRef } from "./virtual-resources";

export const RESOURCE_INDEX = "/index/";
const MAX_RESULTS = 8;
// The best filename matches are always opened, whatever their type (the earlier, filename-only behaviour).
const MAX_INSPECTED = 64;
// Beyond those, every code and SQL file in scope is indexed once per version, so a symbol, dependency or test is found
// whatever the file is called. Derived metadata only (symbols and imports), never file bodies.
const MAX_INDEXED = 5_000;
// A text search reads files in filename order and stops once it has enough hits or has read this many files.
const MAX_TEXT_SCAN = 2_000;
// The whole file is scanned: AccessService already reads it in full and refuses files over 2 MB.
const SCAN_CHARS = 2_000_000;
const MAX_SYMBOLS = 2_000;
const CACHE_LIMIT = MAX_INDEXED;
// How many files a source may offer the index. The file lists that feed it used to stop at 200 (alphabetically), so
// most of a real project was never searchable.
export const INDEX_FILE_LIMIT = MAX_INDEXED;
// The app workspace's files as the index sees them: up to INDEX_FILE_LIMIT, without dependency and build folders.
export const indexableWorkspaceFiles = (root: string): string[] => listFiles(root, INDEX_FILE_LIMIT, { skip: SKIP, depth: 12 });
const WORDS = /[\p{L}\d]{3,}/gu;
const GENERIC_WORDS = new Set("add build change code file find fix from into need only read source task test tests that the this update use using with and for".split(" "));

export interface IndexSource {
  id: string;
  resources: VirtualResources;
  paths: ReadonlySet<string>;
}

interface SymbolRef { name: string; line: number }
interface IndexedFile {
  stamp: string;
  version: string;
  imports: string[];
  symbols: SymbolRef[];
  textMatch?: { term: string; line: number | null };
}

export interface IndexHit {
  ref: string;
  resource: WorkspaceFileRef;
  fileType: string;
  kind: "file" | "test" | "api" | "schema";
  version?: string;
  symbols: SymbolRef[];
  imports: string[];
  dependencies: string[];
  relatedTests: string[];
}

interface Candidate {
  relative: string;
  resource: WorkspaceFileRef;
  source: IndexSource;
  score: number;
}

const indexable = (file: string) => isCode(file) || /\.sql$/i.test(file);
const testFile = (file: string) => isTest(file) || /(?:^|\/)(?:tests?|__tests__)\//i.test(file);
const displayRef = (source: IndexSource, relative: string) => `${RESOURCE_INDEX}${source.id}/${relative}`;

function classify(relative: string, symbols: SymbolRef[]): IndexHit["kind"] {
  if (testFile(relative)) return "test";
  if (/\.sql$|(?:^|\/)(?:migrations?|schema)(?:[./-]|$)/i.test(relative)) return "schema";
  if (/(?:^|\/)(?:openapi|swagger|routes?|api)(?:[./-]|$)/i.test(relative) || symbols.some((s) => /^(GET|POST|PUT|PATCH|DELETE) /.test(s.name))) return "api";
  return "file";
}

function symbolsOf(relative: string, text: string): SymbolRef[] {
  const results: SymbolRef[] = [];
  if (!isCode(relative) && !/\.sql$/i.test(relative)) return results;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (results.length >= MAX_SYMBOLS) break;
    const declaration = /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+|abstract\s+|async\s+)*(?:function\*?|class|interface|type|enum|const|let|var)\s+([\w$]+)/.exec(line);
    const sql = /^\s*create\s+(?:or\s+replace\s+)?(?:table|view|function|type)\s+(?:if\s+not\s+exists\s+)?([\w."]+)/i.exec(line);
    const exported = /^\s*export\s*\{([^}]+)\}/.exec(line);
    const route = /\b(?:app|router)\.(get|post|put|patch|delete)\(\s*["'](\/[\w/{}:.-]*)["']/i.exec(line);
    const names = [declaration?.[1] ?? sql?.[1], route && `${route[1]!.toUpperCase()} ${route[2]}`, ...(exported?.[1]?.split(",").map((name) => name.trim().split(/\s+as\s+/).at(-1)).filter((name) => name && /^[\w$]+$/.test(name)) ?? [])];
    for (const name of names) if (name) results.push({ name: name.slice(0, 100), line: index + 1 });
  }
  return results;
}

function relativeStem(relative: string): string {
  return path.posix.basename(relative).replace(/(?:\.(?:test|spec))?\.[^./]+$/i, "").toLowerCase();
}

function pathScore(relative: string, query: string, words: string[]): number {
  const normalized = relative.toLowerCase();
  const base = path.posix.basename(normalized);
  if (normalized === query || base === query) return 100;
  if (normalized.includes(query)) return 50;
  const stem = relativeStem(relative);
  const parts = new Set(stem.match(WORDS) ?? []);
  return words.reduce((score, word) => score + (parts.has(word) ? 12 : stem.includes(word) ? 5 : 0), 0);
}

// A run-local view over Folder Management. Every search re-lists authorized metadata. Code files are indexed once per
// version, so later searches only re-read edited or new files. A changed stamp invalidates derived symbols and imports;
// full file bodies are never retained.
export class ResourceIndex {
  private readonly files = new Map<string, IndexedFile>();

  search(sources: IndexSource[], input: string): IndexHit[] {
    const query = input.trim().toLowerCase().slice(0, 160);
    const mode = /^(path|text|symbol|deps|tests):/.exec(query)?.[1];
    const term = mode ? query.slice(mode.length + 1).trim() : query;
    if (term.length < 2) return [];
    const original = input.trim().slice(mode ? mode.length + 1 : 0, 160);
    const words = [...new Set(original.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(WORDS) ?? [])]
      .filter((word) => !GENERIC_WORDS.has(word)).slice(0, 12);
    const candidates = sources.flatMap((source): Candidate[] => source.resources.listResources(source.paths).map((resource) => {
      const relative = resource.path.slice(WORKSPACE_FILES.length + 1);
      return { relative, resource, source, score: pathScore(relative, term, words) };
    })).sort((a, b) => b.score - a.score || a.resource.path.localeCompare(b.resource.path) || a.source.id.localeCompare(b.source.id));
    const exact = candidates.filter((c) => c.score >= 100);
    if (mode === "path") {
      const best = candidates[0]?.score ?? 0;
      const minimum = best >= 24 ? best * 0.65 : 1;
      return (exact.length ? exact : candidates.filter(({ score }) => score >= minimum)).slice(0, MAX_RESULTS)
        .map(({ source, relative, resource }) => ({
          ref: displayRef(source, relative), resource, fileType: path.posix.extname(relative).slice(1),
          kind: classify(relative, []), symbols: [], imports: [], dependencies: [], relatedTests: [],
        }));
    }
    if (mode === "text") {
      let found = 0;
      for (const candidate of candidates.slice(0, MAX_TEXT_SCAN)) {
        if (found >= MAX_RESULTS) break;
        this.inspect(candidate, term);
        if (this.files.get(this.key(candidate))?.textMatch?.line) found++;
      }
    } else {
      const top = (exact.length && (mode === "deps" || !mode) ? exact : candidates).slice(0, MAX_INSPECTED);
      const all = candidates.filter(({ relative }) => indexable(relative)).slice(0, MAX_INDEXED);
      for (const candidate of new Set([...top, ...all])) {
        if (mode !== undefined && !indexable(candidate.relative)) continue;
        this.inspect(candidate);
      }
    }
    const current = new Map(candidates.map((candidate) => [this.key(candidate), candidate]));
    for (const [key, file] of this.files) {
      if (current.get(key)?.resource.stamp !== file.stamp) this.files.delete(key);
    }
    const bySource = new Map<string, { files: Map<string, Candidate>; ambiguous: Set<string> }>();
    for (const candidate of candidates) {
      const id = this.workspaceKey(candidate);
      const group = bySource.get(id) ?? { files: new Map(), ambiguous: new Set<string>() };
      const key = candidate.relative.toLowerCase();
      // The import resolver uses folded names. An ambiguous spelling cannot be a dependency target.
      if (group.files.has(key)) {
        group.files.delete(key);
        group.ambiguous.add(key);
      } else if (!group.ambiguous.has(key)) group.files.set(key, candidate);
      bySource.set(id, group);
    }
    const keysBySource = new Map([...bySource].map(([id, group]) => [id, new Set(group.files.keys())]));
    const related = new Set<string>();
    if (mode === "deps" || mode === "tests") {
      for (const origin of exact.slice(0, MAX_RESULTS)) {
        const id = this.workspaceKey(origin);
        const files = bySource.get(id)!.files;
        const keys = keysBySource.get(id)!;
        if (mode === "deps") {
          for (const spec of this.files.get(this.key(origin))?.imports ?? []) {
            const target = files.get(resolveImport(origin.relative, spec, keys) ?? "");
            if (target) related.add(this.key(target));
          }
        } else {
          for (const file of files.values()) {
            if (this.isRelatedTest(origin, file, keys)) related.add(this.key(file));
          }
        }
      }
    }
    return candidates.flatMap((candidate) => {
      const info = this.files.get(this.key(candidate));
      const matches = info?.symbols.filter(({ name }) => name.toLowerCase().includes(term)) ?? [];
      const line = mode === "text" ? (info?.textMatch?.term === term ? info.textMatch.line : null) : matches[0]?.line;
      const score = mode === "text" ? (line ? 100 : 0) : mode === "symbol"
        ? (matches.some(({ name }) => name.toLowerCase() === term) ? 200 : matches.length ? 100 : 0)
        : candidate.score + (matches.length ? 75 : 0) + (related.has(this.key(candidate)) ? 65 : 0);
      if (!score ||
          ((mode === "deps" || mode === "tests") && exact.length &&
          !exact.includes(candidate) && !related.has(this.key(candidate)))) return [];
      const files = bySource.get(this.workspaceKey(candidate))!.files;
      const keys = keysBySource.get(this.workspaceKey(candidate))!;
      const dependencies = (info?.imports ?? []).flatMap((spec) => {
        const dependency = files.get(resolveImport(candidate.relative, spec, keys) ?? "");
        return dependency ? [displayRef(dependency.source, dependency.relative)] : [];
      });
      const relatedTests = [...files.values()].filter((item) => this.isRelatedTest(candidate, item, keys))
        .slice(0, 3).map((item) => displayRef(item.source, item.relative));
      const hit: IndexHit = {
        ref: displayRef(candidate.source, candidate.relative) + (line ? `#L${line}-${line + 8}` : ""),
        resource: candidate.resource, fileType: path.posix.extname(candidate.relative).slice(1),
        kind: classify(candidate.relative, info?.symbols ?? []), ...(info ? { version: info.version } : {}),
        symbols: (matches.length ? matches : info?.symbols ?? []).slice(0, 4),
        imports: (info?.imports ?? []).slice(0, 8), dependencies: [...new Set(dependencies)].slice(0, 6), relatedTests,
      };
      return [{ hit, score }];
    }).sort((a, b) => b.score - a.score || a.hit.ref.localeCompare(b.hit.ref))
      .slice(0, MAX_RESULTS).map(({ hit }) => hit);
  }

  read(sources: IndexSource[], ref: string, maxChars: number) {
    const match = /^\/index\/([^/]+)\/([^#]+?)(?:#L(\d{1,6})(?:-L?(\d{1,6}))?)?$/.exec(ref);
    if (!match) return null;
    const [, id, relative, from, to] = match;
    const source = sources.find((item) => item.id === id);
    if (!source || !relative || !source.paths.has(relative)) return null;
    const [resource] = source.resources.listResources(new Set([relative]));
    if (!resource) return null;
    const file = source.resources.readResource(resource, source.paths, maxChars,
      from ? { lines: [Number(from), Number(to ?? from)] } : undefined);
    return file ? { ...file, relative, workspaceId: source.id, stamp: resource.stamp } : null;
  }

  private isRelatedTest(origin: Candidate, candidate: Candidate, keys: Set<string>): boolean {
    if (candidate === origin || !testFile(candidate.relative)) return false;
    const test = this.files.get(this.key(candidate));
    return relativeStem(candidate.relative) === relativeStem(origin.relative) ||
      Boolean(test?.imports.some((spec) => resolveImport(candidate.relative, spec, keys) === origin.relative.toLowerCase()));
  }

  private workspaceKey(candidate: Candidate): string {
    return `${candidate.resource.projectId}\0${candidate.resource.workspaceId}`;
  }

  private key(candidate: Candidate): string {
    return `${this.workspaceKey(candidate)}\0${candidate.relative}`;
  }

  private inspect(candidate: Candidate, textTerm?: string): void {
    const { source, resource, relative } = candidate;
    const key = this.key(candidate);
    const cached = this.files.get(key);
    const current = cached?.stamp === resource.stamp ? cached : undefined;
    if (current && (!textTerm || current.textMatch?.term === textTerm)) return;
    if (!isCode(relative) && !/\.(?:sql|json|ya?ml|md|txt|html?|css|toml)$/i.test(relative)) return;
    const read = source.resources.readResource(resource, source.paths, SCAN_CHARS);
    if (!read || read.content.includes("\0")) return;
    const file = current ?? { stamp: resource.stamp, version: read.version, symbols: symbolsOf(relative, read.content),
      imports: isCode(relative) ? importSpecifiers(read.content).filter((value) => /^(?:\.{1,2}\/|@?[\w-])[\w./@-]*$/.test(value)).slice(0, 60) : [] };
    if (textTerm) file.textMatch = { term: textTerm, line: matchingLines(read.content, textTerm, 1)[0]?.line ?? null };
    this.files.delete(key);
    this.files.set(key, file);
    if (this.files.size > CACHE_LIMIT) this.files.delete(this.files.keys().next().value!);
  }
}

export function formatIndexHits(hits: IndexHit[]): string {
  return hits.map((hit) => [
    `- ${hit.ref} (${hit.kind}${hit.fileType ? `, ${hit.fileType}` : ""})`,
    hit.symbols.length ? `  Symbols: ${hit.symbols.map((s) => `${s.name} (L${s.line})`).join(", ")}` : "",
    hit.dependencies.length ? `  Dependencies: ${hit.dependencies.join(", ")}` : "",
    hit.relatedTests.length ? `  Tests: ${hit.relatedTests.join(", ")}` : "",
  ].filter(Boolean).join("\n")).join("\n");
}
