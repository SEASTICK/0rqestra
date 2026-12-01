import type { AnswerEdit } from "./return-brief";

// Patch edits for existing files. Agents have no tools, so a worker used to give every changed file whole,
// and rewriting a large file whole changed code it never meant to touch (item 5 benchmark, task D, round 8:
// a guard removed, a test assertion dropped). An edit block gives only SEARCH/REPLACE pairs; the runner
// applies them here, in code, before the app's checks and the review, so everything else stays byte for byte.
//
// <orqestra-edit path="the/file.ts">
// <<<<<<< SEARCH
// lines copied exactly from the current file
// =======
// the lines that replace them
// >>>>>>> REPLACE
// </orqestra-edit>
//
// Pairs apply in order, each to the result of the one before. A SEARCH must match exactly one place. An
// empty block leaves the file unchanged (a listed file that needs no change).

export interface EditPair { search: string; replace: string }

const SEARCH = /^<{7} SEARCH[ \t]*$/;
const DIVIDER = /^={7}[ \t]*$/;
const REPLACE = /^>{7} REPLACE[ \t]*$/;

export function parseEditBody(body: string): { pairs: EditPair[]; problem: string | null } {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const pairs: EditPair[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i]!.trim()) { i += 1; continue; }
    if (!SEARCH.test(lines[i]!)) return { pairs, problem: `has text outside its SEARCH/REPLACE pairs ("${lines[i]!.trim().slice(0, 60)}"); each pair starts with a line "<<<<<<< SEARCH"` };
    const search: string[] = [];
    for (i += 1; i < lines.length && !DIVIDER.test(lines[i]!); i += 1) search.push(lines[i]!);
    if (i >= lines.length) return { pairs, problem: `has a SEARCH without its "=======" line` };
    const replace: string[] = [];
    for (i += 1; i < lines.length && !REPLACE.test(lines[i]!); i += 1) replace.push(lines[i]!);
    if (i >= lines.length) return { pairs, problem: `has a pair without its ">>>>>>> REPLACE" line` };
    i += 1;
    if (!search.join("").trim()) return { pairs, problem: `has an empty SEARCH in pair ${pairs.length + 1}; copy the lines to change from the file` };
    pairs.push({ search: search.join("\n"), replace: replace.join("\n") });
  }
  return { pairs, problem: null };
}

const count = (text: string, part: string) => {
  let n = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) n += 1;
  return n;
};

// The file after its edits, or why they could not be applied. Line endings follow the file.
export function applyEdits(path: string, base: string, body: string): { content: string } | { problem: string } {
  const { pairs, problem } = parseEditBody(body);
  if (problem) return { problem: `The edit block for ${path} ${problem}.` };
  const crlf = base.includes("\r\n");
  let text = base.replace(/\r\n/g, "\n");
  for (const [n, pair] of pairs.entries()) {
    const found = count(text, pair.search);
    if (found !== 1) {
      const first = pair.search.split("\n").find((l) => l.trim())!.trim().slice(0, 80);
      return { problem: found === 0
        ? `Edit ${n + 1} for ${path}: its SEARCH text is not in the file (it starts "${first}"). Copy the lines exactly from the current version of the file${n ? `, as it is after the edits before it` : ""}.`
        : `Edit ${n + 1} for ${path}: its SEARCH text matches ${found} places (it starts "${first}"). Include more surrounding lines so it matches one.` };
    }
    const at = text.indexOf(pair.search);
    text = text.slice(0, at) + pair.replace + text.slice(at + pair.search.length);
  }
  return { content: crlf ? text.replace(/\n/g, "\r\n") : text };
}

// An answer's edits applied to the current files: the resulting whole files, and the problems. `base` gives
// a file's current content (the last submitted version, else the project file), or null when it does not exist.
export function applyAnswerEdits(edits: AnswerEdit[], base: (path: string) => string | null): { files: { path: string; content: string }[]; problems: string[]; applied: string[] } {
  const files: { path: string; content: string }[] = [];
  const problems: string[] = [];
  const applied: string[] = [];
  for (const e of edits) {
    const current = base(e.path);
    if (current === null) { problems.push(`${e.path} does not exist yet, so it cannot be edited: give a new file whole, as <orqestra-file>.`); continue; }
    const r = applyEdits(e.path, current, e.body);
    if ("problem" in r) problems.push(r.problem);
    else { files.push({ path: e.path, content: r.content }); applied.push(e.path); }
  }
  return { files, problems, applied };
}
