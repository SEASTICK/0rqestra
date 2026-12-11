// The frame around the work: the profile button at the bottom left with its menu (settings,
// appearance, updates, help, about), the settings and help dialogs, and the "Updated to vX" screen
// shown once after an update has been installed. Updates themselves are run by the main process
// (main/update/index.ts); this file only shows their state and passes on "check".
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DockerCard, useDocker } from './DockerSetup.jsx';
import { AILogo } from './AddAI.jsx';
import { modelChoices, TEAM_SIZES, toggleAI, toggleModel } from './ai-settings.mjs';
import { FAMILIES, familyOf } from './project-tree.mjs';
import { modelLabel } from './reply-facts.mjs';

const PATHS = {
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></>,
  moon: <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>,
  monitor: <><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></>,
  refresh: <><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/></>,
  help: <><circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></>,
  user: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>,
  chevron: <path d="m9 6 6 6-6 6"/>,
  close: <path d="M6 6l12 12M18 6 6 18"/>,
  check: <path d="m5 12 5 5 9-10"/>,
  spark: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>,
  card: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/></>,
  shield: <><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/></>,
};

export function ShellIcon({ name, size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>;
}

const THEME_LABEL = { light: 'Light', dark: 'Dark', system: 'System' };
const THEME_ICON = { light: 'sun', dark: 'moon', system: 'monitor' };

export function updateLabel(updates) {
  if (!updates.enabled) return updates.reason === 'unavailable' ? 'Not available' : 'Installed app only';
  const status = updates.snapshot?.status;
  if (status === 'ready') return 'Update ready';
  if (status === 'downloading') return 'Downloading…';
  if (status === 'checking') return 'Checking…';
  if (status === 'installing') return 'Installing…';
  return '';
}

function useDismiss(open, onClose, ref) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    const onDown = (event) => { if (ref.current && !ref.current.contains(event.target)) onClose(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open, onClose, ref]);
}

// A picture the person chooses, cut to a centred square of 128 px and kept as a small JPEG.
export async function squareAvatar(file, size = 128) {
  if (!/^image\//.test(file.type) || file.size > 15_000_000) throw new Error('Choose a picture (PNG, JPEG, WebP or GIF).');
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.85);
}

export function ProfileMenu({ name, updates, onSettings, onHelp, account = null, accountAvailable = false, onSignOut, onSignIn, friendsWaiting = 0, avatar = null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = () => setOpen(false);
  useDismiss(open, close, ref);
  const ready = updates.snapshot?.status === 'ready';
  const run = action => () => { close(); action(); };
  return <div className="profile" ref={ref}>
    {open && <div className="profile-menu" role="menu" aria-label="Profile">
      <div className="profile-menu-head"><strong>{account?.name || name}</strong><span>{account?.email || 'Personal · on this device'}</span></div>
      <button role="menuitem" className="profile-item" onClick={run(() => onSettings('general'))}><ShellIcon name="settings"/> Settings{ready && <span className="profile-value is-ready">Update ready</span>}</button>
      <button role="menuitem" className="profile-item" onClick={run(onHelp)}><ShellIcon name="help"/> Help</button>
      {accountAvailable && <><div className="profile-separator"/><button role="menuitem" className="profile-item" onClick={run(account ? onSignOut : onSignIn)}><ShellIcon name="user"/>{account ? 'Sign out' : 'Sign in or create account'}</button></>}
    </div>}
    <button className={`profile-button ${open ? 'is-open' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className={`profile-avatar ${avatar ? 'has-picture' : ''}`}>{avatar ? <img src={avatar} alt=""/> : ((account?.name || name).trim().replace(/^@/, '')[0] || '0').toUpperCase()}{ready && <i className="profile-dot" title="Update ready"/>}{!ready && friendsWaiting > 0 && <i className="profile-dot" title="A friend waits for your answer"/>}</span>
      <span className="profile-text"><strong>{account?.name || name}</strong><span>{ready ? 'Update ready' : account?.email || 'Personal'}</span></span>
    </button>
  </div>;
}

function AccountSettings({ profile = {} }) {
  const file = useRef(null);
  const [error, setError] = useState('');
  return <>
    <h3>Account</h3>
    <p>{profile.account ? `${profile.account.name} · ${profile.account.email}` : 'Local workspace'}</p>
    <h4>Profile picture</h4>
    <div className="settings-actions">
      <button type="button" className="shell-button" onClick={() => file.current?.click()}>{profile.avatar ? 'Change profile picture' : 'Add profile picture'}</button>
      {profile.avatar && <button type="button" className="shell-button" onClick={() => profile.onAvatar?.(null)}>Remove profile picture</button>}
    </div>
    <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={async e => { const selected = e.target.files?.[0]; e.target.value = ''; if (!selected) return; setError(''); try { profile.onAvatar?.(await squareAvatar(selected)); } catch (e) { setError(e?.message || 'Could not load this picture.'); } }}/>
    {error && <p role="alert">{error}</p>}
    {profile.account && profile.onSetAway && <><h4>Presence</h4><p>{profile.myStatus?.manual ? 'Away (set by you)' : 'Automatic: Online while you use 0rqestra'}</p><button type="button" className="shell-button" onClick={() => profile.onSetAway(!profile.myStatus?.manual)}>{profile.myStatus?.manual ? 'Back to automatic' : 'Set me away'}</button></>}
  </>;
}

const TABS = [['general', 'General', 'user'], ['account', 'Account', 'user'], ['ai', 'AI', 'spark'], ['billing', 'Alerts & Billing', 'card'], ['permissions', 'Permissions', 'shield'], ['appearance', 'Appearance', 'sun'], ['notifications', 'Notifications', 'bell'], ['docker', 'Docker', 'monitor'], ['updates', 'Updates', 'refresh'], ['about', 'About', 'info']];

// Settings → Docker: the same status and buttons as the first-time setup step (DockerSetup.jsx).
function DockerSettings() {
  const docker = useDocker();
  return <><h3>Docker</h3><DockerCard docker={docker}/><p className="settings-note">Docker is used to run and preview the apps the team builds and to run their tests. 0rqestra never installs or starts it without your click.</p></>;
}

function NotificationSettings() {
  const api = window.orqestra?.notifications;
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    api?.settings().then(value => { if (alive) setSettings(value); }).catch(() => { if (alive) setError('Could not load notification settings.'); });
    return () => { alive = false; };
  }, [api]);
  const change = async value => {
    setSaving(true); setError('');
    try { setSettings(await api.save(value)); } catch { setError('Could not save your notification setting. Try again.'); } finally { setSaving(false); }
  };
  return <>
    <h3>Notifications</h3>
    <label className="settings-row"><span><strong>Reply ready</strong><small>Notify me when 0rqestra finishes a reply while I am using another app.</small></span><input type="checkbox" role="switch" aria-label="Notify when a reply is ready" checked={Boolean(settings?.replies)} disabled={!settings?.supported || saving} onChange={e => void change(e.target.checked)}/></label>
    {!api && <p className="settings-note">Desktop notifications are available in the installed app.</p>}
    {api && !settings && !error && <p className="settings-note" role="status">Loading…</p>}
    {settings && !settings.supported && <p className="settings-note">Desktop notifications are not supported on this system.</p>}
    <p className="settings-note">Your message stays private: notifications only say that a reply is ready. Click a notification to return to 0rqestra. Your computer’s notification and Do Not Disturb settings also apply.</p>
    {error && <p className="settings-note" role="alert">{error}</p>}
  </>;
}

// Settings → Permissions: what was allowed for good, so it can be taken back. Web search ("Always allow" on the card in
// the chat) holds per project; a revoked project is asked again next time. Commands and Chrome are asked per request.
function PermissionSettings({ projects = [] }) {
  const api = window.orqestra?.chat;
  const [web, setWeb] = useState(null);
  const [error, setError] = useState('');
  const load = () => api?.standingAccess?.().then(v => setWeb(Array.isArray(v?.web) ? v.web : [])).catch(() => setError('Could not load your permissions.'));
  useEffect(() => { load(); }, [api]);
  const nameOf = id => projects.find(p => p.id === id)?.name || 'A project that no longer exists';
  const revoke = async id => {
    setError('');
    try { await api.revokeDirect(id, { commands: false, browser: false, web: true }); await load(); } catch { setError('Could not turn it off. Try again.'); }
  };
  return <>
    <h3>Permissions</h3>
    <h4>Web search</h4>
    <p className="settings-note">When a question needs current facts, Orqestra asks before it searches the web, because the search sends words from your message to a web search service. "Always allow" skips the question in that project only.</p>
    {!api?.standingAccess && <p className="settings-note">Permissions are available in the installed app.</p>}
    {web && web.length === 0 && <p className="settings-note">Web search is not always allowed anywhere. Orqestra asks each time.</p>}
    {web && web.map(id => <div className="settings-row" key={id}><span><strong>{nameOf(id)}</strong><small>Web search always allowed</small></span><button type="button" className="shell-button" onClick={() => revoke(id)}>Turn off</button></div>)}
    <h4>Commands and Chrome</h4>
    <p className="settings-note">Running commands and using your Chrome are asked for each request and never kept after the app closes.</p>
    {error && <p className="settings-note" role="alert">{error}</p>}
  </>;
}

// Settings → AI: every model the person can use, grouped by company, with a switch for each. A model switched off is
// not used by the Manager, the team or Auto, and leaves the tree. Orqestra AI's list comes from its server (in
// Orqestra), the tools' lists from the tools that are signed in. The last model on cannot be switched off.
function AIModelSettings({ statuses, aiSettings, onAISettings, onAccounts }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.orqestraAI : null;
  const [listed, setListed] = useState([]);
  useEffect(() => {
    let live = true;
    api?.billing?.(false).then((a) => { if (live && Array.isArray(a?.listed)) setListed(a.listed); }).catch(() => {});
    return () => { live = false; };
  }, [api]);
  const rows = useMemo(() => modelChoices(statuses, listed, aiSettings, familyOf), [statuses, listed, aiSettings]);
  // Signed-in tools that choose their own model (they list none): one switch for whether the team may use the tool.
  const tools = (Array.isArray(statuses) ? statuses : []).filter((s) => s?.signedIn && s.provider !== 'auto' && !(s.models || []).some((m) => m?.id && m.id !== 'auto' && m.id !== 'default'));
  const onCount = rows.filter((r) => r.on).length + tools.filter((t) => !aiSettings.off.includes(t.provider)).length;
  const groups = [...FAMILIES, { id: 'other', name: 'Other' }].map((f) => ({ ...f, rows: rows.filter((r) => (FAMILIES.some((x) => x.id === r.family) ? r.family : 'other') === f.id) })).filter((g) => g.rows.length);
  const setModel = (id, on) => onAISettings?.(toggleModel(aiSettings, id, on));
  const setFamily = (g, on) => onAISettings?.(g.rows.reduce((s, r) => toggleModel(s, r.id, on), aiSettings));
  return <>
    <h3>AI</h3>
    <p className="settings-note settings-lead">Choose which AI models Orqestra may use. A model you switch off is not used by the Manager, the team or Auto, and it leaves your tree.</p>
    {!groups.length && !tools.length && <div className="settings-empty"><p>No AI is connected yet. Connect one, and its models appear here.</p><button type="button" className="shell-button primary" onClick={onAccounts}>Open AI accounts</button></div>}
    {groups.map((g) => {
      const on = g.rows.filter((r) => r.on).length;
      const familyLast = on === g.rows.length && on >= onCount;
      return <section key={g.id} className="ai-model-group" aria-label={g.name}>
        <label className="settings-row ai-model-family">
          <span className="ai-model-name"><span className="ai-model-logo">{g.id !== 'other' && <AILogo id={g.vendor} size={18}/>}</span><span><strong>{g.name}</strong><small>{on} of {g.rows.length} on</small></span></span>
          <input type="checkbox" role="switch" aria-label={`Use ${g.name} models`} checked={on > 0} disabled={on > 0 && familyLast} onChange={(e) => setFamily(g, e.target.checked)}/>
        </label>
        {g.rows.map((r) => <label key={r.id} className="settings-row ai-model-row">
          <span><strong>{modelLabel(r.id) || r.id}</strong><small>{r.blocked ? `${r.source} · Not allowed by your data rules` : r.source}</small></span>
          <input type="checkbox" role="switch" aria-label={`Use ${modelLabel(r.id) || r.id}`} checked={r.on} disabled={r.blocked || (r.on && onCount <= 1)} onChange={(e) => setModel(r.id, e.target.checked)}/>
        </label>)}
      </section>;
    })}
    {tools.length > 0 && <section className="ai-model-group" aria-label="Tools that choose their own model">
      <div className="settings-row ai-model-family"><span><strong>Tools that choose their own model</strong><small>The team may use these. In the chat you can still pick them yourself.</small></span></div>
      {tools.map((t) => { const on = !aiSettings.off.includes(t.provider); return <label key={t.provider} className="settings-row ai-model-row">
        <span><strong>{t.name || t.provider}</strong><small>Signed in</small></span>
        <input type="checkbox" role="switch" aria-label={`Let the team use ${t.name || t.provider}`} checked={on} disabled={on && onCount <= 1} onChange={(e) => onAISettings?.(toggleAI(aiSettings, t.provider, e.target.checked))}/>
      </label>; })}
    </section>}
    <section className="ai-model-group" aria-label="Team size">
      <label className="settings-row ai-model-family"><span><strong>Team size for a run</strong><small>{(TEAM_SIZES.find((s) => s.id === (aiSettings.teamSize || 'auto')) || TEAM_SIZES[0]).text}</small></span>
        <select aria-label="Team size for a run" value={aiSettings.teamSize || 'auto'} onChange={(e) => onAISettings?.({ ...aiSettings, teamSize: e.target.value })}>{TEAM_SIZES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      </label>
    </section>
    {rows.some((r) => r.retentionDays) && <section className="ai-model-group" aria-label="Data rules">
      <label className="settings-row ai-model-family">
        <span><strong>No mandatory data retention</strong><small>Leave out models whose AI company must keep your requests (for 30 days with Claude Fable 5.2).</small></span>
        <input type="checkbox" role="switch" aria-label="No mandatory data retention" checked={aiSettings.noRetention === true} onChange={(e) => onAISettings?.({ ...aiSettings, noRetention: e.target.checked })}/>
      </label>
    </section>}
    {(groups.length > 0 || tools.length > 0) && <p className="settings-note">Only models that are connected and available to you are listed. To add more, open <button type="button" className="settings-link" onClick={onAccounts}>AI accounts</button>.</p>}
  </>;
}

export function SettingsDialog({ tab, onTab, onClose, theme, onTheme, name, onName, updates, appInfo, profile, usage, onAccounts, statuses = [], aiSettings = { off: [], offModels: [], mode: 'balanced' }, onAISettings, projects = [] }) {
  const ref = useRef(null);
  useEffect(() => {
    // Escape closes only the top window: while the update dialog is open over Settings, it closes that.
    const onKey = (event) => { if (event.key === 'Escape' && !updates.open) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, updates.open]);
  const version = appInfo?.appVersion || updates.snapshot?.currentVersion;
  const status = updateLabel(updates);
  return (
    <div className="shell-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={ref}>
        <header className="settings-head"><h2 id="settings-title">Settings</h2><button className="shell-close" aria-label="Close settings" onClick={onClose}><ShellIcon name="close"/></button></header>
        <div className="settings-body">
          <nav className="settings-tabs" aria-label="Settings sections">
            {TABS.map(([id, label, icon]) => <button key={id} className={`settings-tab ${tab === id ? 'is-active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)}><ShellIcon name={icon}/> {label}</button>)}
          </nav>
          <section className="settings-pane">
            {tab === 'general' && <>
              <h3>General</h3>
              <label className="settings-row"><span><strong>Workspace name</strong><small>Shown at the bottom left.</small></span><input className="settings-input" value={name} maxLength={40} onChange={(e) => onName(e.target.value)} onBlur={(e) => { if (!e.target.value.trim()) onName('My workspace'); }}/></label>
              <div className="settings-row"><span><strong>Where your work is kept</strong></span></div>
            </>}
            {tab === 'account' && <AccountSettings profile={profile}/>}
            {tab === 'ai' && <AIModelSettings statuses={statuses} aiSettings={aiSettings} onAISettings={onAISettings} onAccounts={() => { onClose(); onAccounts?.(); }}/>}
            {tab === 'permissions' && <PermissionSettings projects={projects}/>}
            {tab === 'billing' && <><h3>Alerts & Billing</h3><h4>Usage left</h4>{usage}<h4>Budgets and alerts</h4><p className="settings-note">Monthly budgets, project budgets and what each AI has used are on the AI accounts page. Orqestra stops a run when a budget is reached.</p><div className="settings-actions"><button type="button" className="shell-button primary" onClick={() => { onClose(); onAccounts?.(); }}>Open budgets and usage</button></div></>}
            {tab === 'appearance' && <>
              <h3>Appearance</h3>
              <div className="theme-cards" role="radiogroup" aria-label="Theme">
                {Object.keys(THEME_LABEL).map((value) => (
                  <button key={value} role="radio" aria-checked={theme === value} className={`theme-card theme-card-${value} ${theme === value ? 'is-active' : ''}`} onClick={() => onTheme(value)}>
                    <span className="theme-preview"><i/><b/></span>
                    <span className="theme-name"><ShellIcon name={THEME_ICON[value]} size={14}/> {THEME_LABEL[value]}</span>
                  </button>
                ))}
              </div>
              
            </>}
            {tab === 'notifications' && <NotificationSettings/>}
            {tab === 'docker' && <DockerSettings/>}
            {tab === 'updates' && <>
              <h3>Updates</h3>
              <div className="settings-row"><span><strong>Current version</strong><small>{version ? `${appInfo?.flavorName || 'Orqestra Dev'} ${version}` : 'Interface preview (not the installed app)'}</small></span>{status && <span className={`settings-pill ${updates.snapshot?.status === 'ready' ? 'is-ready' : ''}`}>{status}</span>}</div>
              <label className="settings-row"><span><strong>Automatic updates</strong><small>{!updates.enabled ? (updates.reason === 'unavailable' ? 'This version cannot update itself. Download the latest version from the download page and install it over this one: your projects and settings are kept.' : 'Available in the installed app.') : updates.automatic ? 'Checks for new versions at start and every 30 minutes, downloads them in the background, and asks before restarting.' : 'Off. New versions are found only when you check.'}</small></span><input type="checkbox" role="switch" aria-label="Automatic updates" checked={updates.enabled && updates.automatic !== false} disabled={!updates.enabled} onChange={(e) => updates.setAutomatic?.(e.target.checked)}/></label>
              {/* Settings stays open behind the update dialog; closing that dialog comes back here. */}
              <div className="settings-actions"><button className="shell-button primary" disabled={!updates.enabled} onClick={() => updates.check()}><ShellIcon name="refresh" size={14}/> Check for updates</button></div>
            </>}
            {tab === 'about' && <>
              <h3>About</h3>
              <div className="about-head"><img src="logo.png" alt="" width="48" height="48"/><div><strong>{appInfo?.flavorName || 'Orqestra Dev'}</strong><small>{version ? `Version ${version}` : 'Interface preview'}</small></div></div>
              <div className="settings-row"><span><strong>Platform</strong><small>{appInfo ? `${appInfo.platform} · Electron ${appInfo.electronVersion}` : 'Browser preview'}</small></span></div>
              <div className="settings-row"><span><strong>Releases</strong><small>github.com/SEASTICK/0rqestra/releases</small></span></div>
            </>}
          </section>
        </div>
      </div>
    </div>
  );
}

export function HelpDialog({ onClose }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="shell-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <header className="settings-head"><h2 id="help-title">Help</h2><button className="shell-close" aria-label="Close help" onClick={onClose}><ShellIcon name="close"/></button></header>
        <div className="help-body">
          <h3>Getting started</h3>
          <ul>
            <li>Talk only to the <strong>Manager</strong> in the chat. It hands the work to the agents in your tree.</li>
            <li>Open the tree to shape your team. <strong>+</strong> beside an agent adds a connected agent below it.</li>
            <li>Connect <strong>Claude Code</strong> or <strong>Codex</strong> under AI accounts, then choose it for your Manager below the message box.</li>
            <li>When the Manager proposes a plan, nothing runs until you press <strong>Start</strong>. The team's progress shows in the chat.</li>
          </ul>
          <h3>Keyboard</h3>
          <dl className="help-keys">
            <dt><kbd>Enter</kbd></dt><dd>Send a message</dd>
            <dt><kbd>Shift</kbd> + <kbd>Enter</kbd></dt><dd>New line</dd>
            <dt><kbd>Esc</kbd></dt><dd>Close a dialog or menu</dd>
          </dl>
          <h3>Updates</h3>
          <p>New versions arrive by themselves. When one is ready you are asked to restart; nothing is lost. You can also choose <strong>Check for updates</strong> in the profile menu at the bottom left.</p>
          <h3>Report a problem</h3>
          <p>github.com/SEASTICK/0rqestra/issues</p>
        </div>
      </div>
    </div>
  );
}

// Shown once after the app has been updated (the version went up since the previous start).
export function UpdateIntro({ version, previous, onDone }) {
  const [leaving, setLeaving] = useState(false);
  const reduced = (() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } })();
  useEffect(() => {
    const leave = () => setLeaving(true);
    const timer = window.setTimeout(leave, reduced ? 2500 : 4200);
    const onKey = (event) => { if (event.key === 'Escape' || event.key === 'Enter') leave(); };
    window.addEventListener('keydown', onKey);
    return () => { window.clearTimeout(timer); window.removeEventListener('keydown', onKey); };
  }, [reduced]);
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = window.setTimeout(onDone, reduced ? 0 : 380);
    return () => window.clearTimeout(timer);
  }, [leaving, reduced, onDone]);
  return (
    <div className={`update-intro ${leaving ? 'leaving' : ''}`} role="status" aria-live="polite" onClick={() => setLeaving(true)}>
      <div className="update-intro-card">
        <svg className="update-intro-check" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" pathLength="1"/><path d="M20 33 L29 42 L45 24" pathLength="1"/></svg>
        <h1 className="update-intro-title">Updated to <span>v{version}</span></h1>
        <p className="update-intro-sub">{previous ? `From v${previous}. ` : ''}Your projects and settings are kept.</p>
        <button className="shell-button primary update-intro-button" onClick={(e) => { e.stopPropagation(); setLeaving(true); }}>Continue</button>
      </div>
    </div>
  );
}
