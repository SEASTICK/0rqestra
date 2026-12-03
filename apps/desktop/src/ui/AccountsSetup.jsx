// AI accounts: a guided setup per provider, from installing the official tool to a working Manager
// chat. The main process does every step (main/accounts/accounts-ipc.ts); this page names a provider
// and shows what comes back.
import React, { useEffect, useState } from 'react';
import { activityText, agentChoices, badgeFor, canUse, cardTitle, elapsed, mainAction, shortLine, stateLine, subtitle } from './account-setup.mjs';

const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function CommandFallback({ account, kind, api, notify }) {
  const command = kind === 'install' ? account.commands.install : account.commands.signIn;
  const copy = async () => {
    try { await api.copy(account.provider, kind); notify?.('Command copied.'); } catch (error) { notify?.(message(error)); }
  };
  return (
    <details className="setup-fallback">
      <summary>{kind === 'install' ? 'Install it yourself' : 'Sign in yourself'}</summary>
      <div className="setup-command"><code>{command}</code><button type="button" className="button" onClick={copy}>Copy</button></div>
    </details>
  );
}

// In-app sign-in: the provider's page (opened in the browser) and the one-time code, read from the tool's own output.
function SignInBox({ account, api, notify }) {
  const { link, code, asksForCode, log } = account.activity;
  const [pasted, setPasted] = useState('');
  const copyCode = async () => {
    try { await navigator.clipboard.writeText(code); notify?.('Code copied.'); } catch { notify?.('Copy the code by hand.'); }
  };
  const send = async (e) => {
    e.preventDefault();
    try { await api.sendSignInCode(account.provider, pasted); setPasted(''); } catch (error) { notify?.(message(error)); }
  };
  if (!link) return log.length > 0 ? <pre className="setup-log">{log.slice(-3).join('\n')}</pre> : null;
  return (
    <div className="signin-box">
      {code && (
        <div className="signin-code">
          <span>Your code</span>
          <strong>{code}</strong>
          <button type="button" className="button" onClick={copyCode}>Copy code</button>
        </div>
      )}
      <div className="signin-link">
        <button type="button" className="button primary-button" onClick={() => api.openSignInPage(account.provider).catch((error) => notify?.(message(error)))}>Open sign-in page</button>
        <small title={link}>{new URL(link).hostname}</small>
      </div>
      {asksForCode && (
        <form className="signin-paste" onSubmit={send}>
          <label htmlFor={`signin-code-${account.provider}`}>Did the page show a code? Paste it here.</label>
          <div>
            <input id={`signin-code-${account.provider}`} value={pasted} onChange={(e) => setPasted(e.target.value)} autoComplete="off" spellCheck="false"/>
            <button type="submit" className="button" disabled={!pasted.trim()}>Send</button>
          </div>
        </form>
      )}
    </div>
  );
}

function UseChoices({ account, managerProvider, agents, onUseForManager, onUseForAgent }) {
  const [agent, setAgent] = useState('');
  const choices = agentChoices(agents);
  return (
    <div className="setup-use">
      {managerProvider === account.provider
        ? <span className="setup-use-current">✓ Your Manager uses {account.name}</span>
        : <button type="button" className="button" onClick={() => onUseForManager(account.provider)}>Use for the Manager</button>}
      {choices.length > 0 && (
        <span className="setup-use-agent">
          <select aria-label={`Agent to run on ${account.name}`} value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">Choose an agent…</option>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <button type="button" className="button" disabled={!agent} onClick={() => { onUseForAgent(agent, account.provider); setAgent(''); }}>Use for this agent</button>
        </span>
      )}
    </div>
  );
}

function AccountCard({ account, api, now, notify, refresh, use, focused }) {
  const { badge, tone } = badgeFor(account);
  const action = mainAction(account);
  const [pending, setPending] = useState(false);
  const [more, setMore] = useState(false);
  const run = async (fn) => {
    setPending(true);
    try { await fn(); } catch (error) { notify?.(message(error)); } finally { setPending(false); }
  };
  const onMain = () => {
    if (action.kind === 'install') return run(() => api.install(account.provider));
    if (action.kind === 'signIn') return run(() => api.signIn(account.provider));
    if (action.kind === 'test') return run(() => api.test(account.provider));
    if (action.kind === 'cancel') return run(() => api.cancel(account.provider));
    if (action.kind === 'refresh') return run(refresh);
    return undefined;
  };
  const activity = account.activity;
  const line = account.error?.message || shortLine(account);
  const canWindow = account.installed && account.canOpenTerminal && !activity && (account.error || ['signed_out', 'api_key'].includes(account.setup));
  return (
    <article id={`account-${account.provider}`} className={`provider-card setup-card setup-${account.setup}${focused ? ' is-focused' : ''}`} aria-label={account.label}>
      <header className="provider-card-head">
        <h2>{cardTitle(account)}</h2>
        <span className={`provider-badge ${tone}`}>{badge}</span>
      </header>
      {line && <p className={`provider-line ${account.error ? 'setup-error-line' : ''}`} role={account.error ? 'alert' : undefined}>{line}</p>}
      {activity && (
        <div className="setup-activity" role="status" aria-live="polite">
          <div className="setup-activity-head"><span className="setup-spinner" aria-hidden="true"/><span>{activityText(account)}</span><em>{elapsed(now - activity.startedAt)}</em></div>
          {activity.kind === 'signing_in' && <SignInBox account={account} api={api} notify={notify}/>}
        </div>
      )}
      {account.setup === 'signed_in' && account.lastTest?.ok && account.lastTest.text && (
        <blockquote className="setup-answer">{account.lastTest.text}</blockquote>
      )}
      <div className="setup-actions">
        <button type="button" className={`button ${action.kind === 'cancel' ? '' : 'primary-button'}`} disabled={pending || action.kind === 'busy'} onClick={onMain}>{action.label}</button>
        {account.setup === 'failed' && !account.checkFailed && !activity && (
          <button type="button" className="button" disabled={pending} onClick={() => run(() => api.signIn(account.provider))}>Sign in again</button>
        )}
        {canWindow && account.provider !== 'gemini' && account.error && (
          <button type="button" className="button" disabled={pending} onClick={() => run(() => api.openTerminal(account.provider, 'signIn'))}>Sign in in a window</button>
        )}
        <button type="button" className="button setup-more-button" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</button>
      </div>
      {more && (
        <div className="setup-more">
          <p className="provider-line">{stateLine(account)}</p>
          {account.error?.advice && <p className="provider-line">{account.error.advice}</p>}
          {['signed_out', 'api_key'].includes(account.setup) && <p className="provider-line">{signInTip(account.provider)}</p>}
          {account.limits.length > 0 && account.subscription && (
            <div className="provider-limits">
              {account.limits.map((l) => (
                <div key={l.label} className="provider-limit"><span>{l.label}</span><i><b style={{ width: `${Math.min(100, Math.max(0, l.usedPercent))}%` }}/></i><em>{Math.round(l.usedPercent)}% used</em></div>
              ))}
            </div>
          )}
          {account.setup === 'missing' && account.canOpenTerminal && !activity && (
            <button type="button" className="button" disabled={pending} onClick={() => run(() => api.openTerminal(account.provider, 'install'))}>Install in a window</button>
          )}
          {account.installed && account.canOpenTerminal && !activity && !account.error && account.provider !== 'gemini' && ['signed_out', 'api_key'].includes(account.setup) && (
            <button type="button" className="button" disabled={pending} onClick={() => run(() => api.openTerminal(account.provider, 'signIn'))}>Sign in in a window</button>
          )}
          {account.setup === 'missing' && <CommandFallback account={account} kind="install" api={api} notify={notify}/>}
          {account.installed && account.setup !== 'signed_in' && <CommandFallback account={account} kind="signIn" api={api} notify={notify}/>}
          {account.binaryPath && <p className="setup-path" title={account.binaryPath}>{subtitle(account)} · {account.binaryPath}</p>}
          {canUse(account) && <UseChoices account={account} {...use}/>}
        </div>
      )}
    </article>
  );
}

// What to choose on the provider's sign-in page (shown under More).
function signInTip(provider) {
  return {
    claude: 'Choose your Claude account (Pro, Max, Team or Enterprise), not Anthropic Console.',
    codex: 'Choose Sign in with ChatGPT, not an API key.',
    gemini: 'Choose Google OAuth and your Google account. When it says you are signed in, type /quit.',
    copilot: 'Use the GitHub account that has Copilot.',
    kimi: 'Choose Kimi Code (your membership), not a Platform API key.',
  }[provider] || '';
}

// focus: the provider a run card sent the user here to sign in to (highlighted, scrolled to);
// backLabel: the Back button then returns to that run.
export function AccountsPage({ onBack, notify, onProvidersChanged, managerProvider, agents, onUseForManager, onUseForAgent, focus = null, backLabel = null, embedded = false }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.accounts : null;
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(Date.now());
  const update = (list) => {
    if (!Array.isArray(list)) return;
    setAccounts(list);
    onProvidersChanged?.(list);
  };
  const refresh = async () => {
    if (!api) return;
    setLoading(true);
    try { update(await api.status(true)); } catch (error) { notify?.(message(error)); } finally { setLoading(false); }
  };
  useEffect(() => {
    if (!api) return undefined;
    api.subscribe((m) => update(m?.accounts));
    void refresh();
    return undefined;
  }, []);
  const busy = accounts.some((a) => a.activity);
  useEffect(() => {
    if (focus && accounts.length) document.getElementById(`account-${focus}`)?.scrollIntoView?.({ block: "center" });
  }, [focus, accounts.length > 0]);
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const use = { managerProvider, agents, onUseForManager, onUseForAgent };
  return (
    <section className={embedded ? 'accounts-embedded' : 'accounts-page'} aria-label="AI accounts and connections">
      {embedded ? (
        <div className="accounts-embedded-head">
          <p>Connect your AI subscriptions.</p>
          {api && <button className="button" disabled={loading} onClick={refresh}>{loading ? 'Checking…' : 'Check again'}</button>}
        </div>
      ) : <div className="accounts-heading">
        <div>
          <div className="eyebrow">AI ACCOUNTS</div>
          <h1>AI accounts<span className="account-heading-dot">.</span></h1>
          <p>Connect your AI subscriptions.</p>
        </div>
        <div className="accounts-actions">
          {api && <button className="button" disabled={loading} onClick={refresh}>{loading ? 'Checking…' : 'Check again'}</button>}
          <button className={`button${backLabel ? " primary-button" : ""}`} onClick={onBack}>{backLabel || "Back"}</button>
        </div>
      </div>}
      {!api ? (
        <p className="provider-line">Connections work in the installed app.</p>
      ) : accounts.length === 0 ? (
        <p className="provider-line">{loading ? 'Looking…' : 'Nothing found yet.'}</p>
      ) : (
        <div className="provider-grid">{accounts.map((a) => <AccountCard key={a.provider} account={a} api={api} now={now} notify={notify} refresh={refresh} use={use} focused={a.provider === focus}/>)}</div>
      )}
    </section>
  );
}
