import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { markdownToDocumentXml, markdownToDocx, officeText, zip } from "./docx";

// Reads a ZIP back (central directory → each file), to check what Word will open.
function unzip(buf: Buffer): Map<string, string> {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i += 1) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), local = buf.readUInt32LE(p + 42), crc = buf.readUInt32LE(p + 16);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const lname = buf.readUInt16LE(local + 26);
    const data = zlib.inflateRawSync(buf.subarray(local + 30 + lname, local + 30 + lname + size));
    expect(zlib.crc32(data) >>> 0).toBe(crc);
    out.set(name, data.toString("utf8"));
    p += 46 + nameLen;
  }
  return out;
}

describe("Word documents from Markdown", () => {
  it("packs a valid .docx with the parts Word needs", () => {
    const files = unzip(markdownToDocx("# KU2\n\nHej", "KU2", new Date(2026, 11, 1, 12, 0, 0)));
    expect([...files.keys()]).toEqual(["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "word/_rels/document.xml.rels", "word/styles.xml", "word/document.xml"]);
    expect(files.get("docProps/core.xml")).toContain("<dc:title>KU2</dc:title>");
    expect(files.get("word/document.xml")).toContain('<w:pStyle w:val="Title"/>');
  });

  it("turns headings, emphasis, lists, tables, quotes, code and page breaks into Word paragraphs", () => {
    const xml = markdownToDocumentXml("# Rapport\n## 1. Inledning\nDet **viktiga** och *antagna* & `F=m*a`.\n\n- Lager\n1. Steg\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n> Citat\n\n---\n\n```\nkod <x>\n```");
    expect(xml).toContain('<w:pStyle w:val="Heading1"/>');
    expect(xml).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">viktiga</w:t>');
    expect(xml).toContain('<w:rPr><w:i/></w:rPr><w:t xml:space="preserve">antagna</w:t>');
    expect(xml).toContain("&amp;");
    expect(xml).toContain("•\t");
    expect(xml).toContain("1.\t");
    expect(xml.match(/<w:tr>/g)).toHaveLength(2);
    expect(xml).toContain('<w:pStyle w:val="Quote"/>');
    expect(xml).toContain('<w:br w:type="page"/>');
    expect(xml).toContain("kod &lt;x&gt;");
  });
});

describe("reading Office files as text", () => {
  it("reads back what the app writes as Word, tables as rows", () => {
    const text = officeText(markdownToDocx("# Mall\n\nHej **värld**.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n", "Mall"), "mall.docx");
    expect(text).toContain("Mall");
    expect(text).toContain("Hej värld.");
    expect(text).toContain("A | B |");
    expect(text).toContain("1 | 2 |");
  });
  it("reads slides and sheets", () => {
    const b = (n: string, d: string) => ({ name: n, data: Buffer.from(d, "utf8") });
    const pptx = zip([b("ppt/slides/slide2.xml", "<p:sld><a:p><a:r><a:t>Andra</a:t></a:r></a:p></p:sld>"), b("ppt/slides/slide1.xml", "<p:sld><a:p><a:r><a:t>Första &amp; bäst</a:t></a:r></a:p></p:sld>")]);
    expect(officeText(pptx, "f.pptx")).toBe("--- Slide 1 ---\nFörsta & bäst\n\n--- Slide 2 ---\nAndra");
    const xlsx = zip([b("xl/sharedStrings.xml", "<sst><si><t>Namn</t></si><si><t>Last</t></si></sst>"), b("xl/worksheets/sheet1.xml", '<worksheet><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>Axel</v></c><c><v>1200</v></c></row></worksheet>')]);
    expect(officeText(xlsx, "f.xlsx")).toBe("--- Sheet 1 ---\nNamn\tLast\nAxel\t1200");
  });
});
