import React, { useEffect, useRef, useState } from 'react';
import { askConfirm } from './Confirm.jsx';
import { useDrawer } from './Drawer.jsx';
import { addedText, crumbs, parentOf, readDropped, sizeText } from './library-ui.mjs';

// Workspace Library: the project's files in the folder Work directly and the Manager use. Add files
// with the button or by dropping them on the panel, make folders, rename, move to the trash and
// preview images. Every action says what it did.

const errorText = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function LibraryPanel({ project, Icon, onChanged, onClose }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.library : null;
  const [folder, setFolder] = useState('');
  const [listing, setListing] = useState(null);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [preview, setPreview] = useState(null);
  const [naming, setNaming] = useState(null); // { kind: 'folder' } or { kind: 'rename', entry }
  const [name, setName] = useState('');
  const input = useRef(null);
  // Escape closes an open preview first, then the panel.
  const drawer = useDrawer(() => (preview ? setPreview(null) : onClose()));

  const load = async (to = folder) => {
    if (!api) return;
    try { setListing(await api.list(project.id, to)); setFolder(to); setProblem(''); } catch (e) { setProblem(errorText(e)); }
  };
  useEffect(() => { setFolder(''); setListing(null); setPreview(null); setDone(''); void load(''); }, [project.id]);

  const act = async (fn, message) => {
    setBusy(true); setDone('');
    try { const r = await fn(); setDone(typeof message === 'function' ? message(r) : message); await load(); onChanged?.(); return r; } catch (e) { setProblem(errorText(e)); return null; } finally { setBusy(false); }
  };
  const addFiles = async (fileList) => {
    const { files, skipped } = await readDropped(fileList);
    if (!files.length) { setProblem(skipped ? 'Folders cannot be dropped yet. Drop the files inside them instead.' : 'Choose files to add.'); return; }
    await act(() => api.add(project.id, folder, files), (r) => `${addedText(r?.added, folder)}${skipped ? ` ${skipped} item${skipped === 1 ? ' was' : 's were'} left out (folders, or more than 50 at a time).` : ''}`);
  };
  const open = async (entry) => {
    if (entry.kind === 'folder') { setPreview(null); void load(entry.path); return; }
    if (!entry.image) { setPreview({ entry, text: 'No preview for this kind of file. Agents in this project can read it.' }); return; }
    try { setPreview({ entry, ...(await api.preview(project.id, entry.path)) }); } catch (e) { setPreview({ entry, text: errorText(e) }); }
  };
  const submitName = async (e) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    if (naming.kind === 'folder') await act(() => api.makeFolder(project.id, folder, n), `Made the folder “${n}”.`);
    else await act(() => api.rename(project.id, naming.entry.path, n), `Renamed “${naming.entry.name}” to “${n}”.`);
    setNaming(null); setName('');
  };
  const remove = async (entry) => {
    if (!(await askConfirm(`Move “${entry.name}” to the trash?\n\nYou can restore it from the computer's trash.`, { confirm: 'Move to trash', danger: true }))) return;
    if (preview?.entry.path === entry.path) setPreview(null);
    await act(() => api.remove(project.id, entry.path), `Moved “${entry.name}” to the trash.`);
  };

  return (
    <aside {...drawer} className={`task-drawer library-panel${over ? ' is-over' : ''}`} aria-label={`Files in ${project.name}`}
      onDragOver={(e) => { if (api && e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
      onDrop={(e) => { if (!api || !e.dataTransfer?.files?.length) return; e.preventDefault(); e.stopPropagation(); setOver(false); void addFiles(e.dataTransfer.files); }}>
      <div className="task-drawer-top">
        <div><span className="eyebrow">WORKSPACE LIBRARY</span><h2>{project.name}</h2><span className="team-muted">The files your Manager and agents work with</span></div>
        <button className="icon-button" title="Close files" aria-label="Close files" onClick={onClose}><Icon name="close"/></button>
      </div>
      <div className="task-drawer-scroll library-body">
        {!api ? <p className="team-muted">Project files are available in the installed app. In the browser, add files to a chat message instead.</p> : <>
          <nav className="library-crumbs" aria-label="Folder">{crumbs(folder).map((c, i, all) => <React.Fragment key={c.path}>{i > 0 && <span aria-hidden="true">/</span>}{i === all.length - 1 ? <strong>{c.name}</strong> : <button type="button" className="provider-text-link" onClick={() => { setPreview(null); void load(c.path); }}>{c.name}</button>}</React.Fragment>)}</nav>
          <div className="library-toolbar">
            <button type="button" className="button primary-button" disabled={busy} onClick={() => input.current?.click()}><Icon name="upload" size={14}/> Add files</button>
            <button type="button" className="button" disabled={busy} onClick={() => { setNaming({ kind: 'folder' }); setName(''); }}><Icon name="folder" size={14}/> New folder</button>
            {folder && <button type="button" className="button" disabled={busy} onClick={() => { setPreview(null); void load(parentOf(folder)); }}>Up</button>}
            <input ref={input} type="file" multiple hidden onChange={(e) => { const f = e.target.files; if (f?.length) void addFiles(f); e.target.value = ''; }}/>
          </div>
          {naming && <form className="library-name" onSubmit={submitName}>
            <input autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setNaming(null); }} placeholder={naming.kind === 'folder' ? 'Folder name' : naming.entry.name} aria-label={naming.kind === 'folder' ? 'New folder name' : `New name for ${naming.entry.name}`}/>
            <button type="submit" className="button primary-button" disabled={busy || !name.trim()}>{naming.kind === 'folder' ? 'Make folder' : 'Rename'}</button>
            <button type="button" className="button" onClick={() => setNaming(null)}>Cancel</button>
          </form>}
          {problem && <div className="setup-error" role="alert"><span>{problem}</span></div>}
          {done && <p className="library-done" role="status">{done}</p>}
          {preview && <figure className="library-preview">
            {preview.dataUrl ? <img src={preview.dataUrl} alt={preview.entry.name}/> : <p className="team-muted">{preview.text}</p>}
            <figcaption>{preview.entry.name} · {sizeText(preview.entry.size)} <button type="button" className="provider-text-link" onClick={() => setPreview(null)}>Close preview</button></figcaption>
          </figure>}
          {!listing ? <p className="team-muted">Loading…</p>
            : listing.entries.length === 0 ? <p className="team-muted library-empty">This folder is empty. Drop files here or choose Add files.</p>
            : <ul className="cap-list library-list">{listing.entries.map((e) => <li key={e.path}>
              <button type="button" className="library-entry" onClick={() => void open(e)} title={e.kind === 'folder' ? `Open ${e.name}` : e.image ? `Preview ${e.name}` : e.name}>
                <Icon name={e.kind === 'folder' ? 'folder' : e.image ? 'spark' : 'code'} size={15}/><span><strong>{e.name}</strong><small>{e.kind === 'folder' ? 'Folder' : `${sizeText(e.size)} · ${new Date(e.modifiedAt).toLocaleString()}`}</small></span>
              </button>
              <span className="access-folder-actions">
                <button type="button" className="provider-text-link" disabled={busy} onClick={() => { setNaming({ kind: 'rename', entry: e }); setName(e.name); }}>Rename</button>
                <button type="button" className="provider-text-link" disabled={busy} onClick={() => void remove(e)}>Move to trash</button>
              </span>
            </li>)}</ul>}
          {listing?.truncated && <p className="team-muted">Showing the first 2,000 items in this folder.</p>}
          <p className="team-muted library-foot">Files here are in the project’s working folder. Nothing is overwritten: a name already in use gets a number.</p>
        </>}
      </div>
    </aside>
  );
}
