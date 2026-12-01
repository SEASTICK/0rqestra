import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { placeMenu } from './menu-placement.mjs';

// Choosing a folder inside 0rqestra instead of the system's file explorer: a dropdown of this
// computer's folders and git checkouts that the main process found (known ones first), with a search
// box. "Other folder…" at the bottom opens the system dialog only for a folder that is not listed.
// onPick gets { id, name, path, repo, git }; the id is what goes back to the main process.
export function FolderMenu({ children, className = 'button', disabled = false, kind = 'folders', browseTitle, onPick, menuLabel = 'Choose a folder', gitOnly = false }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState(null);
  const [place, setPlace] = useState(null);
  const ref = useRef(null);
  const button = useRef(null);
  const list = useRef(null);
  const api = window.orqestra?.folders;
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setItems(null); setQuery(''); setError(null);
    (api ? api.list(kind) : Promise.resolve([])).then((r) => { if (live) setItems(Array.isArray(r) ? r : []); }).catch((e) => { if (live) { setItems([]); setError(e?.message || 'Could not list folders.'); } });
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { live = false; window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) { setPlace(null); return; }
    const b = button.current.getBoundingClientRect();
    setPlace(placeMenu(b, { width: 380, height: Math.max(list.current.scrollHeight, 220) }, { width: window.innerWidth, height: window.innerHeight }));
  }, [open, items]);
  const choose = (choice) => { setOpen(false); if (choice) void onPick(choice); };
  const browse = async () => {
    setOpen(false);
    try { const c = await api?.browse(browseTitle || menuLabel); if (c) void onPick(c); } catch (e) { setError(e?.message || 'Could not open the folder dialog.'); }
  };
  const q = query.trim().toLowerCase();
  const shown = (items || [])
    .filter((f) => !gitOnly || f.git)
    .filter((f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q) || (f.repo || '').toLowerCase().includes(q))
    .slice(0, 80);
  return (
    <span className="folder-menu" ref={ref}>
      <button ref={button} type="button" className={className} disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{children}</button>
      {open && (
        <div ref={list} className="profile-menu folder-menu-list" role="menu" aria-label={menuLabel} style={place ? { position: 'fixed', left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight } : { position: 'fixed', visibility: 'hidden' }}>
          <input className="folder-menu-search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search folders on this computer" aria-label="Search folders"/>
          {items === null && <p className="folder-menu-note">Looking for folders…</p>}
          {items !== null && shown.length === 0 && <p className="folder-menu-note">{q ? 'No folder matches.' : gitOnly ? 'No git checkouts found in the usual places.' : 'No folders found in the usual places.'}</p>}
          {shown.map((f) => (
            <button key={f.id} type="button" role="menuitem" className="folder-menu-item" title={f.path} onClick={() => choose(f)}>
              <strong>{f.name}{f.repo ? <span className="folder-menu-repo"> · {f.repo}</span> : f.git ? <span className="folder-menu-repo"> · git</span> : null}</strong>
              <small>{f.path}</small>
            </button>
          ))}
          {error && <p className="folder-menu-note" role="alert">{error}</p>}
          <button type="button" role="menuitem" className="folder-menu-item folder-menu-other" onClick={browse}><strong>Other folder…</strong><small>Opens the file explorer</small></button>
        </div>
      )}
    </span>
  );
}
