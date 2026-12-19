// The 0rqestra account screens: welcome, register, sign in, forgot password, the email code and a
// new password. The main
// process does every step (main/teams); this page never sees a token. "Sign in" never creates an
// account. The same forms are used on the Teams page.
import React, { useEffect, useRef, useState } from 'react';
import { MIN_PASSWORD, USERNAME_RULE, cleanError, cleanUsername, createAutoRetry, passwordErrors, registerErrors, secondsLeft } from './account-ui.mjs';

function useNow(active) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

// The field a message from the main process belongs to, so it shows next to that field.
const fieldOf = (message) => /username/i.test(message) ? 'username' : /match/i.test(message) ? 'confirm' : /password|characters/i.test(message) ? 'password' : /email address/i.test(message) ? 'email' : null;

function Field({ label, error, children }) {
  return (
    <label className="account-field">{label}{children}{error && <span className="account-field-error" role="alert">{error}</span>}</label>
  );
}

// Register / sign in / forgot password / code. `step` starts at 'register' or 'sign_in'; when a code
// has been sent (view.status 'code_sent') it shows the code step. The email stays filled in after
// errors. Passwords live only in this form's state and go straight to the main process.
export function AccountForms({ api, view, onView, initialStep = 'sign_in', onBack }) {
  const [step, setStep] = useState(initialStep);
  const [email, setEmail] = useState(view?.pendingEmail || '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [keep, setKeep] = useState(true);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState(false);
  // A request refused because many people sign in at once is tried again by itself, a few times: { at, attempt, text }.
  // Editing any field, pressing Cancel, switching step or submitting manually cancels any waiting retry.
  const [retry, setRetry] = useState(null);
  const runnerRef = useRef(null);
  if (!runnerRef.current) runnerRef.current = createAutoRetry({ onRetry: setRetry, onPending: setPending });
  const runner = runnerRef.current;
  const cancelRetry = () => runner.cancel();
  const edit = (setter, value) => { cancelRetry(); setter(value); };
  const codeStep = view?.status === 'code_sent';
  const now = useNow(codeStep || Boolean(retry));
  const wait = secondsLeft(view?.resendAt, now);
  const retryWait = retry ? secondsLeft(retry.at, now) : 0;
  const go = (next) => { cancelRetry(); setError(''); setFieldErrors({}); setTried(false); setPassword(''); setConfirm(''); setStep(next); };
  const back = onBack ? () => { cancelRetry(); onBack(); } : null;
  const run = (fn) => runner.submit(fn, {
    onStart: () => { setError(''); setFieldErrors({}); },
    onSuccess: (v) => { if (v && v.status) { setPassword(''); setConfirm(''); onView(v); } },
    onFailure: (message, plan) => {
      const field = step === 'register' && !codeStep && !plan ? fieldOf(message) : null;
      if (field) setFieldErrors({ [field]: message });
      else setError(plan ? plan.text : message);
    },
  });
  useEffect(() => () => runner.cancel({ silent: true }), [runner]);
  const busy = retry && (
    <p className="account-notice" role="status">{retry.text} Trying again in {Math.max(1, retryWait)} s. <button className="account-link" type="button" onClick={cancelRetry}>Cancel</button></p>
  );
  useEffect(() => {
    runner.cancel();
    if (view?.pendingEmail) setEmail(view.pendingEmail);
  }, [runner, view?.status, view?.pendingEmail]);
  if (codeStep) {
    const mode = view.pendingMode;
    return (
      <form className="account-form" onSubmit={(e) => { e.preventDefault(); cancelRetry(); void run(async () => { const v = await api.verifyCode(code, { keep: view.rememberSession !== false && keep }); setCode(''); return v; }); }}>
        <h2>Check your email</h2>
        <p className="account-lead">{mode === 'register' ? 'We sent a code to confirm ' : mode === 'recovery' ? 'We sent a code to reset the password of ' : 'We sent a one-time code to '}<strong>{view.pendingEmail}</strong>. It can take a minute to arrive; check spam too.</p>
        <label className="account-field">Code<input autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => edit(setCode, e.target.value)} placeholder="123456" maxLength={12} required/></label>
        {view.rememberSession !== false && <label className="account-check"><input type="checkbox" checked={keep} onChange={(e) => edit(setKeep, e.target.checked)}/>Keep me logged in</label>}
        {busy}
        {error && <p className="account-error" role="alert">{error}</p>}
        <div className="account-actions">
          <button className="button primary-button" type="submit" disabled={pending || !code.trim()}>{mode === 'register' ? 'Create account' : mode === 'recovery' ? 'Continue' : 'Sign in'}</button>
          <button className="button" type="button" disabled={pending || wait > 0} onClick={() => { cancelRetry(); void run(() => api.resendCode()); }}>{wait > 0 ? `Send a new code (${wait} s)` : 'Send a new code'}</button>
          <button className="button" type="button" disabled={pending} onClick={() => { cancelRetry(); void run(async () => { const v = await api.cancelCode(); go(mode === 'register' ? 'register' : mode === 'recovery' ? 'forgot' : 'sign_in'); return v; }); }}>Use another email</button>
        </div>
      </form>
    );
  }
  if (step === 'register') {
    const local = tried ? registerErrors({ email, username, password, confirm }) : {};
    const errs = { ...local, ...fieldErrors };
    return (
      <form className="account-form" noValidate onSubmit={(e) => {
        e.preventDefault();
        cancelRetry();
        setTried(true);
        if (Object.keys(registerErrors({ email, username, password, confirm })).length) return;
        void run(() => api.register(email.trim(), cleanUsername(username), password, confirm));
      }}>
        <h2>Create your Orqestra account</h2>
        <p className="account-lead">We email you a code to confirm your address. Your account is separate from Claude Code and Codex.</p>
        <Field label="Email" error={errs.email}><input autoFocus type="email" autoComplete="email" value={email} onChange={(e) => edit(setEmail, e.target.value)} placeholder="you@example.com" maxLength={254} aria-invalid={Boolean(errs.email)} required/></Field>
        <Field label="Username" error={errs.username}><input autoComplete="username" value={username} onChange={(e) => edit(setUsername, e.target.value)} placeholder="e.g. alex_k" maxLength={25} spellCheck={false} aria-invalid={Boolean(errs.username)} required/></Field>
        {!errs.username && <p className="account-hint">Friends find you by this exact name. 3 to 24 lower-case letters, digits or _. Your email stays private.</p>}
        <Field label="Password" error={errs.password}><input type="password" autoComplete="new-password" value={password} onChange={(e) => edit(setPassword, e.target.value)} maxLength={200} aria-invalid={Boolean(errs.password)} required/></Field>
        {!errs.password && <p className="account-hint">At least {MIN_PASSWORD} characters.</p>}
        <Field label="Confirm password" error={errs.confirm}><input type="password" autoComplete="new-password" value={confirm} onChange={(e) => edit(setConfirm, e.target.value)} maxLength={200} aria-invalid={Boolean(errs.confirm)} required/></Field>
        {busy}
        {error && <p className="account-error" role="alert">{error}</p>}
        <div className="account-actions">
          <button className="button primary-button" type="submit" disabled={pending}>Register</button>
          <button className="button" type="button" onClick={() => go('sign_in')}>I already have an account</button>
          {back && <button className="button" type="button" onClick={back}>Back</button>}
        </div>
        {view?.signInWith?.includes('google') && <GoogleButton api={api} onView={onView}/>}
      </form>
    );
  }
  if (step === 'forgot') {
    return (
      <form className="account-form" onSubmit={(e) => { e.preventDefault(); cancelRetry(); void run(() => api.resetPassword(email)); }}>
        <h2>Reset your password</h2>
        <p className="account-lead">We email you a code; then you choose a new password. Use this too if you made your account with email codes only.</p>
        <label className="account-field">Email<input autoFocus type="email" autoComplete="email" value={email} onChange={(e) => edit(setEmail, e.target.value)} placeholder="you@example.com" maxLength={254} required/></label>
        {busy}
        {error && <p className="account-error" role="alert">{error}</p>}
        <div className="account-actions">
          <button className="button primary-button" type="submit" disabled={pending || !email.trim()}>Send code</button>
          <button className="button" type="button" onClick={() => go('sign_in')}>Back to sign in</button>
        </div>
      </form>
    );
  }
  return (
    <form className="account-form" onSubmit={(e) => { e.preventDefault(); cancelRetry(); void run(() => api.signIn(email, password, { keep: view.rememberSession !== false && keep })); }}>
      <h2>Sign in to Orqestra</h2>
      <p className="account-lead">Enter your email and password.</p>
      <label className="account-field">Email<input autoFocus type="email" autoComplete="email" value={email} onChange={(e) => edit(setEmail, e.target.value)} placeholder="you@example.com" maxLength={254} required/></label>
      <label className="account-field">Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => edit(setPassword, e.target.value)} maxLength={200} required/></label>
      <button className="account-link" type="button" onClick={() => go('forgot')}>Forgot password?</button>
      {view.rememberSession !== false && <label className="account-check"><input type="checkbox" checked={keep} onChange={(e) => edit(setKeep, e.target.checked)}/>Keep me logged in</label>}
      {busy}
      {error && <p className="account-error" role="alert">{error}</p>}
      <div className="account-actions">
        <button className="button primary-button" type="submit" disabled={pending || !email.trim() || !password}>Sign in</button>
        <button className="button" type="button" onClick={() => go('register')}>Register</button>
        {back && <button className="button" type="button" onClick={back}>Back</button>}
      </div>
      {view?.signInWith?.includes('google') && <GoogleButton api={api} onView={onView}/>}
    </form>
  );
}

// After a password reset code: the account chooses its new password.
export function NewPasswordForm({ api, view, onView, onSignOut }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [tried, setTried] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const errs = tried ? passwordErrors(password, confirm) : {};
  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(passwordErrors(password, confirm)).length) return;
    setPending(true);
    setError('');
    try { const v = await api.setPassword(password, confirm); setPassword(''); setConfirm(''); if (v?.status) onView(v); } catch (err) { setError(cleanError(err)); } finally { setPending(false); }
  };
  return (
    <form className="account-form" noValidate onSubmit={submit}>
      <h2>Choose a new password</h2>
      <p className="account-lead">Signed in as <strong>{view?.email}</strong>. You sign in with this password from now on.</p>
      <Field label="New password" error={errs.password}><input autoFocus type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} maxLength={200} aria-invalid={Boolean(errs.password)} required/></Field>
      {!errs.password && <p className="account-hint">At least {MIN_PASSWORD} characters.</p>}
      <Field label="Confirm password" error={errs.confirm}><input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} maxLength={200} aria-invalid={Boolean(errs.confirm)} required/></Field>
      {error && <p className="account-error" role="alert">{error}</p>}
      <div className="account-actions">
        <button className="button primary-button" type="submit" disabled={pending}>Save password</button>
        {onSignOut && <button className="button" type="button" disabled={pending} onClick={onSignOut}>Sign out</button>}
      </div>
    </form>
  );
}

// A signed-in account without a username (made before usernames existed, or whose name was taken
// while it was being created) chooses one here.
export function UsernameForm({ api, view, onView, onSignOut }) {
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setPending(true);
    setError('');
    try { const v = await api.setUsername(cleanUsername(username)); if (v?.status) onView(v); } catch (err) { setError(cleanError(err)); } finally { setPending(false); }
  };
  return (
    <form className="account-form" onSubmit={submit}>
      <h2>Choose your username</h2>
      <p className="account-lead">Signed in as <strong>{view?.email}</strong>. Friends find you by your username; your email address stays private.</p>
      <label className="account-field">Username<input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. alex_k" maxLength={25} spellCheck={false} required/></label>
      <p className="account-hint">3 to 24 lower-case letters, digits or _.</p>
      {error && <p className="account-error" role="alert">{error}</p>}
      <div className="account-actions">
        <button className="button primary-button" type="submit" disabled={pending || !USERNAME_RULE.test(cleanUsername(username))}>Save username</button>
        {onSignOut && <button className="button" type="button" disabled={pending} onClick={onSignOut}>Sign out</button>}
      </div>
    </form>
  );
}

// The full-window first-launch screen.
// "Continue with Google": shown only where the server says it is set up (view.signInWith). The window goes to Google
// and comes back to the app, which finishes the sign-in (main/teams/oauth.ts).
function GoogleButton({ api, onView }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const isWeb = typeof window !== 'undefined' && Boolean(window.__ORQESTRA_WEB__);
  const go = async () => {
    setPending(true);
    setError('');
    try {
      // The web app goes to Google in this tab; the desktop app opens the browser and gets the result back here.
      const r = await api.oauthStart('google');
      if (r?.url) { window.location.assign(r.url); return; }
      if (r?.view) onView?.(r.view);
      setPending(false);
    } catch (e) {
      setError(cleanError(e) || 'Sign-in with Google is not available.');
      setPending(false);
    }
  };
  return (
    <div className="account-oauth">
      <button className="button account-google" type="button" disabled={pending} onClick={go}>{pending ? (isWeb ? 'Opening Google…' : 'Finish signing in in your browser…') : 'Continue with Google'}</button>
      {pending && !isWeb && typeof api?.oauthCancel === 'function' && <button className="button" type="button" onClick={() => { api.oauthCancel().catch(() => {}); }}>Cancel</button>}
      {error && <p className="account-error" role="alert">{error}</p>}
    </div>
  );
}

export function AccountWelcome({ api, view, onView, onContinueLocal, onDismissEnded, onSignOut }) {
  if (view?.status === 'signed_in' && view.needsPassword) {
    return (
      <div className="account-screen" role="dialog" aria-modal="true" aria-label="Choose a new password">
        <div className="account-card">
          <div className="account-brand"><img src="logo.png" alt="" width="56" height="56"/><span>Orqestra</span></div>
          <NewPasswordForm api={api} view={view} onView={onView} onSignOut={onSignOut}/>
        </div>
      </div>
    );
  }
  if (view?.status === 'signed_in' && view.needsUsername) {
    return (
      <div className="account-screen" role="dialog" aria-modal="true" aria-label="Choose your username">
        <div className="account-card">
          <div className="account-brand"><img src="logo.png" alt="" width="56" height="56"/><span>Orqestra</span></div>
          <UsernameForm api={api} view={view} onView={onView} onSignOut={onSignOut}/>
        </div>
      </div>
    );
  }
  return <WelcomeCard api={api} view={view} onView={onView} onContinueLocal={onContinueLocal} onDismissEnded={onDismissEnded}/>;
}

function WelcomeCard({ api, view, onView, onContinueLocal, onDismissEnded }) {
  const [step, setStep] = useState(view?.sessionEnded ? 'sign_in' : view?.status === 'code_sent' ? 'code' : 'welcome');
  const showForms = step !== 'welcome' || view?.status === 'code_sent';
  return (
    <div className="account-screen" role="dialog" aria-modal="true" aria-label="Your Orqestra account">
      <div className="account-card">
        <div className="account-brand"><img src="logo.png" alt="" width="56" height="56"/><span>Orqestra</span></div>
        {view?.sessionEnded && <p className="account-notice" role="status">{view.sessionEnded}</p>}
        {view?.serverProblem && <p className="account-error" role="alert">{view.serverProblem}</p>}
        {view?.oauthProblem && <p className="account-error" role="alert">{view.oauthProblem}</p>}
        {!showForms ? (
          <>
            <h1>One conversation. A whole team.</h1>
            <p className="account-lead">Create an account to add friends and work on projects together, or sign in if you already have one.</p>
            <div className="account-choices">
              <button className="button primary-button" type="button" onClick={() => setStep('register')}>Create account</button>
              <button className="button" type="button" onClick={() => setStep('sign_in')}>Sign in</button>
            </div>
            {view?.signInWith?.includes('google') && <GoogleButton api={api} onView={onView}/>}
          </>
        ) : (
          <AccountForms api={api} view={view} onView={onView} initialStep={step === 'register' ? 'register' : 'sign_in'} onBack={view?.status === 'code_sent' ? null : () => setStep('welcome')}/>
        )}
        {onContinueLocal ? <>
          <button className="account-local" type="button" onClick={() => { if (view?.sessionEnded) onDismissEnded(); onContinueLocal(); }}>Continue without an account</button>
          <p className="account-footnote">Local projects work without an account. Friends and shared projects need one. Claude Code and Codex keep their own sign-in in AI accounts.</p>
        </> : <p className="account-footnote">{typeof window !== 'undefined' && window.__ORQESTRA_WEB__ ? 'Orqestra needs an account. In the browser, your chats stay in this browser for now; the account is for your plan, your friends and shared projects.' : 'Orqestra needs an account. Your projects and files stay on this computer; the account is for your plan, your friends and shared projects.'}</p>}
      </div>
    </div>
  );
}

export function AccountLoading() {
  return (
    <div className="account-screen account-loading" role="status" aria-live="polite">
      <div className="account-card account-card-small"><img src="logo.png" alt="" width="44" height="44"/><span>Checking your account…</span></div>
    </div>
  );
}
