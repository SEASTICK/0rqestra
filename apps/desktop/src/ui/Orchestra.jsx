// The orchestra view in the project panel: Orqestra in the middle, every available AI model around it, the models
// that really work now lit up, and lines while work really moves between them (orchestra.mjs builds it all from real
// events). A circle or rows; the classic agent tree stays one click away for people who build their own team.
import React, { useEffect, useMemo, useState } from 'react';
import { AILogo } from './AddAI.jsx';
import { accentFor, nodeFacts, orchestraLayout, orchestraModel, workingSummary } from './orchestra.mjs';
import { useNow } from './Activity.jsx';
import { elapsed } from './live-chat.mjs';

// A gentle curve between two points (in the 0-100 square), bowed towards the middle so lines do not cross the circle.
function curve(a, b) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const cx = mx + (50 - mx) * 0.35, cy = my + (50 - my) * 0.35;
  return `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`;
}

// The Add AI catalogue (the same list as AI & Billing), read once: the models Orqestra can connect, shown dimmed.
let catalogOnce = null;
function useCatalog() {
  const [catalog, setCatalog] = useState([]);
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.connections : null;
    if (!api?.catalog) return undefined;
    let live = true;
    catalogOnce ||= Promise.resolve(api.catalog()).then((r) => (Array.isArray(r?.catalog) ? r.catalog : [])).catch(() => { catalogOnce = null; return []; });
    catalogOnce.then((c) => live && setCatalog(c));
    return () => { live = false; };
  }, []);
  return catalog;
}

export function Orchestra({ tools, messages, lead, leadLog, graph, view = 'circle', Mark }) {
  const catalog = useCatalog();
  const live = messages.some((m) => (m.kind === 'assistant' && m.status === 'streaming') || m.planning?.status === 'running' || (m.kind === 'team' && m.run?.status === 'running'));
  // The clock only runs while something works (for the time on active models and the two-minute handover line).
  const now = useNow(live || (leadLog || []).some((e) => Date.now() - e.at < 130_000));
  const model = useMemo(() => orchestraModel({ tools, messages, lead, leadLog, graph, catalog, now }), [tools, messages, lead, leadLog, graph, catalog, now]);
  const [picked, setPicked] = useState(null);
  const layout = orchestraLayout(model.nodes.length, view, model.network.length);
  const at = (id) => (id === 'orqestra' ? layout.center : layout.nodes[model.nodes.findIndex((n) => n.id === id)]);
  const chosen = model.nodes.find((n) => n.id === picked) || model.network.find((n) => n.id === picked) || null;
  const summary = workingSummary(model);
  if (!model.nodes.length) return <div className="orchestra orchestra-empty"><p>No AI is connected yet. Connect one in AI &amp; Billing, and its models appear here.</p></div>;
  return (
    <div className={`orchestra orchestra-${view} ${model.working.length ? 'is-live' : ''}`} onClick={(e) => { if (e.target === e.currentTarget) setPicked(null); }}>
      <svg className="orchestra-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {/* The ring the models sit on: a place, not a connection (lines only show real work moving). */}
        {view === 'circle' && layout.outer && <ellipse className="orch-ring orch-ring-outer" cx={layout.center.x} cy={layout.center.y} rx={layout.outer} ry={layout.outer} vectorEffect="non-scaling-stroke"/>}
        {view === 'circle' && layout.radius && <ellipse className="orch-ring" cx={layout.center.x} cy={layout.center.y} rx={layout.radius} ry={layout.radius} vectorEffect="non-scaling-stroke"/>}
        {model.edges.map((e) => {
          const a = at(e.from), b = at(e.to);
          if (!a || !b) return null;
          const to = model.nodes.find((n) => n.id === e.to);
          const from = model.nodes.find((n) => n.id === e.from);
          const color = accentFor((e.kind === 'review' ? from : to)?.vendor);
          return <path key={e.id} className={`orch-edge orch-edge-${e.kind}`} d={e.from === 'orqestra' ? `M ${a.x} ${a.y} L ${b.x} ${b.y}` : curve(a, b)} style={{ '--orch-accent': color }} vectorEffect="non-scaling-stroke"><title>{e.kind === 'review' ? `${from?.name} reviews ${to?.name}'s work: ${e.label}` : e.kind === 'handover' ? `${to?.name} took over as Lead from ${from?.name}` : `${to?.name}: ${e.label}`}</title></path>;
        })}
      </svg>
      <div className={`orch-center ${model.center.state === 'working' || model.working.length ? 'is-active' : ''}`} style={{ left: `${layout.center.x}%`, top: `${layout.center.y}%` }}>
        <span className="orch-center-mark">{Mark ? <Mark size={30}/> : 'O'}</span>
        <strong>Orqestra</strong>
        <span className="orch-center-line">{summary || 'Ready'}</span>
      </div>
      {model.nodes.map((n, i) => (
        <button type="button" key={n.id} className={`orch-node ${n.active ? 'is-active' : 'is-idle'} ${n.lead ? 'is-lead' : ''} ${picked === n.id ? 'is-picked' : ''}`} style={{ left: `${layout.nodes[i].x}%`, top: `${layout.nodes[i].y}%`, '--orch-accent': accentFor(n.vendor) }} aria-pressed={picked === n.id} title={`${n.name}${n.active ? ` · ${n.activity}` : ''}`} onClick={() => setPicked(picked === n.id ? null : n.id)}>
          <span className="orch-node-logo">{n.vendor ? <AILogo id={n.vendor} size={20}/> : <span className="orch-node-initial">{n.name.slice(0, 1)}</span>}</span>
          <span className="orch-node-name">{n.name}</span>
          <span className="orch-node-line">{n.active ? <>{n.activity}{n.since ? ` · ${elapsed(Math.max(0, now - n.since))}` : ''}</> : n.lead ? 'Lead' : n.roles.length ? n.roles.slice(0, 2).join(' · ') : n.tool}</span>
          {n.lead && <span className="orch-lead-badge" aria-label="Leads the work now">Lead</span>}
        </button>
      ))}
      {model.network.map((n, i) => (
        <button type="button" key={n.id} className={`orch-node is-network ${picked === n.id ? 'is-picked' : ''}`} style={{ left: `${layout.network[i].x}%`, top: `${layout.network[i].y}%`, '--orch-accent': accentFor(n.vendor) }} aria-pressed={picked === n.id} title={`${n.name} · not connected`} onClick={() => setPicked(picked === n.id ? null : n.id)}>
          <span className="orch-node-logo"><AILogo id={n.vendor} size={15}/></span>
          <span className="orch-node-name">{n.name}</span>
        </button>
      ))}
      {chosen && (
        <div className="orch-details" role="dialog" aria-label={`${chosen.name}: what it does`}>
          <div className="orch-details-head"><span className="orch-node-logo">{chosen.vendor ? <AILogo id={chosen.vendor} size={18}/> : null}</span><div><strong>{chosen.name}</strong><span>{chosen.tool}</span></div><button type="button" className="orch-details-close" aria-label="Close" onClick={() => setPicked(null)}>×</button></div>
          <dl>{nodeFacts(chosen).map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>
        </div>
      )}
    </div>
  );
}
