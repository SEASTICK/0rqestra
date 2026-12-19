// The 0rqestra account in the window: when to show the welcome screen, and small text helpers.
// The account is the same Supabase account Teams uses; its session lives only in the main process.

export const ACCOUNT_CHOICE_KEY = 'orqestra-account-choice';

// What the window shows: 'loading' until the saved session has been read, 'password' after a
// password reset code until the new password is saved, 'username' while a
// signed-in account still has to choose its username, 'welcome' for the
// account screens, 'app' otherwise. A user who chose "Continue without an account" sees the app,
// unless Supabase ended their session (then they are asked to sign in again, and may decline).
// `requireAccount`: the customer app (Orqestra) needs an Orqestra account; only Orqestra Dev can be used without one.
export function gateState({ loaded, view, choice, dismissedEnd, requireAccount = false }) {
  if (!loaded) return 'loading';
  if (view?.status === 'signed_in' && view.needsPassword) return 'password';
  if (view?.status === 'signed_in' && view.needsUsername) return 'username';
  if (!view || view.status === 'unconfigured' || view.status === 'signed_in') return 'app';
  if (requireAccount) return 'welcome';
  if (view.status === 'code_sent') return 'welcome';
  if (view.sessionEnded && !dismissedEnd) return 'welcome';
  return choice === 'local' ? 'app' : 'welcome';
}

export function secondsLeft(resendAt, now = Date.now()) {
  return resendAt && resendAt > now ? Math.ceil((resendAt - now) / 1000) : 0;
}

// A request refused for volume says "… We will retry in N seconds." (busyNotice in main/teams/teams-service.ts);
// nothing was sent, so the form may retry it by itself.
export const MAX_AUTO_RETRIES = 3;
export const GIVE_UP = 'The service is still busy. Your details are kept: wait a few minutes, then press the button again.';
const RETRY_SENTENCE = /\s*We will retry in (\d{1,4}) seconds?\.\s*$/;

// What the form does with an error message. `attempt` is how many automatic retries have been made.
// Returns { retryInMs, text } to count down and retry, { giveUp, text } after the last try, or null for any other error.
// The wait grows with each try and has up to 10 s of jitter, so a class that was refused together does not come back together.
export function retryPlan(message, attempt = 0, rand = Math.random) {
  const m = RETRY_SENTENCE.exec(String(message ?? ''));
  if (!m) return null;
  const text = String(message).replace(RETRY_SENTENCE, '');
  if (attempt >= MAX_AUTO_RETRIES) return { giveUp: true, text: `${text} ${GIVE_UP}` };
  const seconds = Number(m[1]);
  return { retryInMs: (seconds * 2 ** attempt + 1) * 1000 + Math.floor(rand() * 10_000), text };
}

// Coordinates automatic retries for an account form so editing any field, pressing Cancel, changing step or
// submitting manually clears any waiting retry timer and blocks stale closures from retrying old field values.
export function createAutoRetry({
  now = () => Date.now(),
  rand = Math.random,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onRetry = () => {},
  onPending = () => {},
} = {}) {
  let token = 0;
  let active = 0;
  let timer = null;
  let current = null;

  const set = (next, silent = false) => {
    current = next;
    if (!silent) onRetry(next);
  };

  const stopTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const cancel = ({ silent = false } = {}) => {
    token += 1;
    stopTimer();
    if (current !== null) set(null, silent);
  };

  const execute = async (fn, hooks, attempt, runToken) => {
    stopTimer();
    if (current !== null) set(null);
    active += 1;
    onPending(true);
    hooks?.onStart?.();
    try {
      const value = await fn();
      await hooks?.onSuccess?.(value);
      return value;
    } catch (e) {
      if (runToken !== token) return undefined;
      const message = cleanError(e);
      const plan = retryPlan(message, attempt, rand);
      if (plan?.retryInMs) {
        const at = now() + plan.retryInMs;
        const nextAttempt = attempt + 1;
        set({ at, attempt: nextAttempt, text: plan.text });
        timer = setTimer(() => {
          timer = null;
          if (runToken !== token) return;
          void execute(fn, hooks, nextAttempt, runToken);
        }, Math.max(0, at - now()));
      } else {
        hooks?.onFailure?.(message, plan);
      }
      return undefined;
    } finally {
      active -= 1;
      onPending(active > 0);
    }
  };

  return {
    submit(fn, hooks) {
      stopTimer();
      return execute(fn, hooks, 0, ++token);
    },
    cancel,
    state: () => current,
  };
}

export function accountLabel(view) {
  if (!view || view.status !== 'signed_in') return null;
  const name = view.username ? `@${view.username}` : view.displayName || String(view.email || '').split('@')[0] || 'Your account';
  return { name, email: view.email || '' };
}

export const cleanError = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Same rule as the database: 3 to 24 lower-case letters, digits or _, not starting with _.
export const USERNAME_RULE = /^[a-z0-9][a-z0-9_]{2,23}$/;
export const cleanUsername = (raw) => String(raw || '').trim().replace(/^@/, '').toLowerCase();

// The same password rule as the main process (teams-service.ts passwordProblem); the Teams server
// may ask for more and then says so. Field errors for the register and new-password forms.
export const MIN_PASSWORD = 8;
const MAX_PASSWORD_BYTES = 72;
export function passwordErrors(password, confirm) {
  const errors = {};
  const p = String(password ?? '');
  if (p.length < MIN_PASSWORD) errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  else if (new TextEncoder().encode(p).length > MAX_PASSWORD_BYTES) errors.password = `Use at most ${MAX_PASSWORD_BYTES} characters.`;
  else if (!p.trim()) errors.password = 'A password cannot be only spaces.';
  if (String(confirm ?? '') !== p) errors.confirm = 'The passwords do not match.';
  return errors;
}

export function registerErrors({ email, username, password, confirm }) {
  const errors = passwordErrors(password, confirm);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email ?? '').trim())) errors.email = 'Enter a valid email address.';
  if (!USERNAME_RULE.test(cleanUsername(username))) errors.username = '3 to 24 lower-case letters, digits or _, not starting with _.';
  return errors;
}
