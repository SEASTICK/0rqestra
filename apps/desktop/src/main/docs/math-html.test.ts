import { describe, expect, it } from "vitest";
import { markdownToHtml, normalizeMath } from "./document";
import { katexCss, katexHtml } from "./math-html";

describe("math in documents", () => {
  it("brings the delimiters models use to one form, and leaves code alone", () => {
    expect(normalizeMath("där \\(E\\) är modulen")).toBe("där $E$ är modulen");
    expect(normalizeMath("\\[\nx^2\n\\]")).toBe("$$\nx^2\n$$");
    expect(normalizeMath("\\[ x^2 \\]")).toBe("$$\nx^2\n$$");
    expect(normalizeMath("$$x^2$$")).toBe("$$\nx^2\n$$");
    expect(normalizeMath("\\begin{align*}\na &= b\n\\end{align*}")).toBe("$$\n\\begin{align*}\na &= b\n\\end{align*}\n$$");
    expect(normalizeMath("```\n\\(x\\)\n```")).toBe("```\n\\(x\\)\n```");
  });

  it("draws equations with KaTeX in a PDF, with its fonts inside the page", () => {
    const html = markdownToHtml("# Rapport\n\nLasten är \\(P = \\frac{\\pi^2 EI}{L^2}\\).\n\n$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n\nPris: $5 och $10.", "Rapport", new Map(), "katex");
    expect(html).toContain('class="katex"');
    expect(html).toContain("katex-display");
    expect(html).toContain("data:font/woff2;base64,");
    expect(html).not.toMatch(/url\(fonts\//);
    expect(html).toContain("Pris: $5 och $10.");
    expect(html).not.toMatch(/\\frac|\\int|\\pi/);
  });

  it("keeps equations as readable text for pasting, without KaTeX's styles", () => {
    const html = markdownToHtml("Lasten är $P = \\frac{\\pi^2 EI}{L^2}$.", "R");
    expect(html).not.toContain('class="katex"');
    expect(html).toContain("π");
    expect(html).not.toContain("@font-face");
  });

  it("refuses links and leaves what KaTeX cannot draw as text", () => {
    expect(katexHtml("\\href{https://evil.example}{x}", false) ?? "").not.toContain("href=");
    expect(katexHtml("\\frac{a}{", true)).toBeNull();
    expect(katexCss()).toContain("@font-face");
    expect(markdownToHtml("$$\n\\frac{a}{\n$$", "R", new Map(), "katex")).toContain('class="equation"');
  });
});
