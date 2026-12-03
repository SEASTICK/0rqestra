import React, { useEffect, useRef, useState } from 'react';

// A project opens straight into its workspace (chat and team tree side by side), so what used to be a
// separate project page lives here instead: the project's chats as a menu in the project header, and
// the notes about shared projects above the workspace.

export function ChatsMenu({ chats, Icon, renderState, onNewChat, onOpenChat, onDeleteChat }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);
  const pick = (fn) => () => { setOpen(false); fn(); };
  return (
    <div className="chats-menu" ref={ref}>
      <button type="button" className={`button ${open ? 'button-active' : ''}`} aria-haspopup="menu" aria-expanded={open} title="This project's chats" onClick={() => setOpen((o) => !o)}>
        <Icon name="chat" size={14} /> Chats{chats.length > 1 ? <span className="count-badge">{chats.length}</span> : null}
      </button>
      {open && <div className="chats-menu-list" role="menu">
        <button type="button" role="menuitem" className="chats-menu-new" onClick={pick(onNewChat)}><Icon name="plus" size={14} /> New chat</button>
        {chats.length > 0 && <div className="chats-menu-line" />}
        {chats.map((c) => (
          <div key={c.id} className={`chats-menu-row ${c.current ? 'is-current' : ''}`}>
            <button type="button" role="menuitem" className="chats-menu-chat" title={c.title} onClick={pick(() => onOpenChat(c.id))}>
              <span>{c.title}</span>{renderState(c)}
            </button>
            {chats.length > 1 && <button type="button" className="chat-link-remove" title="Delete this chat" aria-label={`Delete ${c.title}`} onClick={() => onDeleteChat(c.id)}>×</button>}
          </div>
        ))}
      </div>}
    </div>
  );
}

export function ProjectNotices({ project, unlinked, waiting, teamsApi, notify, onTeamsView, onLink }) {
  if (!waiting && unlinked.length === 0) return null;
  return (
    <div className="project-notices">
      {waiting && <div className="project-home-shared" role="note">
        <strong>You joined {waiting.project.name}</strong>
        <button type="button" className="button primary-button" onClick={() => teamsApi?.linkWithoutCheckout(waiting.project.id, project.id).then(onTeamsView).catch((e) => notify?.(e?.message || 'Could not connect the project.'))}>Connect</button>
      </div>}
      {unlinked.length > 0 && <div className="project-home-shared" role="note">
        <strong>{unlinked.length === 1 ? `${unlinked[0].project.name} is shared with you` : 'Projects are shared with you'}</strong>
        <button type="button" className="button" onClick={() => onLink(unlinked[0])}>Add to my projects</button>
      </div>}
    </div>
  );
}
