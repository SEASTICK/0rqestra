// Math in replies, reports and documents, drawn by KaTeX (vendor/katex, see PROVENANCE.md there) the way ChatGPT and
// Claude show it. KaTeX turns LaTeX into HTML and MathML. It runs with trust off, so commands that could link, load or
// style anything (\href, \url, \includegraphics, \htmlClass, …) are refused, and every text it shows is escaped.
// When KaTeX cannot read an expression, the expression is shown as readable text instead (tex.mjs), never as code.
import katex from '../../vendor/katex/katex.min.js';
import { texParts } from './tex.mjs';

const OPTIONS = { throwOnError: true, trust: false, strict: 'ignore', output: 'htmlAndMathml', maxSize: 20, maxExpand: 300 };
// Common shorthands models use that KaTeX does not know by itself.
const MACROS = { '\\R': '\\mathbb{R}', '\\N': '\\mathbb{N}', '\\Z': '\\mathbb{Z}', '\\Q': '\\mathbb{Q}', '\\C': '\\mathbb{C}' };
const MAX_SOURCE = 8_000;
const cache = new Map();

// HTML for one expression, or null when it cannot be drawn. Kept for the most recent few hundred expressions, so a
// reply that is still being written does not draw the same equations again on every new word.
export function renderMath(src, display = false) {
  const text = String(src ?? '').trim();
  if (!text || text.length > MAX_SOURCE) return null;
  const key = `${display ? 'D' : 'I'}${text}`;
  if (cache.has(key)) return cache.get(key);
  let html;
  try {
    html = katex.renderToString(text, { ...OPTIONS, displayMode: display, macros: { ...MACROS } });
  } catch {
    html = null;
  }
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  cache.set(key, html);
  return html;
}

// The same expression as readable text, for when KaTeX cannot draw it: \cdot → ·, x_{a} → x with a lowered a.
export const mathFallback = (src) => texParts(src);
