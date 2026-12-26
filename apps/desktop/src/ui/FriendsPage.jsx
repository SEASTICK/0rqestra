// Friends: one list of your friends. Pick a friend to invite them to a project, see which
import { askConfirm } from './Confirm.jsx';
// projects you share and which invitations are waiting. Requests and invitations sent to you show
// at the top when there are any. Only usernames and display names are shown; email addresses stay
// private. The main process does every step (main/teams); this page never handles a token.
import React, { useEffect, useRef, useState } from 'react';
import { AccountForms, UsernameForm } from './AccountWelcome.jsx';
import { candidateState, errorText, friendGroups, friendLabel, friendStatus, friendsLayout, incomingProjectInvites, initialsOf, onlineCount, projectInvitesWith, projectsTogether, sendOutcomeText } from './teams-ui.mjs';
import { USERNAME_RULE, cleanUsername } from './account-ui.mjs';
import { Pic } from './Avatars.jsx';

function useAction(notify) {
  const [pending, setPending] = useState(false);
  const run = async (fn) => {
    if (pending) return undefined;
    setPending(true);
    try { return await fn(); } catch (error) { notify?.(errorText(error)); return undefined; } finally { setPending(false); }
  };
  return [pending, run];
}

// The shared project a local project is already linked to, for inviting more people to it.
const sharedOf = (view, localProjectId) => {
  for (const team of view.teams || []) for (const project of team.projects || []) if (project.link?.localProjectId === localProjectId) return { team, project };
  return null;
};

// "Invite to a project": pick one of your projects and send the invitation. No repository, folder or
// name is asked for; the project is shared as it is (group chat, checklist, who works on what).
function Invite({ api, friend, view, projects, notify, onView, onDone }) {
  const [local, setLocal] = useState(projects[0]?.id || '');
  const [pending, run] = useAction(notify);
  const label = friendLabel(friend).name;
  const chosen = projects.find((p) => p.id === local) || null;
  const send = () => run(async () => {
    const shared = sharedOf(view, chosen.id);
    onView(await api.startProjectTogether(shared ? { friendUserId: friend.userId, sharedProjectId: shared.project.id } : { friendUserId: friend.userId, localProjectId: chosen.id, name: chosen.name }));
    notify?.(`Invitation sent to ${label}.`);
    onDone();
  });
  if (projects.length === 0) return <div className="fr-invite"><p className="fr-muted">No projects yet.</p><button type="button" className="fr-secondary" onClick={onDone}>Close</button></div>;
  return (
    <div className="fr-invite">
      <label className="fr-field">Invite {label} to
        <select value={local} onChange={(e) => setLocal(e.target.value)}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </label>
      <p className="fr-muted">{label} sees only this project: its group chat, checklist and what each of you works on.</p>
      <div className="fr-actions">
        <button type="button" className="fr-primary" disabled={pending || !chosen} onClick={send}>Send invitation</button>
        <button type="button" className="fr-secondary" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

// A project we share: its name and one button. Opening a project that is not on this computer yet
// adds it to your projects first.
function SharedRow({ api, project, projects, onCreateProject, onOpenProject, notify, onView }) {
  const [pending, run] = useAction(notify);
  const open = () => run(async () => {
    let localId = project.link?.localProjectId;
    if (!localId || !projects.some((p) => p.id === localId)) {
      localId = onCreateProject?.(project.name, project.id);
      if (localId) onView(await api.linkWithoutCheckout(project.id, localId));
    }
    if (localId) onOpenProject?.(localId);
  });
  return (
    <div className="fr-shared-row">
      <strong>{project.name}</strong>
      <button type="button" className="fr-primary fr-small" disabled={pending} onClick={open}>Open</button>
    </div>
  );
}

// A small "⋯" menu for secondary actions. Escape or a click outside closes it.
function MoreMenu({ label, items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <span className="fr-menu" ref={ref}>
      <button type="button" className="fr-icon" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && (
        <span className="fr-menu-list" role="menu">
          {items.map((it) => <button key={it.label} type="button" role="menuitem" className={it.danger ? 'is-danger' : ''} autoFocus={it === items[0]} onClick={() => { setOpen(false); it.onSelect(); }}>{it.label}</button>)}
        </span>
      )}
    </span>
  );
}

function Avatar({ person, size = 'md', status = null }) {
  return <Pic userId={person?.userId} text={initialsOf(person)} className={`fr-avatar fr-avatar-${size}`}>{status && <i className={`fr-dot fr-dot-${status}`}/>}</Pic>;
}

function Who({ person, view = null }) {
  const label = friendLabel(person);
  const status = view ? friendStatus(view, person.userId) : null;
  return <span className="fr-who"><strong>{label.name}{status?.text && <span className={`fr-status fr-status-${status.state}`}><i aria-hidden="true"/>{status.text}</span>}</strong>{label.handle && <small>{label.handle}</small>}</span>;
}

// "Add friend": one username field (paste it with or without @), the matching account before sending,
// and the outcome in words. If they already asked me, Accept and Decline right here.
function AddFriendDialog({ api, me = '', onView, onClose, onRespond }) {
  const [name, setName] = useState('');
  const [found, setFound] = useState(null);
  const [message, setMessage] = useState(null);
  const [pending, setPending] = useState(false);
  const clean = cleanUsername(name);
  const act = async (fn) => {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try { await fn(); } catch (error) { setMessage({ tone: 'error', text: errorText(error) }); } finally { setPending(false); }
  };
  const find = () => act(async () => { setFound(null); setFound(await api.findFriend(clean)); });
  const send = () => act(async () => {
    const r = await api.addFriend(found.username);
    onView(r.view);
    setMessage(sendOutcomeText(r.outcome, found.username));
    if (r.outcome === 'incoming_pending' && r.requestId) setFound({ ...found, relation: 'incoming', requestId: r.requestId });
    else setFound({ ...found, relation: r.outcome === 'sent' || r.outcome === 'already_pending' ? 'outgoing' : 'friend' });
  });
  const respond = (accept) => act(async () => {
    await onRespond(found.requestId, accept);
    setMessage({ tone: 'ok', text: accept ? `You and @${found.username} are now friends.` : `Declined @${found.username}'s request.` });
    setFound({ ...found, relation: accept ? 'friend' : 'none', requestId: null });
  });
  const state = found ? candidateState(found) : null;
  return (
    <div className="fr-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fr-dialog" role="dialog" aria-modal="true" aria-labelledby="fr-add-title" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <div className="fr-dialog-head"><h2 id="fr-add-title">Add friend</h2><button type="button" className="fr-icon" aria-label="Close" onClick={onClose}>×</button></div>
        <form className="fr-add-form" onSubmit={(e) => { e.preventDefault(); if (USERNAME_RULE.test(clean)) find(); }}>
          <label className="fr-field">Username
            <input autoFocus value={name} onChange={(e) => { setName(e.target.value); setFound(null); setMessage(null); }} placeholder="@username" maxLength={26} spellCheck={false} autoCapitalize="none" autoCorrect="off" autoComplete="off"/>
          </label>
          <button type="submit" className="fr-primary" disabled={pending || !USERNAME_RULE.test(clean)}>Find</button>
        </form>
        {/* Where a username comes from, before anything is found: the step people get stuck on. */}
        {!found && !message && <p className="fr-muted fr-add-hint">Ask your friend for their username: it is at the top of their Friends page.{me && <> Yours is <strong>@{me}</strong>.</>}</p>}

        {found && (
          <div className="fr-candidate">
            <Avatar person={found}/>
            <Who person={found}/>
            {state.text && <small className="fr-muted fr-candidate-state">{state.text}</small>}
            <span className="fr-actions">
              {state.action === 'send' && <button type="button" className="fr-primary" autoFocus disabled={pending} onClick={send}>Send request</button>}
              {state.action === 'accept' && found.requestId && <>
                <button type="button" className="fr-primary" autoFocus disabled={pending} onClick={() => respond(true)}>Accept</button>
                <button type="button" className="fr-secondary" disabled={pending} onClick={() => respond(false)}>Decline</button>
              </>}
            </span>
          </div>
        )}
        {message && <p className={`fr-message fr-message-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}
      </div>
    </div>
  );
}

// The selected friend: who they are, an invite button, what is waiting, and the projects you share.
function FriendDetail({ api, friend, view, projects, onCreateProject, onOpenProject, notify, onView, inviting, setInviting, onRemove, onBack }) {
  const [pending, run] = useAction(notify);
  const waiting = projectInvitesWith(view, friend.userId, 'outgoing');
  const together = projectsTogether(view, friend.userId);
  return (
    <section className="fr-detail" aria-label={`${friendLabel(friend).name}`}>
      {onBack && <button type="button" className="fr-back" onClick={onBack}>← Back to friends</button>}
      <div className="fr-detail-head">
        <Avatar person={friend} size="lg"/>
        <Who person={friend} view={view}/>
        <MoreMenu label={`More for ${friendLabel(friend).name}`} items={[{ label: 'Remove friend', danger: true, onSelect: onRemove }]}/>
      </div>
      {!inviting && <button type="button" className="fr-primary fr-wide" onClick={() => setInviting(true)}>Invite to a project</button>}
      {inviting && <Invite api={api} friend={friend} view={view} projects={projects} notify={notify} onView={onView} onDone={() => setInviting(false)}/>}
      {waiting.length > 0 && <div className="fr-block">
        <h3>Waiting for an answer</h3>
        {waiting.map((i) => (
          <div key={i.id} className="fr-pending">
            <span className="fr-project-main"><strong>{i.projectName}</strong></span>
            <button type="button" className="fr-link-button" disabled={pending} onClick={() => run(async () => { onView(await api.revokeProjectInvite(i.id)); notify?.(`Invitation to ${i.projectName} cancelled.`); })}>Cancel</button>
          </div>
        ))}
      </div>}
      <div className="fr-block">
        <h3>Shared projects</h3>
        {together.length ? together.map(({ project }) => <SharedRow key={project.id} api={api} project={project} projects={projects} onCreateProject={onCreateProject} onOpenProject={onOpenProject} notify={notify} onView={onView}/>)
          : <p className="fr-muted">Nothing shared yet.</p>}
      </div>
    </section>
  );
}

// Apps friends have asked you to try (hosting's Tester role). Nothing is shown when there are none.
function TestingList({ notify }) {
  const hosting = typeof window !== 'undefined' ? window.orqestra?.hosting : null;
  const [rows, setRows] = useState([]);
  useEffect(() => { hosting?.testing?.().then((r) => setRows(Array.isArray(r) ? r : []), () => {}); }, []);
  const open = (t) => hosting.openTesting(t.ownerId, t.project).catch((e) => notify?.(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
  if (!rows.length) return null;
  return <div className="fr-block">
    <h3>Apps to try</h3>
    <ul className="fr-list">
      {rows.map((t) => <li key={`${t.ownerId}/${t.project}`} className="fr-row fr-row-static">
        <span className="fr-row-main"><span className="fr-who"><strong>{t.name}</strong><small>from {t.ownerName || 'a friend'}</small></span></span>
        <span className="fr-row-actions"><button type="button" className="fr-secondary fr-small" onClick={() => open(t)}>Open</button></span>
      </li>)}
    </ul>
  </div>;
}

export function FriendsPage({ view, onView: setView, onBack, notify, projects = [], onCreateProject, onOpenProject, focus = null }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.teams : null;
  const onView = (v) => { if (v && typeof v === 'object' && v.status) setView(v); };
  const [pending, run] = useAction(notify);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(focus);
  const [detailOpen, setDetailOpen] = useState(Boolean(focus));
  // A friend clicked in the sidebar opens here.
  useEffect(() => { if (focus) { setSelectedId(focus); setDetailOpen(true); } }, [focus]);
  const [inviting, setInviting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [copied, setCopied] = useState(false);
  const [width, setWidth] = useState(1200);
  const root = useRef(null);
  // Read the lists again every time the page opens.
  useEffect(() => { if (api) api.status(true).then(onView).catch(() => {}); }, []);
  // The layout follows the page's own width (so it adapts when the sidebar is shown or hidden).
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view?.status, view?.username]);
  const layout = friendsLayout(width);
  const groups = friendGroups(view);
  const projectInvites = incomingProjectInvites(view);
  // No friend is open until you click one; clicking the open friend again closes it.
  const selected = (detailOpen && groups.friends.find((f) => f.userId === selectedId)) || null;
  const respond = async (requestId, accept) => onView(await api.respondFriend(requestId, accept));
  const select = (f) => {
    if (detailOpen && selectedId === f.userId) { setDetailOpen(false); setInviting(false); return; }
    setSelectedId(f.userId); setInviting(false); setDetailOpen(true);
  };
  const remove = async (f) => {
    if (!await askConfirm(`Remove @${f.username} from your friends?\n\nPending invitations between you are cancelled. Projects you already share stay.`, { confirm: 'Remove friend', danger: true })) return;
    void run(async () => { onView(await api.removeFriend(f.userId)); if (selectedId === f.userId) { setSelectedId(null); setDetailOpen(false); } notify?.(`@${f.username} is no longer your friend.`); });
  };
  const copy = () => navigator.clipboard?.writeText(`@${view.username}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => notify?.('Could not copy. Select the username and copy it.'));

  if (!api || !view || view.status !== 'signed_in' || !view.username) {
    return (
      <section className="accounts-page teams-page friends-page" aria-label="Friends">
        <div className="accounts-heading"><div><div className="eyebrow">FRIENDS</div><h1>Friends</h1></div><div className="accounts-actions"><button className="button" onClick={onBack}>Back</button></div></div>
        {!api ? <div className="simulated-notice" role="note"><strong>Preview</strong><h2>Friends works in the installed app.</h2></div>
          : !view ? <p className="provider-line">Loading…</p>
          : view.status === 'unconfigured' ? <div className="provider-card teams-card"><h2>Friends is not available in this build</h2><p className="provider-line">{view.configProblem || 'This build has no Orqestra server.'}</p></div>
          : view.status !== 'signed_in' ? <div className="provider-card teams-card">{view.serverProblem && <div className="setup-error" role="alert"><span>{view.serverProblem}</span></div>}<AccountForms api={api} view={view} onView={onView} initialStep="sign_in"/></div>
          : <div className="provider-card teams-card">{view.needsUsername ? <UsernameForm api={api} view={view} onView={onView}/> : <p className="provider-line">Loading your account…</p>}</div>}
      </section>
    );
  }

  const showList = layout === 'two' || !detailOpen || !selected;
  const showDetail = selected && (layout === 'two' || detailOpen);
  const q = query.trim().toLowerCase();
  const list = groups.friends.filter((f) => !q || `${friendLabel(f).name} ${f.username}`.toLowerCase().includes(q));
  const waitingForYou = groups.incoming.length + projectInvites.length > 0;
  // With no friends and nothing waiting, the empty list's own Add friend button is the one to press: the header does not
  // show a second one beside it.
  const empty = groups.friends.length === 0 && !waitingForYou;
  return (
    <section className={`fr-page fr-${layout}`} aria-label="Friends" ref={root}>
      <header className="fr-header fr-header-discord">
        <div className="fr-header-row">
          <span className="fr-title"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-5.5 6.5-5.5s6.5 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.6c2.2.5 3.5 2.2 3.5 5.4"/></svg><h1>Friends</h1></span>
          {!empty && <button type="button" className="fr-add-tab" onClick={() => setAdding(true)}>Add friend</button>}
          <span className="fr-header-actions">
            <span className="fr-me" title="Your username: friends add you with it">
              <span className="fr-handle">@{view.username}</span>
              <button type="button" className="fr-secondary fr-small" onClick={copy} aria-live="polite">{copied ? 'Copied' : 'Copy'}</button>
            </span>
          </span>
        </div>
        {view.serverProblem && <div className="setup-error" role="alert"><span>Could not reach the Orqestra server: {view.serverProblem}</span></div>}
      </header>

      <div className="fr-body">
        {showList && (
          <div className="fr-list-col">
            {waitingForYou && <div className="fr-block fr-waiting">
              <h3>Waiting for you</h3>
              <ul className="fr-list">
                {groups.incoming.map((f) => (
                  <li key={f.requestId} className="fr-row fr-row-static">
                    <span className="fr-row-main"><Avatar person={f}/><span className="fr-who"><strong>{friendLabel(f).name}</strong><small>wants to be your friend</small></span></span>
                    <span className="fr-row-actions">
                      <button type="button" className="fr-primary fr-small" disabled={pending} onClick={() => run(async () => { await respond(f.requestId, true); notify?.(`You and @${f.username} are now friends.`); })}>Accept</button>
                      <button type="button" className="fr-secondary fr-small" disabled={pending} onClick={() => run(async () => { await respond(f.requestId, false); })}>Decline</button>
                    </span>
                  </li>
                ))}
                {projectInvites.map((i) => (
                  <li key={i.id} className="fr-row fr-row-static">
                    <span className="fr-row-main"><Avatar person={i}/><span className="fr-who"><strong>{i.projectName}</strong><small>from {friendLabel(i).name}</small></span></span>
                    <span className="fr-row-actions">
                      <button type="button" className="fr-primary fr-small" disabled={pending} onClick={() => run(async () => {
                        // Accept & Join Project: main accepts, connects the workspace (cloning or reusing the
                        // repository), and the window opens the project by itself when it is ready (App.jsx).
                        if (api.joinProject) { const r = await api.joinProject(i.id); onView(r.view); return; }
                        const r = await api.respondProjectInvite(i.id, true);
                        onView(r.view);
                        if (r.projectId && onCreateProject) {
                          const localId = onCreateProject(i.projectName, r.projectId);
                          try { onView(await api.linkWithoutCheckout(r.projectId, localId)); } catch { /* the project page offers it again */ }
                        }
                        notify?.(`You joined ${i.projectName}. It is in your projects now.`);
                      })}>Accept &amp; Join Project</button>
                      <button type="button" className="fr-secondary fr-small" disabled={pending} onClick={() => run(async () => { const r = await api.respondProjectInvite(i.id, false); onView(r.view); })}>Decline</button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>}
            <TestingList notify={notify}/>
            {empty ? <div className="fr-empty">
              <span className="fr-empty-icon" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-5.5 6.5-5.5s6.5 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.6c2.2.5 3.5 2.2 3.5 5.4"/></svg></span>
              <h2>No friends yet</h2>
              <p>Add a friend with their username to build projects together and see what they make.{view.username && <> Yours is <strong>@{view.username}</strong>.</>}</p>
              <button type="button" className="fr-primary" onClick={() => setAdding(true)}>Add friend</button>
            </div> : <>
              {groups.friends.length > 6 && <label className="fr-search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search friends"/></label>}
              {groups.friends.length > 0 && <div className="fr-section-head">
                <h3>Friends <span className="fr-section-count">{groups.friends.length}</span></h3>
                {onlineCount(view) > 0 && <span className="fr-online-count"><i aria-hidden="true"/>{onlineCount(view)} online</span>}
              </div>}
              {list.length === 0 ? (q ? <p className="fr-muted">No friend matches.</p> : null) : (
                <ul className="fr-list fr-list-discord" aria-label="Your friends">
                  {list.map((f) => {
                    const st = friendStatus(view, f.userId);
                    const shared = projectsTogether(view, f.userId).length;
                    const waiting = projectInvitesWith(view, f.userId, 'outgoing').length;
                    const line = [friendLabel(f).handle || null, st.text || 'Offline', shared ? `${shared} shared` : null, waiting ? 'invited' : null].filter(Boolean).join(' · ');
                    return (
                      <li key={f.requestId} className={`fr-row ${showDetail && selected?.userId === f.userId ? 'is-selected' : ''}`}>
                        <button type="button" className="fr-row-main" aria-current={showDetail && selected?.userId === f.userId ? 'true' : undefined} onClick={() => select(f)}>
                          <Avatar person={f} status={st.state}/>
                          <span className="fr-who"><strong>{friendLabel(f).name}</strong><small>{line}</small></span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {groups.outgoing.length > 0 && <div className="fr-block">
                <h3>Requests you sent</h3>
                <ul className="fr-list">
                  {groups.outgoing.map((f) => (
                    <li key={f.requestId} className="fr-row fr-row-static">
                      <span className="fr-row-main"><Avatar person={f}/><span className="fr-who"><strong>{friendLabel(f).name}</strong><small>waiting for an answer</small></span></span>
                      <span className="fr-row-actions">
                        <button type="button" className="fr-link-button" disabled={pending} onClick={() => run(async () => {
                          const r = await api.cancelFriend(f.userId);
                          onView(r.view);
                          notify?.(r.result === 'accepted' ? `@${f.username} accepted just before you cancelled. You are friends now.` : `Cancelled your request to @${f.username}.`);
                        })}>Cancel</button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>}
            </>}
          </div>
        )}
        {/* Side by side with no friend chosen: the empty half keeps its place (only the muted mark, as the Agents page),
            so choosing a friend does not squeeze the list. */}
        {layout === 'two' && !selected && groups.friends.length > 0 && <div className="fr-detail fr-detail-empty" aria-hidden="true"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-5.5 6.5-5.5s6.5 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.6c2.2.5 3.5 2.2 3.5 5.4"/></svg></div>}
        {showDetail && (
          <FriendDetail key={selected.userId} api={api} friend={selected} view={view} projects={projects} onCreateProject={onCreateProject} onOpenProject={onOpenProject} notify={notify} onView={onView}
            inviting={inviting} setInviting={setInviting} onRemove={() => remove(selected)} onBack={layout === 'one' ? () => setDetailOpen(false) : null}/>
        )}
      </div>

      {adding && <AddFriendDialog api={api} me={view.username} onView={onView} onClose={() => setAdding(false)} onRespond={respond}/>}
    </section>
  );
}
