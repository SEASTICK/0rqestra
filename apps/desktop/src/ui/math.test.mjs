import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBlocks, parseInline, withoutOpenMath } from './markdown.mjs';
import { mathFallback, renderMath } from './math.mjs';

const mathOf = (text) => parseBlocks(text).filter((b) => b.type === 'math');
const inlineMath = (text) => parseInline(text).filter((p) => p.t === 'math');

describe('math delimiters that models use', () => {
  it('reads display math as $$ … $$ and \\[ … \\], on their own lines or on the same lines as the markers', () => {
    expect(mathOf('$$\nx^2\n$$')).toEqual([{ type: 'math', text: 'x^2' }]);
    expect(mathOf('\\[\n\\int_0^1 x\\,dx\n\\]')).toEqual([{ type: 'math', text: '\\int_0^1 x\\,dx' }]);
    expect(mathOf('$$E = mc^2$$')).toEqual([{ type: 'math', text: 'E = mc^2' }]);
    expect(mathOf('\\[ a^2 + b^2 = c^2 \\]')).toEqual([{ type: 'math', text: 'a^2 + b^2 = c^2' }]);
    expect(mathOf('$$ \\frac{a}{b}\n+ c $$')).toEqual([{ type: 'math', text: '\\frac{a}{b}\n+ c' }]);
  });

  it('reads align, equation and their relatives standing alone, and keeps matrices and cases inside', () => {
    const text = 'Före\n\n\\begin{align*}\nA &= \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} \\\\\n\\end{align*}\n\nEfter';
    expect(mathOf(text)).toEqual([{ type: 'math', text: '\\begin{align*}\nA &= \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} \\\\\n\\end{align*}' }]);
    expect(parseBlocks(text).map((b) => b.type)).toEqual(['paragraph', 'math', 'paragraph']);
  });

  it('reads inline math as $…$, \\(…\\) and $$…$$ inside a sentence', () => {
    expect(inlineMath('där $E$ och \\(I\\) är konstanter')).toEqual([{ t: 'math', v: 'E' }, { t: 'math', v: 'I' }]);
    expect(inlineMath('summan $$\\sum_k k$$ blir')).toEqual([{ t: 'math', v: '\\sum_k k', display: true }]);
    expect(inlineMath('se \\[x=1\\] här')).toEqual([{ t: 'math', v: 'x=1', display: true }]);
  });

  it('leaves prices, escaped dollars and code alone', () => {
    expect(inlineMath('Det kostar $5 och $10.')).toEqual([]);
    expect(inlineMath('Kostar \\$5 eller \\$x\\$')).toEqual([]);
    expect(parseInline('`$x$`')).toEqual([{ t: 'code', v: '$x$' }]);
    expect(mathOf('```\n$$\nx\n$$\n```')).toEqual([]);
  });

  it('marks a display block that is not closed yet as open (a reply still being written)', () => {
    expect(mathOf('Svar:\n\n$$\n\\frac{a}{')).toEqual([{ type: 'math', text: '\\frac{a}{', open: true }]);
    expect(mathOf('\\begin{align}\nx &= 1')).toEqual([{ type: 'math', text: '\\begin{align}\nx &= 1', open: true }]);
  });
});

describe('math while a reply is being written', () => {
  it('holds back inline math until it is closed, and changes nothing when it is', () => {
    expect(withoutOpenMath('Lasten är \\(P = \\frac{\\pi^2')).toBe('Lasten är ');
    expect(withoutOpenMath('Lasten är $P = \\frac{\\pi^2')).toBe('Lasten är ');
    expect(withoutOpenMath('Summan $$\\sum_{k')).toBe('Summan ');
    expect(withoutOpenMath('Villkoret vid $')).toBe('Villkoret vid ');
    for (const done of ['Lasten är \\(P\\).', 'Lasten är $P$.', 'Det kostar $5', 'Rad ett $x$\nrad två', 'Svar:\n$$\nx']) expect(withoutOpenMath(done)).toBe(done);
  });
});

describe('KaTeX drawing', () => {
  it('uses the vendored, pinned KaTeX', () => {
    const pkg = fs.readFileSync(new URL('../../vendor/katex/PROVENANCE.md', import.meta.url), 'utf8');
    expect(pkg).toContain('`0.19.1`');
    expect(fs.readFileSync(new URL('../../vendor/katex/katex.min.js', import.meta.url), 'utf8')).toContain('0.19.1');
  });

  it('draws fractions, integrals, derivatives, matrices, systems, sums, Greek letters, indices and exponents', () => {
    for (const src of [
      '\\frac{\\pi^2 EI}{L^2}', '\\int_0^1 x e^x \\, dx', '\\frac{d^2 w}{dx^2}', '\\frac{\\partial f}{\\partial x}',
      '\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}', '\\begin{bmatrix} a \\end{bmatrix}', '\\begin{cases} 2x + y = 5 \\\\ x - y = 1 \\end{cases}',
      '\\sum_{k=1}^{n} k^2', '\\alpha + \\beta = \\Gamma', 'a_{ij}^{2}', '\\lim_{x \\to 0} \\frac{\\sin x}{x}', '\\sqrt[3]{x}', '\\vec{F} = m\\vec{a}', '\\R^n',
      '\\begin{align} a &= b \\\\ c &= d \\end{align}',
    ]) {
      const html = renderMath(src, true);
      expect(html, src).toContain('class="katex');
      expect(html, src).not.toContain('katex-error');
    }
    expect(renderMath('x^2', false)).not.toContain('katex-display');
    expect(renderMath('x^2', true)).toContain('katex-display');
  });

  it('refuses anything that could link, load or style, and falls back to readable text for what it cannot draw', () => {
    for (const src of ['\\href{https://evil.example}{x}', '\\url{https://evil.example}', '\\includegraphics{x.png}', '\\htmlClass{a}{x}']) {
      const html = renderMath(src, false);
      expect(html === null || !/href=|<img|class="a"/.test(html), src).toBe(true);
    }
    expect(renderMath('\\frac{a}{', true)).toBeNull();
    expect(renderMath('', true)).toBeNull();
    // The fallback has no LaTeX words left.
    const text = mathFallback('\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}').map((p) => p.t).join('');
    expect(text).not.toMatch(/\\|begin|end|&/);
    expect(text.replace(/\s+/g, ' ').trim()).toBe('1 2 ; 3 4');
  });
});
