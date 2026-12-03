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

// The steps for one AI and where the person is: done, the current step, or still to come.
export function setupSteps(account) {
  const info = AI_PLANS[account?.provider];
  if (!info) return [];
  const installed = account.setup !== 'missing';
  const signedIn = account.setup === 'signed_in' || (account.setup === 'failed' && !account.checkFailed);
  const tested = account.setup === 'signed_in' && Boolean(account.lastTest?.ok);
  // A test that failed because of the account's plan sends the person back to the first step.
  const planIssue = failureAdvice(account);
  const steps = [
    { id: 'account', title: info.account, text: planIssue || info.plan, done: signedIn && !planIssue, problem: Boolean(planIssue), links: planIssue ? [{ label: account.provider === 'copilot' ? 'Turn on Copilot Free' : 'See the plans', url: info.planLink }] : [{ label: 'Create an account', url: info.signUp }, ...(info.planLink !== info.signUp ? [{ label: account.provider === 'copilot' ? 'Turn on Copilot Free' : 'See the plans', url: info.planLink }] : [])] },
    { id: 'install', title: 'Install the tool', text: installed ? 'Installed on this computer.' : '0rqestra installs it with the official installer.', done: installed },
    { id: 'signIn', title: 'Sign in', text: signedIn ? 'Signed in.' : 'A browser opens where you sign in with the account.', done: signedIn },
    { id: 'test', title: 'Test that it answers', text: tested ? 'It answered.' : account.setup === 'failed' ? 'The last test did not work.' : '0rqestra sends a short message and waits for the answer.', done: tested },
  ];
  const current = steps.findIndex((s) => !s.done);
  return steps.map((s, i) => ({ ...s, state: s.done ? 'done' : i === current ? 'current' : 'todo' }));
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
