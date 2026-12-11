import fs from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { mathLabel, needsCompactTicks } from './visuals.mjs';
import { FIGURE_PURIFY, formula, isVisualLang, limitedMath, parseVisual, samplePlot, sampleSurface, svgImage } from './visuals.mjs';

const require = createRequire(import.meta.url);
const math = limitedMath(require('../../vendor/mathjs/math.min.js'));

describe('reading visual blocks', () => {
  it('knows the block kinds', () => {
    expect(['plot', 'plot3d', 'chart', 'figure', 'mermaid'].every(isVisualLang)).toBe(true);
    expect(isVisualLang('js')).toBe(false);
  });

  it('reads a graph with sliders and fills in sensible defaults', () => {
    const r = parseVisual('plot', '{"title":"y = a·sin(b·x)","x":[-6,6],"functions":[{"expr":"a*sin(b*x)"}],"params":[{"name":"a","min":0,"max":3,"value":1},{"name":"b","min":1,"max":4,"value":9}]}');
    expect(r).toMatchObject({ ok: true, spec: { title: 'y = a·sin(b·x)', x: [-6, 6], y: null, params: [{ name: 'a', value: 1 }, { name: 'b', value: 1 }] } });
  });

  it('refuses what it cannot draw, with a short reason and never the raw block', () => {
    expect(parseVisual('plot', '{not json')).toMatchObject({ ok: false, why: 'The graph could not be read.' });
    expect(parseVisual('plot', '{"functions":[]}')).toMatchObject({ ok: false, why: 'The graph has no function to draw.' });
    expect(parseVisual('plot', '{"functions":[{"expr":"x"}],"params":[{"name":"sin","min":0,"max":1}]}')).toMatchObject({ ok: false });
    expect(parseVisual('chart', '{"x":["a","b"],"series":[{"name":"s","y":[1]}]}')).toMatchObject({ ok: false, why: "The chart's numbers do not match its labels." });
    expect(parseVisual('figure', '<div>hi</div>')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', 'flowchart LR\n A-->B\n click A "https://example.com"')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n A-->B')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', 'flowchart LR\n A["<img src=x>"]-->B')).toMatchObject({ ok: false });
    expect(parseVisual('mermaid', 'flowchart LR\n A[Start] --> B{Klar?}')).toMatchObject({ ok: true });
  });

  it('reads a chart, and a pie keeps one series', () => {
    const r = parseVisual('chart', '{"kind":"pie","x":["A","B"],"series":[{"name":"s","y":[1,2]},{"name":"t","y":[3,4]}]}');
    expect(r).toMatchObject({ ok: true, spec: { kind: 'pie', series: [{ name: 's' }] } });
  });
});

describe('formulas', () => {
  it('evaluates plain math with the declared variables and sliders', () => {
    const f = formula(math, 'a*sin(b*x) + 2^x - sqrt(abs(x)) + pi', ['x', 'a', 'b']);
    expect(f.at({ x: 0, a: 1, b: 1 })).toBeCloseTo(1 + Math.PI);
  });

  it('allows nothing but a plain formula', () => {
    for (const bad of ['evaluate("1")', 'import({})', 'x = 5', 'f(x) = x', 'createUnit("foo")', '"text"', 'parse("1")', 'y + 1', 'x ? 1 : 2', '[1,2]', 'x.constructor']) {
      expect(formula(math, bad, ['x']).error, bad).toBeTruthy();
    }
  });

  it('samples a graph with gaps at asymptotes', () => {
    const spec = parseVisual('plot', '{"x":[-3,3],"y":[-5,5],"functions":[{"expr":"tan(x)"}]}').spec;
    const { lines } = samplePlot(math, spec, {}, 200);
    expect(lines[0].x).toHaveLength(201);
    expect(lines[0].y.some((y) => y === null)).toBe(true);
  });

  it('samples a surface with slider values', () => {
    const spec = parseVisual('plot3d', '{"x":[0,1],"y":[0,1],"z":"a*x*y","params":[{"name":"a","min":0,"max":4,"value":2}]}').spec;
    const s = sampleSurface(math, spec, { a: 3 }, 4);
    expect(s.z[4][4]).toBe(3);
    expect(sampleSurface(math, { ...spec, z: 'evaluate("x")' }, {}).error).toBeTruthy();
  });
});

describe('figures', () => {
  it('turns a cleaned SVG into an image that cannot load anything outside it', () => {
    const src = svgImage('<svg viewBox="0 0 10 10"><rect fill="url(https://evil.test/x)" width="5" height="5"/><path marker-end="url(#arrow)"/></svg>');
    const svg = decodeURIComponent(src.replace('data:image/svg+xml;charset=utf-8,', ''));
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).not.toContain('evil.test');
    expect(svg).toContain('url(#arrow)');
    expect(FIGURE_PURIFY.FORBID_TAGS).toEqual(expect.arrayContaining(['foreignObject', 'script', 'use', 'image', 'a']));
  });
});

describe('the vendored libraries', () => {
  it('are the pinned versions', () => {
    const read = (f) => fs.readFileSync(new URL(`../../vendor/${f}`, import.meta.url), 'utf8');
    expect(read('plotly/PROVENANCE.md')).toContain('`4.3.1`');
    expect(read('plotly/plotly-strict.min.js').slice(0, 400)).toContain('4.3.1');
    expect(require('../../vendor/mathjs/math.min.js').version).toBe('15.3.0');
    expect(read('mermaid/PROVENANCE.md')).toContain('`12.4.1`');
    expect(read('dompurify/purify.min.js').slice(0, 200)).toContain('3.5.1');
  });
});

// Regression (2-D normal distribution, 2026-12): sliders showed "sx", "sy" and "rho" instead of σx, σy and ρ.
describe('slider labels as maths symbols', () => {
  it('shows the symbol for a code name, and keeps words', () => {
    expect(['sx', 'sy', 'rho', 'sigma_x', 'mu2', 'theta', 'Omega'].map(mathLabel)).toEqual(['σx', 'σy', 'ρ', 'σx', 'μ₂', 'θ', 'Ω']);
    expect(['amplitude', 'a', 'Yearly return (%)', 'k'].map(mathLabel)).toEqual(['amplitude', 'a', 'Yearly return (%)', 'k']);
  });
});

describe('y-axis ticks', () => {
  it('shortens only large numbers, so 0.15 is never written as 150m', () => {
    expect(needsCompactTicks([0, 0.05, 0.167])).toBe(false);
    expect(needsCompactTicks([100000, 3823367])).toBe(true);
    expect(needsCompactTicks([NaN, -25000])).toBe(true);
  });
});
