import React from 'react';

// What opens when a project is clicked in the sidebar, like a Claude project: the project's name,
// its actions (new chat, team tree, access, group chat) and its chats. The sidebar itself only
// lists the project names, so nothing is nested under them.
export function ProjectHome({ project, chats, agents, linked, unlinked, Icon, renderState, onNewChat, onOpenChat, onDeleteChat, onTree, onAccess, onGroupChat, onLink, waiting, teamsApi, notify, onTeamsView }) {
  const members = linked?.team.members?.length || 0;
  return (
    <section className="project-home" aria-label={`${project.name} project`}>
      <header className="project-home-head">
        <div>
          <h1>{project.name}</h1>
        </div>
      </header>
      <div className="project-home-actions">
        <button type="button" className="button primary-button" onClick={onNewChat}><Icon name="plus" size={14} /> New chat</button>
        <button type="button" className="button" onClick={onTree}><Icon name="tree" size={14} /> Team tree</button>
        <button type="button" className="button" onClick={onAccess}><Icon name="user" size={14} /> Share{members ? <span className="count-badge">{members}</span> : null}</button>
        {linked && <button type="button" className="button" title={`Chat with ${linked.team.name} about this project`} onClick={onGroupChat}><Icon name="chat" size={14} /> Group chat</button>}
      </div>
      {waiting && <div className="project-home-shared" role="note">
        <strong>You joined {waiting.project.name}</strong>
        <button type="button" className="button primary-button" onClick={() => teamsApi?.linkWithoutCheckout(waiting.project.id, project.id).then(onTeamsView).catch((e) => notify?.(e?.message || 'Could not connect the project.'))}>Connect</button>
      </div>}
      {unlinked.length > 0 && <div className="project-home-shared" role="note">
        <strong>{unlinked.length === 1 ? `${unlinked[0].project.name} is shared with you` : 'Projects are shared with you'}</strong>
        <button type="button" className="button" onClick={() => onLink(unlinked[0])}>Add to my projects</button>
      </div>}
      <h2 className="project-home-heading">Chats</h2>
      {chats.length === 0
        ? <p className="project-home-empty">No chats yet.</p>
        : <ul className="project-home-chats">{chats.map((c) => (
          <li key={c.id} className={c.current ? 'is-current' : ''}>
            <button type="button" className="project-home-chat" title={c.title} onClick={() => onOpenChat(c.id)}>
              <Icon name="chat" size={15} /><span>{c.title}</span>{renderState(c)}
            </button>
            {chats.length > 1 && <button type="button" className="chat-link-remove" title="Delete this chat" aria-label={`Delete ${c.title}`} onClick={() => onDeleteChat(c.id)}>×</button>}
          </li>
        ))}</ul>}
    </section>
  );
}
