// The subscription tools on the AI accounts page (AddAI.jsx): from installing the official tool to a working
// Manager chat. The main process does every step (main/accounts/accounts-ipc.ts); this shows what comes back.
import React, { useEffect, useState } from 'react';
import { activityText, agentChoices, canUse, detailLine, elapsed, mainAction, subtitle } from './account-setup.mjs';
import { setupSteps } from './ai-plans.mjs';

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

// What one subscription tool shows when its tile is opened: where it stands, the one thing to do next,
// the sign-in page and code while signing in, and useful facts (plan, usage, models, version).
export function AccountDetail({ account, api, now, notify, refresh, use }) {
  const action = mainAction(account);
  const [pending, setPending] = useState(false);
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
  const line = account.error?.message || (activity ? '' : detailLine(account));
  const canWindow = account.installed && account.canOpenTerminal && !activity && account.provider !== 'gemini' && (account.error || ['signed_out', 'api_key'].includes(account.setup));
  const models = (account.models || []).map((m) => m.label).filter(Boolean);
  const facts = [
    account.plan && account.setup === 'signed_in' ? ['Plan', account.plan] : null,
    models.length ? ['Models', models.slice(0, 6).join(', ') + (models.length > 6 ? ` and ${models.length - 6} more` : '')] : null,
    account.installed ? ['Tool', subtitle(account)] : null,
  ].filter(Boolean);
  return (
    <div className="ai-detail-body">
      {line && <p className={`ai-detail-line ${account.error ? 'setup-error-line' : ''}`} role={account.error ? 'alert' : undefined}>{line}</p>}
      {account.error?.advice && <p className="ai-detail-hint">{account.error.advice}</p>}
      <SetupSteps account={account}/>
      {activity && (
        <div className="setup-activity" role="status" aria-live="polite">
          <div className="setup-activity-head"><span className="setup-spinner" aria-hidden="true"/><span>{activityText(account)}</span><em>{elapsed(now - activity.startedAt)}</em></div>
          {activity.kind === 'signing_in' && <SignInBox account={account} api={api} notify={notify}/>}
          {activity.kind === 'signing_in' && !activity.link && <p className="ai-detail-hint">{signInTip(account.provider)}</p>}
        </div>
      )}
      {!activity && ['signed_out', 'api_key'].includes(account.setup) && <p className="ai-detail-hint">{signInTip(account.provider)}</p>}
      {account.setup === 'signed_in' && account.lastTest?.ok && account.lastTest.text && (
        <blockquote className="setup-answer">{account.lastTest.text}</blockquote>
      )}
      <div className="setup-actions">
        <button type="button" className={`button ${action.kind === 'cancel' ? '' : 'primary-button'}`} disabled={pending || action.kind === 'busy'} onClick={onMain}>{action.label}</button>
        {account.setup === 'failed' && !account.checkFailed && !activity && (
          <button type="button" className="button" disabled={pending} onClick={() => run(() => api.signIn(account.provider))}>Sign in again</button>
        )}
        {canWindow && <button type="button" className="button" disabled={pending} onClick={() => run(() => api.openTerminal(account.provider, 'signIn'))}>Sign in in a window</button>}
        {account.setup === 'missing' && account.canOpenTerminal && !activity && (
          <button type="button" className="button" disabled={pending} onClick={() => run(() => api.openTerminal(account.provider, 'install'))}>Install in a window</button>
        )}
      </div>
      {account.limits.length > 0 && account.subscription && (
        <div className="ai-detail-section">
          <h3>Usage</h3>
          <div className="provider-limits">
            {account.limits.map((l) => (
              <div key={l.label} className="provider-limit"><span>{l.label}</span><i><b style={{ width: `${Math.min(100, Math.max(0, l.usedPercent))}%` }}/></i><em>{Math.round(l.usedPercent)}% used</em></div>
            ))}
          </div>
        </div>
      )}
      {facts.length > 0 && <dl className="ai-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      {canUse(account) && use && <div className="ai-detail-section"><h3>Use it</h3><UseChoices account={account} {...use}/></div>}
      {(account.setup === 'missing' || (account.installed && account.setup !== 'signed_in')) && (
        <div className="ai-detail-section">
          {account.setup === 'missing' && <CommandFallback account={account} kind="install" api={api} notify={notify}/>}
          {account.installed && account.setup !== 'signed_in' && <CommandFallback account={account} kind="signIn" api={api} notify={notify}/>}
        </div>
      )}
    </div>
  );
}

// The way there, step by step: an account with the right plan (with links to make one), the tool, the sign-in, a test.
function SetupSteps({ account }) {
  const steps = setupSteps(account);
  if (!steps.length) return null;
  const open = (url) => window.orqestra?.chat?.openLink?.(url);
  return (
    <ol className="ai-steps" aria-label="Steps">
      {steps.map((s, i) => (
        <li key={s.id} className={`ai-step is-${s.state}${s.problem ? ' is-problem' : ''}`}>
          <span className="ai-step-mark" aria-hidden="true">{s.state === 'done' ? '✓' : s.problem ? '!' : i + 1}</span>
          <div>
            <strong>{s.title}</strong>
            <small>{s.text}</small>
            {s.links && s.state !== 'done' && <span className="ai-step-links">{s.links.map((l) => <button key={l.url} type="button" className="link-button" onClick={() => open(l.url)}>{l.label} ↗</button>)}</span>}
          </div>
        </li>
      ))}
    </ol>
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

// The subscription tools' state, kept fresh by the main process (main/accounts/accounts-ipc.ts).
export function useAccounts(onProvidersChanged) {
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
    try { update(await api.status(true)); } catch (error) { throw new Error(message(error)); } finally { setLoading(false); }
  };
  useEffect(() => {
    if (!api) return undefined;
    api.subscribe((m) => update(m?.accounts));
    void refresh().catch(() => {});
    return undefined;
  }, []);
  const busy = accounts.some((a) => a.activity);
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  return { api, accounts, loading, refresh, now };
}
