// The frame around the work: the profile button at the bottom left with its menu (settings,
// appearance, updates, help, about), the settings and help dialogs, and the "Updated to vX" screen
// shown once after an update has been installed. Updates themselves are run by the main process
// (main/update/index.ts); this file only shows their state and passes on "check".
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DockerCard, useDocker } from './DockerSetup.jsx';
import { AILogo } from './AddAI.jsx';
import { accountsPageName, flavorOf, isCustomerApp, noAIYet } from './flavor-ui.mjs';
import { modelChoices, TEAM_SIZES, toggleAI, toggleModel } from './ai-settings.mjs';
import { familiesFor, familyFor } from './project-tree.mjs';
import { modelLabel } from './reply-facts.mjs';
import { MOTIONS, MOTION_LABEL, MOTION_HELP } from './work-pulse.mjs';
import { browserNotificationNote, isWebApp, platformLabel, replyNoticesOn, settingsTabs, shownTab, storageNote } from './settings-ui.mjs';
import { HELP_SHORTCUTS, shortcutKeys } from './shortcuts.mjs';

const ISSUES_URL = 'https://github.com/0rqestra/0rqestra/issues';
const RELEASES_URL = 'https://github.com/SEASTICK/0rqestra-realeases/releases';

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

export function ProfileMenu({ name, updates, onSettings, onHelp, account = null, accountAvailable = false, onSignOut, onSignIn, friendsWaiting = 0, avatar = null, onPlan = null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = () => setOpen(false);
  useDismiss(open, close, ref);
  const ready = updates.snapshot?.status === 'ready';
  const run = action => () => { close(); action(); };
  return <div className="profile" ref={ref}>
    {open && <div className="profile-menu" role="menu" aria-label="Profile">
      <div className="profile-menu-head"><strong>{account?.name || name}</strong><span>{[account?.handle, account?.email].filter(Boolean).join(' · ') || 'Personal · on this device'}</span></div>
      {/* The customer app: the plan and credits, where ChatGPT and Claude put "Upgrade plan". */}
      {onPlan && <button role="menuitem" className="profile-item" onClick={run(onPlan)}><ShellIcon name="card"/> Plan and usage</button>}
      <button role="menuitem" className="profile-item" onClick={run(() => onSettings('general'))}><ShellIcon name="settings"/> Settings{ready && <span className="profile-value is-ready">Update ready</span>}</button>
      <button role="menuitem" className="profile-item" onClick={run(onHelp)}><ShellIcon name="help"/> Help</button>
      {accountAvailable && <><div className="profile-separator"/><button role="menuitem" className="profile-item" onClick={run(account ? onSignOut : onSignIn)}><ShellIcon name="user"/>{account ? 'Sign out' : 'Sign in or create account'}</button></>}
    </div>}
    <button className={`profile-button ${open ? 'is-open' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className={`profile-avatar ${avatar ? 'has-picture' : ''}`}>{avatar ? <img src={avatar} alt=""/> : ((account?.name || name).trim().replace(/^@/, '')[0] || '0').toUpperCase()}{ready && <i className="profile-dot" title="Update ready"/>}{!ready && friendsWaiting > 0 && <i className="profile-dot" title="A friend waits for your answer"/>}</span>
      <span className="profile-text"><strong>{account?.name || name}</strong><span>{ready ? 'Update ready' : account?.handle || account?.email || 'Personal'}</span></span>
    </button>
  </div>;
}

function AccountSettings({ profile = {} }) {
  const file = useRef(null);
  const [error, setError] = useState('');
  return <>
    <h3>Account</h3>
    {/* Who you are, with the picture and its buttons beside it, as account pages usually show it. */}
    <div className="about-head account-head">
      <span className={`profile-avatar account-avatar ${profile.avatar ? 'has-picture' : ''}`}>{profile.avatar ? <img src={profile.avatar} alt=""/> : (profile.summary?.initial || '?')}</span>
      <div><strong>{profile.summary?.name || 'Local workspace'}</strong><small>{profile.summary ? profile.summary.details || 'Signed in' : 'Not signed in. Sign in from the menu at the bottom left to add friends and share projects.'}</small></div>
      <span className="account-actions">
        <button type="button" className="shell-button" onClick={() => file.current?.click()}>{profile.avatar ? 'Change picture' : 'Add picture'}</button>
        {profile.avatar && <button type="button" className="shell-button" onClick={() => profile.onAvatar?.(null)}>Remove</button>}
      </span>
    </div>
    <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={async e => { const selected = e.target.files?.[0]; e.target.value = ''; if (!selected) return; setError(''); try { profile.onAvatar?.(await squareAvatar(selected)); } catch (e) { setError(e?.message || 'Could not load this picture.'); } }}/>
    {error && <p role="alert">{error}</p>}
    {/* Presence is a row like the other settings: what friends see now, and the one button that changes it. */}
    {profile.account && profile.onSetAway && <div className="settings-row"><span><strong>Presence</strong><small>{profile.myStatus?.manual ? 'Away, set by you. Friends see you as away until you go back to automatic.' : 'Automatic: friends see you online while you use Orqestra.'}</small></span><button type="button" className="shell-button" onClick={() => profile.onSetAway(!profile.myStatus?.manual)}>{profile.myStatus?.manual ? 'Back to automatic' : 'Set me away'}</button></div>}
  </>;
}


// Settings → Docker: the same status and buttons as the first-time setup step (DockerSetup.jsx).
function DockerSettings() {
  const docker = useDocker();
  return <><h3>Docker</h3><DockerCard docker={docker}/><p className="settings-note">Docker is used to run and preview the apps the team builds and to run their tests. Orqestra never installs or starts it without your click.</p></>;
}

function NotificationSettings({ web = false }) {
  const api = window.orqestra?.notifications;
  // The installed app shows notifications itself. In the browser they show only once the person allows them there, and
  // the browser asks only during a click, so the switch asks it.
  const browser = web ? (typeof window.Notification === 'function' ? window.Notification : null) : undefined;
  const [permission, setPermission] = useState(() => (browser ? browser.permission : null));
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const ask = async () => {
    // Called during the click: the browser asks only then. Older Safari answers through a callback, not a promise.
    try { await browser.requestPermission(); } catch { /* the permission below says what happened */ }
    setPermission(browser.permission);
    return browser.permission;
  };
  const on = replyNoticesOn(settings?.replies, web, permission);
  useEffect(() => {
    let alive = true;
    api?.settings().then(value => { if (alive) setSettings(value); }).catch(() => { if (alive) setError('Could not load notification settings.'); });
    return () => { alive = false; };
  }, [api]);
  const change = async value => {
    // Asked first, while the click still counts; a refusal leaves the switch off.
    const allowed = !value || !browser || browser.permission === 'granted' || (browser.permission === 'default' && await ask() === 'granted');
    if (!allowed) { if (browser) setPermission(browser.permission); return; }
    setSaving(true); setError('');
    try { setSettings(await api.save(value)); } catch { setError('Could not save your notification setting. Try again.'); } finally { setSaving(false); }
  };
  const browserNote = web && settings?.supported ? browserNotificationNote(browser ? permission : null) : null;
  return <>
    <h3>Notifications</h3>
    <label className="settings-row"><span><strong>Reply ready</strong><small>{web ? 'Notify me when Orqestra finishes a reply while I am in another tab or app.' : 'Notify me when Orqestra finishes a reply while I am using another app.'}</small></span><input type="checkbox" role="switch" aria-label="Notify when a reply is ready" checked={on} disabled={!settings?.supported || saving || (web && !browser)} onChange={e => void change(e.target.checked)}/></label>
    {browserNote && <p className="settings-note" role="status">{browserNote}</p>}
    {!api && <p className="settings-note">Desktop notifications are available in the installed app.</p>}
    {api && !settings && !error && <p className="settings-note" role="status">Loading…</p>}
    {settings && !settings.supported && <p className="settings-note">Desktop notifications are not supported on this system.</p>}
    <p className="settings-note">Your message stays private: notifications only say that a reply is ready. Click a notification to return to Orqestra. Your computer’s notification and Do Not Disturb settings also apply.</p>
    {error && <p className="settings-note" role="alert">{error}</p>}
  </>;
}

// Settings → Permissions: what was allowed for good, so it can be taken back. Web search ("Always allow" on the card in
// the chat) holds per project; a revoked project is asked again next time. Commands and Chrome are asked per request.
function PermissionSettings({ projects = [], webApp = false }) {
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
    {/* Each permission is a row, like the other settings: what it is, how Orqestra asks, and where it is allowed. */}
    <div className="settings-row"><span><strong>Web search</strong><small>Orqestra asks before it searches the web, because a search sends words from your message to a search service. "Always allow" skips the question in one project, also for the agents of its team runs (at most 3 searches per task, which use Orqestra AI credits).</small>
      {!api?.standingAccess && <small>Permissions are available in the installed app.</small>}
      {web && web.length === 0 && <small className="permission-state">No project always allows it, so Orqestra asks each time.</small>}</span></div>
    {web && web.map(id => <div className="settings-row permission-project" key={id}><span><strong>{nameOf(id)}</strong><small>Web search always allowed</small></span><button type="button" className="shell-button" onClick={() => revoke(id)}>Turn off</button></div>)}
    {/* The web app runs no commands and drives no Chrome, so it has nothing to say about them. */}
    {!webApp && <div className="settings-row"><span><strong>Commands and Chrome</strong><small>Asked for each request, and never kept after the app closes.</small></span></div>}
    {error && <p className="settings-note" role="alert">{error}</p>}
  </>;
}

// Settings → AI: every model the person can use, grouped by company, with a switch for each. A model switched off is
// not used by the Manager, the team or Auto, and leaves the tree. Orqestra AI's list comes from its server (in
// Orqestra), the tools' lists from the tools that are signed in. The last model on cannot be switched off.
function AIModelSettings({ statuses, aiSettings, onAISettings, onAccounts, commercial = false }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.orqestraAI : null;
  const [listed, setListed] = useState([]);
  useEffect(() => {
    let live = true;
    api?.billing?.(false).then((a) => { if (live && Array.isArray(a?.listed)) setListed(a.listed); }).catch(() => {});
    return () => { live = false; };
  }, [api]);
  // The customer app groups by its own families (project-tree.mjs), Orqestra Dev by its twelve.
  const customer = commercial || isCustomerApp(statuses);
  const families = familiesFor(customer);
  const rows = useMemo(() => modelChoices(statuses, listed, aiSettings, (id, provider) => familyFor(id, provider, customer)), [statuses, listed, aiSettings, customer]);
  // Signed-in tools that choose their own model (they list none): one switch for whether the team may use the tool.
  const tools = (Array.isArray(statuses) ? statuses : []).filter((s) => s?.signedIn && s.provider !== 'auto' && !(s.models || []).some((m) => m?.id && m.id !== 'auto' && m.id !== 'default'));
  const onCount = rows.filter((r) => r.on).length + tools.filter((t) => !aiSettings.off.includes(t.provider)).length;
  const groups = [...families, { id: 'other', name: 'Other' }].map((f) => ({ ...f, rows: rows.filter((r) => (families.some((x) => x.id === r.family) ? r.family : 'other') === f.id) })).filter((g) => g.rows.length);
  const setModel = (id, on) => onAISettings?.(toggleModel(aiSettings, id, on));
  const setFamily = (g, on) => onAISettings?.(g.rows.reduce((s, r) => toggleModel(s, r.id, on), aiSettings));
  return <>
    <h3>AI</h3>
    <p className="settings-note settings-lead">Choose which AI models Orqestra may use. A model you switch off is not used by the Manager, the team or Auto, and it leaves your tree.</p>
    {!groups.length && !tools.length && <div className="settings-empty"><p>{noAIYet(statuses, customer)?.text ?? 'No AI is connected yet. Connect one, and its models appear here.'}</p><button type="button" className="shell-button primary" onClick={onAccounts}>Open {accountsPageName(customer)}</button></div>}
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
    {/* Three choices side by side, as Motion under General, instead of a list that hides two of them. */}
    <section className="ai-model-group ai-team-size" aria-label="Team size">
      <h4>Team size for a run</h4>
      <div className="theme-cards motion-options" role="radiogroup" aria-label="Team size for a run">
        {TEAM_SIZES.map((s) => { const on = (aiSettings.teamSize || 'auto') === s.id; return <button key={s.id} type="button" role="radio" aria-checked={on} className={`shell-button motion-option ${on ? 'is-active primary' : ''}`} onClick={() => onAISettings?.({ ...aiSettings, teamSize: s.id })}>{s.name}</button>; })}
      </div>
      <p className="settings-note">{(TEAM_SIZES.find((s) => s.id === (aiSettings.teamSize || 'auto')) || TEAM_SIZES[0]).text}</p>
    </section>
    {/* Step 5 of the three-layer plan (main/team/quick-fix.ts): experimental, so only in Orqestra Dev and off by default. */}
    {!customer && <section className="ai-model-group" aria-label="Quick fixes">
      <label className="settings-row ai-model-family">
        <span><strong>Quick fixes (experimental)</strong><small>A small, clear change in a project goes straight to one Builder, without a plan or an AI review. The app's own checks still run.</small></span>
        <input type="checkbox" role="switch" aria-label="Quick fixes" checked={aiSettings.quickFix === true} onChange={(e) => onAISettings?.({ ...aiSettings, quickFix: e.target.checked })}/>
      </label>
    </section>}
    {rows.some((r) => r.retentionDays) && <section className="ai-model-group" aria-label="Data rules">
      <label className="settings-row ai-model-family">
        <span><strong>No mandatory data retention</strong><small>Leave out models whose AI company must keep your requests (for 30 days with Claude Fable 5.2).</small></span>
        <input type="checkbox" role="switch" aria-label="No mandatory data retention" checked={aiSettings.noRetention === true} onChange={(e) => onAISettings?.({ ...aiSettings, noRetention: e.target.checked })}/>
      </label>
    </section>}
    {(groups.length > 0 || tools.length > 0) && (isCustomerApp(statuses)
      ? <p className="settings-note">These are the models Orqestra AI offers you. To add your own API keys, open <button type="button" className="settings-link" onClick={onAccounts}>Plan and usage</button>.</p>
      : <p className="settings-note">Only models that are connected and available to you are listed. To add more, open <button type="button" className="settings-link" onClick={onAccounts}>AI accounts</button>.</p>)}
  </>;
}

export function SettingsDialog({ tab: asked, onTab, synced = false, onClose, theme, onTheme, motion = 'system', onMotion, name, onName, updates, appInfo, profile, usage, onAccounts, statuses = [], aiSettings = { off: [], offModels: [], mode: 'balanced' }, onAISettings, projects = [] }) {
  const ref = useRef(null);
  useEffect(() => {
    // Escape closes only the top window: while the update dialog is open over Settings, it closes that.
    const onKey = (event) => { if (event.key === 'Escape' && !updates.open) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, updates.open]);
  const version = appInfo?.appVersion || updates.snapshot?.currentVersion;
  const status = updateLabel(updates);
  const tabs = settingsTabs(appInfo);
  const tab = shownTab(asked, appInfo);
  const customer = flavorOf(appInfo).commercial || isCustomerApp(statuses);
  return (
    <div className="shell-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={ref}>
        <div className="settings-head"><h2 id="settings-title">Settings</h2><button className="shell-close" aria-label="Close settings" onClick={onClose}><ShellIcon name="close"/></button></div>
        <div className="settings-body">
          <nav className="settings-tabs" aria-label="Settings sections">
            {tabs.map(([id, label, icon]) => <button key={id} className={`settings-tab ${tab === id ? 'is-active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)}><ShellIcon name={icon}/> {label}</button>)}
          </nav>
          <section className="settings-pane">
            {tab === 'general' && <>
              <h3>General</h3>
              <label className="settings-row"><span><strong>Workspace name</strong><small>Shown at the bottom left.</small></span><input className="settings-input" value={name} maxLength={40} onChange={(e) => onName(e.target.value)} onBlur={(e) => { if (!e.target.value.trim()) onName('My workspace'); }}/></label>
              <div className="settings-row"><span><strong>Where your work is kept</strong><small>{storageNote({ web: isWebApp(appInfo), synced })}</small></span></div>
              <h4>Theme</h4>
              <div className="theme-cards" role="radiogroup" aria-label="Theme">
                {Object.keys(THEME_LABEL).map((value) => (
                  <button key={value} role="radio" aria-checked={theme === value} className={`theme-card theme-card-${value} ${theme === value ? 'is-active' : ''}`} onClick={() => onTheme(value)}>
                    <span className="theme-preview"><i/><b/></span>
                    <span className="theme-name"><ShellIcon name={THEME_ICON[value]} size={14}/> {THEME_LABEL[value]}</span>
                  </button>
                ))}
              </div>
              <h4>Motion</h4>
              <div className="theme-cards motion-options" role="radiogroup" aria-label="Motion">
                {MOTIONS.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={motion === value} className={`shell-button motion-option ${motion === value ? 'is-active primary' : ''}`} onClick={() => onMotion?.(value)}>{MOTION_LABEL[value]}</button>
                ))}
              </div>
              <p className="settings-note">{MOTION_HELP[motion] || MOTION_HELP.system}</p>
            </>}
            {tab === 'account' && <AccountSettings profile={profile}/>}
            {tab === 'ai' && <AIModelSettings commercial={customer} statuses={statuses} aiSettings={aiSettings} onAISettings={onAISettings} onAccounts={() => { onClose(); onAccounts?.(); }}/>}
            {tab === 'permissions' && <PermissionSettings projects={projects} webApp={isWebApp(appInfo)}/>}
            {tab === 'billing' && <><h3>Usage</h3>{usage}<h4>Budgets and alerts</h4><p className="settings-note">{`Monthly budgets, project budgets and what each AI has used are on the ${accountsPageName(customer)} page. Orqestra stops a run when a budget is reached.`}</p><div className="settings-actions"><button type="button" className="shell-button primary" onClick={() => { onClose(); onAccounts?.(); }}>Open budgets and usage</button></div></>}
            {tab === 'notifications' && <NotificationSettings web={isWebApp(appInfo)}/>}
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
              {/* The web app has no version of its own to show (its build id, gh-<commit>, means nothing to a customer): each
                  page load is the newest. Its Releases are the desktop app's downloads, which the web app does not offer. */}
              <div className="about-head"><img src="logo.png" alt="" width="48" height="48"/><div><strong>{appInfo?.flavorName || 'Orqestra Dev'}</strong><small>{isWebApp(appInfo) ? 'The newest version each time the page loads' : version ? `Version ${version}` : 'Interface preview'}</small></div></div>
              <div className="settings-row"><span><strong>Platform</strong><small>{platformLabel(appInfo)}</small></span></div>
              {/* A link you can click, not an address to copy by hand. */}
              {!isWebApp(appInfo) && <div className="settings-row"><span><strong>Releases</strong><small>What is new in each version, and every download.</small></span><a className="shell-button" href={RELEASES_URL} onClick={(e) => { e.preventDefault(); window.orqestra?.chat?.openLink?.(RELEASES_URL); }}>Release notes</a></div>}
            </>}
          </section>
        </div>
      </div>
    </div>
  );
}

// `customer`: the customer app (Orqestra), where Orqestra's own AI is ready from the start and Claude Code and Codex are not
// part of getting started.
export function HelpDialog({ onClose, web = false, customer = false }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="shell-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <div className="settings-head"><h2 id="help-title">Help</h2><button className="shell-close" aria-label="Close help" onClick={onClose}><ShellIcon name="close"/></button></div>
        <div className="help-body">
          <h3>Getting started</h3>
          <ul>
            <li>Talk only to the <strong>Manager</strong> in the chat. It hands the work to the agents in your tree.</li>
            <li>Open the tree to shape your team. <strong>+</strong> beside an agent adds a connected agent below it.</li>
            {customer ? <li>Orqestra’s own AI is ready from the start. Below the message box you can choose the model the Manager uses, or leave it on <strong>Auto</strong>.</li>
              : <li>Connect <strong>Claude Code</strong> or <strong>Codex</strong> under AI accounts, then choose it for your Manager below the message box.</li>}
            {/* Plans start by themselves unless the project turns it off (App.jsx: project.autoStart !== false). */}
            <li>When the Manager proposes a plan in a project, the team starts on it at once, and its progress shows in the chat. To press <strong>Start</strong> yourself, turn off <strong>Start automatically</strong> on the plan.</li>
          </ul>
          {/* A touch screen without a mouse has no keys to press, so the section is hidden there (shell.css). */}
          <h3 className="help-keys-title">Keyboard</h3>
          <dl className="help-keys">
            <dt><kbd>Enter</kbd></dt><dd>Send a message</dd>
            <dt><kbd>Shift</kbd> + <kbd>Enter</kbd></dt><dd>New line</dd>
            {HELP_SHORTCUTS.map(([name, what]) => <React.Fragment key={name}><dt>{shortcutKeys(name).map((k, i) => <React.Fragment key={k}>{i > 0 && ' + '}<kbd>{k}</kbd></React.Fragment>)}</dt><dd>{what}</dd></React.Fragment>)}
            <dt><kbd>Esc</kbd></dt><dd>Close a dialog, menu or panel</dd>
          </dl>
          {web ? <><h3>Updates</h3><p>The web app is always the latest version: reload the page to get a new one.</p></>
            : <><h3>Updates</h3><p>New versions arrive by themselves. When one is ready you are asked to restart; nothing is lost. You can also check in <strong>Settings → Updates</strong>.</p></>}
          <h3>Report a problem</h3>
          <p><a href={ISSUES_URL} onClick={(e) => { e.preventDefault(); window.orqestra?.chat?.openLink?.(ISSUES_URL); }}>Open an issue on GitHub</a>: say what you did, what you expected and what happened.{customer && ' Issues are public, so leave out personal details and anything from your projects that should stay private.'}</p>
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
