// What each subscription AI needs before 0rqestra can use it: an account, a plan that includes the tool, the tool
// installed, a sign-in and a test that answers. Shown as numbered steps in Add AI, with links to make the account.
// Plan facts checked 2026-12-03 (vendor pages and guides); they change, so the text says where to check.
// The links are fixed constants: nothing from a tool or the window ever becomes a link here.

export const AI_PLANS = {
  claude: {
    account: 'A Claude account',
    signUp: 'https://claude.ai/login',
    plan: 'Claude Code needs Claude Pro, Max, Team or Enterprise. The free Claude plan does not include it.',
    free: false,
    planLink: 'https://claude.ai/upgrade',
  },
  codex: {
    account: 'A ChatGPT account',
    signUp: 'https://chatgpt.com/',
    plan: 'Codex comes with ChatGPT Plus, Pro, Business, Edu and Enterprise. What a free ChatGPT account may use changes: check it on chatgpt.com.',
    free: null,
    planLink: 'https://chatgpt.com/pricing',
  },
  gemini: {
    account: 'A Google account',
    signUp: 'https://accounts.google.com/signup',
    plan: 'Antigravity works with a personal Google account, with usage limits.',
    free: true,
    planLink: 'https://antigravity.google/',
  },
  copilot: {
    account: 'A GitHub account with Copilot turned on',
    signUp: 'https://github.com/signup',
    plan: 'Copilot Free works: turn it on in your GitHub settings. It has a limited number of requests a month; Copilot Pro gives more.',
    free: true,
    planLink: 'https://github.com/settings/copilot',
  },
  kimi: {
    account: 'A Kimi account',
    signUp: 'https://www.kimi.com/',
    plan: 'Kimi Code needs a paid Kimi membership that includes Kimi Code. The free Kimi plan does not include it, so the test fails with a free account.',
    free: false,
    planLink: 'https://www.kimi.com/',
  },
};

// The three steps to a working AI, and where the person is. Each has a state (done, current, problem or todo), a plain
// sentence, and, while it is the one to do, its single action ({ kind, label }, run by AccountsSetup.jsx).
// What account and plan the tool needs is `planInfo`, shown above the steps.
export function setupSteps(account) {
  const info = AI_PLANS[account?.provider];
  if (!info) return [];
  const installed = account.setup !== 'missing';
  const signedIn = account.setup === 'signed_in' || (account.setup === 'failed' && !account.checkFailed && account.lastTest?.reason !== 'not_signed_in');
  const tested = account.setup === 'signed_in' && Boolean(account.lastTest?.ok);
  const planIssue = failureAdvice(account);
  const failed = account.setup === 'failed';
  const expired = failed && account.lastTest?.reason === 'not_signed_in';
  const steps = [
    { id: 'install', title: 'Install', done: installed && !account.checkFailed, problem: failed && account.checkFailed, text: installed ? 'Installed on this computer.' : 'Orqestra installs the official app for you. It takes a minute or two.', action: { kind: account.checkFailed ? 'refresh' : 'install', label: account.checkFailed ? 'Check again' : 'Install' } },
    { id: 'signIn', title: 'Sign in', done: installed && signedIn, problem: expired, text: expired ? 'Your sign-in has expired. Sign in again to carry on.' : signedIn ? 'Signed in.' : 'A web page opens where you sign in with your account. Orqestra never sees your password.', action: { kind: 'signIn', label: expired || account.setup === 'api_key' ? 'Sign in again' : 'Sign in' } },
    { id: 'test', title: 'Test connection', done: tested, problem: failed && !expired && !account.checkFailed && signedIn, text: planIssue || (tested ? 'It answered. You are ready.' : failed && signedIn ? 'The last test did not work.' : 'Orqestra sends one tiny message and shows the answer.'), action: { kind: 'test', label: failed ? 'Test connection again' : 'Test connection' } },
  ];
  const current = steps.findIndex((s) => !s.done);
  return steps.map((s, i) => {
    const state = s.done ? 'done' : s.problem ? 'problem' : i === current ? 'current' : 'todo';
    return { ...s, state, problem: Boolean(s.problem), action: state === 'current' || state === 'problem' ? s.action : null };
  });
}

// The account and plan to have before the steps, with links to make or change them.
export function planInfo(account) {
  const info = AI_PLANS[account?.provider];
  if (!info) return null;
  const planOnly = info.planLink !== info.signUp;
  return { account: info.account, text: failureAdvice(account) || info.plan, links: [{ label: 'Create an account', url: info.signUp }, ...(planOnly ? [{ label: account.provider === 'copilot' ? 'Turn on Copilot Free' : 'See the plans', url: info.planLink }] : [])] };
}

// A test that failed because the account's plan does not include the tool, in plain words (null otherwise). Kimi Code
// answers "Prompt turn ended with reason: failed" when the plan does not include it (also after the coding model was tried).
export function failureAdvice(account) {
  const text = String(account?.error?.message || '');
  if (account?.provider === 'kimi' && /turn ended with reason: failed|failed to run prompt/i.test(text)) {
    return 'This usually means the Kimi account has no membership that includes Kimi Code. The free Kimi plan does not include it. Choose a Kimi membership with Kimi Code, then test again. Or pay per use with a Moonshot API key (below).';
  }
  if (account?.provider === 'copilot' && /not (enabled|entitled|authorized)|no access|copilot.*(disabled|not available)|subscription/i.test(text)) {
    return 'Copilot is not turned on for this GitHub account. Turn on Copilot Free in your GitHub settings (github.com/settings/copilot), then test again.';
  }
  return null;
}
