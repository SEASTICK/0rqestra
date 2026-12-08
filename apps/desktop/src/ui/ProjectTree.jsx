// The Row view: the project's living tree (docs/project-view-plan.md). People on top, Orqestra under them, the twelve
// AI families on a rail, and below them one box per model or agent that really works now, with the products they
// make. project-tree.mjs builds and places it all from real records; this file only draws it.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AILogo } from './AddAI.jsx';
import { Pic } from './Avatars.jsx';
import { useNow } from './Activity.jsx';
import { elapsed } from './live-chat.mjs';
import { useLiveWork } from './LiveWork.jsx';
import { actionsFor, between, FAMILIES, lightsPending, MOVE_MS, projectTree, relayout, treeLayout, treeLights, WORLD } from './project-tree.mjs';

const LEAVE_MS = 650;

// One action from a box's details: a short text box and a send button. The action does the real thing (group chat,
// shared tasks, a direct request) and says how it went; nothing is shown as sent before it was.
function Compose({ action, onSend }) {
  const [text, setText] = useState('');
  const [state, setState] = useState({ busy: false, done: null, error: null });
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim() || state.busy) return;
    setState({ busy: true, done: null, error: null });
    try {
      const done = await onSend(text);
      if (done === false) {
        setState({ busy: false, done: null, error: null });
        return;
      }
      setText('');
      setState({ busy: false, done: typeof done === 'string' ? done : 'Sent.', error: null });
    } catch (err) {
      setState({ busy: false, done: null, error: String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
  };
  const long = text.length > action.max;
  return (
    <form className="pt-compose" onSubmit={send}>
      <label><span>{action.label}</span>
        <textarea rows={action.max > 300 ? 3 : 2} value={text} placeholder={action.placeholder} onChange={(e) => { setText(e.target.value); if (state.done || state.error) setState({ busy: false, done: null, error: null }); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(e); }} />
      </label>
      {action.hint && <small>{action.hint}</small>}
      {long && <small className="pt-compose-error">At most {action.max} characters.</small>}
      {state.error && <small className="pt-compose-error" role="alert">{state.error}</small>}
      {state.done && <small className="pt-compose-done" role="status">{state.done}</small>}
      <button type="submit" className="pt-action" disabled={!text.trim() || long || state.busy}>{state.busy ? 'Sending…' : action.id === 'task' ? 'Add task' : action.id === 'ask' ? 'Send request' : 'Send'}</button>
    </form>
  );
}
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.2;
const VENDOR = Object.fromEntries(FAMILIES.map((f) => [f.id, f.vendor]));

// The Add AI catalogue, read once (the same list as AI & Billing): which families could be connected there.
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

// Boxes that just left stay a moment with a fading class, so folding away is soft instead of instant.
function useLeaving(items) {
  const last = useRef(new Map());
  const [leaving, setLeaving] = useState([]);
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id));
    const gone = [...last.current.values()].filter((i) => !ids.has(i.id));
    last.current = new Map(items.map((i) => [i.id, i]));
    if (!gone.length) return undefined;
    setLeaving((l) => [...l.filter((x) => !ids.has(x.id) && !gone.some((g) => g.id === x.id)), ...gone]);
    const t = setTimeout(() => setLeaving((l) => l.filter((x) => !gone.some((g) => g.id === x.id))), LEAVE_MS);
    return () => clearTimeout(t);
  }, [items]);
  return leaving.filter((x) => !items.some((i) => i.id === x.id));
}

const ProductIcon = ({ kind }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    {kind === 'Document'
      ? <><path d="M4 1.5h5.5L12.5 4.5v10h-8.5z"/><path d="M9.5 1.5v3h3M6 8h4.5M6 10.5h4.5"/></>
      : <><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M1.5 5.5h13M4 4h.01M6 4h.01"/></>}
  </svg>
);

const initial = (name) => String(name || '?').trim().charAt(0).toUpperCase() || '?';

// The facts shown when a box is clicked.
function factsFor(item, tree, now) {
  if (!item) return [];
  if (item.kind === 'person') return [{ label: 'Status', value: item.data.line }, ...(item.data.you ? [{ label: 'Who', value: 'You' }] : [])];
  if (item.kind === 'orq') {
    const lead = tree.families.find((f) => f.line.startsWith('Lead · '));
    return [
      { label: 'Now', value: tree.orq.line },
      { label: 'Role', value: 'Conducts the work: chooses the models, gives out tasks and checks the results. No model is a permanent Manager.' },
      ...(lead ? [{ label: 'Lead', value: `${lead.line.slice(7)} (${lead.name})` }] : []),
    ];
  }
  if (item.kind === 'fam') {
    const f = item.data;
    if (!f.connected) return [{ label: 'Status', value: 'Not connected' }, { label: 'To use it', value: f.available ? 'Connect it in AI & Billing, and Orqestra can give it work.' : 'Not available in Orqestra yet.' }];
    return [
      { label: 'Status', value: f.working ? `${f.working} working now` : 'Connected' },
      { label: 'Models', value: 'Each model shows as its own box while it works.' },
      { label: 'Earlier', value: f.earlier ? `${f.earlier} finished in this chat` : 'Nothing yet in this chat' },
    ];
  }
  if (item.kind === 'agent') {
    const w = item.data;
    const parent = w.parent ? tree.work.find((x) => x.id === w.parent) : null;
    return [
      { label: 'Model', value: `${w.name}${w.model && w.model !== w.name ? ` (${w.model})` : ''}` },
      ...(w.agentName ? [{ label: 'Agent', value: w.agentName }] : []),
      { label: w.state === 'past' ? 'Did' : 'Now', value: w.line },
      ...(w.state !== 'past' && w.since ? [{ label: 'Time', value: elapsed(Math.max(0, now - w.since)) }] : []),
      ...(parent ? [{ label: 'Started by', value: parent.agentName || parent.name }] : []),
      ...(w.lead ? [{ label: 'Lead', value: 'Leads the work now' }] : []),
      ...(w.source === 'partner' ? [{ label: 'Runs for', value: tree.people.find((p) => p.personId === w.userId)?.name || 'A teammate' }] : []),
    ];
  }
  if (item.kind === 'gh') {
    const g = item.data;
    return [
      { label: 'Repository', value: `${g.repo} (private to its owner on GitHub)` },
      { label: 'Now', value: g.line },
      ...(g.branch ? [{ label: 'Branch', value: g.branch }] : []),
      { label: 'Rule', value: 'Each run works on its own branch. Orqestra never merges; you review and merge.' },
      ...(g.history.length > 1 ? [{ label: 'Earlier', value: g.history.slice(1).map((h) => h.line).join(' · ') }] : []),
    ];
  }
  const p = item.data;
  return [
    { label: 'Type', value: p.kind },
    { label: 'Status', value: p.state },
    { label: 'Made by', value: p.facts.madeBy.length ? p.facts.madeBy.join(', ') : 'Not recorded' },
    ...(p.facts.builtBy.length ? [{ label: 'Built on by', value: p.facts.builtBy.join(', ') }] : []),
    ...(p.facts.reviewedBy.length ? [{ label: 'Reviewed by', value: p.facts.reviewedBy.join(', ') }] : []),
  ];
}

// collab (phase 4): { shared, canAsk(agentId), onMessage(person, text, about), onTask(person, title), onAsk(agentId, text),
// onChat(work) }. Each handler does the real thing and returns a short result line, false (nothing was done), or throws.
// The layout as drawn now: the target layout, or part-way to it while boxes move (MOVE_MS). Only animates while a move
// runs, and not at all for people who ask for reduced motion.
function useMoving(target) {
  const [shown, setShown] = useState(target.pos);
  const from = useRef(target.pos);
  const current = useRef(target.pos);
  useEffect(() => {
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || typeof requestAnimationFrame !== 'function') { current.current = target.pos; setShown(target.pos); return undefined; }
    from.current = current.current;
    const start = performance.now();
    let raf = 0;
    const step = (t) => {
      const k = Math.min(1, (t - start) / MOVE_MS);
      const pos = between(from.current, target.pos, k);
      current.current = pos;
      setShown(pos);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target.pos]);
  // Until the first step of a new move, boxes stay where they were (a new box is at its place).
  return useMemo(() => relayout(target, shown === target.pos ? target.pos : between(shown, target.pos, 0)), [target, shown]);
}

export function ProjectTree({ tools, messages, graph, lead, people, products, liveProjectId = null, selfId = null, Mark, onOpenProduct, onOpenLink = null, collab = null }) {
  const catalog = useCatalog();
  // Teammates' agents from Live Sync (only in a shared project with a Live Event Server; otherwise none).
  const { work: liveWork, connection } = useLiveWork(liveProjectId);
  const partners = useMemo(() => (liveProjectId && connection !== 'off' ? (liveWork?.agents || []).filter((a) => a.userId !== selfId) : []), [liveProjectId, connection, liveWork, selfId]);
  const [open, setOpen] = useState({});
  const [picked, setPicked] = useState(null);
  const tree = useMemo(() => projectTree({ tools, catalog, messages, graph, lead, people, products, partners, open }), [tools, catalog, messages, graph, lead, people, products, partners, open]);
  // Compact families when the panel is narrow; decided by the panel's width only, never by the work shown.
  const [compact, setCompact] = useState(false);
  const target = useMemo(() => treeLayout(tree, { compact }), [tree, compact]);
  // Boxes move to their new places in steps the view draws itself, and every line is drawn from the same positions
  // in each step, so a branch never comes loose from its box while the tree rearranges (relayout, project-tree.mjs).
  const layout = useMoving(target);
  // The clock ticks only while something works or a light runs.
  const now = useNow(tree.counts.working > 0 || lightsPending(tree));
  const lights = useMemo(() => treeLights(tree, layout, now), [tree, layout, now]);

  // The camera: fitted to the panel when it opens and when the panel changes size (until the person zooms or pans
  // themselves); zoom with the wheel or the buttons, pan by dragging the background, Fit to see everything again.
  // The camera never moves by itself when work changes, so the tree does not jump.
  const stage = useRef(null);
  const [camera, setCamera] = useState({ x: 0, y: 0, z: 1 });
  const moved = useRef(false);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const fit = useCallback((force = false) => {
    const el = stage.current;
    if (!el) return;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    const small = w < 1100;
    setCompact(small);
    if (moved.current && !force) return;
    moved.current = false;
    const b = treeLayout(treeRef.current, { compact: small }).bounds;
    const z = Math.max(MIN_ZOOM, Math.min((w - 16) / b.w, (h - 56) / b.h, 1.15));
    setCamera({ z, x: w / 2 - (b.x + b.w / 2) * z, y: 12 - b.y * z });
  }, []);
  useLayoutEffect(() => {
    const el = stage.current;
    fit();
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  const zoomAt = useCallback((factor, cx, cy) => {
    moved.current = true;
    setCamera((c) => {
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.z * factor));
      return { z, x: cx - (cx - c.x) * (z / c.z), y: cy - (cy - c.y) * (z / c.z) };
    });
  }, []);
  // The wheel zooms around the pointer (a listener that can prevent the page from scrolling).
  useEffect(() => {
    const el = stage.current;
    if (!el) return undefined;
    const wheel = (e) => {
      // The details panel scrolls by itself; the wheel zooms only over the tree.
      if (e.target instanceof Element && e.target.closest('.pt-details')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 300), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomAt]);
  const drag = useRef(null);
  const down = (e) => {
    if (e.button !== 0 || e.target.closest('button, .pt-details')) return;
    drag.current = { x: e.clientX, y: e.clientY, cx: camera.x, cy: camera.y, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    moved.current = true;
    setCamera((c) => ({ ...c, x: d.cx + dx, y: d.cy + dy }));
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) setPicked(null);
  };
  const zoomButton = (factor) => { const el = stage.current; if (el) zoomAt(factor, el.clientWidth / 2, el.clientHeight / 2); };

  // Every box, in drawing order.
  const items = useMemo(() => [
    ...tree.people.map((p) => ({ id: p.id, kind: 'person', data: p })),
    { id: 'orq', kind: 'orq', data: tree.orq },
    ...tree.families.map((f) => ({ id: `fam:${f.id}`, kind: 'fam', data: f })),
    ...tree.work.map((w) => ({ id: w.id, kind: 'agent', data: w })),
    ...tree.products.map((p) => ({ id: p.id, kind: 'prod', data: p })),
    ...(tree.github || []).map((g) => ({ id: g.id, kind: 'gh', data: g })),
  ], [tree]);
  const leaving = useLeaving(items);
  const last = useRef({});
  for (const i of items) if (layout.pos[i.id]) last.current[i.id] = layout.pos[i.id];
  const chosen = items.find((i) => i.id === picked) || null;

  const box = (item, gone = false) => {
    const at = layout.pos[item.id] || last.current[item.id];
    if (!at) return null;
    const d = item.data;
    let cls = `pt-box pt-${item.kind}`;
    let icon = null;
    let name = '';
    let line = '';
    let extra = null;
    if (item.kind === 'person') {
      cls += ` is-${d.presence}`;
      icon = <Pic userId={d.avatarId} text={initial(d.name)} className="pt-ic pt-avatar"><i className="pt-presence"/></Pic>;
      name = d.name;
      line = d.line;
    } else if (item.kind === 'orq') {
      cls += d.busy ? ' is-busy' : '';
      icon = <span className="pt-ic pt-mark">{Mark ? <Mark size={30}/> : 'O'}</span>;
      name = 'Orqestra';
      line = d.line;
    } else if (item.kind === 'fam') {
      cls += `${d.connected ? '' : ' is-off'}${d.working ? ' is-used' : ''}`;
      icon = <span className="pt-ic"><AILogo id={d.vendor} size={17}/></span>;
      name = d.name;
      line = d.line;
    } else if (item.kind === 'agent') {
      cls += ` is-${d.state}`;
      icon = <span className="pt-ic"><AILogo id={VENDOR[d.family]} size={17}/></span>;
      name = d.name;
      line = d.state === 'past' ? `Done · ${d.line}` : d.line;
      if (d.lead && d.state !== 'past') extra = <span className="pt-lead">Lead</span>;
    } else if (item.kind === 'gh') {
      cls += ` is-${d.state}`;
      icon = <span className="pt-ic pt-gh-ic"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.2v9.6M18 10.2c0 4-6 3.4-11 7"/></svg></span>;
      name = d.name;
      line = d.line;
    } else {
      cls += d.building ? ' is-building' : '';
      icon = <span className="pt-ic pt-prod-ic"><ProductIcon kind={d.kind}/></span>;
      name = d.name;
      line = d.line;
    }
    if (gone) cls += ' is-leaving';
    if (picked === item.id) cls += ' is-picked';
    const off = item.kind === 'fam' && !d.connected;
    return (
      <div key={item.id} className="pt-node" style={{ left: at.x, top: at.y }} data-id={item.id}>
        <button type="button" className={cls} aria-pressed={picked === item.id} title={`${name} · ${line}`} tabIndex={gone ? -1 : 0} onClick={(e) => { e.stopPropagation(); setPicked(picked === item.id ? null : item.id); }} aria-disabled={off || undefined}>
          {icon}
          <span className="pt-text"><span className="pt-name">{name}</span><span className="pt-line">{line}</span></span>
          {extra}
        </button>
        {item.kind === 'fam' && d.earlier > 0 && !gone && (
          <button type="button" className="pt-hist" aria-expanded={d.open} title={d.open ? 'Hide the earlier work' : `Show ${d.earlier} earlier`} onClick={(e) => { e.stopPropagation(); setOpen((o) => ({ ...o, [d.id]: !o[d.id] })); }}>
            {d.open ? 'Hide' : `${d.earlier} earlier`}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className={`project-tree ${compact ? 'is-compact' : ''} ${drag.current?.moved ? 'is-dragging' : ''}`} ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }}>
      <div className="pt-world" style={{ width: WORLD.width, transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})` }}>
        <svg className="pt-edges" width={WORLD.width} height="2000" aria-hidden="true">
          {layout.edges.map((e) => <path key={e.id} className={`pt-edge ${e.kind}`} d={e.d} pathLength="100"/>)}
          {lights.map((l) => <path key={`light:${l.id}`} className={`pt-light ${l.tone}`} d={l.d} pathLength="100"/>)}
        </svg>
        {items.map((i) => box(i))}
        {leaving.map((i) => box(i, true))}
      </div>
      <div className="pt-zoom" role="group" aria-label="Zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomButton(1 / 1.2)}>−</button>
        <span aria-live="off">{Math.round(camera.z * 100)}%</span>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomButton(1.2)}>+</button>
        <button type="button" className="pt-fit" title="Fit the whole tree in the panel" onClick={() => fit(true)}>Fit</button>
      </div>
      {chosen && (
        <div className="pt-details" role="dialog" aria-label={`${chosen.data.name || 'Orqestra'}: details`} onClick={(e) => e.stopPropagation()}>
          <div className="pt-details-head"><strong>{chosen.kind === 'orq' ? 'Orqestra' : chosen.data.name}</strong><button type="button" aria-label="Close" onClick={() => setPicked(null)}>×</button></div>
          <dl>{factsFor(chosen, tree, now).map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>
          {chosen.kind === 'fam' && chosen.data.earlier > 0 && <button type="button" className="pt-action" onClick={() => setOpen((o) => ({ ...o, [chosen.data.id]: !o[chosen.data.id] }))}>{chosen.data.open ? 'Hide earlier work' : `Show ${chosen.data.earlier} earlier`}</button>}
          {chosen.kind === 'prod' && chosen.data.facts.history.length > 0 && (
            <div className="pt-history"><strong>History</strong>
              <ol>{chosen.data.facts.history.map((h) => <li key={h.id}><span>{h.what}</span><span>{h.who}</span>{h.at ? <time>{elapsed(Math.max(0, now - h.at))} ago</time> : null}</li>)}</ol>
              {chosen.data.facts.changes > chosen.data.facts.history.length && <small>{chosen.data.facts.changes - chosen.data.facts.history.length} earlier not shown</small>}
            </div>
          )}
          {actionsFor(chosen, { shared: Boolean(collab?.shared), canAsk: collab?.canAsk, personName: (uid) => tree.people.find((p) => p.personId === uid)?.name }).map((a) => {
            if (a.id === 'open') return onOpenProduct ? <button key={a.id} type="button" className="pt-action" onClick={() => onOpenProduct(chosen.data.productId)}>Open</button> : null;
            if (a.id === 'github') return onOpenLink ? <button key={a.id} type="button" className="pt-action" onClick={() => onOpenLink(chosen.data.url)}>{a.label}</button> : null;
            if (a.id === 'chat') return collab?.onChat ? <div key={a.id}><button type="button" className="pt-action" onClick={() => collab.onChat(chosen.data)}>{a.label}</button><small className="pt-hint">{a.hint}</small></div> : null;
            const w = chosen.data;
            const person = chosen.kind === 'person' ? w : tree.people.find((p) => p.personId === w.userId);
            const send = a.id === 'ask' ? (t) => collab?.onAsk?.(w.agentId, t)
              : a.id === 'task' ? (t) => collab?.onTask?.(person, t)
              : (t) => collab?.onMessage?.(person, t, chosen.kind === 'agent' ? w.task : null);
            if (!collab || !person && a.id !== 'ask') return null;
            return <Compose key={`${chosen.id}:${a.id}`} action={a} onSend={send} />;
          })}
        </div>
      )}
    </div>
  );
}

