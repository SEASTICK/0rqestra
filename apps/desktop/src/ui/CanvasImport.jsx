// "Add from Canvas": connect your school's Canvas once with an access token, pick a course, tick the files
// and assignments you need, and they are saved in the project's folder under canvas/<course>/. The token
// stays in the main process (encrypted on this computer); the window never sees it again after connecting.
import React, { useEffect, useMemo, useState } from 'react';

const sizeText = (n) => (typeof n !== 'number' ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const errorText = (e) => String(e?.message || e || 'Something went wrong.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function CanvasImport({ project, Icon, notify, onClose }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.canvas : null;
  const [status, setStatus] = useState(null);
  const [base, setBase] = useState('');
  const [token, setToken] = useState('');
  const [courses, setCourses] = useState(null);
  const [course, setCourse] = useState(null);
  const [items, setItems] = useState(null);
  const [chosen, setChosen] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const run = async (fn) => { setBusy(true); setError(null); try { return await fn(); } catch (e) { setError(errorText(e)); return null; } finally { setBusy(false); } };

  useEffect(() => { if (api) void run(async () => { const s = await api.status(); setStatus(s); setBase(s.base || s.defaultBase); }); }, []);
  useEffect(() => { if (status?.connected && !courses) void run(async () => setCourses(await api.courses())); }, [status?.connected]);
  useEffect(() => api?.onProgress?.((p) => { if (p?.projectId === project.id) setProgress(p); }), [project.id]);

  const shown = useMemo(() => (items || []).filter((i) => !query.trim() || `${i.name} ${i.folder || ''}`.toLowerCase().includes(query.trim().toLowerCase())), [items, query]);
  if (!api) return <div><h2 id="dialog-title">Add from Canvas</h2><p className="dialog-description">This works in the installed app.</p></div>;

  const pickCourse = (c) => run(async () => { setCourse(c); setItems(null); setChosen(new Set()); const list = await api.items(c.id); setItems(list); setChosen(new Set(list.map((i) => i.key))); });
  const toggle = (key) => setChosen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const download = () => run(async () => {
    const r = await api.download(project.id, course.id, course.name, [...chosen]);
    setProgress(null);
    notify?.(`Saved ${r.saved.length} of ${chosen.size} to ${r.dir}.${r.failed.length ? ` Not saved: ${r.failed.slice(0, 3).map((f) => `${f.name} (${f.why})`).join(', ')}${r.failed.length > 3 ? ' …' : ''}` : ''}`);
    if (!r.failed.length) onClose();
  });

  return (
    <div className="canvas-dialog">
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="download" size={20}/></span><button className="icon-button" type="button" aria-label="Close Canvas" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Add from Canvas</h2>
      {!status ? <p className="dialog-description">Looking…</p> : !status.connected ? (
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { setStatus(await api.connect(base, token)); setToken(''); }); }}>
          <p className="dialog-description">Connect your school's Canvas once. In Canvas, open <strong>Account → Settings</strong>, choose <strong>+ New access token</strong>, give it a name like “0rqestra”, and paste it here. It is kept encrypted on this computer and only sent to your Canvas.</p>
          <div className="form-fields">
            <label>Canvas address<input value={base} onChange={(e) => setBase(e.target.value)} placeholder="chalmers.instructure.com" required/></label>
            <label>Access token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" required/></label>
          </div>
          {!status.keptOnDisk && <p className="form-note">This computer has no key store for secrets, so the token is kept only until the app closes.</p>}
          <div className="dialog-footer"><button className="button" type="button" onClick={onClose}>Cancel</button><button className="button primary-button" type="submit" disabled={busy || !token.trim()}>{busy ? 'Connecting…' : 'Connect'}</button></div>
        </form>
      ) : !course ? (
        <>
          <p className="dialog-description">Connected to {status.base}{status.name ? ` as ${status.name}` : ''}. Choose a course. <button type="button" className="provider-text-link" onClick={() => void run(async () => { setStatus(await api.disconnect()); setCourses(null); })}>Disconnect</button></p>
          {!courses ? <p className="dialog-description">Loading your courses…</p> : courses.length === 0 ? <p className="dialog-description">No active courses.</p> : (
            <ul className="canvas-courses">{courses.map((c) => <li key={c.id}><button type="button" disabled={busy} onClick={() => void pickCourse(c)}><strong>{c.name}</strong><small>{[c.code, c.term].filter(Boolean).join(' · ')}</small></button></li>)}</ul>
          )}
        </>
      ) : (
        <>
          <p className="dialog-description"><button type="button" className="provider-text-link" onClick={() => { setCourse(null); setItems(null); }}>← Courses</button> <strong>{course.name}</strong>. Saved in the project's folder under canvas/. Assignments are saved as text.</p>
          {!items ? <p className="dialog-description">Reading the course's files…</p> : <>
            <div className="canvas-tools">
              <input className="canvas-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search files" aria-label="Search files"/>
              <button type="button" className="button" onClick={() => setChosen(new Set(shown.map((i) => i.key)))}>Select all</button>
              <button type="button" className="button" onClick={() => setChosen(new Set())}>None</button>
            </div>
            <ul className="canvas-items" aria-label="Files and assignments">
              {shown.map((i) => <li key={i.key}><label><input type="checkbox" checked={chosen.has(i.key)} onChange={() => toggle(i.key)}/><span className="canvas-item-name">{i.kind === 'assignment' ? '📝 ' : ''}{i.name}</span><small>{[i.folder, i.kind === 'file' ? sizeText(i.size) : 'assignment'].filter(Boolean).join(' · ')}</small></label></li>)}
              {shown.length === 0 && <li className="canvas-empty">Nothing here{query ? ' matches' : ''}.</li>}
            </ul>
            {progress && busy && <p className="form-note" role="status">Downloading {Math.min(progress.done + 1, progress.total)} of {progress.total}{progress.current ? `: ${progress.current}` : ''}…</p>}
            <div className="dialog-footer"><button className="button" type="button" onClick={onClose}>Cancel</button><button className="button primary-button" type="button" disabled={busy || chosen.size === 0} onClick={() => void download()}>{busy && progress ? 'Downloading…' : `Add ${chosen.size} ${chosen.size === 1 ? 'item' : 'items'}`}</button></div>
          </>}
        </>
      )}
      {error && <div className="setup-error" role="alert"><span>{error}</span></div>}
    </div>
  );
}
