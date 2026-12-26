import React, { useEffect, useRef, useState } from 'react';
import { madeByLine, pickedLabel, previewUrl, problemLine, progressPercent, progressText, readPicked } from './live-chat.mjs';
import { Markdown, MarkdownImages } from './Markdown.jsx';
import { OpenAs } from './OpenAs.jsx';
import { askConfirm } from './Confirm.jsx';
import { DockerCard, useDocker } from './DockerSetup.jsx';
import { HostingBar } from './HostingBar.jsx';
import { HostedStage } from './HostedStage.jsx';
import { hostedProduct, runsElsewhere } from './hosting-ui.mjs';
import { previewMenu } from './preview-menu.mjs';
import { KINDS, KIND_LABEL, METHODS, frameSize, gameEscape, readGameMessage, inContainer, inFrame, nativeHelp, requestProblem, saveKind, savedKind, showBody, syncNativeFullscreen } from './app-run-ui.mjs';

// A document product's text, read again when its files change, and every few seconds while the team
// writes it, so the page fills in live.
function useDocument(product, version) {
  const [doc, setDoc] = useState(null);
  const api = typeof window !== 'undefined' ? window.orqestra?.team?.readDocument : null;
  const live = Boolean(product?.building);
  useEffect(() => {
    if (!api || !product || product.kind !== 'document' || !product.projectId) return undefined;
    let alive = true;
    const load = () => api(product.projectId, product.entry).then((d) => { if (alive) setDoc(d); }).catch(() => {});
    load();
    const timer = live ? setInterval(load, 3000) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [product?.projectId, product?.entry, product?.updatedAt, version, live]);
  return doc;
}

// A product the team builds, as a node in the tree and as a live preview beside the chat. The page runs
// in a frame on its own origin (orqestra-preview://), with no access to the app, the network or keys.
// allow-pointer-lock lets a game capture the mouse after a click in it (the main process allows it only for
// orqestra-preview:// pages); the frame still cannot go fullscreen itself, only the panel around it can.
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-pointer-lock';

const timeOf = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null);
const problemCount = (n) => `${n} ${n === 1 ? 'problem' : 'problems'}`;

const APP_LABEL = { stopped: 'Not running', preparing: 'Preparing', installing: 'Installing', starting: 'Starting', running: 'Running', failed: 'Did not start' };
// The address the preview shows: a page from the project's files, or a running app through its own host.
export function productUrl(product, host, version) {
  if (product.kind === 'app') return product.app?.status?.state === 'running' ? `orqestra-preview://${product.app.host}/?v=${version}` : null;
  return previewUrl(host, product, version);
}

export function ProductNode({ product, host, version, selected, dragging, Icon, onOpen, onPointerDown, onPointerMove, onPointerUp }) {
  const isDoc = product.kind === 'document';
  const doc = useDocument(isDoc ? product : null, version);
  const url = isDoc ? null : productUrl(product, host, version);
  const appState = product.kind === 'app' ? product.app?.status?.state || 'stopped' : null;
  const problems = product.problems?.length || 0;
  const empty = !product.files.length;
  const elsewhere = runsElsewhere(product);
  return <div className={`agent-node product-node ${product.building ? 'product-building' : ''} ${problems ? 'product-has-problems' : ''} ${dragging ? 'product-dragging' : ''} ${selected ? 'node-selected' : ''}`} style={{ left: product.x, top: product.y }} role="button" tabIndex={0} aria-label={`Open the preview of ${product.name}${problems ? `, ${problemCount(problems)}` : ''}`} title="Click to preview · drag to move" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}>
    {product.building && <span className="working-halo" />}
    <span className="node-port top-port" />
    <div className="node-heading"><span className="node-avatar product-avatar"><Icon name={isDoc ? 'edit' : 'globe'} size={18} /></span><div><span className="node-role">Product · {product.kind === 'app' ? 'App' : isDoc ? 'Document' : 'Web'}{product.shared ? ' · Shared' : ''}</span><strong>{product.name}</strong></div></div>
    {isDoc ? <div className={`product-thumb product-doc-thumb ${doc?.text ? '' : 'product-thumb-empty'}`} aria-hidden="true">{doc?.text ? <div className="doc-thumb-page"><Markdown text={doc.text.slice(0, 2500)} streaming={doc.text.length > 2500 || Boolean(product.building)} /></div> : <span>{product.building ? 'The team is writing it' : 'Not written yet'}</span>}</div>
    : <div className={`product-thumb ${empty || elsewhere || (appState && !url) ? 'product-thumb-empty' : ''}`} aria-hidden="true">{empty || elsewhere ? <span>{elsewhere ? 'Shared app · opens from the project' : product.building ? 'The team is writing the first files' : 'No files yet'}</span> : appState && !url ? <span>App · {APP_LABEL[appState]}{appState === 'stopped' ? ' — open to start' : '…'}</span> : url && <iframe src={url} title="" tabIndex={-1} sandbox={SANDBOX} referrerPolicy="no-referrer" loading="lazy" />}</div>}
    {product.progress?.total > 0 && !product.progress.finished && <div className="product-progress" title={progressText(product.progress)}><i style={{ width: `${progressPercent(product.progress)}%` }} /></div>}
    <div className="node-bottom">{problems > 0 && !product.building
      ? <span className="product-problems"><span className="status-dot" />{problemCount(problems)}</span>
      : <span><span className={`status-dot ${product.building || appState === 'running' ? 'status-dot-live' : ''}`} />{product.building ? ([progressPercent(product.progress) === null ? null : `${progressPercent(product.progress)}%`, progressText(product.progress)].filter(Boolean).join(' · ') || 'Building') : empty ? 'Planned' : appState && appState !== 'stopped' ? APP_LABEL[appState] : `${product.files.length} ${product.files.length === 1 ? 'file' : 'files'}`}</span>}
      <span>{product.building ? 'Live' : timeOf(product.updatedAt) && `Updated ${timeOf(product.updatedAt)}`}</span></div>
  </div>;
}

function ProblemsBar({ problems, building, onFix, onDismiss }) {
  const [open, setOpen] = useState(false);
  if (!problems.length) return null;
  return <div className={`preview-problems ${open ? 'is-open' : ''}`} role="status">
    <div className="preview-problems-head">
      <button type="button" className="preview-problems-toggle" aria-expanded={open} onClick={() => setOpen(!open)}><span className="problem-dot" />{problemCount(problems.length)} in this page<span className="preview-problems-chevron">{open ? '▾' : '▸'}</span></button>
      <span className="preview-problems-actions">
        <button type="button" className="shell-button" onClick={onDismiss}>Dismiss</button>
        <button type="button" className="shell-button primary" disabled={building} title={building ? 'Wait until the team has finished' : undefined} onClick={onFix}>Ask the Manager to fix</button>
      </span>
    </div>
    {open && <ul className="preview-problems-list">{problems.map((p, i) => <li key={i}>{problemLine(p)}</li>)}</ul>}
  </div>;
}

// After a part was selected: what should change about it. Sent to the Manager as one message.
function EditBar({ picked, busy, onSend, onCancel }) {
  const [request, setRequest] = useState('');
  const send = () => { if (request.trim() && !busy) onSend(request); };
  return <form className="preview-edit" onSubmit={(e) => { e.preventDefault(); send(); }}>
    <div className="preview-edit-target"><span>Selected</span><code>{pickedLabel(picked)}</code></div>
    <div className="preview-edit-row">
      <input autoFocus type="text" maxLength={2000} aria-label="What should change?" placeholder="What should change? For example: make it bigger and blue" value={request} onChange={(e) => setRequest(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}/>
      <button type="button" className="shell-button" onClick={onCancel}>Cancel</button>
      <button type="submit" className="shell-button primary" disabled={busy || !request.trim()}>Ask the Manager</button>
    </div>
  </form>;
}

// An app the team built. Its kind (main/sandbox/app-kind.ts, changeable here) decides how it is shown: a
// website in the frame, an API as its state, log and an endpoint tester, a mobile web app in a phone frame, a
// phone-only app as how to run it, and a desktop app launched on this computer after a confirmation.
const RUNNING = ['running', 'preparing', 'installing', 'starting'];

function KindPicker({ kind, reason, onKind }) {
  return <label className="app-kind-picker" title={reason || undefined}><span>Kind</span>
    <select aria-label="What kind of app this is" value={kind} onChange={(e) => onKind(e.target.value)}>
      {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
    </select>
  </label>;
}

// "More" in the preview's header (preview-menu.mjs): a small menu under the button. Arrow keys move through it, Escape
// closes it and gives the focus back to the button, a click outside or Tab closes it.
function PreviewMore({ items, Icon }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const button = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const choices = () => [...(box.current?.querySelectorAll('[role^="menuitem"]') || [])];
    choices()[0]?.focus();
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const keys = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); button.current?.focus(); return; }
      if (e.key === 'Tab') { setOpen(false); return; }
      const all = choices();
      const at = all.indexOf(document.activeElement);
      const next = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key];
      if (next === undefined || !all.length) return;
      e.preventDefault();
      all[next % all.length].focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', keys);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', keys); };
  }, [open]);
  if (!items.length) return null;
  return <span className="preview-more" ref={box}>
    <button ref={button} type="button" className="icon-button" title="More" aria-label="More preview options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="more" size={16} /></button>
    {open && <span className="preview-more-menu" role="menu" aria-label="More preview options">
      {items.map((item, i) => <React.Fragment key={item.id}>
        {item.group && item.group !== items[i - 1]?.group && <span className="preview-more-heading" role="presentation">{item.group}</span>}
        {!item.group && items[i - 1]?.group && <span className="preview-more-line" role="separator" />}
        <button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} onClick={() => { setOpen(false); item.run?.(); }}>
          <Icon name={item.icon} size={15} /><span>{item.label}</span>{item.checked && <Icon name="check" size={14} />}
        </button>
      </React.Fragment>)}
    </span>}
  </span>;
}

function AppStage({ product, kind, onStart, Icon }) {
  const status = product.app?.status || { state: 'stopped', message: null, log: [] };
  const docker = useDocker();
  const busy = ['preparing', 'installing', 'starting'].includes(status.state);
  const blocked = inContainer(kind) && docker.view && docker.view.state !== 'ready';
  if (kind === 'mobile-native') {
    return <div className="app-stage"><div className="app-stage-card">
      <Icon name="phone" size={22} />
      <strong>This app runs on a phone, not in the preview</strong>
      <p>{product.appKindReason || 'It is a native mobile project.'} To try it:</p>
      <ol className="app-steps">{nativeHelp(product.appKindReason).map((s) => <li key={s}>{s}</li>)}</ol>
      <p className="settings-note">If it can also run on the web (for example with react-native-web), choose “Mobile app (web)” as its kind.</p>
    </div></div>;
  }
  if (kind === 'unknown') {
    return <div className="app-stage"><div className="app-stage-card">
      <Icon name="info" size={22} />
      <strong>What kind of app is this?</strong>
      <p>{product.appKindReason || 'Orqestra could not tell.'} Choose its kind with “Kind” above: a website, a backend / API, a mobile app or a desktop app.</p>
    </div></div>;
  }
  const isDesktop = kind === 'desktop';
  return <div className="app-stage">
    <div className="app-stage-card">
      <Icon name={isDesktop ? 'desktop' : 'code'} size={22} />
      <strong>{busy ? APP_LABEL[status.state] + '…' : status.state === 'failed' ? (isDesktop ? 'The app could not be launched' : 'The app did not start') : isDesktop ? 'Launch this desktop app' : 'Run this app'}</strong>
      {busy ? <p>{status.message}</p> : status.state === 'failed' ? <p className="app-error">{status.message}</p>
        : isDesktop ? <p>Desktop apps can’t show inside the preview, so it opens in its own window on this computer, outside Docker, with your permissions. Before the first launch you see the exact command.</p>
        : <p>It runs in a locked Docker container on this computer: a copy of its files only, no keys, no access to your other files, limited memory and processor, and it stops after an hour. Like any app you run, its server can reach the internet.</p>}
      {blocked && !busy && <DockerCard docker={docker} compact heading={false} />}
      {!busy && !blocked && <button type="button" className="shell-button primary" onClick={onStart}>{status.state === 'failed' ? 'Try again' : isDesktop ? 'Launch app' : 'Start app'}</button>}
    </div>
    {status.log?.length > 0 && <pre className="app-log" aria-label="App log">{status.log.slice(-40).join('\n')}</pre>}
  </div>;
}

// A backend: is it running, on which port, what it prints, and a small endpoint tester that only reaches the
// app's own port (the main process builds the address).
function ApiStage({ product }) {
  const status = product.app.status;
  const team = typeof window !== 'undefined' ? window.orqestra?.team : null;
  const [routes, setRoutes] = useState([]);
  const [method, setMethod] = useState('GET');
  const [path, setPath] = useState('/');
  const [body, setBody] = useState('');
  const [answer, setAnswer] = useState(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let alive = true;
    team?.appRoutes?.({ projectId: product.projectId, productId: product.id }).then((r) => { if (alive && Array.isArray(r)) setRoutes(r); }).catch(() => {});
    return () => { alive = false; };
  }, [product.id, product.updatedAt]);
  const problem = requestProblem({ method, path, body });
  const send = async (e) => {
    e.preventDefault();
    if (problem || sending || !team?.appRequest) return;
    setSending(true);
    try { setAnswer(await team.appRequest({ projectId: product.projectId, productId: product.id, method, path, body: method === 'GET' ? '' : body })); }
    catch (error) { setAnswer({ error: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); }
    finally { setSending(false); }
  };
  return <div className="api-stage">
    <div className="api-head"><span className="status-dot status-dot-live" /><strong>Running</strong><span>port {status.port ?? '—'}</span>{status.startedAt && <span>since {timeOf(status.startedAt)}</span>}</div>
    <form className="api-tester" onSubmit={send} aria-label="Endpoint tester">
      <div className="api-row">
        <select aria-label="Method" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select>
        <span className="api-host" aria-hidden="true">localhost:{status.port}</span>
        <input aria-label="Path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/api/items" spellCheck={false} />
        <button type="submit" className="shell-button primary" disabled={Boolean(problem) || sending}>{sending ? 'Sending…' : 'Send'}</button>
      </div>
      {method !== 'GET' && <textarea aria-label="JSON body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder='{"name": "Test"}' spellCheck={false} />}
      {problem && <p className="settings-note">{problem}</p>}
    </form>
    {routes.length > 0 && <div className="api-routes"><span className="eyebrow">ROUTES FOUND IN THE CODE</span><ul>{routes.map((r) => <li key={`${r.method} ${r.path}`}><button type="button" className="api-route" onClick={() => { setMethod(METHODS.includes(r.method) ? r.method : 'GET'); setPath(r.path); }}><b>{r.method}</b> {r.path}</button></li>)}</ul></div>}
    {answer && (answer.error ? <p className="app-error" role="alert">{answer.error}</p>
      : <div className="api-answer" aria-live="polite"><div className="api-answer-head"><b className={answer.status < 400 ? 'api-ok' : 'api-bad'}>{answer.status} {answer.statusText}</b><span>{answer.ms} ms</span>{answer.type && <span>{answer.type.split(';')[0]}</span>}{answer.location && <span>→ {answer.location}</span>}</div><pre>{showBody(answer.body, answer.type) || '(empty)'}{answer.truncated ? '\n…' : ''}</pre></div>)}
    <span className="eyebrow">LOG</span>
    <pre className="app-log" aria-label="App log">{(status.log || []).slice(-60).join('\n') || 'No output yet.'}</pre>
  </div>;
}

// A desktop app while it runs: its own window is on this computer; here are its state and log.
function DesktopRunning({ product, Icon }) {
  const status = product.app.status;
  return <div className="app-stage"><div className="app-stage-card"><Icon name="desktop" size={22} /><strong>Running on this computer</strong><p>The app opened in its own window{status.startedAt ? ` at ${timeOf(status.startedAt)}` : ''}. Stop ends it and everything it started.</p></div>
    <pre className="app-log" aria-label="App log">{(status.log || []).slice(-60).join('\n') || 'No output yet.'}</pre></div>;
}

export function ProductPreview({ product, host, version, nameOf, Icon, onTree, onClose, onOpenFolder, onFix, onClearProblems, onEdit, busy, onStartApp, onStopApp, onOpenFiles, canHost = true, startsHosting = false, notify }) {
  const [showLog, setShowLog] = useState(false);
  const [device, setDevice] = useState('desktop');
  const [landscape, setLandscape] = useState(false);
  const [reloads, setReloads] = useState(0);
  const storage = typeof localStorage !== 'undefined' ? localStorage : null;
  const [kind, setKind] = useState(() => (product?.kind === 'app' && storage && savedKind(storage, product.projectId, product.id)) || product?.appKind || 'web');
  // Select: the page's own script (main/preview/picker.ts) outlines what the mouse is over and reports a click.
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState(null);
  // Set by the hosting row while "Remote" is chosen: then this panel shows the app on the server.
  const [remote, setRemote] = useState(null);
  const frame = useRef(null);
  // Fullscreen for games: the same panel and the same frame fill the screen (the game keeps running), and the
  // chat, the sidebar and the team tree are out of view. The page's script reports Escape and the pointer lock.
  const panel = useRef(null);
  const [full, setFull] = useState(false);
  const [locked, setLocked] = useState(false);
  const nativeFull = useRef(false);
  const game = useRef({ full: false, locked: false });
  game.current = { full, locked };
  const leaveFull = () => {
    nativeFull.current = false;
    setFull(false);
    setLocked(false);
    try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch { /* not supported */ }
  };
  const enterFull = () => {
    setFull(true);
    try { panel.current?.requestFullscreen?.({ navigationUI: 'hide' })?.catch(() => {}); } catch { /* the panel still fills the window */ }
    setTimeout(() => frame.current?.focus(), 50);
  };
  useEffect(() => {
    if (!full) { nativeFull.current = false; return undefined; }
    // Escape while the app itself has the keyboard (a click on the fullscreen bar): leave, before the app's own
    // Escape (which closes dialogs) sees it. Also follow native fullscreen when the browser handles Escape itself.
    const onKey = (e) => { if (e.key === 'Escape' && gameEscape(game.current) === 'leave') { e.preventDefault(); e.stopPropagation(); leaveFull(); } };
    const onFullChange = () => {
      const next = syncNativeFullscreen({ full: game.current.full, nativeActive: nativeFull.current, hasElement: Boolean(document.fullscreenElement) });
      nativeFull.current = next.nativeActive;
      if (next.leave) { setFull(false); setLocked(false); }
    };
    onFullChange();
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('fullscreenchange', onFullChange);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('fullscreenchange', onFullChange);
    };
  }, [full]);
  const frameHost = product?.kind === 'app' ? product.app?.host : host;
  const tell = (on) => { try { frame.current?.contentWindow?.postMessage({ type: 'orqestra-pick', on }, `orqestra-preview://${frameHost}`); } catch { /* the page is gone */ } };
  useEffect(() => {
    const onMessage = (e) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const g = readGameMessage(e.data);
      if (g?.kind === 'lock') { setLocked(g.locked); return; }
      if (g?.kind === 'escape') {
        if (gameEscape({ full: game.current.full, locked: g.locked }) === 'leave') leaveFull();
        else setLocked(false);
        return;
      }
      const next = readPicked(e.data);
      if (next) { setPicked(next); setPicking(false); tell(false); }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [host]);
  useEffect(() => { tell(picking); }, [picking]);
  const doc = useDocument(product?.kind === 'document' ? product : null, `${version}-${reloads}`);
  if (product?.kind === 'document') return <DocumentPreview product={product} doc={doc} nameOf={nameOf} Icon={Icon} onClose={onClose} onOpenFolder={onOpenFolder} onReload={() => setReloads((n) => n + 1)} />;
  if (!product) {
    return <section className="tree-panel preview-panel" aria-label="Preview"><div className="panel-header"><div className="tree-panel-title"><Icon name="globe" size={17} /><strong>Preview</strong></div><div className="inline-actions"><button className="icon-button" title="Close preview" aria-label="Close preview" onClick={onClose}><Icon name="close" size={16} /></button></div></div>
      <div className="preview-empty"><Icon name="globe" size={22} /><strong>This product is gone.</strong><p>Its files are no longer in the project folder.</p><button className="shell-button" onClick={onTree}>Back to the team tree</button></div></section>;
  }
  const isApp = product.kind === 'app';
  const hosted = hostedProduct(product);
  const appState = isApp ? product.app?.status?.state || 'stopped' : null;
  const frameKind = isApp ? inFrame(kind) : true;
  const url = isApp && !frameKind ? null : productUrl(product, host, `${version}-${reloads}`);
  const live = isApp && RUNNING.includes(appState);
  const team = typeof window !== 'undefined' ? window.orqestra?.team : null;
  // A reload starts the page over, so the problems it showed are checked again.
  const reload = () => { onClearProblems?.(); setReloads((n) => n + 1); };
  const changeKind = (next) => { setKind(next); if (storage) saveKind(storage, product.projectId, product.id, next); if (live) onStopApp?.(); };
  // Desktop apps launch only after the user confirmed the exact command (asked once per project and command).
  const start = async () => {
    const first = await onStartApp?.(kind);
    if (first?.state === 'needs_confirmation') {
      const yes = await askConfirm(`Launch ${product.name} on this computer?\n\nIt runs outside Docker, with your permissions, so it can reach your files like any program you start yourself. Only the project’s own start script or program runs:\n\n${first.command}\n\nin ${first.cwd}`, { confirm: 'Launch', danger: true });
      if (yes) await onStartApp?.(kind, first.command);
    }
  };
  const restart = async () => { await onStopApp?.(); await start(); };
  const size = frameSize(isApp ? kind : 'web', device, landscape);
  const stageClass = isApp && kind === 'mobile-web' ? `preview-phone-frame ${landscape ? 'is-landscape' : ''}` : `preview-${device}`;
  const showFrame = Boolean(url) && (isApp ? appState === 'running' : product.files.length > 0);
  const actions = {
    rotate: () => setLandscape(!landscape),
    log: () => setShowLog(!showLog),
    browser: () => team?.appOpenBrowser?.({ projectId: product.projectId, productId: product.id }).catch(() => {}),
    restart: () => void restart(),
    folder: onOpenFolder,
  };
  const more = previewMenu({ isApp, kind, frame: frameKind, live, running: appState === 'running', container: inContainer(kind), device, landscape, log: showLog, folder: Boolean(onOpenFolder) })
    .map((item) => ({ ...item, run: item.width ? () => setDevice(item.width) : actions[item.id] }));
  return <section ref={panel} className={`tree-panel preview-panel ${full ? 'preview-fullscreen' : ''}`} aria-label={`Preview of ${product.name}`}>
    <div className="panel-header">
      <div className="tree-panel-title"><Icon name={isApp && kind === 'desktop' ? 'desktop' : isApp && kind.startsWith('mobile') ? 'phone' : 'globe'} size={17} /><strong>{product.name}</strong><span className={`count-label ${product.building || appState === 'running' ? 'preview-live' : ''}`}>{isApp ? remote ? KIND_LABEL[kind] : `${KIND_LABEL[kind]} · ${APP_LABEL[appState]}` : product.building ? 'Building · updates live' : product.entry}</span></div>
      <div className="inline-actions">
        {isApp && <KindPicker kind={kind} reason={product.appKindReason} onKind={changeKind} />}
        {isApp && live && <button className="preview-select" title={kind === 'desktop' ? 'End the app and everything it started' : 'Stop the app and remove its container'} onClick={onStopApp}>Stop</button>}
        {frameKind && <button className={`preview-select ${picking ? 'is-active' : ''}`} title="Click a part of the page to change it" aria-pressed={picking} disabled={!showFrame || Boolean(remote)} onClick={() => { setPicked(null); setPicking(!picking); }}><Icon name="cursor" size={14} />{picking ? 'Click a part…' : 'Select'}</button>}
        {frameKind && <button className="icon-button" title="Reload" aria-label="Reload the preview" onClick={reload}><Icon name="refresh" size={15} /></button>}
        {frameKind && <button className="icon-button" title="Fullscreen: the preview fills the screen. Click a game to capture the mouse; Esc releases it, Esc again leaves" aria-label="Fullscreen preview" disabled={!showFrame || Boolean(remote)} onClick={enterFull}><Icon name="expand" size={15} /></button>}
        <PreviewMore items={more} Icon={Icon} />
        <button className="icon-button" title="Close preview" aria-label="Close preview" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
    </div>
    {hosted && <HostingBar {...hosted} name={product.name} Icon={Icon} notify={notify} canEdit={canHost} startsItself={startsHosting} onOpenFiles={onOpenFiles} onRemote={setRemote} />}
    {!remote && isApp && appState === 'running' && inContainer(kind) && <div className="preview-address" aria-label="Address"><span className="status-dot status-dot-live" /><code>localhost:{product.app.status.port ?? ''}</code>{product.appKindReason && <span>{product.appKindReason}</span>}</div>}
    <div className={`preview-stage ${remote ? 'preview-hosted' : stageClass}`}>
      {remote?.live ? <HostedStage key={hosted.projectId} projectId={hosted.projectId} version={remote.version} reloads={reloads} />
        : remote ? <div className="preview-empty"><Icon name="globe" size={22} /><strong>{remote.line}</strong><p>This is the app on Orqestra’s servers. Choose Local to see the copy on this computer.</p></div>
        : runsElsewhere(product) ? <div className="preview-empty"><Icon name="globe" size={22} /><strong>A shared app</strong><p>Choose Remote in the row above to see it running on Orqestra’s servers, the same one for everyone in the project.</p></div>
        : isApp && appState === 'running' && kind === 'api' ? <ApiStage product={product} />
        : isApp && appState === 'running' && kind === 'desktop' ? <DesktopRunning product={product} Icon={Icon} />
        : isApp && !showFrame ? <AppStage product={product} kind={kind} onStart={start} Icon={Icon} />
        : showFrame
        ? <iframe key={url} ref={frame} className="preview-frame" style={size && !full ? { width: size.width, maxWidth: 'calc(100% - 32px)', ...(size.height ? { height: size.height, maxHeight: 'calc(100% - 36px)' } : {}) } : undefined} src={url} title={`Preview of ${product.name}`} sandbox={SANDBOX} referrerPolicy="no-referrer" onLoad={() => tell(picking)} />
        : <div className="preview-empty"><Icon name="globe" size={22} /><strong>{product.building ? 'The team is building this.' : 'Nothing to show yet.'}</strong><p>{product.building ? 'The preview appears here as soon as the first files are written, and updates while the team works.' : `The plan names this product, but ${product.entry} has not been written.`}</p></div>}
    </div>
    {full && <div className={`preview-game-bar ${locked ? 'is-locked' : ''}`} role="status">
      <span>{locked ? 'Esc releases the mouse' : showFrame ? 'Click the game to play · Esc leaves fullscreen' : 'The preview stopped'}</span>
      <button type="button" className="preview-select" onClick={leaveFull}><Icon name="minimize" size={14} />Exit fullscreen</button>
    </div>}
    {isApp && live && showLog && kind !== 'api' && <pre className="app-log app-log-running" aria-label="App log">{(product.app.status.log || []).slice(-60).join('\n') || 'No output yet.'}</pre>}
    {picked && <EditBar key={picked.path + picked.text} picked={picked} busy={busy} onCancel={() => setPicked(null)} onSend={(request) => { onEdit?.(picked, request); setPicked(null); }} />}
    <ProblemsBar problems={product.problems || []} building={product.building} onFix={onFix} onDismiss={onClearProblems} />
    <div className="tree-footer"><span><span className="status-dot" />{remote ? 'On Orqestra’s servers' : madeByLine(product, nameOf) || 'Files in the project folder'}</span><span>{remote ? 'The same for everyone in the project' : !isApp ? 'Runs isolated · no internet · no keys' : kind === 'desktop' ? 'Runs on this computer · with your permissions' : inContainer(kind) ? 'Locked container · no keys · your files untouched' : 'Not run by Orqestra'}</span></div>
  </section>;
}

// A written report as a page, like a Word document on screen, filling in while the team writes it.
function DocumentPreview({ product, doc, nameOf, Icon, onClose, onOpenFolder, onReload }) {
  const [saved, setSaved] = useState(null);
  const original = /\.(pdf|docx)$/i.test(product.entry);
  const words = doc?.text ? doc.text.replace(/[#*_`>|-]/g, ' ').split(/\s+/).filter(Boolean).length : 0;
  return <section className="tree-panel preview-panel doc-preview" aria-label={`Document ${product.name}`}>
    <div className="panel-header">
      <div className="tree-panel-title"><Icon name="edit" size={17} /><strong>{product.name}</strong><span className={`count-label ${product.building ? 'preview-live' : ''}`}>{product.building ? 'Writing · live' : doc?.text ? `${words} words` : 'Not written yet'}</span></div>
      <div className="inline-actions">
        {original ? <button type="button" className="button" onClick={() => window.orqestra?.team?.openDocument?.(product.projectId, product.entry).catch(e => setSaved(String(e?.message || e)))}>Open original {product.entry.toLowerCase().endsWith('.pdf') ? 'PDF' : 'Word file'}</button> : doc?.text && <OpenAs source={{ projectId: product.projectId, document: product.entry }} notify={setSaved} />}
        <button className="icon-button" title="Reload" aria-label="Reload the document" onClick={onReload}><Icon name="refresh" size={15} /></button>
        {onOpenFolder && <button className="icon-button" title="Open project folder" aria-label="Open project folder" onClick={onOpenFolder}><Icon name="folder" size={15} /></button>}
        <button className="icon-button" title="Close preview" aria-label="Close preview" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
    </div>
    <div className="doc-stage" data-gallery-scope>{original && <p className="settings-note">Text preview · Open the original file for its layout, figures and equations.</p>}
      {doc?.text ? <article className="doc-page"><MarkdownImages.Provider value={{ projectId: product.projectId, base: product.entry.includes('/') ? product.entry.slice(0, product.entry.lastIndexOf('/')) : '' }}><Markdown text={doc.text} streaming={Boolean(product.building)} /></MarkdownImages.Provider>{product.building && <span className="live-caret" aria-hidden="true" />}</article>
        : <div className="preview-empty"><Icon name="edit" size={22} /><strong>{product.building ? 'The team is writing this.' : 'Nothing written yet.'}</strong></div>}
    </div>
    {saved && <div className="doc-saved" role="status">{saved}</div>}
    <div className="tree-footer"><span><span className="status-dot" />{madeByLine(product, nameOf, 'Written') || product.entry}</span><span>{original ? product.entry : 'Open in Word, PDF or Google Docs'}</span></div>
  </section>;
}
