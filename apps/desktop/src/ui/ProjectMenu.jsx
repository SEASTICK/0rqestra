import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { placeMenu } from './menu-placement.mjs';

// The ⋯ menu on a project in the sidebar: rename, open its folder, computer access, and removing it
// from 0rqestra. Each removal is explained in a dialog first (ProjectActionDialog), because the words
// "remove" and "unlink" alone do not say what stays.

export function ProjectMenu({ project, link, Icon, onAction }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState(null);
  const ref = useRef(null);
  const button = useRef(null);
  const list = useRef(null);
  // Measured after it renders, so the menu is placed with its real height.
  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) { setPlace(null); return undefined; }
    const measure = () => {
      const b = button.current.getBoundingClientRect();
      const h = list.current.scrollHeight;
      setPlace(placeMenu(b, { width: 300, height: h }, { width: window.innerWidth, height: window.innerHeight }));
    };
    measure();
    const close = () => setOpen(false);
    window.addEventListener('resize', measure);
    // The sidebar scrolling would leave the menu behind its button: close it instead.
    const scroller = button.current.closest('.nav-scroll');
    scroller?.addEventListener('scroll', close, { passive: true });
    return () => { window.removeEventListener('resize', measure); scroller?.removeEventListener('scroll', close); };
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);
  const pick = (kind) => () => { setOpen(false); onAction(kind); };
  return (
    <div className="project-menu" ref={ref}>
      <button ref={button} type="button" className="icon-button project-menu-button" aria-label={`More for ${project.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>⋯</button>
      {open && (
        <div ref={list} className="profile-menu project-menu-list project-menu-fixed" role="menu" aria-label={`${project.name} menu`} style={place ? { position: 'fixed', left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight, right: 'auto', bottom: 'auto' } : { position: 'fixed', visibility: 'hidden', left: 0, top: 0, width: 248 }}>
          <button type="button" role="menuitem" onClick={pick('pin')}><Icon name="pin" size={14}/> {project.pinned ? 'Unpin' : 'Pin'}</button>
          <button type="button" role="menuitem" onClick={pick('rename')}><Icon name="settings" size={14}/> Rename</button>
          <button type="button" role="menuitem" onClick={pick('open')}><Icon name="folder" size={14}/> Open folder</button>
          <button type="button" role="menuitem" onClick={pick('access')}><Icon name="link" size={14}/> Computer access</button>
          <button type="button" role="menuitem" onClick={pick('add-repo')}><Icon name="code" size={14}/> Connect GitHub…</button>
          <button type="button" role="menuitem" onClick={pick('canvas')}><Icon name="download" size={14}/> Add from Canvas…</button>
          <button type="button" role="menuitem" onClick={pick('memory')}><Icon name="spark" size={14}/> Memory{project.memory?.length ? ` (${project.memory.length})` : ''}</button>
          <button type="button" role="menuitem" onClick={pick('share')}><Icon name="user" size={14}/> Add a teammate…</button>
          {link?.project?.workspace?.kind === 'managed' && <button type="button" role="menuitem" onClick={pick('live')}><Icon name="spark" size={14}/> Live view…</button>}
          <div className="project-menu-line" role="separator"/>
          <button type="button" role="menuitemcheckbox" aria-checked={project.autoStart === false} onClick={pick('confirm-plans')}><span className="menu-check" aria-hidden="true">{project.autoStart === false ? '✓' : ''}</span> Confirm plans before they start</button>
          <div className="project-menu-line" role="separator"/>
          {link && <button type="button" role="menuitem" onClick={pick('unlink')}>Disconnect from the shared project</button>}
          {link?.team.isOwner && <button type="button" role="menuitem" className="danger-button" onClick={pick('remove-team')}>Stop sharing…</button>}
          <button type="button" role="menuitem" className="danger-button" onClick={pick('remove')}>Remove from Orqestra…</button>
        </div>
      )}
    </div>
  );
}

const TEXT = {
  remove: {
    title: (p) => `Remove “${p.name}” from Orqestra?`,
    gone: ['The project in the sidebar, with its conversations and team tree', 'Its link to a checkout on this computer, and its computer access'],
    kept: ['The project folder and every file in it', 'The Git working tree, including changes not yet committed', 'The GitHub repository', 'Your agents and their skills: you can add them to another project'],
    button: 'Remove from Orqestra',
  },
  unlink: {
    title: (p) => `Disconnect “${p.name}” on this computer?`,
    gone: ['The connection between this project and the shared project, on this computer'],
    kept: ['Your files and folders', 'The shared project: your friends still see it, and you are still in it', 'This project in your sidebar, as a project of your own'],
    button: 'Disconnect',
  },
  'remove-team': {
    title: (p, link) => `Stop sharing “${link?.project.name || p.name}”?`,
    gone: ['The shared project, for everyone you shared it with', 'Its group chat, checklist, briefs and file reservations'],
    kept: ['Everyone’s own files and folders', 'Any GitHub repository', 'This project in your sidebar, as a project of your own'],
    button: 'Stop sharing',
  },
};

// The dialog for a removal: what goes, what stays, and a running team stopped first.
export function ProjectActionDialog({ kind, project, link, running, Icon, onStop, onConfirm, onClose }) {
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const t = TEXT[kind];
  const act = async (fn) => {
    setBusy(true);
    setError('');
    try { await fn(); } catch (e) { setError(e?.message || 'That did not work.'); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!running) void act(onConfirm); }}>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="folder" size={21}/></span><button className="icon-button" type="button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">{t.title(project, link)}</h2>
      <div className="removal-lists">
        <div><strong>Removed</strong><ul>{t.gone.map((x) => <li key={x}>{x}</li>)}</ul></div>
        <div><strong>Kept</strong><ul>{t.kept.map((x) => <li key={x}>{x}</li>)}</ul></div>
      </div>
      {link?.project.link?.path && kind !== 'remove-team' && <p className="dialog-description">Checkout on this computer: <span className="setup-path">{link.project.link.path}</span></p>}
      {running && (
        <div className="team-setup-banner" role="alert">
          <span><strong>The team is working in this project.</strong> Stop the run first. Its file reservations are released when it stops.</span>
          <button type="button" className="shell-button primary" disabled={stopping} onClick={() => { setStopping(true); void act(onStop); }}>{stopping ? 'Stopping…' : 'Stop the run'}</button>
        </div>
      )}
      {error && <div className="setup-error" role="alert"><span>{error}</span></div>}
      <div className="dialog-footer">
        <button className="button" type="button" onClick={onClose}>Cancel</button>
        <button className="button primary-button danger-fill" type="submit" disabled={busy || running}>{t.button}</button>
      </div>
    </form>
  );
}

export function RenameProjectForm({ project, Icon, onSave, onClose, entity = 'project' }) {
  const [name, setName] = useState(project.name);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="settings" size={21}/></span><button className="icon-button" type="button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Rename {entity}</h2>
      
      <div className="form-fields"><label>{entity==='chat'?'Chat name':'Project name'}<input value={name} onChange={(e) => setName(e.target.value)} maxLength={50} required/></label></div>
      <div className="dialog-footer"><button className="button" type="button" onClick={onClose}>Cancel</button><button className="button primary-button" type="submit" disabled={!name.trim() || name.trim() === project.name}>Rename</button></div>
    </form>
  );
}
