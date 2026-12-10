// How one file calls the functions it imports from another, read without a compiler (none ships with the app).
// Two kinds of mismatch are told: the caller uses the result of a function that returns nothing, and (TypeScript on
// both sides) a call with fewer arguments than the function requires or more than it takes. Anything the plain reading
// cannot be sure of (overloads, typed consts, spread arguments, re-exports) is left alone: a missed mismatch costs
// less than a false one, which would send a correct task back.

export interface FunctionSig { min: number; max: number; returnsValue: boolean | null }

const IDENT = "[A-Za-z_$][\\w$]*";
const TS = /\.(ts|tsx|mts|cts)$/i;

// Comments removed and the inside of string literals blanked (same length), so brackets in text do not count.
export function blankText(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p: string) => p + " ".repeat(m.length - p.length))
    .replace(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g, (_m, q: string, body: string) => q + " ".repeat(body.length) + q);
}

// The index just after the bracket that closes the one at `open`, or -1. "=>" does not count as a closing ">".
function closeOf(text: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === "=" && text[i + 1] === ">") { i += 1; continue; }
    if (pairs[c] && (c !== "<" || stack.length === 0 || stack[stack.length - 1] === ">")) { stack.push(pairs[c]!); continue; }
    if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i + 1; }
    else if (c === ")" || c === "]" || c === "}") return -1;
  }
  return -1;
}

// Splits at commas outside any bracket.
function topLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "=" && text[i + 1] === ">") { i += 1; continue; }
    if ("([{<".includes(c)) depth += 1;
    else if (")]}>".includes(c)) depth = Math.max(0, depth - 1);
    else if (c === "," && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

function paramCounts(params: string): { min: number; max: number } {
  let min = 0;
  let max = 0;
  for (const p of topLevel(params)) {
    if (/^this\s*:/.test(p)) continue;
    if (p.startsWith("...")) return { min, max: Number.POSITIVE_INFINITY };
    max += 1;
    const head = p.split(/:(?![^([{<]*[)\]}>])/)[0]!;
    const optional = /\?\s*$/.test(head.trim()) || /(^|[^=!<>])=(?!>)/.test(p.replace(/=>/g, "  "));
    if (!optional) min = max;
  }
  return { min, max };
}

// Whether a function body gives back a value: any `return <something>` counts (a nested function's too, which only
// makes the check more careful).
function bodyReturnsValue(body: string): boolean {
  for (const m of body.matchAll(/\breturn\b([^;\n}]*)/g)) if (m[1]!.trim()) return true;
  return false;
}

function returnsFrom(annotation: string | null, body: string | null): boolean | null {
  if (annotation !== null) {
    const a = annotation.trim();
    if (/^(Promise\s*<\s*)?void\s*>?$/.test(a)) return false;
    if (/^never$/.test(a)) return null;
    return true;
  }
  return body === null ? null : bodyReturnsValue(body);
}

// The exported functions of a module with what can be told of their signature. A name declared more than once
// (overloads) is left out.
export function exportedFunctions(src: string): Map<string, FunctionSig> {
  const text = blankText(src);
  const found = new Map<string, FunctionSig | null>();
  const add = (name: string, sig: FunctionSig | null) => found.set(name, found.has(name) ? null : sig);
  for (const m of text.matchAll(new RegExp(`(?:^|[\\s;}])export\\s+(?:async\\s+)?function\\s*(\\*?)\\s*(${IDENT})\\s*`, "g"))) {
    let i = m.index! + m[0].length;
    if (text[i] === "<") { i = closeOf(text, i); if (i < 0) continue; while (/\s/.test(text[i] ?? "")) i++; }
    if (text[i] !== "(") continue;
    const end = closeOf(text, i);
    if (end < 0) continue;
    const counts = paramCounts(text.slice(i + 1, end - 1));
    let j = end;
    while (/\s/.test(text[j] ?? "")) j++;
    let annotation: string | null = null;
    if (text[j] === ":") {
      const k = j + 1;
      let depth = 0;
      for (j = k; j < text.length; j++) {
        const c = text[j]!;
        if (c === "=" && text[j + 1] === ">") { j++; continue; }
        if ("(<[".includes(c)) depth++;
        else if (")>]".includes(c)) depth--;
        else if ((c === "{" || c === ";") && depth <= 0) {
          // A "{" right after ":" or "<"/"," starts an object type, not the body.
          const before = text.slice(k, j).trim();
          if (c === "{" && (before === "" || /[:<,|&(]$/.test(before))) { const close = closeOf(text, j); if (close < 0) break; j = close - 1; continue; }
          break;
        }
      }
      annotation = text.slice(k, j);
    }
    if (text[j] === ";") { add(m[2]!, null); continue; } // overload signature
    if (text[j] !== "{") continue;
    const close = closeOf(text, j);
    const body = close < 0 ? null : text.slice(j + 1, close - 1);
    add(m[2]!, { ...counts, returnsValue: m[1] ? true : returnsFrom(annotation, body) });
  }
  for (const m of text.matchAll(new RegExp(`(?:^|[\\s;}])export\\s+const\\s+(${IDENT})\\s*=\\s*(?:async\\s*)?`, "g"))) {
    let i = m.index! + m[0].length;
    if (text[i] === "<") { i = closeOf(text, i); if (i < 0) continue; while (/\s/.test(text[i] ?? "")) i++; }
    if (text[i] !== "(") continue;
    const end = closeOf(text, i);
    if (end < 0) continue;
    const counts = paramCounts(text.slice(i + 1, end - 1));
    const after = text.slice(end).match(/^\s*(?::\s*([^=]+?))?\s*=>\s*/);
    if (!after) continue;
    const at = end + after[0].length;
    const body = text[at] === "{" ? (() => { const c = closeOf(text, at); return c < 0 ? null : text.slice(at + 1, c - 1); })() : null;
    // An expression body gives back whatever the expression is, which plain reading cannot tell.
    add(m[1]!, { ...counts, returnsValue: after[1] ? returnsFrom(after[1], null) : text[at] === "{" ? returnsFrom(null, body) : null });
  }
  return new Map([...found].filter((e): e is [string, FunctionSig] => e[1] !== null));
}

// The local names a file gives the named imports it takes from one module spec: local name -> exported name.
export function importLocals(src: string, spec: string): Map<string, string> {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, " ");
  const out = new Map<string, string>();
  const esc = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of text.matchAll(new RegExp(`import\\s+(?!type\\s)(?:${IDENT}\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*["']${esc}["']`, "g"))) {
    for (const part of m[1]!.split(",").map((p) => p.trim()).filter((p) => p && !p.startsWith("type "))) {
      const [orig, local] = part.split(/\s+as\s+/).map((s) => s.trim());
      if (orig && orig !== "default") out.set(local ?? orig, orig);
    }
  }
  return out;
}

// The calls of `local` in a file: argument count (null with a spread) and whether the result is used as a value.
export function callsOf(src: string, local: string): { args: number | null; valueUsed: boolean }[] {
  const text = blankText(src);
  const out: { args: number | null; valueUsed: boolean }[] = [];
  for (const m of text.matchAll(new RegExp(`(?<![\\w$.])${local.replace(/\$/g, "\\$")}\\s*\\(`, "g"))) {
    const before = text.slice(0, m.index!).replace(/\s+$/, "");
    if (/\bfunction\s*\*?$/.test(before)) continue;
    const open = m.index! + m[0].length - 1;
    const close = closeOf(text, open);
    if (close < 0) continue;
    const args = topLevel(text.slice(open + 1, close - 1));
    const lead = before.replace(/\bawait$/, "").replace(/\s+$/, "");
    const last = lead.slice(-1);
    const valueUsed = !lead.endsWith("=>") && !/\b(case\b[^:\n]*|default\s*):$/.test(lead) && !/\b(void|return)$/.test(lead)
      && "=(!&|?:,[".includes(last) && last !== "";
    out.push({ args: args.some((a) => a.startsWith("...")) ? null : args.length, valueUsed });
  }
  return out;
}

// What does not fit in how `importer` (file name `file`) calls what it imports from `target` (file name `targetFile`).
export function callMismatches(o: { file: string; importer: string; spec: string; targetFile: string; target: string }): string[] {
  const sigs = exportedFunctions(o.target);
  if (!sigs.size) return [];
  const problems: string[] = [];
  const arity = TS.test(o.file) && TS.test(o.targetFile);
  for (const [local, name] of importLocals(o.importer, o.spec)) {
    const sig = sigs.get(name);
    if (!sig) continue;
    const calls = callsOf(o.importer, local);
    if (sig.returnsValue === false && calls.some((c) => c.valueUsed)) {
      problems.push(`${o.file} uses the result of ${name}() from ${o.targetFile}, but ${name} returns nothing.`);
    }
    if (!arity) continue;
    const bad = calls.find((c) => c.args !== null && (c.args < sig.min || c.args > sig.max));
    if (bad) {
      const takes = sig.max === Number.POSITIVE_INFINITY ? `at least ${sig.min}` : sig.min === sig.max ? `${sig.min}` : `${sig.min} to ${sig.max}`;
      problems.push(`${o.file} calls ${name}() from ${o.targetFile} with ${bad.args} argument${bad.args === 1 ? "" : "s"}; it takes ${takes}.`);
    }
  }
  return problems;
}
