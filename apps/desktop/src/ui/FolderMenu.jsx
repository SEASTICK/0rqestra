import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { placeMenu } from './menu-placement.mjs';

// Choosing a folder inside 0rqestra, never in the system's file explorer: a dropdown of this
// computer's folders and git checkouts that the main process found (known ones first), with a search
// box, and "Browse folders" to go through any folder level by level (› opens a folder, ‹ goes up,
// "Use this folder" chooses it). onPick gets { id, name, path, repo, git }; only the id goes back to
// the main process.
export function FolderMenu({ children, className = 'button', disabled = false, kind = 'folders', onPick, menuLabel = 'Choose a folder', gitOnly = false }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  // null: the suggested folders; { places } or { folder, parent, children } while browsing.
  const [browse, setBrowse] = useState(null);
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
    setItems(null); setBrowse(null); setQuery(''); setError(null);
    (api ? api.list(kind) : Promise.resolve([])).then((r) => { if (live) setItems(Array.isArray(r) ? r : []); }).catch((e) => { if (live) { setItems([]); setError(e?.message || 'Could not list folders.'); } });
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e) => { if (ref.current?.contains(e.target) || list.current?.contains(e.target)) return; setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { live = false; window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !button.current) { setPlace(null); return; }
    const b = button.current.getBoundingClientRect();
    setPlace(placeMenu(b, { width: 400, height: 420 }, { width: window.innerWidth, height: window.innerHeight }));
  }, [open]);
  const choose = (choice) => { setOpen(false); if (choice) void onPick(choice); };
  const startBrowsing = async () => {
    setQuery(''); setError(null);
    try { setBrowse({ places: await api.list('places') }); } catch (e) { setError(e?.message || 'Could not list folders.'); }
  };
  const openFolder = async (f) => {
    setQuery(''); setError(null);
    try { setBrowse(await api.open(f.id)); } catch (e) { setError(e?.message || 'Could not open that folder.'); }
  };
  const q = query.trim().toLowerCase();
  const matches = (f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q) || (f.repo || '').toLowerCase().includes(q);
  const source = browse ? (browse.places || browse.children || []) : (items || []).filter((f) => !gitOnly || f.git);
  const shown = source.filter(matches).slice(0, 150);
  const row = (f, canOpen) => (
    <div key={f.id} className="folder-menu-row">
      <button type="button" role="menuitem" className="folder-menu-item" title={f.path} onClick={() => choose(f)}>
        <strong>{f.name}{f.repo ? <span className="folder-menu-repo"> · {f.repo}</span> : f.git ? <span className="folder-menu-repo"> · git</span> : null}</strong>
        <small>{f.path}</small>
      </button>
      {canOpen && <button type="button" className="folder-menu-open" aria-label={`Open ${f.name}`} title="Show the folders inside" onClick={() => openFolder(f)}>›</button>}
    </div>
  );
  return (
    <span className="folder-menu" ref={ref}>
      <button ref={button} type="button" className={className} disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{children}</button>
      {open && createPortal(
        <div ref={list} className="profile-menu folder-menu-list" role="menu" aria-label={menuLabel} style={place ? { position: 'fixed', left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight } : { position: 'fixed', visibility: 'hidden' }}>
          {browse && <div className="folder-menu-head">
            <button type="button" className="folder-menu-back" onClick={() => (browse.parent ? openFolder(browse.parent) : browse.folder ? startBrowsing() : setBrowse(null))}>‹ {browse.parent ? browse.parent.name || browse.parent.path : browse.folder ? 'Places' : 'Suggested folders'}</button>
            {browse.folder && <button type="button" className="button primary-button folder-menu-use" onClick={() => choose(browse.folder)}>Use this folder</button>}
          </div>}
          {browse?.folder && <p className="folder-menu-here" title={browse.folder.path}>{browse.folder.path}</p>}
          <input className="folder-menu-search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={browse?.folder ? `Search in ${browse.folder.name}` : 'Search folders on this computer'} aria-label="Search folders"/>
          {!browse && items === null && <p className="folder-menu-note">Looking for folders…</p>}
          {(browse || items !== null) && shown.length === 0 && <p className="folder-menu-note">{q ? 'No folder matches.' : browse?.folder ? 'No folders inside. Use this folder, or go back.' : gitOnly ? 'No git checkouts found in the usual places. Browse folders below.' : 'No folders found in the usual places. Browse folders below.'}</p>}
          {shown.map((f) => row(f, true))}
          {error && <p className="folder-menu-note" role="alert">{error}</p>}
          {!browse && <button type="button" role="menuitem" className="folder-menu-item folder-menu-other" onClick={startBrowsing}><strong>Browse folders…</strong><small>Go through the folders on this computer here in 0rqestra</small></button>}
        </div>,
        // On the page itself, so no panel around the button can clip it.
        document.body,
      )}
    </span>
  );
}
