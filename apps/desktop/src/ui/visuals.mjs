// Visual blocks in replies (docs/orchestra-plan.md, "The right way to explain"): a model writes a small declarative
// description in a fenced block, and the window draws it with established libraries (Visual.jsx): Plotly for graphs,
// charts and 3D surfaces, math.js for the formulas, Mermaid for flowcharts, DOMPurify for SVG figures. This file only
// reads and checks the blocks; nothing a model writes is ever run as code.

export const VISUAL_LANGS = new Set(['plot', 'plot3d', 'chart', 'figure', 'mermaid']);
export const isVisualLang = (lang) => VISUAL_LANGS.has(String(lang || '').trim().toLowerCase());

const MAX_JSON = 20000;
const MAX_SVG = 60000;
const MAX_MERMAID = 8000;
const NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,15}$/;
// Names a formula may not use for its own parameters or variables (they are functions or constants).
export const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh', 'exp', 'log', 'log10', 'log2', 'sqrt', 'cbrt', 'abs', 'floor', 'ceil', 'round', 'min', 'max', 'sign', 'pow', 'mod']);
export const CONSTANTS = new Set(['pi', 'e']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v, max = 120) => (typeof v === 'string' ? v.replace(/\p{Cc}/gu, ' ').trim().slice(0, max) : '');
const range = (v, fallback) => {
  if (!Array.isArray(v) || v.length !== 2) return fallback;
  const a = num(v[0]);
  const b = num(v[1]);
  if (a === null || b === null || !(b > a) || b - a > 1e9) return fallback;
  return [a, b];
};

function failed(lang, title, why) {
  return { ok: false, lang, title: title || null, why };
}

function readJson(body) {
  if (body.length > MAX_JSON) return { error: 'is too large' };
  try {
    const v = JSON.parse(body);
    return v && typeof v === 'object' && !Array.isArray(v) ? { value: v } : { error: 'could not be read' };
  } catch {
    return { error: 'could not be read' };
  }
}

// Short ticks (12.4k, 3.82M) only for large numbers: for small ones "~s" writes 0.15 as "150m" (milli).
export function needsCompactTicks(values) {
  let max = 0;
  for (const v of values) if (Number.isFinite(v)) max = Math.max(max, Math.abs(v));
  return max >= 10_000;
}

// A slider named like a maths symbol shows the symbol: "rho" → ρ, "sx" or "sigma_x" → σx, "mu2" → μ₂. A label the
// model wrote in words is kept as it is.
const GREEK = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉' };
export function mathLabel(label) {
  const raw = String(label ?? '').trim();
  const short = /^s([xyz]{1,2})$/.exec(raw);
  if (short) return `σ${short[1]}`;
  const m = /^([A-Za-z]+?)_?([xyz]{1,2}|\d{1,2})?$/.exec(raw);
  const base = m && GREEK[m[1].toLowerCase()];
  if (!base) return raw;
  const upper = m[1][0] === m[1][0].toUpperCase() && m[1].toLowerCase() !== m[1] ? base.toUpperCase() : base;
  const rest = m[2] ?? '';
  return upper + (/^\d+$/.test(rest) ? [...rest].map((d) => SUB[d]).join('') : rest);
}

function readParams(list, reserved) {
  if (list === undefined) return { params: [] };
  if (!Array.isArray(list) || list.length > 4) return { error: 'Its sliders could not be read.' };
  const params = [];
  for (const p of list) {
    const name = typeof p?.name === 'string' ? p.name.trim() : '';
    const min = num(p?.min);
    const max = num(p?.max);
    if (!NAME.test(name) || reserved.has(name) || FUNCTIONS.has(name) || CONSTANTS.has(name) || params.some((q) => q.name === name)) return { error: `The slider "${text(name, 20)}" has a name that cannot be used.` };
    if (min === null || max === null || !(max > min)) return { error: `The slider "${name}" has no usable range.` };
    const step = num(p?.step);
    const value = num(p?.value);
    params.push({ name, min, max, step: step && step > 0 && step <= max - min ? step : (max - min) / 100, value: value !== null && value >= min && value <= max ? value : min, label: mathLabel(text(p?.label, 40) || name) });
  }
  return { params };
}

// Reads one block. { ok: true, lang, spec } to draw, or { ok: false, lang, title, why } for a short notice.
export function parseVisual(lang, body) {
  const kind = String(lang || '').trim().toLowerCase();
  const source = String(body || '').trim();
  if (kind === 'figure') {
    if (source.length > MAX_SVG) return failed(kind, null, 'The figure is too large.');
    if (!/^<svg[\s>]/i.test(source) || !/<\/svg>\s*$/i.test(source)) return failed(kind, null, 'The figure is not an SVG drawing.');
    return { ok: true, lang: kind, spec: { svg: source, title: text(/<title>([^<]*)<\/title>/i.exec(source)?.[1] || '') || null } };
  }
  if (kind === 'mermaid') {
    if (source.length > MAX_MERMAID) return failed(kind, null, 'The diagram is too large.');
    const first = source.split('\n').find((l) => l.trim() && !l.trim().startsWith('%%'))?.trim() || '';
    if (!/^(flowchart|graph|sequenceDiagram|stateDiagram(-v2)?|timeline|pie)\b/.test(first)) return failed(kind, null, 'This kind of diagram is not supported.');
    // Interaction and HTML are not drawn: click handlers, links and directives that change the settings.
    if (/^\s*(click|href|callback)\b/im.test(source) || /%%\s*\{/.test(source) || /<\s*\/?\s*[a-z]/i.test(source)) return failed(kind, null, 'The diagram asks for links or HTML, which are not drawn.');
    return { ok: true, lang: kind, spec: { source } };
  }
  if (!VISUAL_LANGS.has(kind)) return failed(kind, null, 'Unknown kind of visual.');
  const read = readJson(source);
  if (read.error) return failed(kind, null, `The ${kind === 'chart' ? 'chart' : kind === 'plot3d' ? '3D surface' : 'graph'} ${read.error}.`);
  const v = read.value;
  const title = text(v.title) || null;
  if (kind === 'plot') {
    const functions = Array.isArray(v.functions) ? v.functions : typeof v.expr === 'string' ? [{ expr: v.expr }] : [];
    if (!functions.length || functions.length > 4) return failed(kind, title, 'The graph has no function to draw.');
    const { params, error } = readParams(v.params, new Set(['x']));
    if (error) return failed(kind, title, error);
    const list = functions.map((f) => ({ expr: text(f?.expr, 300), label: text(f?.label, 60) }));
    if (list.some((f) => !f.expr)) return failed(kind, title, 'A function in the graph is empty.');
    return { ok: true, lang: kind, spec: { title, x: range(v.x, [-10, 10]), y: v.y === undefined ? null : range(v.y, null), functions: list, params, xLabel: text(v.xLabel, 40) || 'x', yLabel: text(v.yLabel, 40) || 'y' } };
  }
  if (kind === 'plot3d') {
    const expr = text(v.z, 300);
    if (!expr) return failed(kind, title, 'The surface has no formula.');
    const { params, error } = readParams(v.params, new Set(['x', 'y']));
    if (error) return failed(kind, title, error);
    return { ok: true, lang: kind, spec: { title, x: range(v.x, [-5, 5]), y: range(v.y, [-5, 5]), z: expr, params, xLabel: text(v.xLabel, 40) || 'x', yLabel: text(v.yLabel, 40) || 'y', zLabel: text(v.zLabel, 40) || 'z' } };
  }
  // chart
  const chartKind = ['bar', 'line', 'scatter', 'pie'].includes(v.kind) ? v.kind : 'bar';
  const x = Array.isArray(v.x) ? v.x.slice(0, 200).map((c) => (typeof c === 'number' && Number.isFinite(c) ? c : text(String(c ?? ''), 40))) : null;
  const series = (Array.isArray(v.series) ? v.series : Array.isArray(v.y) ? [{ name: '', y: v.y }] : []).slice(0, chartKind === 'pie' ? 1 : 8);
  if (!x || !x.length || !series.length) return failed(kind, title, 'The chart has no data.');
  const rows = [];
  for (const s of series) {
    if (!Array.isArray(s?.y) || s.y.length !== x.length || s.y.some((n) => num(n) === null)) return failed(kind, title, 'The chart\'s numbers do not match its labels.');
    rows.push({ name: text(s.name, 40), y: s.y });
  }
  return { ok: true, lang: kind, spec: { title, kind: chartKind, x, series: rows, xLabel: text(v.xLabel, 40), yLabel: text(v.yLabel, 40) } };
}

// ---- Formulas (math.js) ------------------------------------------------------------------------------------------

// A math.js instance without the functions that could reach outside a plain formula.
export function limitedMath(mathjs) {
  const m = mathjs.create(mathjs.all);
  const parse = m.parse;
  const off = () => { throw new Error('Not allowed in a formula.'); };
  m.import({ import: off, createUnit: off, evaluate: off, parse: off, simplify: off, derivative: off, resolve: off, compile: off, reviver: off }, { override: true });
  // Only the parser is handed out; every formula is checked node by node (formula) before it is evaluated.
  return { parse };
}

const ALLOWED_NODES = new Set(['OperatorNode', 'ConstantNode', 'SymbolNode', 'FunctionNode', 'ParenthesisNode']);

// Checks a formula against the variables and parameters the block declares; returns a function of a scope, or an error.
export function formula(math, expr, names) {
  let node;
  try {
    node = math.parse(String(expr).replace(/\*\*/g, '^'));
  } catch {
    return { error: `The formula "${text(expr, 40)}" could not be read.` };
  }
  let problem = null;
  node.traverse((n, path, parent) => {
    if (problem) return;
    if (!ALLOWED_NODES.has(n.type)) { problem = 'uses something that is not a plain formula'; return; }
    if (n.type === 'ConstantNode' && typeof n.value !== 'number') { problem = 'uses text where a number belongs'; return; }
    if (n.type === 'FunctionNode' && !(n.fn?.type === 'SymbolNode' && FUNCTIONS.has(n.fn.name))) { problem = 'uses a function that is not allowed'; return; }
    if (n.type === 'SymbolNode' && !(parent?.type === 'FunctionNode' && path === 'fn') && !names.includes(n.name) && !CONSTANTS.has(n.name)) problem = `uses "${n.name}", which is neither a variable nor a slider`;
    if (n.type === 'OperatorNode' && !['add', 'subtract', 'multiply', 'divide', 'pow', 'unaryMinus', 'unaryPlus', 'mod'].includes(n.fn)) problem = 'uses an operator that is not allowed';
  });
  if (problem) return { error: `The formula "${text(expr, 40)}" ${problem}.` };
  const code = node.compile();
  return {
    at: (scope) => {
      try {
        const y = code.evaluate({ ...scope });
        return typeof y === 'number' && Number.isFinite(y) ? y : null;
      } catch {
        return null;
      }
    },
  };
}

const valuesOf = (params, values) => Object.fromEntries(params.map((p) => [p.name, Number.isFinite(values?.[p.name]) ? values[p.name] : p.value]));

// Points of each function of a graph, with gaps where it is undefined or jumps (tan at pi/2).
export function samplePlot(math, spec, values, n = 400) {
  const scope = valuesOf(spec.params, values);
  const names = ['x', ...spec.params.map((p) => p.name)];
  const [a, b] = spec.x;
  const out = [];
  for (const f of spec.functions) {
    const fn = formula(math, f.expr, names);
    if (fn.error) return { error: fn.error };
    const xs = [];
    const ys = [];
    for (let i = 0; i <= n; i++) {
      const x = a + ((b - a) * i) / n;
      xs.push(x);
      ys.push(fn.at({ ...scope, x }));
    }
    // A jump far beyond the visible range (an asymptote) is drawn as a gap, not a vertical line.
    const span = spec.y ? spec.y[1] - spec.y[0] : null;
    if (span) for (let i = 1; i < ys.length; i++) if (ys[i] !== null && ys[i - 1] !== null && Math.abs(ys[i] - ys[i - 1]) > span * 4) ys[i] = null;
    out.push({ label: f.label || f.expr, x: xs, y: ys });
  }
  return { lines: out };
}

// The grid of a surface z = f(x, y).
export function sampleSurface(math, spec, values, n = 60) {
  const scope = valuesOf(spec.params, values);
  const fn = formula(math, spec.z, ['x', 'y', ...spec.params.map((p) => p.name)]);
  if (fn.error) return { error: fn.error };
  const xs = Array.from({ length: n + 1 }, (_, i) => spec.x[0] + ((spec.x[1] - spec.x[0]) * i) / n);
  const ys = Array.from({ length: n + 1 }, (_, i) => spec.y[0] + ((spec.y[1] - spec.y[0]) * i) / n);
  const z = ys.map((y) => xs.map((x) => fn.at({ ...scope, x, y })));
  return { x: xs, y: ys, z };
}

// ---- Figures (SVG) -----------------------------------------------------------------------------------------------

// DOMPurify settings for a teaching figure: plain shapes and text only.
export const FIGURE_PURIFY = {
  USE_PROFILES: { svg: true },
  FORBID_TAGS: ['foreignObject', 'a', 'image', 'use', 'style', 'script', 'animate', 'animateMotion', 'animateTransform', 'set', 'iframe', 'feImage'],
  FORBID_ATTR: ['style', 'href', 'xlink:href', 'onload', 'onclick', 'onerror'],
};

// The cleaned SVG as an image: an image cannot run scripts or load anything, a second layer behind the cleaning.
export const SANS = "-apple-system, 'Segoe UI', system-ui, Helvetica, Arial, sans-serif";
export function svgImage(cleanSvg) {
  let svg = String(cleanSvg || '').trim();
  if (!/^<svg[\s>]/i.test(svg)) return null;
  // Anything that still points outside the figure is removed (url() other than its own #ids).
  svg = svg.replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, 'none');
  if (!/\sxmlns=/.test(svg.slice(0, 200))) svg = svg.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  // An image cannot use the page's fonts: without a font of its own, text falls back to a serif face.
  const head = svg.slice(0, svg.indexOf('>') + 1);
  if (!/\sfont-family=/.test(head)) svg = svg.replace(/^<svg/i, `<svg font-family="${SANS}"`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// What a block says while it is still being written, and its kind in words.
export function visualNoun(lang) {
  return { plot: 'graph', plot3d: '3D surface', chart: 'chart', figure: 'figure', mermaid: 'diagram' }[lang] || 'visual';
}
