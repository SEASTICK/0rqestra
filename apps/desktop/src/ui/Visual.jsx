// Draws the visual blocks of a reply (visuals.mjs reads and checks them) with established libraries, loaded from the
// app's own files only when a reply needs them: Plotly (strict build) for graphs, charts and 3D surfaces, math.js for
// the formulas, Mermaid for flowcharts and DOMPurify for SVG figures. Figures and diagrams are shown as images, which
// cannot run scripts or load anything. A block that cannot be drawn says so in one line, never as raw JSON or SVG.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FIGURE_PURIFY, SANS, limitedMath, needsCompactTicks, parseVisual, samplePlot, sampleSurface, svgImage, visualNoun } from './visuals.mjs';

const LIBS = {
  plotly: ['plotly-strict.min.js', 'Plotly'],
  math: ['math.min.js', 'math'],
  mermaid: ['mermaid.min.js', 'mermaid'],
  purify: ['purify.min.js', 'DOMPurify'],
};
const loading = {};
// One <script> per library, from the app's own folder (the page's Content Security Policy allows only 'self').
export function loadLib(name) {
  const [file, global] = LIBS[name];
  if (window[global]) return Promise.resolve(window[global]);
  if (!loading[name]) {
    loading[name] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = file;
      s.async = true;
      s.onload = () => (window[global] ? resolve(window[global]) : reject(new Error(`${file} did not load`)));
      s.onerror = () => { delete loading[name]; reject(new Error(`${file} could not be loaded`)); };
      document.head.appendChild(s);
    });
  }
  return loading[name];
}
let limited = null;
const mathLib = () => loadLib('math').then((m) => (limited ||= limitedMath(m)));

// The page's theme, followed while the block is on screen.
function useDark() {
  const read = () => document.documentElement.getAttribute('data-theme') === 'dark' || (document.documentElement.getAttribute('data-theme') !== 'light' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const o = new MutationObserver(() => setDark(read()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => o.disconnect();
  }, []);
  return dark;
}

const PALETTE = ['#6d5efc', '#e8590c', '#0ca678', '#1c7ed6', '#d6336c', '#f59f00', '#5c940d', '#862e9c'];
// The theme's colours for every kind of plot: ink for values, a quieter tone for axes, a faint grid.
export function plotColors(dark) {
  return dark
    ? { ink: '#ececec', muted: '#a3a3a3', ticks: '#c4c4c4', grid: 'rgba(255,255,255,0.08)', axis: 'rgba(255,255,255,0.28)', zero: 'rgba(255,255,255,0.35)', hover: '#262626', pane: '#232326', grid3d: '#3a3a3e', ink3d: '#b8b8bc' }
    : { ink: '#1f1f1f', muted: '#6b6b6b', ticks: '#4a4a4f', grid: 'rgba(0,0,0,0.07)', axis: 'rgba(0,0,0,0.25)', zero: 'rgba(0,0,0,0.3)', hover: '#ffffff', pane: '#f7f7f9', grid3d: '#e2e2e6', ink3d: '#55555a' };
}
// One axis: readable ticks (12 400 → 12.4k, 3 823 367 → 3.82M), a line along the plot, its unit as the title.
export function plotAxis(dark, title, { compact = false } = {}) {
  const c = plotColors(dark);
  return {
    title: { text: title || '', font: { size: 13, color: c.ink }, standoff: 10 },
    gridcolor: c.grid, zerolinecolor: c.zero, linecolor: c.axis, showline: true, ticks: 'outside', ticklen: 4, tickcolor: c.axis,
    tickfont: { size: 12, color: c.ticks }, automargin: true, separatethousands: true, nticks: 7,
    ...(compact ? { tickformat: '~s' } : {}),
  };
}
function plotLayout(dark, extra = {}) {
  const c = plotColors(dark);
  return {
    // Only the room the axes need (automargin adds it): no empty band around the plot.
    margin: { l: 6, r: 10, t: 6, b: 6, pad: 0 }, paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', autosize: true,
    font: { color: c.ink, family: 'inherit', size: 12 }, colorway: PALETTE,
    xaxis: plotAxis(dark, extra.xLabel), yaxis: plotAxis(dark, extra.yLabel, { compact: true }),
    legend: { orientation: 'h', x: 0, xanchor: 'left', y: 1.02, yanchor: 'bottom', font: { size: 11, color: c.muted }, bgcolor: 'rgba(0,0,0,0)' },
    hoverlabel: { bgcolor: c.hover, bordercolor: c.axis, font: { color: c.ink, size: 12 } },
  };
}
const PLOT_CONFIG = { displaylogo: false, responsive: true, displayModeBar: 'hover', modeBarButtonsToRemove: ['toImage', 'select2d', 'lasso2d', 'sendDataToCloud', 'autoScale2d', 'hoverClosestCartesian', 'hoverCompareCartesian', 'toggleSpikelines'] };

function Notice({ lang, title, why }) {
  return <div className="vis vis-failed" role="note"><strong>{title || `The ${visualNoun(lang)}`}</strong> could not be drawn. {why}</div>;
}

function Frame({ title, children, foot = null }) {
  return <figure className="vis">{title && <figcaption className="vis-title">{title}</figcaption>}{children}{foot}</figure>;
}

function Sliders({ params, values, onChange }) {
  if (!params.length) return null;
  return <div className="vis-params">{params.map((p) => {
    const v = values[p.name];
    const shown = Math.abs(v) >= 100 || Number.isInteger(v) ? String(Math.round(v * 100) / 100) : v.toFixed(Math.min(4, Math.max(1, -Math.floor(Math.log10(p.step || 0.01)))));
    const fill = `${Math.round(((v - p.min) / (p.max - p.min || 1)) * 1000) / 10}%`;
    return <label key={p.name}><span className="vis-param-head"><span>{p.label}</span><output>{Number(shown).toLocaleString(undefined, { maximumFractionDigits: 4 }) || shown}</output></span><input type="range" min={p.min} max={p.max} step={p.step} value={v} style={{ '--fill': fill }} onChange={(e) => onChange({ ...values, [p.name]: Number(e.target.value) })} aria-label={p.label}/></label>;
  })}</div>;
}

// Draws with Plotly once the libraries are there, and again whenever the data or the theme changes.
function usePlotly(build, deps) {
  const ref = useRef(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    Promise.all([loadLib('plotly'), mathLib()]).then(([Plotly, math]) => {
      if (!live || !ref.current) return;
      const made = build(math);
      if (made.error) { setError(made.error); return; }
      setError(null);
      Plotly.react(ref.current, made.data, made.layout, PLOT_CONFIG);
    }).catch((e) => live && setError(String(e?.message || e)));
    return () => { live = false; };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  // The plot follows the chat's width (the window, a side panel opening, a narrower column), not only the window's.
  useEffect(() => {
    const node = ref.current;
    const seen = typeof ResizeObserver === 'function' && node ? new ResizeObserver(() => { if (node.data && window.Plotly) window.Plotly.Plots.resize(node); }) : null;
    if (seen) seen.observe(node);
    return () => { seen?.disconnect(); if (node && window.Plotly) window.Plotly.purge(node); };
  }, []);
  return { ref, error };
}

function PlotView({ spec }) {
  const dark = useDark();
  const [values, setValues] = useState(() => Object.fromEntries(spec.params.map((p) => [p.name, p.value])));
  const { ref, error } = usePlotly((math) => {
    const s = samplePlot(math, spec, values);
    if (s.error) return s;
    const layout = plotLayout(dark, spec);
    layout.xaxis.range = spec.x;
    if (spec.y) layout.yaxis.range = spec.y;
    layout.showlegend = s.lines.length > 1;
    if (!needsCompactTicks(s.lines.flatMap((l) => l.y))) delete layout.yaxis.tickformat;
    // Moving a slider keeps the person's zoom and pan.
    layout.uirevision = 'plot';
    layout.hovermode = s.lines.length > 1 ? 'x unified' : 'closest';
    const xName = spec.xLabel && spec.xLabel !== 'x' ? spec.xLabel : 'x';
    return { data: s.lines.map((l, i) => ({ type: 'scatter', mode: 'lines', x: l.x, y: l.y, name: l.label, connectgaps: false, line: { width: i ? 2 : 2.6, ...(i ? { dash: s.lines.length > 2 ? 'solid' : 'dash' } : {}) }, ...(i === 0 && s.lines.length <= 2 ? { fill: 'tozeroy', fillcolor: dark ? 'rgba(124,108,240,0.12)' : 'rgba(109,94,252,0.08)' } : {}), hovertemplate: `${s.lines.length > 1 ? `${l.label}: ` : `${xName} = %{x:,.3~g}<br>`}%{y:,.4~g}<extra></extra>` })), layout };
  }, [spec, values, dark]);
  if (error) return <Notice lang="plot" title={spec.title} why={error}/>;
  return <Frame title={spec.title} foot={<Sliders params={spec.params} values={values} onChange={setValues}/>}><div className="vis-plot" ref={ref}/></Frame>;
}

function SurfaceView({ spec }) {
  const dark = useDark();
  const [values, setValues] = useState(() => Object.fromEntries(spec.params.map((p) => [p.name, p.value])));
  const { ref, error } = usePlotly((math) => {
    const s = sampleSurface(math, spec, values);
    if (s.error) return s;
    const layout = plotLayout(dark);
    const c = plotColors(dark);
    // WebGL ignores transparency in these colours, so the 3D scene gets solid ones per theme.
    const axis = (t) => ({ title: { text: t, font: { size: 13, color: c.ink3d } }, tickfont: { size: 11, color: c.ink3d }, gridcolor: c.grid3d, zerolinecolor: c.grid3d, linecolor: c.grid3d, showline: true, backgroundcolor: c.pane, showbackground: true, showspikes: false, nticks: 6 });
    // The camera is set once (uirevision): moving a slider or switching the theme keeps the person's rotation and zoom.
    layout.scene = { xaxis: axis(spec.xLabel), yaxis: axis(spec.yLabel), zaxis: axis(spec.zLabel), camera: { eye: { x: 1.3, y: 1.3, z: 0.75 } }, aspectmode: 'manual', aspectratio: { x: 1, y: 1, z: 0.65 }, domain: { x: [0, 1], y: [0, 1] }, uirevision: 'surface' };
    layout.margin = { l: 0, r: 0, t: 0, b: 0 };
    layout.uirevision = 'surface';
    return { data: [{ type: 'surface', x: s.x, y: s.y, z: s.z, colorscale: 'Viridis', showscale: false, lighting: { ambient: 0.75, diffuse: 0.6, specular: 0.15, roughness: 0.6 }, hovertemplate: `${spec.xLabel} %{x:.3~g}<br>${spec.yLabel} %{y:.3~g}<br>${spec.zLabel} %{z:.3~g}<extra></extra>`, contours: { z: { show: true, usecolormap: true, highlightcolor: dark ? '#fff' : '#333', project: { z: true } } } }], layout };
  }, [spec, values, dark]);
  if (error) return <Notice lang="plot3d" title={spec.title} why={error}/>;
  return <Frame title={spec.title} foot={<><Sliders params={spec.params} values={values} onChange={setValues}/><p className="vis-hint">Drag to rotate, scroll to zoom.</p></>}><div className="vis-plot vis-plot3d" ref={ref}/></Frame>;
}

function ChartView({ spec }) {
  const dark = useDark();
  const [table, setTable] = useState(false);
  const { ref, error } = usePlotly(() => {
    const layout = plotLayout(dark, spec);
    layout.showlegend = spec.kind === 'pie' || spec.series.length > 1;
    if (!needsCompactTicks(spec.series.flatMap((x) => x.y))) delete layout.yaxis.tickformat;
    const data = spec.kind === 'pie'
      ? [{ type: 'pie', labels: spec.x, values: spec.series[0].y, hole: 0.35, sort: false, marker: { colors: PALETTE } }]
      : spec.series.map((s) => ({ type: spec.kind === 'bar' ? 'bar' : 'scatter', mode: spec.kind === 'line' ? 'lines+markers' : spec.kind === 'scatter' ? 'markers' : undefined, x: spec.x, y: s.y, name: s.name || spec.yLabel || 'Value' }));
    return { data, layout };
  }, [spec, dark]);
  if (error) return <Notice lang="chart" title={spec.title} why={error}/>;
  const foot = <div className="vis-foot"><button type="button" className="vis-link" onClick={() => setTable(!table)}>{table ? 'Hide data' : 'Show data'}</button>
    {table && <table className="vis-table"><thead><tr><th>{spec.xLabel || ''}</th>{spec.series.map((s, i) => <th key={i}>{s.name || spec.yLabel || 'Value'}</th>)}</tr></thead>
      <tbody>{spec.x.map((x, r) => <tr key={r}><td>{String(x)}</td>{spec.series.map((s, i) => <td key={i}>{s.y[r]}</td>)}</tr>)}</tbody></table>}</div>;
  return <Frame title={spec.title} foot={foot}><div className="vis-plot" ref={ref}/></Frame>;
}

function VisualPending({ kind }) {
  return <div className="vis-pending vis-flow" role="status" aria-label={`Drawing ${visualNoun(kind)}`}><span aria-hidden="true"/></div>;
}

function FigureView({ spec }) {
  const [src, setSrc] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    loadLib('purify').then((DOMPurify) => {
      const image = svgImage(DOMPurify.sanitize(spec.svg, FIGURE_PURIFY));
      if (!live) return;
      if (image) setSrc(image); else setError('Nothing drawable was left after cleaning it.');
    }).catch((e) => live && setError(String(e?.message || e)));
    return () => { live = false; };
  }, [spec]);
  if (error) return <Notice lang="figure" title={spec.title} why={error}/>;
  return <Frame title={spec.title}>{src ? <img className="vis-figure" src={src} alt={spec.title || 'Figure'}/> : <VisualPending kind="figure"/>}</Frame>;
}

// Mermaid draws one diagram at a time.
let mermaidQueue = Promise.resolve();
function MermaidView({ spec }) {
  const dark = useDark();
  const [src, setSrc] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    mermaidQueue = mermaidQueue.then(async () => {
      try {
        const [mermaid, DOMPurify] = await Promise.all([loadLib('mermaid'), loadLib('purify')]);
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: SANS });
        const { svg } = await mermaid.render(`orq-mermaid-${Math.random().toString(36).slice(2, 10)}`, spec.source);
        // Mermaid styles its drawing with an inline <style>; as an image nothing in it can load or run.
        const clean = DOMPurify.sanitize(svg, { ...FIGURE_PURIFY, FORBID_TAGS: FIGURE_PURIFY.FORBID_TAGS.filter((t) => t !== 'style'), ADD_TAGS: ['style'] });
        const image = svgImage(clean);
        if (live) { if (image) setSrc(image); else setError('Nothing drawable was left after cleaning it.'); }
      } catch (e) {
        if (live) setError(String(e?.message || e).split('\n')[0].slice(0, 160));
      }
    });
    return () => { live = false; };
  }, [spec, dark]);
  if (error) return <Notice lang="mermaid" title={null} why={error}/>;
  return <Frame title={null}>{src ? <img className="vis-figure vis-diagram" src={src} alt="Diagram"/> : <VisualPending kind="mermaid"/>}</Frame>;
}

export function VisualBlock({ lang, text, closed }) {
  const kind = String(lang || '').trim().toLowerCase();
  const parsed = useMemo(() => (closed === false ? null : parseVisual(kind, text)), [kind, text, closed]);
  if (!parsed) return <VisualPending kind={kind}/>;
  if (!parsed.ok) return <Notice lang={kind} title={parsed.title} why={parsed.why}/>;
  if (kind === 'plot') return <PlotView spec={parsed.spec}/>;
  if (kind === 'plot3d') return <SurfaceView spec={parsed.spec}/>;
  if (kind === 'chart') return <ChartView spec={parsed.spec}/>;
  if (kind === 'figure') return <FigureView spec={parsed.spec}/>;
  return <MermaidView spec={parsed.spec}/>;
}
