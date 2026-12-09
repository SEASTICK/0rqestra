// Access from a project: invite friends to this project (no GitHub repository needed). Before anything changes it shows who has access now, who is pending, and who would
import { askConfirm } from './Confirm.jsx';
// gain access. It reuses the project invitation and shared-project calls (main/teams); each person's
// folder and Git branch stay on their own computer.
import React, { useEffect, useState } from 'react';
import { Pic } from './Avatars.jsx';
import { displayName, errorText, friendLabel, friendStatus, initialsOf, repoName, shareOptions } from './teams-ui.mjs';

const ROLE_LABEL = { owner: 'Owner', member: 'Editor', viewer: 'Viewer' };

function Status({ view, userId }) {
  const s = friendStatus(view, userId);
  if (!s.text) return null;
  return <span className={`fr-status fr-status-${s.state}`}><i aria-hidden="true"/>{s.text}</span>;
}

export function ShareProjectDialog({ project, view, onView, notify, onClose, onFriends, backLabel = null }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.teams : null;
  const options = shareOptions(view, project.id);
  const [friendId, setFriendId] = useState('');
  const [selection, setSelection] = useState(null);
  const [name, setName] = useState(project.name);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState(null);
  // The project's own git folder gives the repository, so no folder has to be chosen.
  useEffect(() => {
    if (options?.linked || !api?.projectCheckout) return;
    api.projectCheckout(project.id).then((s) => { if (s && !selection) setSelection(s); }).catch(() => {});
  }, [project.id]);
  const run = async (fn) => {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try { await fn(); } catch (error) { setMessage({ tone: 'error', text: errorText(error) }); } finally { setPending(false); }
  };

  if (!api || !options) {
    return <div className="share-dialog">
      <h2 id="dialog-title">Access</h2>
      <p className="fr-muted">{!api?'Sharing is available in the installed app.':view?.status==='signed_in'?'Sharing information is unavailable. Try reopening Access.':'Sign in to Orqestra in Friends to invite someone to this workspace.'}</p>
      <div className="share-actions">{api&&onFriends&&<button type="button" className="fr-primary" onClick={onFriends}>Open Friends</button>}<button type="button" className="fr-secondary" onClick={onClose}>{backLabel?'Back to '+backLabel:'Close'}</button></div>
    </div>;
  }
  const { linked, friends } = options;
  const friend = friends.find((f) => f.userId === friendId) || null;
  const repoReady = Boolean(selection?.id && selection.repo);
  const sendInvite = () => run(async () => {
    if (!friend || friend.reason) return;
    const v = linked
      ? await api.startProjectTogether({ friendUserId: friend.userId, sharedProjectId: linked.project.id })
      : repoReady
        ? await api.startProjectTogether({ friendUserId: friend.userId, localProjectId: project.id, selectionId: selection.id, name: name.trim() || project.name, remote: selection.repo.remote })
        // No repository needed: the project is shared as it is (group chat, checklist, who works on what).
        : await api.startProjectTogether({ friendUserId: friend.userId, localProjectId: project.id, name: name.trim() || project.name });
    onView(v);
    setFriendId('');
    setMessage({ tone: 'ok', text: `Invitation sent to ${friendLabel(friend).name}. It shows as Pending until they accept.` });
  });
  // Owner only: Editor or Viewer, hand over ownership, or take access away.
  const changeRole = (m, role) => run(async () => {
    const who = displayName(m.name);
    if (role === 'owner') {
      if (!await askConfirm(`Make ${who} the owner of this project?\n\nYou become an editor.`, { confirm: 'Make owner' })) return;
      onView(await api.transferOwnership(linked.team.id, m.userId));
    } else if (role === 'remove') {
      if (!await askConfirm(`Remove ${who} from this project?\n\nThey lose access to it. Their own copy stays on their computer.`, { confirm: 'Remove', danger: true })) return;
      onView(await api.removeMember(linked.team.id, m.userId));
    } else {
      onView(await api.setMemberRole(linked.team.id, m.userId, role));
    }
    setMessage({ tone: 'ok', text: role === 'viewer' ? `${who} can now view, not change.` : role === 'member' ? `${who} can now edit.` : role === 'owner' ? `${who} is now the owner.` : `${who} no longer has access.` });
  });

  return <div className="share-dialog" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
    <div className="share-head">
      <h2 id="dialog-title">Access to “{project.name}”</h2>
      <button type="button" className="fr-icon" aria-label="Close" onClick={onClose}>×</button>
    </div>

    <section className="share-access" aria-label="Who has access">
      {linked ? <>
        <p className="share-line"><strong>Shared with {linked.team.members.filter((m) => !m.isYou).map((m) => displayName(m.name)).join(', ') || 'your friends'}</strong>{linked.project.repo ? ` · github.com/${repoName(linked.project.repo)}` : ''}</p>
        <ul className="share-people">
          {linked.team.members.map((m) => <li key={m.userId}><Pic userId={m.userId} text={initialsOf({ username: m.name })} className="fr-avatar fr-avatar-sm"/><span className="share-name">{displayName(m.name)}{m.isYou ? ' (you)' : ''}</span>{linked.team.isOwner && !m.isYou && m.role !== 'owner'
            ? <select className="share-role" aria-label={`Access for ${displayName(m.name)}`} value={m.role} disabled={pending} onChange={(e) => changeRole(m, e.target.value)}>
              <option value="member">Editor</option>
              <option value="viewer">Viewer</option>
              <option value="owner">Make owner…</option>
              <option value="remove">Remove access…</option>
            </select>
            : <small>{ROLE_LABEL[m.role] || m.role}</small>}{!m.isYou && <Status view={view} userId={m.userId}/>}</li>)}
          {options.pending.map((i) => <li key={i.id}><Pic userId={i.userId} text={initialsOf(i)} className="fr-avatar fr-avatar-sm"/><span className="share-name">{friendLabel(i).name}</span><span className="fr-badge fr-badge-warn">Pending</span></li>)}
        </ul>
      </> : <p className="share-line">Only you have this project now. It is not shared yet.</p>}
    </section>


    {(
      <section className="share-body" role="tabpanel" aria-label="Invite a friend">
        <h3 className="share-invite-heading">Invite a friend</h3>
        {friends.length === 0 ? <div><p className="fr-muted">Add your friend in Friends first. Once they accept your friend request, you can invite them here.</p>{onFriends&&<button type="button" className="fr-secondary" onClick={onFriends}>Open Friends</button>}</div> : (
          <ul className="share-choices" role="radiogroup" aria-label="Friends">
            {friends.map((f) => (
              <li key={f.userId}>
                <label className={`share-choice ${friendId === f.userId ? 'is-on' : ''} ${f.reason ? 'is-disabled' : ''}`}>
                  <input type="radio" name="share-friend" value={f.userId} disabled={Boolean(f.reason)} checked={friendId === f.userId} onChange={() => setFriendId(f.userId)}/>
                  <Pic userId={f.userId} text={initialsOf(f)} className="fr-avatar fr-avatar-sm"/>
                  <span className="share-name"><strong>{friendLabel(f).name}</strong>{friendLabel(f).handle && <small>{friendLabel(f).handle}</small>}</span>
                  <Status view={view} userId={f.userId}/>
                  {f.reason && <small className={f.pending ? 'fr-badge fr-badge-warn' : 'share-reason'}>{f.reason}</small>}
                </label>
              </li>
            ))}
          </ul>
        )}
        {!linked && friend && <div className="share-repo">
          <p className="fr-muted">{friendLabel(friend).name} sees only this project: its group chat, checklist and what each of you works on. {repoReady ? `It also shares github.com/${repoName(selection.repo)}, the repository in this project’s folder.` : 'No GitHub repository is needed; files stay on each computer.'}</p>
          <label className="fr-field">Shared project name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={80}/></label>
        </div>}
        {friend && <p className="share-summary">Invite <strong>{friendLabel(friend).name}</strong> to <strong>{linked ? linked.project.name : (name.trim() || project.name)}</strong>{(linked ? linked.project.repo : repoReady ? selection.repo : null) ? ` · github.com/${repoName(linked ? linked.project.repo : selection.repo)}` : ''}. They can accept the next time they open 0rqestra; they do not need to be online now.</p>}
        
        <div className="share-actions">
          <button type="button" className="fr-primary" disabled={pending || !friend || Boolean(friend.reason)} onClick={sendInvite}>Send invitation</button>
          <button type="button" className="fr-secondary" onClick={onClose}>{backLabel?'Back to '+backLabel:'Close'}</button>
        </div>
      </section>
    )}
    {message && <p className={`fr-message fr-message-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}
  </div>;
}
