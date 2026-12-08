// Draws the visual blocks of a reply (visuals.mjs reads and checks them) with established libraries, loaded from the
// app's own files only when a reply needs them: Plotly (strict build) for graphs, charts and 3D surfaces, math.js for
// the formulas, Mermaid for flowcharts and DOMPurify for SVG figures. Figures and diagrams are shown as images, which
// cannot run scripts or load anything. A block that cannot be drawn says so in one line, never as raw JSON or SVG.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FIGURE_PURIFY, SANS, limitedMath, parseVisual, samplePlot, sampleSurface, svgImage, visualNoun } from './visuals.mjs';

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
function plotLayout(dark, extra = {}) {
  const ink = dark ? '#e6e6e6' : '#1f1f1f';
  const grid = dark ? '#333' : '#ececec';
  const axis = (title) => ({ title: { text: title || '' }, gridcolor: grid, zerolinecolor: dark ? '#666' : '#bbb', linecolor: grid, automargin: true });
  return {
    margin: { l: 44, r: 12, t: 12, b: 40 }, paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)',
    font: { color: ink, family: 'inherit', size: 12 }, colorway: PALETTE, xaxis: axis(extra.xLabel), yaxis: axis(extra.yLabel),
    legend: { orientation: 'h', y: -0.2 }, hoverlabel: { bgcolor: dark ? '#222' : '#fff', bordercolor: grid, font: { color: ink } },
  };
}
const PLOT_CONFIG = { displaylogo: false, responsive: true, modeBarButtonsToRemove: ['toImage', 'select2d', 'lasso2d', 'sendDataToCloud'] };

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
    return <label key={p.name}><span>{p.label}</span><input type="range" min={p.min} max={p.max} step={p.step} value={v} onChange={(e) => onChange({ ...values, [p.name]: Number(e.target.value) })} aria-label={p.label}/><output>{shown}</output></label>;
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
  useEffect(() => { const node = ref.current; return () => { if (node && window.Plotly) window.Plotly.purge(node); }; }, []);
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
    return { data: s.lines.map((l) => ({ type: 'scatter', mode: 'lines', x: l.x, y: l.y, name: l.label, connectgaps: false, line: { width: 2.4 }, hovertemplate: 'x = %{x:.3~g}<br>y = %{y:.3~g}<extra></extra>' })), layout };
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
    const axis = (t) => ({ title: { text: t }, gridcolor: dark ? '#444' : '#ddd', backgroundcolor: 'rgba(0,0,0,0)', showbackground: false });
    layout.scene = { xaxis: axis(spec.xLabel), yaxis: axis(spec.yLabel), zaxis: axis(spec.zLabel), camera: { eye: { x: 1.35, y: 1.35, z: 0.75 } }, domain: { x: [0, 1], y: [0, 1] } };
    layout.margin = { l: 0, r: 0, t: 0, b: 0 };
    // Moving a slider keeps the person's rotation and zoom.
    layout.uirevision = 'surface';
    return { data: [{ type: 'surface', x: s.x, y: s.y, z: s.z, colorscale: 'Viridis', showscale: false, contours: { z: { show: true, usecolormap: true, highlightcolor: '#fff', project: { z: true } } } }], layout };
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
