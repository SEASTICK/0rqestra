import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HOST_ACCESS_LABEL, HOST_BUSY, buildLogPanel, hostAddress, hostControls, hostLine, requestProblem, runtimeLogPanel, shareChoices, sourceNote, usageLine, startsByItself, remoteStage } from './hosting-ui.mjs';
import { askConfirm } from './Confirm.jsx';
import { friendGroups } from './teams-ui.mjs';

// A project that Orqestra hosts (main/hosting): one row under the preview's header with its state, its address and the controls
// that make sense right now. The window only asks; the hosting worker does the work and reports back. Hidden when nobody is signed in
// or the app has no hosting (the web app). Local / Remote switches the row off when the project is shown from this computer.

const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const LINK_TIMES = [[60, '1 hour'], [1440, '24 hours'], [10080, '7 days']];
const where_key = (projectId) => `orqestra.hosting.where.${projectId}`;

// `shared`: for a shared app node, the project and the node's key; its hosting then belongs to the project, and any editor may control it.
// `root`: the folder the product lies in, when it is not the whole project (hosting-ui.mjs, hostedProduct).
// `onOpenFiles`: opens the shared project's own file view (the same one as the project's header), for a shared app; the row never shows a folder of its own.
// `name`: what the project is called, for the title of its window.
export function HostingBar({ projectId, name = '', Icon, notify, shared = null, root = null, canEdit = true, onOpenFiles = null, startsItself = false, onRemote = null }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.hosting : null;
  const [ok, setOk] = useState(false);
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  // One panel at a time under the row: 'share', 'build', 'runtime' or 'secrets'.
  const [panel, setPanel] = useState(null);
  const [logs, setLogs] = useState({ build: null, runtime: null });
  const [logError, setLogError] = useState('');
  const [logLoading, setLogLoading] = useState(false);
  const [attempt, setAttempt] = useState(null);
  // Secrets: the names are listed, a value is typed here once and cleared at once; nothing here ever holds a value that was saved.
  const [secretNames, setSecretNames] = useState([]);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [minutes, setMinutes] = useState(1440);
  // Testers: friends who may open the running app and nothing else. `ids` is null where the backend has no testers yet.
  const [testers, setTesters] = useState({ ids: [], friends: [] });
  const loadTesters = async () => {
    try {
      const [ids, teams] = await Promise.all([api.testers(projectId), window.orqestra?.teams?.status?.()]);
      setTesters({ ids, friends: friendGroups(teams).friends });
    } catch (e) { setError(message(e)); }
  };
  const setTester = async (friend, on) => {
    setWorking(true);
    try { await api.setTester(projectId, friend.userId, on, name); say(on ? `@${friend.username} can now try it, from their Friends page.` : `@${friend.username} is no longer a tester.`); await loadTesters(); }
    catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const [where, setWhere] = useState(() => (typeof localStorage !== 'undefined' && localStorage.getItem(where_key(projectId))) === 'local' ? 'local' : 'remote');
  const latest = useRef(null);
  // This computer's live view of the shared project (what it has read of the workspace, and what is not sent yet): read from memory, never from the server.
  const [files, setFiles] = useState(null);
  const say = (text) => (notify ? notify(text) : undefined);

  const load = useCallback(async () => {
    try {
      const v = await api.view(projectId);
      latest.current = v;
      setView(v);
      setError('');
      const liveApi = shared ? window.orqestra?.teams?.live : null;
      if (liveApi) {
        // Not having it is no reason to hide the row: the line about the files is simply not shown.
        try { setFiles(await liveApi.view(shared.sharedProjectId, false)); } catch { setFiles(null); }
      }
    } catch (e) {
      setError(message(e));
    }
  }, [api, projectId, shared?.sharedProjectId]);

  // Looks every few seconds while something is going on, and every now and then otherwise.
  useEffect(() => {
    if (!api || !projectId) return undefined;
    let live = true;
    let timer = null;
    const tick = async () => {
      await load();
      const v = latest.current;
      const busy = v && (HOST_BUSY.includes(v.state) || ['queued', 'running'].includes(v.pending?.status));
      if (live) timer = setTimeout(tick, busy ? 2000 : 10000);
    };
    api.available().then((a) => { if (live) { setOk(Boolean(a)); if (a) tick(); } }, () => {});
    // A change in the shared project (a member deployed, the worker reported a new state) shows at once, not at the next look.
    const off = api.onChanged?.((m) => { if (live && (!shared || m?.sharedProjectId === shared.sharedProjectId)) void load(); });
    // The project's live view moved (a member's change arrived, or this computer sent its own): the line about the files is read again.
    const offLive = shared ? window.orqestra?.teams?.live?.onEvent?.((e) => { if (live && e?.id === shared.sharedProjectId) void load(); }) : null;
    return () => { live = false; clearTimeout(timer); off?.(); offLive?.(); };
  }, [api, projectId, shared?.sharedProjectId, load]);

  // The log of the open panel: read now, and again while it is open (the running application's every few seconds, a build's while it is being made).
  const loadLog = useCallback(async (kind, quiet) => {
    if (!quiet) setLogLoading(true);
    try {
      const r = await api.logs(projectId, kind, shared);
      setLogs((l) => ({ ...l, [kind]: r }));
      setLogError('');
    } catch (e) { setLogError(message(e)); } finally { if (!quiet) setLogLoading(false); }
  }, [api, projectId, shared?.sharedProjectId, shared?.key]);
  useEffect(() => {
    if (!api || !projectId || (panel !== 'build' && panel !== 'runtime')) return undefined;
    let live = true;
    let timer = null;
    const tick = async (first) => {
      if (first || !document.hidden) await loadLog(panel, !first);
      if (live) timer = setTimeout(() => tick(false), panel === 'runtime' ? 3000 : HOST_BUSY.includes(latest.current?.state) ? 2000 : 8000);
    };
    void tick(true);
    return () => { live = false; clearTimeout(timer); };
  }, [api, projectId, panel, loadLog]);

  // The first start of a cloud project's app, asked once while this bar is open; the server's state keeps it from being asked again.
  const started = useRef(false);
  useEffect(() => {
    if (!api || !ok || started.current || !startsByItself(view, files, { wanted: startsItself, canEdit, shared })) return;
    started.current = true;
    api.request(projectId, 'deploy', root ? { root } : null, shared)
      .then(() => { say('Starting it in 0rqestra Cloud.'); return load(); })
      .catch((e) => setError(message(e)));
  }, [api, ok, view, files, startsItself, canEdit, shared?.sharedProjectId, shared?.key]);

  // The panel below shows what "Remote" means: the app on the server, not the copy on this computer.
  const remote = api && ok && projectId ? remoteStage(view, where) : null;
  useEffect(() => { onRemote?.(remote); }, [Boolean(remote), remote?.live, remote?.version, remote?.line]);
  useEffect(() => () => onRemote?.(null), []);

  if (!api || !projectId || !ok) return null;

  const switchWhere = (next) => { setWhere(next); try { localStorage.setItem(where_key(projectId), next); } catch { /* the choice is only a convenience */ } };
  const controls = hostControls(view, { where, canEdit, hasFiles: Boolean(onOpenFiles && shared) });
  const togglePanel = (name) => { setPanel(panel === name ? null : name); setLogError(''); if (name === 'secrets' && panel !== 'secrets') void loadSecrets(); if (name === 'testers' && panel !== 'testers') void loadTesters(); };
  const address = hostAddress(view, view?.url);
  const run = async (action, text) => {
    setWorking(true);
    try {
      await api.request(projectId, action, action === 'deploy' && root ? { root } : null, shared);
      say(text);
      await load();
    } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const copyLink = async () => {
    setWorking(true);
    try {
      const { url, minutes: m } = await api.link(projectId, minutes);
      await navigator.clipboard.writeText(url);
      say(`Link copied. It works for ${LINK_TIMES.find(([x]) => x === m)?.[1] ?? `${m} minutes`}, or until you revoke it.`);
    } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const open = async (another) => { setWorking(true); try { await api.open(projectId, name, another); } catch (e) { setError(message(e)); } finally { setWorking(false); } };
  const setAccess = async (choice) => {
    if (choice.id === view?.access) return;
    if (choice.confirm && !(await askConfirm('Make this project public?\n\nAnyone who has its address can open it, without signing in. Only do this for something you are happy to show to everyone.', { confirm: 'Make public', danger: true }))) return;
    setWorking(true);
    try { await api.access(projectId, choice.id); await load(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const revoke = async () => {
    if (!(await askConfirm('Revoke every link to this project?\n\nPeople who opened it with a link are shut out within seconds.', { confirm: 'Revoke links', danger: true }))) return;
    setWorking(true);
    try { const n = await api.revoke(projectId); say(n ? `${n} link${n === 1 ? '' : 's'} revoked.` : 'There were no open links.'); await load(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const rollback = async () => {
    if (await askConfirm('Go back to the previous version?\n\nThe current version stops serving when the earlier one answers.', { confirm: 'Go back' })) await run('rollback', 'Going back to the previous version.');
  };

  const loadSecrets = async () => { try { setSecretNames(await api.secrets(projectId, shared)); setError(''); } catch (e) { setError(message(e)); } };
  const saveSecret = async (event) => {
    event.preventDefault();
    const name = secretName.trim();
    const value = secretValue;
    setSecretValue('');
    if (!name || !value) return;
    setWorking(true);
    try { await api.setSecret(projectId, name, value, shared); setSecretName(''); say(`${name} saved. It reaches the project the next time it starts.`); await loadSecrets(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const removeSecret = async (name) => {
    if (!(await askConfirm(`Remove ${name}?\n\nThe project stops getting it the next time it starts.`, { confirm: 'Remove', danger: true }))) return;
    setWorking(true);
    try { await api.deleteSecret(projectId, name, shared); await loadSecrets(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const waiting = view?.pending && (view.pending.status === 'queued' || view.pending.status === 'running');
  const refused = requestProblem(view);
  const logPanel = (kind) => {
    const p = kind === 'build' ? buildLogPanel(logs.build, attempt, view) : runtimeLogPanel(logs.runtime, view);
    const first = logLoading && !logs[kind];
    return <div className="hosting-share hosting-logs" aria-label={p.title}>
      {kind === 'build' && p.picks.length > 1 && <div className="preview-devices" role="group" aria-label="Which build">
        {p.picks.map((x) => <button key={x.attempt} type="button" className={`preview-select ${x.selected ? 'is-active' : ''}`} aria-pressed={x.selected} onClick={() => setAttempt(x.attempt)}>{x.label}</button>)}
      </div>}
      {p.status && !logError && <span className="hosting-note">{p.status}</span>}
      {first ? <span className="hosting-note">Loading…</span>
        : logError ? <><span className="hosting-error" role="alert">{logError}</span><button type="button" className="preview-select" onClick={() => loadLog(kind, false)}>Try again</button></>
        : p.empty ? <span className="hosting-note">{p.empty}</span>
        : <pre className="hosting-log" aria-live={kind === 'runtime' ? 'polite' : 'off'}>{p.lines.join('\n')}</pre>}
    </div>;
  };
  return <div className="hosting-bar" aria-label="Hosting">
    <div className="hosting-row">
      <span className={`status-dot ${view?.state === 'running' ? 'status-dot-live' : ''}`} />
      <strong>{view ? hostLine(view) : 'Hosting…'}</strong>
      {(shared && view ? sourceNote(view, files) : []).map((n, i) => <span key={i} className={`hosting-note hosting-source hosting-source-${n.level}`} role={n.level === 'warn' ? 'status' : undefined}>{n.text}</span>)}
      {where === 'remote' && usageLine(view) && <span className="hosting-note">{usageLine(view)}</span>}
      {waiting && <span className="hosting-note">{view.pending.status === 'queued' ? 'Waiting for the hosting worker' : `${view.pending.action} in progress`}</span>}
      {address && where === 'remote' && <code title={address}>{address.replace(/^https:\/\//, '').replace(/\/$/, '')}</code>}
      <span className="hosting-spacer" />
      {controls.openFiles && <button type="button" className="preview-select" title="Open the project's files, the same ones every member sees" onClick={onOpenFiles}>Open Files</button>}
      <div className="preview-devices" role="group" aria-label="Where it runs">
        {[['local', 'Local'], ['remote', 'Remote']].map(([id, label]) => <button key={id} type="button" className={`preview-select ${where === id ? 'is-active' : ''}`} aria-pressed={where === id} onClick={() => switchWhere(id)}>{label}</button>)}
      </div>
      {where === 'remote' && <>
        {controls.run && <button type="button" className="preview-select" disabled={working} onClick={() => run('start', 'Starting.')}>Run</button>}
        {controls.stop && <button type="button" className="preview-select" disabled={working} onClick={() => run('stop', 'Stopping.')}>Stop</button>}
        {controls.restart && <button type="button" className="preview-select" disabled={working} onClick={() => run('restart', 'Restarting.')}>Restart</button>}
        {controls.deploy && <button type="button" className="preview-select" disabled={working} title="Put the project's current files on Orqestra's servers" onClick={() => run('deploy', `${controls.deployLabel} requested.`)}>{controls.deployLabel}</button>}
        {controls.rollback && <button type="button" className="preview-select" disabled={working} onClick={rollback}>Previous version</button>}
        {controls.buildLog && <button type="button" className={`preview-select ${panel === 'build' ? 'is-active' : ''}`} aria-expanded={panel === 'build'} onClick={() => togglePanel('build')}>Build log</button>}
        {controls.runtimeLog && <button type="button" className={`preview-select ${panel === 'runtime' ? 'is-active' : ''}`} aria-expanded={panel === 'runtime'} onClick={() => togglePanel('runtime')}>Runtime log</button>}
        {controls.secrets && <button type="button" className={`preview-select ${panel === 'secrets' ? 'is-active' : ''}`} aria-expanded={panel === 'secrets'} title="Environment variables the project needs and must not keep in its files" onClick={() => togglePanel('secrets')}>Secrets</button>}
        {controls.share && <button type="button" className={`preview-select ${panel === 'share' ? 'is-active' : ''}`} aria-expanded={panel === 'share'} onClick={() => togglePanel('share')}>Share</button>}
        {controls.testers && <button type="button" className={`preview-select ${panel === 'testers' ? 'is-active' : ''}`} aria-expanded={panel === 'testers'} title="Friends who may open the running app, and nothing else of the project" onClick={() => togglePanel('testers')}>Testers</button>}
        {controls.copyLink && <button type="button" className="icon-button" disabled={working} title="Copy a link anyone can open" aria-label="Copy link" onClick={copyLink}><Icon name="link" size={14} /></button>}
        {controls.open && <button type="button" className="preview-select" disabled={working} title={view?.inApp ? 'Open the running app in a window here. Everyone in the project sees the same one' : 'Open the hosted app in your browser'} onClick={() => open(false)}>Open App</button>}
        {controls.open && view?.inApp && <button type="button" className="preview-select" disabled={working} title="Open one more window as a separate player, with its own cookies and saved data, to test multiplayer. Orqestra still knows every window as you." onClick={() => open(true)}>Add player</button>}
      </>}
    </div>
    {error && <div className="hosting-error" role="alert">{error}</div>}
    {refused && where === 'remote' && <div className="hosting-error" role="status">{refused}</div>}
    {where === 'remote' && panel === 'share' && controls.share && <div className="hosting-share">
      <div className="preview-devices" role="group" aria-label="Who can open it">
        {shareChoices(view?.access).filter((c) => c.id !== 'shared').map((c) => <button key={c.id} type="button" className={`preview-select ${c.current ? 'is-active' : ''}`} aria-pressed={c.current} disabled={working} onClick={() => setAccess(c)}>{c.label}</button>)}
      </div>
      <label className="hosting-note">Link lasts <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{LINK_TIMES.map(([m, t]) => <option key={m} value={m}>{t}</option>)}</select></label>
      <button type="button" className="preview-select" disabled={working} onClick={copyLink}>Copy link</button>
      <button type="button" className="preview-select" disabled={working} onClick={revoke}>Revoke links</button>
    </div>}
    {where === 'remote' && panel === 'testers' && controls.testers && <div className="hosting-share hosting-secrets">
      <span className="hosting-note">{testers.ids === null ? 'Testers are not switched on for this server yet.' : 'A tester can open and use the running app. Not the files, chats, logs or controls.'}</span>
      {testers.ids !== null && testers.friends.map((f) => { const on = testers.ids.includes(f.userId); return <span key={f.userId} className="hosting-secret"><code>@{f.username}</code><button type="button" className="preview-select" disabled={working} aria-pressed={on} onClick={() => setTester(f, !on)}>{on ? 'Remove' : 'Invite to test'}</button></span>; })}
      {testers.ids !== null && testers.friends.length === 0 && <span className="hosting-note">Add a friend first, on the Friends page.</span>}
    </div>}
    {where === 'remote' && panel === 'secrets' && controls.secrets && <div className="hosting-share hosting-secrets">
      <span className="hosting-note">Stored encrypted. A value is never shown again: save the same name to replace it.</span>
      {secretNames.map((x) => <span key={x.name} className="hosting-secret"><code>{x.name}</code><button type="button" className="preview-select" disabled={working} aria-label={`Remove ${x.name}`} onClick={() => removeSecret(x.name)}>Remove</button></span>)}
      {secretNames.length === 0 && <span className="hosting-note">No secrets yet.</span>}
      <form onSubmit={saveSecret} autoComplete="off">
        <input aria-label="Secret name" placeholder="NAME_LIKE_THIS" value={secretName} maxLength={64} spellCheck={false} onChange={(e) => setSecretName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))} />
        <input aria-label="Secret value" type="password" placeholder="Value" value={secretValue} autoComplete="new-password" spellCheck={false} onChange={(e) => setSecretValue(e.target.value)} />
        <button type="submit" className="preview-select" disabled={working || !secretName || !secretValue}>Save</button>
      </form>
    </div>}
    {where === 'remote' && panel === 'build' && controls.buildLog && logPanel('build')}
    {where === 'remote' && panel === 'runtime' && controls.runtimeLog && logPanel('runtime')}
  </div>;
}
