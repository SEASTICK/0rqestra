// Math in a PDF: drawn by the same KaTeX as in the app (vendor/katex, copied to dist/katex by the build), with its
// styles and fonts put inside the page, since the PDF window loads nothing from outside. KaTeX runs with trust off, so
// nothing in an equation can link or load anything. What KaTeX cannot draw stays readable text (tex.ts).
import fs from "node:fs";
import path from "node:path";

interface Katex { renderToString(src: string, options: Record<string, unknown>): string }
const OPTIONS = { throwOnError: true, trust: false, strict: "ignore", output: "html", maxSize: 20, maxExpand: 300 };
const MACROS = { "\\R": "\\mathbb{R}", "\\N": "\\mathbb{N}", "\\Z": "\\mathbb{Z}", "\\Q": "\\mathbb{Q}", "\\C": "\\mathbb{C}" };

// The built app has dist/katex next to dist/main; tests run from src and read vendor/katex.
function katexDir(): string | null {
  for (const dir of [path.join(__dirname, "..", "..", "katex"), path.join(__dirname, "..", "..", "..", "vendor", "katex")]) {
    if (fs.existsSync(path.join(dir, "katex.min.js"))) return dir;
  }
  return null;
}

let loaded: { katex: Katex; css: string } | null | undefined;
function load(): { katex: Katex; css: string } | null {
  if (loaded !== undefined) return loaded;
  loaded = null;
  const dir = katexDir();
  if (!dir) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const katex = require(path.join(dir, "katex.min.js")) as Katex;
    // Only the .woff2 fonts are shipped: each becomes a data URL, the other formats are dropped from the list.
    const css = fs.readFileSync(path.join(dir, "katex.min.css"), "utf8")
      .replace(/,\s*url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\("(?:woff|truetype)"\)/g, "")
      .replace(/url\(fonts\/([A-Za-z0-9_-]+\.woff2)\)/g, (whole, file: string) => {
        const font = path.join(dir, "fonts", file);
        return fs.existsSync(font) ? `url(data:font/woff2;base64,${fs.readFileSync(font).toString("base64")})` : whole;
      });
    loaded = { katex, css };
  } catch {
    loaded = null;
  }
  return loaded;
}

// HTML for one equation, or null when KaTeX is missing or cannot draw it.
export function katexHtml(src: string, display: boolean): string | null {
  const k = load();
  const text = src.trim();
  if (!k || !text || text.length > 8000) return null;
  try {
    return k.katex.renderToString(text, { ...OPTIONS, displayMode: display, macros: { ...MACROS } });
  } catch {
    return null;
  }
}

// KaTeX's styles with its fonts inside, for the page's <style>; empty when KaTeX is missing.
export const katexCss = (): string => load()?.css ?? "";
