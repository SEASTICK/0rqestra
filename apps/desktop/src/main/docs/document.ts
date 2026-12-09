// A report or other document written in Markdown, made ready to read outside the app: notes meant for the
// writers (HTML comments, "only in the Markdown version" blocks) are removed, pictures are found next to the
// document, and the text becomes a page (HTML) for PDF and Google Docs. Word uses docx.ts.

import { katexCss, katexHtml } from "./math-html";
import { texParts } from "./tex";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Splits text into code fences and the rest, so cleaning never touches code.
function outsideCode(md: string, fn: (text: string) => string): string {
  return md.split(/(^```[^\n]*\n[\s\S]*?^```[^\n]*$)/m).map((part, i) => (i % 2 ? part : fn(part))).join("");
}

// Removes what readers should not see: writer notes in HTML comments (the values they wrap stay), blocks
// marked for the Markdown version only, and stray placeholders like "<!-- tabell:x -->".
export function cleanMarkdown(md: string): string {
  return outsideCode(String(md ?? "").replace(/\r\n?/g, "\n"), (text) => text
    .replace(/<!--\s*(endast|only)[-_ ]md\s*-->[\s\S]*?<!--\s*\/\s*(endast|only)[-_ ]md\s*-->/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n"))
    .trim();
}

const IMAGE_LINE = /^\s*!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)\s*$/;
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;

// The pictures a document shows, as written (relative paths only; web addresses are not fetched).
export function imageRefs(md: string): string[] {
  const out: string[] = [];
  for (const m of cleanMarkdown(md).matchAll(/!\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
    const src = m[1]!;
    if (!/^[a-z]+:/i.test(src) && !src.startsWith("/") && IMAGE_FILE.test(src) && !out.includes(src)) out.push(src);
  }
  return out;
}

export interface DocImage { mime: string; data: Buffer; width: number; height: number }

// Width and height of a PNG or JPEG, from its header.
export function imageSize(data: Buffer): { width: number; height: number } | null {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let p = 2;
    while (p + 9 < data.length) {
      if (data[p] !== 0xff) return null;
      const marker = data[p + 1]!;
      const len = data.readUInt16BE(p + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: data.readUInt16BE(p + 7), height: data.readUInt16BE(p + 5) };
      p += 2 + len;
    }
  }
  return null;
}

export function mimeOf(file: string): string {
  return /\.png$/i.test(file) ? "image/png" : /\.jpe?g$/i.test(file) ? "image/jpeg" : /\.gif$/i.test(file) ? "image/gif" : "image/webp";
}

// An equation as HTML text, with x_{a} and x^{2} as <sub> and <sup>: for pages without KaTeX's styles (Google Docs),
// and for what KaTeX cannot draw.
const mathText = (src: string) => texParts(src).map((p) => (p.s ? `<${p.s}>${esc(p.t)}</${p.s}>` : esc(p.t))).join("");
// How equations are drawn on this page: "katex" for a PDF (typeset, like in the app), "text" for the clipboard.
let mathMode: "katex" | "text" = "text";
const mathHtml = (src: string, display = false) => (mathMode === "katex" ? katexHtml(src, display) : null) ?? mathText(src);

// The math delimiters models use, brought to one form: \( … \) becomes $ … $, and \[ … \], $$ … $$ on one line and a
// standing \begin{align} … \end{align} become a $$ block on lines of their own. Code is left alone.
const MATH_ENV = /^\s*\\begin\{(equation|align|alignat|gather|multline|flalign|eqnarray|displaymath)(\*?)\}/;
export function normalizeMath(md: string): string {
  return outsideCode(md, (text) => {
    const out: string[] = [];
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const one = /^\s*(?:\$\$|\\\[)(.+?)(?:\$\$|\\\])\s*$/.exec(line);
      if (one && !/^\s*\$\$\s*$/.test(line)) { out.push("$$", one[1]!.trim(), "$$"); continue; }
      const open = /^\s*\\\[(.*)$/.exec(line);
      if (open) {
        out.push("$$");
        if (open[1]!.trim()) out.push(open[1]!);
        for (i += 1; i < lines.length; i += 1) {
          const at = lines[i]!.indexOf("\\]");
          if (at >= 0) { if (lines[i]!.slice(0, at).trim()) out.push(lines[i]!.slice(0, at)); break; }
          out.push(lines[i]!);
        }
        out.push("$$");
        continue;
      }
      const env = MATH_ENV.exec(line);
      if (env) {
        const end = `\\end{${env[1]}${env[2]}}`;
        out.push("$$");
        for (; i < lines.length; i += 1) { out.push(lines[i]!); if (lines[i]!.includes(end)) break; }
        out.push("$$");
        continue;
      }
      out.push(line.replace(/\\\(([\s\S]+?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`));
    }
    return out.join("\n");
  });
}

// Inline Markdown → HTML: **bold**, *italic*, `code`, $math$, [links](url), and pictures as their caption.
function inline(text: string): string {
  let out = "";
  const re = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|(?<!\w)_[^_\s][^_]*_(?!\w)|`[^`]+`|\$\$[^$\n]+\$\$|(?<!\\)\$[^\s$](?:[^$\n]*[^\s$\\])?\$(?!\d)|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += esc(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**") || t.startsWith("__")) out += `<strong>${inline(t.slice(2, -2))}</strong>`;
    else if (t.startsWith("`")) out += `<code>${esc(t.slice(1, -1))}</code>`;
    else if (t.startsWith("$$")) out += `<span class="math math-display">${mathHtml(t.slice(2, -2), true)}</span>`;
    else if (t.startsWith("$")) out += `<span class="math">${mathHtml(t.slice(1, -1))}</span>`;
    else if (t.startsWith("![")) out += `<em>${esc(/^!\[([^\]]*)\]/.exec(t)![1]!)}</em>`;
    else if (t.startsWith("[")) {
      const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t)!;
      out += /^https?:\/\//.test(mm[2]!) ? `<a href="${esc(mm[2]!)}">${inline(mm[1]!)}</a>` : inline(mm[1]!);
    } else out += `<em>${inline(t.slice(1, -1))}</em>`;
    last = m.index! + t.length;
  }
  return out + esc(text.slice(last));
}

const BLOCK_START = /^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+[.)]\s|>|\s*\||\s*!\[|\s*\$\$)/;

// The document as one HTML page, styled like a printed report (A4, serif body, numbered tables kept whole).
// math: "katex" draws equations as in the app (for a PDF); "text" keeps them as text (for pasting into Google Docs,
// which would drop KaTeX's styles).
export function markdownToHtml(md: string, title: string, images: Map<string, DocImage> = new Map(), math: "katex" | "text" = "text"): string {
  mathMode = math;
  try {
    return pageHtml(md, title, images, math);
  } finally {
    mathMode = "text";
  }
}

function pageHtml(md: string, title: string, images: Map<string, DocImage>, math: "katex" | "text"): string {
  const lines = normalizeMath(cleanMarkdown(md)).split("\n");
  const body: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      const code: string[] = [];
      for (i += 1; i < lines.length && !/^```/.test(lines[i]!); i += 1) code.push(lines[i]!);
      body.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      const eq: string[] = [];
      for (i += 1; i < lines.length && !/^\s*\$\$\s*$/.test(lines[i]!); i += 1) eq.push(lines[i]!);
      body.push(`<div class="equation">${mathHtml(eq.join("\n"), true)}</div>`);
      continue;
    }
    if (/^\s*(\\pagebreak)\s*$/.test(line)) { body.push('<div class="page-break"></div>'); continue; }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) { body.push("<hr>"); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { const n = Math.min(h[1]!.length, 4); body.push(`<h${n}>${inline(h[2]!.trim())}</h${n}>`); continue; }
    const img = IMAGE_LINE.exec(line);
    if (img) {
      const found = images.get(img[2]!);
      const caption = img[1]!.trim();
      body.push(found
        ? `<figure><img src="data:${found.mime};base64,${found.data.toString("base64")}" alt="${esc(caption)}">${caption ? `<figcaption>${inline(caption)}</figcaption>` : ""}</figure>`
        : caption ? `<p class="caption">${inline(caption)}</p>` : "");
      // The writer often repeats the caption as text right under the picture: keep it once.
      if (caption && lines[i + 1] !== undefined && !lines[i + 1]!.trim() && lines[i + 2]?.trim() === caption) i += 2;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!); i += 1) {
        const cells = lines[i]!.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      }
      i -= 1;
      if (rows.length) body.push(`<table><thead><tr>${rows[0]!.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s/.test(line);
      const items: string[] = [];
      for (; i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!); i += 1) items.push(`<li>${inline(lines[i]!.replace(/^\s*([-*+]|\d+[.)])\s+/, ""))}</li>`);
      i -= 1;
      body.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]!); i += 1) quote.push(lines[i]!.replace(/^>\s?/, ""));
      i -= 1;
      body.push(`<blockquote>${inline(quote.join(" "))}</blockquote>`);
      continue;
    }
    if (!line.trim()) continue;
    const text = [line.trim()];
    while (i + 1 < lines.length && lines[i + 1]!.trim() && !BLOCK_START.test(lines[i + 1]!)) text.push(lines[(i += 1)]!.trim());
    const joined = text.join(" ");
    body.push(/^(Tabell|Table|Figur|Figure)\s+\d+\./.test(joined) ? `<p class="caption">${inline(joined)}</p>` : `<p>${inline(joined)}</p>`);
  }
  return `<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page{size:A4;margin:22mm 20mm}
body{font-family:Cambria,Georgia,"Times New Roman",serif;font-size:11.5pt;line-height:1.5;color:#1a1a1a;margin:0}
h1{font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:22pt;margin:0 0 14pt}
h2{font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:15pt;margin:20pt 0 6pt;break-after:avoid}
h3,h4{font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:12.5pt;margin:14pt 0 4pt;break-after:avoid}
p{margin:0 0 8pt}
table{border-collapse:collapse;width:100%;margin:4pt 0 12pt;font-size:10pt;break-inside:avoid}
th,td{border:1px solid #bfbfbf;padding:4pt 6pt;text-align:left;vertical-align:top}
th{background:#f2f2f2}
figure{margin:10pt 0 12pt;text-align:center;break-inside:avoid}
figure img{max-width:100%;max-height:120mm}
figcaption,.caption{font-size:10pt;font-style:italic;color:#444;margin-top:4pt}
p.caption{margin:10pt 0 4pt}
.equation{text-align:center;font-style:italic;margin:8pt 0;break-inside:avoid}
.equation .katex-display{margin:0}
.math-display{display:block;text-align:center;margin:6pt 0}
.katex{font-size:1.1em;font-style:normal}
code,pre{font-family:Consolas,"Courier New",monospace;font-size:9.5pt}
pre{background:#f5f5f5;padding:8pt;white-space:pre-wrap}
blockquote{margin:0 0 8pt 18pt;color:#555;font-style:italic}
.page-break{break-after:page}
a{color:#1f4e9a}
${math === "katex" ? katexCss() : ""}
</style></head><body>${body.join("\n")}</body></html>`;
}

// The title: the first heading, else the file name.
export function documentTitle(md: string, fallback: string): string {
  return /^#\s+(.+)$/m.exec(cleanMarkdown(md))?.[1]?.replace(/[*_`]/g, "").trim() || fallback;
}

export function fileNameFor(title: string, ext: string): string {
  return `${[...title].map((c) => (c.charCodeAt(0) < 32 ? " " : c)).join("").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Dokument"}.${ext}`;
}
