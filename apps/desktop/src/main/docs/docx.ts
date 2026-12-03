import zlib from "node:zlib";
import { cleanMarkdown, type DocImage } from "./document";
import { texParts } from "./tex";

// A Word document (.docx) from Markdown, with no third-party code: a .docx is a ZIP of a few XML files.
// Covers what reports use: title and headings, paragraphs with bold, italic and code, bullet and
// numbered lists, tables, code blocks, quotes and page breaks ("\pagebreak" or "---" on its own line).

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Inline Markdown → runs: **bold**, *italic* / _italic_, `code`, [text](url) as text.

// An equation as Word text: Cambria Math, with lowered and raised parts (x_{a}, x^{2}) as real sub- and superscript.
function mathRuns(src: string): string {
  return texParts(src).map((p) => {
    const align = p.s ? `<w:vertAlign w:val="${p.s === "sub" ? "subscript" : "superscript"}"/>` : "";
    return `<w:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/>${align}</w:rPr><w:t xml:space="preserve">${esc(p.t)}</w:t></w:r>`;
  }).join("");
}

function runs(text: string): string {
  const out: string[] = [];
  const re = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|(?<!\w)_[^_\s][^_]*_(?!\w)|`[^`]+`|\$[^$\n]+\$|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  const plain = (t: string, props = "") => { if (t) out.push(`<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`); };
  for (const m of text.matchAll(re)) {
    plain(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**") || t.startsWith("__")) plain(t.slice(2, -2), "<w:b/>");
    else if (t.startsWith("`")) plain(t.slice(1, -1), '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>');
    else if (t.startsWith("$")) out.push(mathRuns(t.slice(1, -1)));
    else if (t.startsWith("![")) plain(/^!\[([^\]]*)\]/.exec(t)![1]!, "<w:i/>");
    else if (t.startsWith("[")) { const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!; plain(mm[1]!, '<w:color w:val="1F4E9A"/><w:u w:val="single"/>'); }
    else plain(t.slice(1, -1), "<w:i/>");
    last = m.index! + t.length;
  }
  plain(text.slice(last));
  return out.join("");
}

const para = (content: string, style?: string, extra = "") => `<w:p>${style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>` : ""}${content}</w:p>`;

function table(rows: string[][]): string {
  const cols = Math.max(...rows.map((r) => r.length));
  const cell = (t: string, head: boolean) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${para(head ? runs(`**${t.replace(/\*\*/g, "")}**`) : runs(t))}</w:tc>`;
  const body = rows.map((r, i) => `<w:tr>${Array.from({ length: cols }, (_, c) => cell(r[c] ?? "", i === 0)).join("")}</w:tr>`).join("");
  const border = (s: string) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders></w:tblPr>${body}</w:tbl>${para("")}`;
}

// A picture in its own paragraph, scaled to the page width (16 cm at most), with its caption under it.
const EMU_PER_PX = 9525;
const MAX_WIDTH = 16 * 360000;
function picture(id: number, rel: string, image: DocImage): string {
  let cx = image.width * EMU_PER_PX;
  let cy = image.height * EMU_PER_PX;
  if (cx > MAX_WIDTH) { cy = Math.round((cy * MAX_WIDTH) / cx); cx = MAX_WIDTH; }
  return `<w:p><w:pPr><w:jc w:val="center"/><w:keepNext/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Bild ${id}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="bild${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

export interface DocumentParts { xml: string; media: { name: string; rel: string; image: DocImage }[] }

export function markdownToDocumentXml(md: string): string {
  return documentParts(md).xml;
}

export function documentParts(md: string, images: Map<string, DocImage> = new Map()): DocumentParts {
  const lines = cleanMarkdown(md).split("\n");
  const body: string[] = [];
  const media: DocumentParts["media"] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      const code: string[] = [];
      for (i += 1; i < lines.length && !/^```/.test(lines[i]!); i += 1) code.push(lines[i]!);
      for (const c of code.length ? code : [""]) body.push(para(`<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">${esc(c)}</w:t></w:r>`, "Code"));
      continue;
    }
    if (/^\s*(\\pagebreak|---+|\*\*\*+)\s*$/.test(line)) { body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { body.push(para(runs(h[2]!.trim()), h[1]!.length === 1 ? "Title" : `Heading${Math.min(h[1]!.length - 1, 3)}`)); continue; }
    const img = /^\s*!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)\s*$/.exec(line);
    if (img) {
      const caption = img[1]!.trim();
      const found = images.get(img[2]!);
      if (found && /^image\/(png|jpeg)$/.test(found.mime)) {
        const n = media.length + 1;
        const rel = `rIdImg${n}`;
        media.push({ name: `media/bild${n}.${found.mime === "image/png" ? "png" : "jpeg"}`, rel, image: found });
        body.push(picture(n, rel, found));
      }
      if (caption) body.push(para(runs(caption), "Caption"));
      // The writer often repeats the caption as text right under the picture: keep it once.
      if (caption && lines[i + 1] !== undefined && !lines[i + 1]!.trim() && lines[i + 2]?.trim() === caption) i += 2;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      const math: string[] = [];
      for (i += 1; i < lines.length && !/^\s*\$\$\s*$/.test(lines[i]!); i += 1) math.push(lines[i]!);
      body.push(para(mathRuns(math.join(" ")), undefined, '<w:jc w:val="center"/>'));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!); i += 1) {
        const cells = lines[i]!.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      }
      i -= 1;
      if (rows.length) body.push(table(rows));
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (bullet) { body.push(para(`<w:r><w:t xml:space="preserve">•\t</w:t></w:r>${runs(bullet[2]!)}`, "ListParagraph", `<w:ind w:left="${360 + Math.floor(bullet[1]!.length / 2) * 360}" w:hanging="360"/>`)); continue; }
    const num = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
    if (num) { body.push(para(`<w:r><w:t xml:space="preserve">${num[2]}.\t</w:t></w:r>${runs(num[3]!)}`, "ListParagraph", `<w:ind w:left="${360 + Math.floor(num[1]!.length / 2) * 360}" w:hanging="360"/>`)); continue; }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) { body.push(para(runs(quote[1]!), "Quote")); continue; }
    if (!line.trim()) continue;
    // A paragraph runs until a blank line or another block.
    const text = [line.trim()];
    while (i + 1 < lines.length && lines[i + 1]!.trim() && !/^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+[.)]\s|>|\s*\||\s*!\[|\s*\$\$)/.test(lines[i + 1]!)) text.push(lines[(i += 1)]!.trim());
    const joined = text.join(" ");
    body.push(para(runs(joined), /^(Tabell|Table)\s+\d+\./.test(joined) ? "Caption" : undefined));
  }
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return { xml, media };
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="sv-SE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:i/><w:sz w:val="23"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:tabs><w:tab w:val="left" w:pos="360"/></w:tabs></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:i/><w:color w:val="595959"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="60" w:after="200"/></w:pPr><w:rPr><w:i/><w:color w:val="444444"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/></w:pPr></w:style>
</w:styles>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
const docRels = (media: DocumentParts["media"]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media.map((m) => `<Relationship Id="${m.rel}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${m.name}"/>`).join("")}</Relationships>`;
const core = (title: string, now: Date) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>0rqestra</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now.toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`;

// A plain ZIP (deflate), enough for Office: local headers, then the central directory.
export function zip(files: { name: string; data: Buffer }[], now = new Date()): Buffer {
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const packed = zlib.deflateRawSync(f.data);
    const crc = zlib.crc32(f.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, name, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(f.data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

export function markdownToDocx(md: string, title: string, now = new Date(), images: Map<string, DocImage> = new Map()): Buffer {
  const b = (s: string) => Buffer.from(s, "utf8");
  const parts = documentParts(md, images);
  return zip([
    { name: "[Content_Types].xml", data: b(CONTENT_TYPES) },
    { name: "_rels/.rels", data: b(RELS) },
    { name: "docProps/core.xml", data: b(core(title, now)) },
    { name: "word/_rels/document.xml.rels", data: b(docRels(parts.media)) },
    { name: "word/styles.xml", data: b(STYLES) },
    { name: "word/document.xml", data: b(parts.xml) },
    ...parts.media.map((m) => ({ name: `word/${m.name}`, data: m.image.data })),
  ], now);
}

// ---- Reading Office files (docx, pptx, xlsx) as text ------------------------------------------------------

// The files of a ZIP, by name (central directory; stored and deflated entries).
export function unzip(buf: Buffer, wanted: (name: string) => boolean): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("not a ZIP file");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count && p + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extra + comment;
    if (!wanted(name) || local + 30 > buf.length) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    try {
      out.set(name, method === 8 ? zlib.inflateRawSync(data) : data);
    } catch {
      /* a damaged entry is skipped */
    }
  }
  return out;
}

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");

// Plain text from a Word, PowerPoint or Excel file: paragraphs, tables as rows, slides, cell values.
export function officeText(buf: Buffer, name: string): string {
  const kind = /\.docx$/i.test(name) ? "docx" : /\.pptx$/i.test(name) ? "pptx" : /\.xlsx$/i.test(name) ? "xlsx" : null;
  if (!kind) throw new Error("not an Office file");
  const files = unzip(buf, (n) => (kind === "docx" ? n === "word/document.xml" : kind === "pptx" ? /^ppt\/slides\/slide\d+\.xml$/.test(n) : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(n)));
  const text = (b: Buffer | undefined) => (b ? b.toString("utf8") : "");
  if (kind === "docx") {
    const xml = text(files.get("word/document.xml"));
    return unesc(xml
      .replace(/<w:tab\/>/g, "\t").replace(/<w:br\/>/g, "\n")
      .replace(/<\/w:p>(?=<\/w:tc>)/g, "").replace(/<\/w:tc>/g, " | ").replace(/<\/w:tr>/g, "\n")
      .replace(/<\/w:p>/g, "\n").replace(/<[^>]+>/g, "")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  if (kind === "pptx") {
    return [...files.entries()].sort((a, b) => Number(/(\d+)\.xml$/.exec(a[0])![1]) - Number(/(\d+)\.xml$/.exec(b[0])![1]))
      .map(([, b], i) => `--- Slide ${i + 1} ---\n${unesc(text(b).replace(/<\/a:p>/g, "\n").replace(/<[^>]+>/g, "")).replace(/\n{2,}/g, "\n").trim()}`).join("\n\n");
  }
  const shared = [...text(files.get("xl/sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unesc(m[1]!.replace(/<[^>]+>/g, "")));
  return [...files.entries()].filter(([n]) => n.includes("worksheets")).sort((a, b) => a[0].localeCompare(b[0])).map(([, b], i) => {
    const rows = [...text(b).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) => [...r[1]!.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[2] ?? "")?.[1] ?? "";
      return /t="s"/.test(c[1] ?? "") ? shared[Number(v)] ?? "" : unesc(v);
    }).join("\t"));
    return `--- Sheet ${i + 1} ---\n${rows.join("\n")}`;
  }).join("\n\n");
}
