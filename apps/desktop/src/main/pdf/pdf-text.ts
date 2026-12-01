import { officeText } from "../docs/docx";
import zlib from "node:zlib";

// Plain text out of a PDF, with no third-party code: enough for lecture slides, articles and lab
// instructions made by PowerPoint, Word, LaTeX or a browser. It reads the objects (also those packed in
// object streams), decompresses Flate streams, follows each page's fonts to their ToUnicode maps, and
// turns the text operators (Tj, TJ, ', ") into lines. A scanned PDF (only pictures) has no text to give.

type Obj = { num: number; body: string; stream: Buffer | null };

const latin1 = (b: Buffer) => b.toString("latin1");

function inflate(buf: Buffer): Buffer | null {
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync]) {
    try {
      return fn(buf);
    } catch {
      /* try the next */
    }
  }
  // Some writers leave junk after the data: take what decompresses.
  try {
    return zlib.inflateSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  } catch {
    return null;
  }
}

// ASCII85: groups of five characters '!'..'u' are four bytes, 'z' is four zero bytes, '~>' ends it.
function ascii85(buf: Buffer): Buffer {
  const src = latin1(buf).replace(/^\s*<~/, "");
  const end = src.indexOf("~>");
  const text = (end >= 0 ? src.slice(0, end) : src).replace(/\s+/g, "");
  const out: number[] = [];
  let group: number[] = [];
  for (const ch of text) {
    if (ch === "z" && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    const c = ch.charCodeAt(0) - 33;
    if (c < 0 || c > 84) continue;
    group.push(c);
    if (group.length === 5) {
      let v = 0;
      for (const g of group) v = v * 85 + g;
      out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
      group = [];
    }
  }
  if (group.length > 1) {
    const n = group.length;
    while (group.length < 5) group.push(84);
    let v = 0;
    for (const g of group) v = v * 85 + g;
    out.push(...[(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].slice(0, n - 1));
  }
  return Buffer.from(out);
}

function asciiHex(buf: Buffer): Buffer {
  const h = latin1(buf).split(">")[0]!.replace(/[^0-9A-Fa-f]/g, "");
  return Buffer.from(h.length % 2 ? `${h}0` : h, "hex");
}

function decodeStream(dict: string, raw: Buffer): Buffer | null {
  const filters = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(dict)?.[1] ?? "";
  if (!filters) return raw;
  const names = filters.match(/\/\w+/g) ?? [];
  let data: Buffer | null = raw;
  for (const f of names) {
    if (!data) return null;
    if (f === "/FlateDecode" || f === "/Fl") data = inflate(data);
    else if (f === "/ASCII85Decode" || f === "/A85") data = ascii85(data);
    else if (f === "/ASCIIHexDecode" || f === "/AHx") data = asciiHex(data);
    else return null; // images (DCT, JPX, CCITT) and rare filters are skipped
  }
  return data;
}

// Every "N 0 obj … endobj", with its stream bytes when it has one.
function readObjects(pdf: Buffer): Map<number, Obj> {
  const text = latin1(pdf);
  const objs = new Map<number, Obj>();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const end = text.indexOf("endobj", start);
    if (end < 0) break;
    let body = text.slice(start, end);
    let stream: Buffer | null = null;
    const s = body.indexOf("stream");
    if (s >= 0 && /^\s*<</.test(body)) {
      const dict = body.slice(0, s);
      let dataStart = start + s + 6;
      if (text[dataStart] === "\r") dataStart += 1;
      if (text[dataStart] === "\n") dataStart += 1;
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      let dataEnd = len ? dataStart + Number(len[1]) : text.indexOf("endstream", dataStart);
      if (dataEnd < dataStart || dataEnd > end) dataEnd = text.indexOf("endstream", dataStart);
      stream = decodeStream(dict, pdf.subarray(dataStart, dataEnd));
      body = dict;
    }
    objs.set(num, { num, body, stream });
    re.lastIndex = end;
  }
  // Objects packed inside object streams (PDF 1.5 and later).
  for (const o of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.body) || !o.stream) continue;
    const n = Number(/\/N\s+(\d+)/.exec(o.body)?.[1] ?? 0);
    const first = Number(/\/First\s+(\d+)/.exec(o.body)?.[1] ?? 0);
    const data = latin1(o.stream);
    const head = data.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i += 1) {
      const num = head[i * 2]!;
      const off = first + head[i * 2 + 1]!;
      const next = i + 1 < n ? first + head[(i + 1) * 2 + 1]! : data.length;
      if (!objs.has(num)) objs.set(num, { num, body: data.slice(off, next), stream: null });
    }
  }
  return objs;
}

const ref = (s: string | undefined) => (s ? Number(/^(\d+)\s+\d+\s+R/.exec(s.trim())?.[1] ?? NaN) : NaN);

// The text of a dictionary entry, following one indirect reference: "/Resources 12 0 R" or "/Resources << … >>".
function entry(objs: Map<number, Obj>, body: string, key: string): string | null {
  const i = body.indexOf(`/${key}`);
  if (i < 0) return null;
  const rest = body.slice(i + key.length + 1).trimStart();
  if (rest.startsWith("<<")) return balanced(rest);
  if (rest.startsWith("[")) return rest.slice(0, rest.indexOf("]") + 1);
  const r = ref(rest);
  return Number.isFinite(r) ? objs.get(r)?.body ?? null : null;
}

function balanced(s: string): string {
  let depth = 0;
  for (let i = 0; i < s.length - 1; i += 1) {
    if (s[i] === "<" && s[i + 1] === "<") { depth += 1; i += 1; } else if (s[i] === ">" && s[i + 1] === ">") { depth -= 1; i += 1; if (depth === 0) return s.slice(0, i + 1); }
  }
  return s;
}

// ToUnicode CMap: code (as hex) → text.
type CMap = { map: Map<string, string>; bytes: number };
function parseCMap(src: string): CMap {
  const map = new Map<string, string>();
  const hexText = (h: string) => {
    let out = "";
    for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    return out;
  };
  let bytes = 1;
  for (const block of src.match(/beginbfchar([\s\S]*?)endbfchar/g) ?? []) {
    for (const m of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) {
      bytes = Math.max(bytes, m[1]!.length / 2);
      map.set(m[1]!.toUpperCase(), hexText(m[2]!));
    }
  }
  for (const block of src.match(/beginbfrange([\s\S]*?)endbfrange/g) ?? []) {
    for (const m of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1]!, 16), hi = parseInt(m[2]!, 16), w = m[1]!.length;
      bytes = Math.max(bytes, w / 2);
      if (hi - lo > 65535) continue;
      if (m[3]!.startsWith("[")) {
        const list = [...m[3]!.matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => x[1]!);
        list.forEach((h, k) => map.set((lo + k).toString(16).toUpperCase().padStart(w, "0"), hexText(h)));
      } else {
        const base = m[3]!.slice(1, -1);
        const start = parseInt(base.slice(-4) || "0", 16);
        const prefix = hexText(base.slice(0, -4));
        for (let c = lo; c <= hi; c += 1) map.set(c.toString(16).toUpperCase().padStart(w, "0"), prefix + String.fromCharCode(start + c - lo));
      }
    }
  }
  return { map, bytes };
}

// A PDF string's bytes: (literal) with escapes, or <hex>.
function stringBytes(tok: string): number[] {
  if (tok.startsWith("<")) {
    const h = tok.slice(1, -1).replace(/\s+/g, "");
    const out: number[] = [];
    for (let i = 0; i < h.length; i += 2) out.push(parseInt((h[i]! + (h[i + 1] ?? "0")), 16));
    return out;
  }
  const s = tok.slice(1, -1);
  const out: number[] = [];
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]!;
    if (c !== "\\") { out.push(c.charCodeAt(0) & 0xff); continue; }
    const n = s[i + 1] ?? "";
    i += 1;
    const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
    if (n in esc) out.push(esc[n]!);
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(s[i + 1] ?? "")) { oct += s[i + 1]; i += 1; }
      out.push(parseInt(oct, 8) & 0xff);
    } else if (n === "\r" || n === "\n") {
      if (n === "\r" && s[i + 1] === "\n") i += 1;
    } else out.push(n.charCodeAt(0) & 0xff);
  }
  return out;
}

// Windows-1252 for the bytes 0x80–0x9f; the rest is Latin-1.
const CP1252: Record<number, string> = { 0x80: "€", 0x82: "‚", 0x84: "„", 0x85: "…", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x99: "™" };
function decode(bytes: number[], cmap: CMap | null): string {
  if (cmap && cmap.map.size) {
    let out = "";
    for (let i = 0; i < bytes.length; i += cmap.bytes) {
      const key = bytes.slice(i, i + cmap.bytes).map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
      out += cmap.map.get(key) ?? "";
    }
    return out;
  }
  return bytes.map((b) => CP1252[b] ?? String.fromCharCode(b)).join("");
}

// The text operators of one content stream, as lines.
function contentText(content: string, fonts: Map<string, CMap | null>): string {
  const tokens = content.match(/\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[|\]|\/[^\s/[\]()<>]+|-?\d*\.?\d+|[A-Za-z'"*]+/g) ?? [];
  let font: CMap | null = null;
  let line = "";
  const lines: string[] = [];
  const stack: string[] = [];
  let inArray = false;
  let arr: string[] = [];
  const flush = () => { if (line.trim()) lines.push(line.replace(/\s+/g, " ").trim()); line = ""; };
  for (const t of tokens) {
    if (t === "[") { inArray = true; arr = []; continue; }
    if (t === "]") { inArray = false; stack.push("__array__"); continue; }
    if (inArray) { arr.push(t); continue; }
    switch (t) {
      case "Tf": font = fonts.get(stack[stack.length - 2] ?? "") ?? null; break;
      case "Tj": case "'": case "\"": {
        if (t !== "Tj") flush();
        const s = stack[stack.length - 1];
        if (s && (s.startsWith("(") || s.startsWith("<"))) line += decode(stringBytes(s), font);
        break;
      }
      case "TJ":
        for (const a of arr) {
          if (a.startsWith("(") || a.startsWith("<")) line += decode(stringBytes(a), font);
          else if (Number(a) < -180) line += " "; // a wide gap between words
        }
        break;
      case "Td": case "TD": {
        const ty = Number(stack[stack.length - 1]);
        if (ty !== 0) flush(); else line += " ";
        break;
      }
      case "T*": case "ET": flush(); break;
      case "Tm": flush(); break;
      default:
        stack.push(t);
        if (stack.length > 12) stack.splice(0, stack.length - 12);
        continue;
    }
    stack.length = 0;
  }
  flush();
  return lines.join("\n");
}

export interface PdfText { pages: number; text: string; scanned: boolean }

export function pdfText(pdf: Buffer, maxChars = 400_000): PdfText {
  if (latin1(pdf.subarray(0, 1024)).indexOf("%PDF") < 0) throw new Error("not a PDF");
  if (/\/Encrypt\s/.test(latin1(pdf.subarray(Math.max(0, pdf.length - 4096))))) throw new Error("the PDF is encrypted");
  const objs = readObjects(pdf);
  const cmapCache = new Map<number, CMap | null>();
  const fontMaps = (resources: string | null): Map<string, CMap | null> => {
    const out = new Map<string, CMap | null>();
    const fontDict = resources ? entry(objs, resources, "Font") : null;
    if (!fontDict) return out;
    for (const m of fontDict.matchAll(/\/([^\s/<>[\]]+)\s+(\d+)\s+\d+\s+R/g)) {
      const fontObj = objs.get(Number(m[2]));
      const tu = fontObj ? ref(/\/ToUnicode\s+(\d+\s+\d+\s+R)/.exec(fontObj.body)?.[1]) : NaN;
      if (!Number.isFinite(tu)) { out.set(`/${m[1]}`, null); continue; }
      if (!cmapCache.has(tu)) {
        const s = objs.get(tu)?.stream;
        cmapCache.set(tu, s ? parseCMap(latin1(s)) : null);
      }
      out.set(`/${m[1]}`, cmapCache.get(tu) ?? null);
    }
    return out;
  };
  // Pages in document order: follow the page tree from the catalog; fall back to every /Type /Page.
  const pages: Obj[] = [];
  const walk = (num: number, inherited: string | null, depth: number) => {
    const o = objs.get(num);
    if (!o || depth > 30) return;
    const res = entry(objs, o.body, "Resources") ?? inherited;
    if (/\/Type\s*\/Pages\b/.test(o.body)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o.body)?.[1] ?? "";
      for (const k of kids.matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(k[1]), res, depth + 1);
    } else if (/\/Type\s*\/Page\b/.test(o.body)) {
      pages.push({ ...o, body: `${o.body}\n%%res%%${res ?? ""}` });
    }
  };
  const root = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.body));
  const top = root ? ref(/\/Pages\s+(\d+\s+\d+\s+R)/.exec(root.body)?.[1]) : NaN;
  if (Number.isFinite(top)) walk(top, null, 0);
  if (!pages.length) for (const o of objs.values()) if (/\/Type\s*\/Page\b/.test(o.body)) pages.push(o);
  const out: string[] = [];
  let size = 0;
  for (const [i, page] of pages.entries()) {
    const [body, res] = page.body.split("\n%%res%%");
    const fonts = fontMaps(res || entry(objs, body!, "Resources"));
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(body!)?.[1] ?? "";
    let text = "";
    for (const c of contents.matchAll(/(\d+)\s+\d+\s+R/g)) {
      const s = objs.get(Number(c[1]))?.stream;
      if (s) text += `${contentText(latin1(s), fonts)}\n`;
    }
    text = text.trim();
    out.push(`--- Page ${i + 1} ---${text ? `\n${text}` : ""}`);
    size += text.length;
    if (size > maxChars) { out.push("[... the rest is cut to fit ...]"); break; }
  }
  const letters = out.join("").replace(/--- Page \d+ ---/g, "").replace(/\s+/g, "").length;
  return { pages: pages.length, text: out.join("\n\n"), scanned: pages.length > 0 && letters < pages.length * 5 };
}

// A file as text for an agent: a PDF becomes its text (or a note when it has none), anything else is read
// as UTF-8. Used wherever agents read project files.
export function readableFile(buf: Buffer, name: string): string {
  if (/\.(docx|pptx|xlsx)$/i.test(name)) {
    try {
      const t = officeText(buf, name);
      return t ? `[Text from the Office file ${name}]\n${t}` : `[${name}: no text found in the file.]`;
    } catch (error) {
      return `[${name}: the file's text could not be read (${error instanceof Error ? error.message : String(error)}).]`;
    }
  }
  if (!/\.pdf$/i.test(name)) return buf.toString("utf8");
  try {
    const r = pdfText(buf);
    if (r.scanned) return `[${name}: a PDF of ${r.pages} page${r.pages === 1 ? "" : "s"} with no text layer (probably scanned), so its text cannot be read here.]`;
    return `[Text from the PDF ${name}, ${r.pages} page${r.pages === 1 ? "" : "s"}]\n${r.text}`;
  } catch (error) {
    return `[${name}: the PDF's text could not be read (${error instanceof Error ? error.message : String(error)}).]`;
  }
}
