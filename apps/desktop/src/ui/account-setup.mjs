// What each AI accounts card says and offers, from the state the main process reports
// (main/accounts/accounts-service.ts). Kept free of React so it is unit-tested.

export const STATES = {
  missing: { badge: 'Not installed', tone: 'is-off' },
  signed_out: { badge: 'Not signed in', tone: 'is-off' },
  api_key: { badge: 'API key', tone: 'is-warn' },
  signed_in: { badge: 'Signed in', tone: 'is-ready' },
  failed: { badge: 'Not working', tone: 'is-bad' },
};

const VENDOR = { claude: 'Anthropic', codex: 'OpenAI', gemini: 'Google', copilot: 'GitHub', kimi: 'Moonshot AI' };
const PLAN = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google', copilot: 'GitHub Copilot', kimi: 'Kimi' };

export function badgeFor(account) {
  const state = STATES[account.setup] || STATES.missing;
  if (account.setup === 'signed_in' && account.lastTest?.ok) return { badge: 'Connected', tone: 'is-ready' };
  return state;
}

// The three steps of the guide and how far the tool is.
export function steps(account) {
  const installed = account.setup !== 'missing';
  const signedIn = ['signed_in', 'failed'].includes(account.setup) && account.subscription;
  const tested = account.setup === 'signed_in' && Boolean(account.lastTest?.ok);
  return [
    { id: 'install', label: 'Install', done: installed, current: !installed },
    { id: 'signIn', label: 'Sign in', done: signedIn, current: installed && !signedIn },
    { id: 'test', label: 'Test', done: tested, current: signedIn && !tested },
  ];
}

// The one main button of a card. While something runs, it stops that instead.
export function mainAction(account) {
  const activity = account.activity;
  if (activity) {
    if (activity.kind === 'testing') return { kind: 'busy', label: 'Testing…' };
    return { kind: 'cancel', label: 'Stop' };
  }
  switch (account.setup) {
    case 'missing': return { kind: 'install', label: 'Install' };
    case 'signed_out': return { kind: 'signIn', label: 'Sign in' };
    case 'api_key': return { kind: 'signIn', label: 'Sign in' };
    case 'failed':
      if (account.checkFailed) return { kind: 'refresh', label: 'Check again' };
      return { kind: 'test', label: 'Test again' };
    default: return { kind: 'test', label: 'Test connection' };
  }
}

// Whose plan pays: said once, plainly, wherever a tool is connected or tested.
export function planNotice(account) {
  const plan = PLAN[account.provider] || account.name;
  return `Orqestra uses your own ${plan} account. What it does counts against your ${plan} plan and its usage limits, like using ${plan} directly. Orqestra adds no charge.`;
}

// A failed connection test in plain words, with the one thing to do next (null when nothing failed).
// The tool's own message is returned as `details` only, to show on request.
export function explainFailure(account) {
  if (account.setup !== 'failed') return null;
  const name = PLAN[account.provider] || account.name;
  const details = account.lastTest?.message || account.problem || '';
  if (account.checkFailed) return { title: 'Orqestra could not check this tool', text: 'Close and reopen Orqestra if this keeps happening.', action: { kind: 'refresh', label: 'Check again' }, details };
  switch (account.lastTest?.reason) {
    case 'not_signed_in': return { title: 'Your sign-in has expired', text: `${name} asked you to sign in again. This happens now and then, and your projects are not affected.`, action: { kind: 'signIn', label: 'Sign in again' }, details };
    case 'usage_limit': return { title: `Your ${name} plan has no usage left right now`, text: 'Your plan limit resets after a while. Try again later, or connect another AI in the meantime.', action: { kind: 'test', label: 'Test connection again' }, details };
    case 'timeout': return { title: `${name} did not answer in time`, text: 'Check your internet connection, then test again.', action: { kind: 'test', label: 'Test connection again' }, details };
    case 'not_subscription': return { title: `This is not a ${name} subscription`, text: `Sign in with your ${name} account instead of an API key.`, action: { kind: 'signIn', label: 'Sign in' }, details };
    case 'not_installed': return { title: 'The tool is missing', text: 'It may have been removed from this computer.', action: { kind: 'install', label: 'Install' }, details };
    default: return { title: 'The test did not work', text: `Something went wrong while talking to ${name}. Wait a minute and test again. If it keeps failing, your plan may not include this tool.`, action: { kind: 'test', label: 'Test connection again' }, details };
  }
}

export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function activityText(account) {
  const activity = account.activity;
  if (!activity) return '';
  switch (activity.kind) {
    case 'installing': return 'Installing…';
    case 'waiting_install': return 'Waiting for the installer…';
    case 'waiting_sign_in': return 'Waiting for you to sign in…';
    case 'signing_in':
      if (!activity.link) return 'Starting sign-in…';
      return activity.code ? 'Enter this code on the sign-in page.' : 'Sign in in your browser.';
    case 'testing': return 'Testing…';
    default: return '';
  }
}

// The card's title: the plan people know (Claude, ChatGPT), not the tool's name.
export function cardTitle(account) {
  return PLAN[account.provider] || account.name;
}

// One short line under the title, only when something needs saying.
export function shortLine(account) {
  if (account.activity) return '';
  if (account.setup === 'api_key') return 'Signed in with an API key. Sign in with your subscription instead.';
  if (account.setup === 'failed') return account.checkFailed ? 'Could not check it.' : 'The test did not work.';
  return '';
}

export function sourceLabel(source) {
  return {
    native: 'official installer', winget: 'WinGet', npm: 'npm', homebrew: 'Homebrew', path: 'found on this computer', override: 'custom location',
  }[source] || null;
}

export function subtitle(account) {
  if (!account.installed) return `Official tool from ${VENDOR[account.provider] || 'the provider'}`;
  return [account.name, account.version ? `version ${account.version}` : null, sourceLabel(account.source)].filter(Boolean).join(' · ');
}

// The sentence under the title that says where the tool stands.
export function stateLine(account) {
  const plan = PLAN[account.provider] || '';
  switch (account.setup) {
    case 'missing':
      if (account.provider === 'gemini') return 'Antigravity is not installed. Orqestra installs it with Google\'s own installer, and then you sign in with your Google account (choose Google OAuth), for example with Google AI Pro.';
      return `${account.name} is not installed. Orqestra installs it with ${VENDOR[account.provider]}'s official installer, and then you sign in with your ${plan} subscription.`;
    case 'signed_out':
      if (account.provider === 'gemini') return `${account.name} is installed but not signed in. Sign in opens ${account.name}'s own sign-in in a window; your password and tokens stay with ${VENDOR[account.provider]}.`;
      return `${account.name} is installed but not signed in. Sign in opens ${VENDOR[account.provider]}'s sign-in page in your browser; your password and tokens stay with ${VENDOR[account.provider]}.`;
    case 'api_key':
      // Gemini: signed in with Google, but the CLI did not accept 0rqestra's safety settings (folder permissions).
      if (account.provider === 'gemini' && account.authMethod === 'subscription' && account.problem) return account.problem;
      return account.authMethod === 'api_key'
        ? `${account.name} is signed in with an API key, which is billed per use. Orqestra never uses API keys, so this tool stays off until you sign in with your ${plan} subscription.`
        : `${account.name} is signed in through another provider, not a ${plan} subscription. Orqestra only uses subscriptions, so this tool stays off until you sign in with one.`;
    case 'signed_in':
      return account.lastTest?.ok
        ? `Connected. Replies use your ${account.plan ? `${account.plan} ` : ''}${plan} subscription, never pay-per-use.`
        : `Signed in with your ${account.plan ? `${account.plan} ` : ''}${plan} subscription. Send a short test request to make sure it answers.`;
    case 'failed':
      if (account.checkFailed) return account.problem || `${account.name} is installed, but Orqestra could not read its state.`;
      return account.lastTest?.message ? `The test request failed: ${account.lastTest.message}` : 'The test request failed.';
    default:
      return '';
  }
}

export const canUse = (account) => account.setup === 'signed_in';

// The agents a tool can be chosen for, Manager first.
export function agentChoices(nodes) {
  return (nodes || []).filter((n) => n && n.role !== 'Manager').map((n) => ({ id: n.id, label: `${n.name} (${n.role})` }));
}

// One short sentence on where a tool stands, at the top of its panel on the AI accounts page.
export function detailLine(account) {
  const plan = PLAN[account.provider] || account.name;
  switch (account.setup) {
    case 'missing': return `Not installed. Install sets it up with ${VENDOR[account.provider] || 'the provider'}'s official installer.`;
    case 'signed_out': return `Sign in with your ${plan} subscription.`;
    case 'api_key': return account.provider === 'gemini' && account.authMethod === 'subscription' && account.problem ? account.problem : 'Signed in with an API key, which costs per use. Sign in with your subscription instead.';
    case 'signed_in': return account.lastTest?.ok ? `Works. Replies use your ${plan} subscription.` : 'Signed in. Press Test to check that it answers.';
    case 'failed': return account.checkFailed ? account.problem || 'Could not check it.' : `The test did not work${account.lastTest?.message ? `: ${account.lastTest.message}` : '.'}`;
    default: return '';
  }
}
