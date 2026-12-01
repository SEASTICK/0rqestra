import React, { useState } from 'react';
import { LinkCheckout } from './TeamsCheckout.jsx';
import { repoName } from './teams-ui.mjs';

// What opens when a project is clicked in the sidebar, like a Claude project: the project's name,
// its actions (new chat, team tree, access, group chat) and its chats. The sidebar itself only
// lists the project names, so nothing is nested under them.
export function ProjectHome({ project, chats, agents, linked, unlinked, Icon, renderState, onNewChat, onOpenChat, onDeleteChat, onTree, onAccess, onGroupChat, onLink, waiting, teamsApi, teams, projects, notify, onTeamsView }) {
  const [linking, setLinking] = useState(false);
  const members = linked?.team.members?.length || 0;
  return (
    <section className="project-home" aria-label={`${project.name} project`}>
      <header className="project-home-head">
        <div>
          <div className="eyebrow">YOUR PROJECT</div>
          <h1>{project.name}</h1>
          <p className="project-home-sub">
            {agents === 1 ? 'The Manager is ready.' : `The Manager and ${agents - 1} ${agents === 2 ? 'agent' : 'agents'} are ready.`}
            {linked ? ` Shared with ${linked.team.name}${members ? ` · ${members} ${members === 1 ? 'member' : 'members'}` : ''}.` : ''}
          </p>
        </div>
      </header>
      <div className="project-home-actions">
        <button type="button" className="button primary-button" onClick={onNewChat}><Icon name="plus" size={14} /> New chat</button>
        <button type="button" className="button" onClick={onTree}><Icon name="tree" size={14} /> Team tree</button>
        <button type="button" className="button" title="Who can see and change this project" onClick={onAccess}><Icon name="user" size={14} /> Access{members ? <span className="count-badge">{members}</span> : null}</button>
        {linked && <button type="button" className="button" title={`Chat with ${linked.team.name} about this project`} onClick={onGroupChat}><Icon name="chat" size={14} /> Group chat</button>}
      </div>
      {waiting && <div className="project-home-shared" role="note">
        <strong>You joined {waiting.project.name} with {waiting.team.name}</strong>
        <span>Link your own checkout of github.com/{repoName(waiting.project.repo)} so the team and you work in the same project.</span>
        {linking && teamsApi
          ? <LinkCheckout api={teamsApi} project={waiting.project} teams={teams} projects={projects} localProjectId={project.id} notify={notify} onView={onTeamsView} onDone={() => setLinking(false)} />
          : <button type="button" className="button primary-button" onClick={() => setLinking(true)}>Link my checkout</button>}
      </div>}
      {unlinked.length > 0 && <div className="project-home-shared" role="note">
        <strong>{unlinked.length === 1 ? `${unlinked[0].project.name} is shared with you` : 'Projects are shared with you'}</strong>
        <span>{unlinked.map((u) => `${u.project.name} (${u.team.name})`).join(', ')}. Link your own checkout of it to work in the same project.</span>
        <button type="button" className="button" onClick={onLink}>Link my checkout</button>
      </div>}
      <h2 className="project-home-heading">Chats</h2>
      {chats.length === 0
        ? <p className="project-home-empty">No chats yet. Start one with New chat and the Manager plans the work.</p>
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
