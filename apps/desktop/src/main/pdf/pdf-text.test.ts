import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { pdfText } from "./pdf-text";

// A PDF from object bodies (strings, or { dict, stream } for streams). The reader scans objects, so no xref is needed.
type Part = string | { dict: string; stream: Buffer };
function pdf(parts: Part[]): Buffer {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")];
  parts.forEach((p, i) => {
    if (typeof p === "string") chunks.push(Buffer.from(`${i + 1} 0 obj\n${p}\nendobj\n`, "latin1"));
    else chunks.push(Buffer.from(`${i + 1} 0 obj\n<< ${p.dict} /Length ${p.stream.length} >>\nstream\n`, "latin1"), p.stream, Buffer.from("\nendstream\nendobj\n", "latin1"));
  });
  chunks.push(Buffer.from("trailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1"));
  return Buffer.concat(chunks);
}
// The ASCII85 encoding, written out here so the test checks the reader against the definition.
function ascii85(buf: Buffer): string {
  let out = "";
  for (let i = 0; i < buf.length; i += 4) {
    const chunk = [...buf.subarray(i, i + 4)];
    const n = chunk.length;
    while (chunk.length < 4) chunk.push(0);
    let v = ((chunk[0]! << 24) >>> 0) + (chunk[1]! << 16) + (chunk[2]! << 8) + chunk[3]!;
    if (v === 0 && n === 4) { out += "z"; continue; }
    const digits: string[] = [];
    for (let k = 0; k < 5; k += 1) { digits.unshift(String.fromCharCode((v % 85) + 33)); v = Math.floor(v / 85); }
    out += digits.slice(0, n + 1).join("");
  }
  return out;
}
const flate = (s: string) => ({ dict: "/Filter /FlateDecode", stream: zlib.deflateSync(Buffer.from(s, "latin1")) });

describe("text out of a PDF", () => {
  it("reads a simple page with a standard font, Swedish letters and two lines", () => {
    const content = "BT /F1 12 Tf 20 700 Td (Rapport i tillverkningsteknik) Tj 0 -16 Td (L\\344s kapitel 3 och sv\\345ra uppgifter.) Tj ET";
    const doc = pdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      { dict: "", stream: Buffer.from(content, "latin1") },
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ]);
    const r = pdfText(doc);
    expect(r.pages).toBe(1);
    expect(r.scanned).toBe(false);
    expect(r.text).toBe("--- Page 1 ---\nRapport i tillverkningsteknik\nLäs kapitel 3 och svåra uppgifter.");
  });

  it("reads compressed pages with embedded fonts and a ToUnicode map, packed in an object stream, in page order", () => {
    const cmap = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
      "2 beginbfchar <0003> <0020> <0010> <00E4> endbfchar\n1 beginbfrange <0024> <003D> <0041> endbfrange\nendcmap end end";
    // "HEJ" = 0x2B 0x28 0x2D (A at 0x24), then a space and "ä".
    const page1 = "BT /F0 10 Tf 1 0 0 1 50 700 Tm [<002B0028>-50<002D>] TJ <0003> Tj <0010> Tj ET";
    const page2 = "BT /F0 10 Tf 1 0 0 1 50 700 Tm <0026> Tj ET";
    // Objects 3 and 4 (the pages) live only inside the object stream (object 10).
    const o3 = "<< /Type /Page /Parent 2 0 R /Contents 7 0 R /Resources 5 0 R >>";
    const head = `3 0 4 ${o3.length + 1} `;
    const body = `${head}${o3} << /Type /Page /Parent 2 0 R /Contents 8 0 R /Resources 5 0 R >>`;
    const doc = pdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Placeholder >>",
      "<< /Type /Placeholder >>",
      "<< /Font << /F0 6 0 R >> >>",
      "<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Calibri /Encoding /Identity-H /ToUnicode 9 0 R >>",
      flate(page1),
      flate(page2),
      flate(cmap),
      { dict: `/Type /ObjStm /N 2 /First ${head.length} /Filter /FlateDecode`, stream: zlib.deflateSync(Buffer.from(body, "latin1")) },
    ].map((p, i) => (i === 2 || i === 3 ? "<< >>" : p)));
    const fixed = Buffer.from(doc.toString("latin1").replace("3 0 obj\n<< >>\nendobj\n", "").replace("4 0 obj\n<< >>\nendobj\n", ""), "latin1");
    const r = pdfText(fixed);
    expect(r.pages).toBe(2);
    // A small kerning gap (-50) is not a space between words.
    expect(r.text).toBe("--- Page 1 ---\nHEJ ä\n\n--- Page 2 ---\nC");
  });

  it("reads streams encoded with ASCII85 before compression (as ReportLab writes them)", () => {
    const stream = Buffer.from(`${ascii85(zlib.deflateSync(Buffer.from("BT /F1 12 Tf 20 700 Td (Kodad med ASCII85) Tj ET", "latin1")))}~>`, "latin1");
    const doc = pdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      { dict: "/Filter [/ASCII85Decode /FlateDecode]", stream },
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]);
    expect(pdfText(doc).text).toBe("--- Page 1 ---\nKodad med ASCII85");
  });

  it("says when a PDF has pages but no text (a scan), and refuses what is not a PDF", () => {
    const doc = pdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>",
      { dict: "", stream: Buffer.from("q 600 0 0 800 0 0 cm /Im0 Do Q", "latin1") },
      { dict: "/Type /XObject /Subtype /Image /Filter /DCTDecode", stream: Buffer.from([0xff, 0xd8, 0xff]) },
    ]);
    expect(pdfText(doc)).toMatchObject({ pages: 1, scanned: true });
    expect(() => pdfText(Buffer.from("hello"))).toThrow(/not a PDF/);
  });
});
