import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { cleanMarkdown, documentTitle, fileNameFor, imageRefs, imageSize, markdownToHtml } from "./document";
import { documentParts, markdownToDocx, unzip } from "./docx";

// A 2×1 PNG.
function png(w = 2, h = 1): Buffer {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(0x89504e47, 0); head.writeUInt32BE(0x0d0a1a0a, 4); head.writeUInt32BE(13, 8); head.write("IHDR", 12);
  head.writeUInt32BE(w, 16); head.writeUInt32BE(h, 20);
  return Buffer.concat([head, Buffer.alloc(16)]);
}

const REPORT = [
  "# PPU210 KU2 Rapport",
  "",
  "<!-- endast-md --> De numeriska resultaten i denna Markdown-version är förväntade värden. <!-- /endast-md -->",
  "",
  "| Storhet | Symbol | Värde |",
  "|---|---|---|",
  "| Avstånd maskinhus–fläns [m] | h | <!-- json:rapport.h 2 -->109,00<!-- /json --> |",
  "",
  "Rotorns svepta area är <!-- json:vind.A_rotor 1 -->45 749,3<!-- /json --> m² och F_N,drag ökar med A_segment.",
  "",
  "![Figur 1. Vindhastighet och tryckkraft.](figurer/fig1.png)",
  "",
  "Figur 1. Vindhastighet och tryckkraft.",
  "",
  "<!-- tabell:kontakter -->",
].join("\n");

describe("a report made ready to read", () => {
  it("removes writer notes and keeps the values they wrap", () => {
    const clean = cleanMarkdown(REPORT);
    expect(clean).not.toContain("<!--");
    expect(clean).not.toContain("Markdown-version");
    expect(clean).toContain("| h | 109,00 |");
    expect(clean).toContain("45 749,3 m²");
  });

  it("keeps notes inside code as they are", () => {
    expect(cleanMarkdown("```html\n<!-- keep -->\n```")).toContain("<!-- keep -->");
  });

  it("finds pictures next to the document, never web or absolute paths", () => {
    expect(imageRefs(`${REPORT}\n![a](https://x.se/a.png)\n![b](/etc/b.png)`)).toEqual(["figurer/fig1.png"]);
  });

  it("reads a picture's size, names the file after the title", () => {
    expect(imageSize(png(640, 480))).toEqual({ width: 640, height: 480 });
    expect(documentTitle(REPORT, "x")).toBe("PPU210 KU2 Rapport");
    expect(fileNameFor('KU2: "rapport"/v1', "pdf")).toBe("KU2 rapport v1.pdf");
  });

  it("makes a page with the picture, its caption once, and no stray marks", () => {
    const html = markdownToHtml(REPORT, "KU2", new Map([["figurer/fig1.png", { mime: "image/png", data: png(), width: 2, height: 1 }]]));
    expect(html).toContain("<h1>PPU210 KU2 Rapport</h1>");
    expect(html).toContain('<img src="data:image/png;base64,');
    expect(html.match(/Vindhastighet och tryckkraft/g)).toHaveLength(2); // alt text and caption
    expect(html).toContain("<td>109,00</td>");
    expect(html).not.toMatch(/<!--|!Figur|<em>N,drag/);
  });

  it("puts the picture in the Word file with its caption, and leaves symbols with underscores alone", () => {
    const image = { mime: "image/png", data: png(1600, 800), width: 1600, height: 800 };
    const parts = documentParts(REPORT, new Map([["figurer/fig1.png", image]]));
    expect(parts.media).toHaveLength(1);
    expect(parts.xml).toContain('r:embed="rIdImg1"');
    expect(parts.xml).toContain('<wp:extent cx="5760000" cy="2880000"/>');
    expect(parts.xml).toContain("F_N,drag ökar med A_segment");
    expect(parts.xml).not.toContain("&lt;!--");
    const files = unzip(markdownToDocx(REPORT, "KU2", new Date(2026, 11, 3), new Map([["figurer/fig1.png", image]])), () => true);
    expect(files.has("word/media/bild1.png")).toBe(true);
    expect(files.get("word/_rels/document.xml.rels")!.toString()).toContain('Target="media/bild1.png"');
    expect(zlib.crc32(files.get("word/media/bild1.png")!)).toBe(zlib.crc32(image.data));
  });

  it("shows only the caption when the picture is missing", () => {
    const html = markdownToHtml("![Figur 2. Kraft.](saknas.png)", "x");
    expect(html).toContain('<p class="caption">Figur 2. Kraft.</p>');
  });
});
