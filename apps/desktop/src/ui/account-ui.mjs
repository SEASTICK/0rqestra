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
