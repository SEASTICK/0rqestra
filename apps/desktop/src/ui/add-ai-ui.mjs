// Add AI (AddAI.jsx): the words and choices on the screen where any provider or the user's own LLM is
// connected. The catalog and the connections come from the main process (main/connections); this module
// only turns them into what the screen shows, so it is unit-tested without React or Electron.

import { isConnectionId } from './live-chat.mjs';

export const BILLING_TEXT = {
  subscription: 'Your subscription · not billed per use',
  api: 'API key · billed separately by the provider, per use',
  local: 'Runs on your own computer · no provider bill',
};

export const ROLE_TEXT = {
  chat: 'Chat',
  planning: 'Planning',
  research: 'Research',
  tools: 'Its own tools',
  files: 'File edits (after your review)',
  commands: 'Commands (with your approval)',
};

// Shown for every connection: what it can be used for. The provider's own tools are never on, because
// 0rqestra starts every agent without them; edits and commands go through the project's permissions and review.
export function roleChips(roles) {
  const on = new Set(roles || []);
  return Object.keys(ROLE_TEXT).map((id) => ({ id, label: ROLE_TEXT[id], on: on.has(id) }));
}

const PLATFORM_WORD = { verified: 'checked', expected: 'supported', no: 'not available' };
export function platformText(method) {
  if (!method) return '';
  return `Windows: ${PLATFORM_WORD[method.windows] || method.windows} · macOS: ${PLATFORM_WORD[method.mac] || method.mac}`;
}

// A vendor tile: how many of its methods 0rqestra can use, and whether one is connected.
export function vendorTile(vendor, statuses = [], connections = []) {
  const supported = vendor.methods.filter((m) => m.supported);
  const cliTools = supported.filter((m) => m.kind === 'cli').map((m) => m.tool);
  const cliConnected = (statuses || []).some((s) => cliTools.includes(s.provider) && s.installed && s.subscription);
  const added = (connections || []).filter((c) => c.vendor === vendor.id).length;
  return {
    id: vendor.id,
    name: vendor.name,
    product: vendor.product,
    available: supported.length > 0,
    connected: cliConnected || added > 0,
    line: supported.length ? (cliConnected || added ? `Connected${added > 1 ? ` · ${added}` : ''}` : supported.map((m) => (m.kind === 'cli' ? 'Sign in' : m.kind === 'api' ? 'API key' : 'Endpoint')).filter((x, i, a) => a.indexOf(x) === i).join(' or ')) : 'Not available yet',
  };
}

// A new connection's fields, or an existing one's for editing. The key is never known to the window: an
// empty key field while editing keeps the saved key.
export function draftFor(vendor, method, existing = null) {
  if (existing) return { id: existing.id, method: existing.method, name: existing.name, baseUrl: existing.baseUrl, model: existing.model, models: existing.models || [], key: '', removeKey: false, hasKey: Boolean(existing.hasKey) };
  return { id: null, method: method.id, name: method.id === 'custom-ollama' ? 'Ollama' : vendor.id === 'custom' ? '' : `${vendor.product}`, baseUrl: method.baseUrl || '', model: (method.models || [])[0] || '', models: method.models || [], key: '', removeKey: false, hasKey: false };
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@\-[\]]{0,127}$/;

// What is missing before the draft can be saved, in words, or null when it can be.
export function draftProblem(draft, method) {
  if (!method || !method.supported) return 'This method is not available yet.';
  if (!draft.name.trim()) return 'Give the connection a name.';
  if (!/^https?:\/\//i.test(draft.baseUrl.trim())) return 'Enter the base URL, starting with https:// (or http:// for this computer).';
  if (!MODEL.test(draft.model.trim())) return 'Enter or choose a model id.';
  if (method.keyRequired && !draft.key.trim() && (!draft.hasKey || draft.removeKey)) return 'Paste the API key.';
  return null;
}

// What the main process gets: the key only when one was typed (or null to remove it).
export function savePayload(draft) {
  return {
    ...(draft.id ? { id: draft.id } : {}),
    method: draft.method,
    name: draft.name.trim(),
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    models: draft.models || [],
    ...(draft.removeKey ? { key: null } : draft.key.trim() ? { key: draft.key.trim() } : {}),
  };
}

// The agents in every project that run on a connection (directly or as a backup's own tool), so removing it
// can say which ones need another connection.
export function agentsUsing(projects, toolId, chatTool = null) {
  // The chat's Manager choice is saved apart from the projects (live-chat.mjs TARGET_KEY).
  const out = chatTool === toolId ? [{ projectId: null, projectName: 'Chat', nodeId: null, name: 'Manager', role: 'Manager' }] : [];
  for (const p of projects || []) {
    for (const n of p?.graph?.nodes || []) {
      if (n?.agent?.tool === toolId) out.push({ projectId: p.id, projectName: p.name || 'Chat', nodeId: n.id, name: n.name, role: n.role });
    }
  }
  return out;
}

export function removeQuestion(connection, using) {
  if (!using.length) return `Remove ${connection.name}? Its saved key is deleted from this computer.`;
  const names = using.slice(0, 6).map((a) => `${a.name} (${a.role}, ${a.projectName})`).join(', ');
  const more = using.length > 6 ? ` and ${using.length - 6} more` : '';
  return `${using.length === 1 ? 'One agent runs' : `${using.length} agents run`} on ${connection.name}: ${names}${more}. After removing it, ${using.length === 1 ? 'it needs' : 'they need'} another connection before ${using.length === 1 ? 'it' : 'they'} can work. Remove ${connection.name}?`;
}

// The subscription tools' state, in a word, from their status (same rules as AI accounts).
export function cliLine(status) {
  if (!status) return { text: 'Checking…', tone: 'muted' };
  if (!status.installed) return { text: 'Not installed', tone: 'muted' };
  if (status.installed && status.subscription) return { text: 'Connected', tone: 'ok' };
  if (status.signedIn && !status.subscription) return { text: 'Signed in without a subscription (not used)', tone: 'warn' };
  return { text: 'Installed · not signed in', tone: 'warn' };
}

export function testLine(lastTest, now = Date.now()) {
  if (!lastTest) return { text: 'Not tested yet', tone: 'muted' };
  const mins = Math.max(0, Math.round((now - lastTest.at) / 60_000));
  const when = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  return lastTest.ok ? { text: `Connected · checked ${when}`, tone: 'ok' } : { text: `${lastTest.message} (${when})`, tone: 'warn' };
}

// Agents the "Use for" menu offers: the Manager first, then the others by name (connections are not Auto).
export function useTargets(nodes) {
  const list = (nodes || []).filter((n) => n && n.id);
  return [...list.filter((n) => n.role === 'Manager'), ...list.filter((n) => n.role !== 'Manager').sort((a, b) => String(a.name).localeCompare(String(b.name)))];
}

// The statuses the window keeps: AI accounts reports only the three tools, so each tool it reports replaces
// its earlier entry, and everything else (connections, a tool it did not report) is kept.
export function mergeStatuses(previous, cliList) {
  const fresh = (cliList || []).filter((s) => s && !isConnectionId(s.provider));
  const reported = new Set(fresh.map((s) => s.provider));
  const kept = (previous || []).filter((s) => s && !reported.has(s.provider));
  return [...fresh, ...kept.filter((s) => !isConnectionId(s.provider)), ...kept.filter((s) => isConnectionId(s.provider))];
}

// One tile per AI on the AI accounts page: the subscription tools (signed in through their own CLI) and the
// providers you connect with a key or an endpoint. A tile with a tool shows the tool's state; the others how
// many connections you added.
const TOOL_TEXT = {
  missing: { status: 'Not installed', tone: 'is-off' },
  signed_out: { status: 'Not signed in', tone: 'is-off' },
  api_key: { status: 'Sign in again', tone: 'is-warn' },
  signed_in: { status: 'Signed in', tone: 'is-ready' },
  failed: { status: 'Not working', tone: 'is-bad' },
};

export function aiTiles(catalog = [], accounts = [], connections = []) {
  return (catalog || []).map((vendor) => {
    const cli = vendor.methods.find((m) => m.kind === 'cli' && m.supported && m.tool);
    const account = cli ? (accounts || []).find((a) => a.provider === cli.tool) || null : null;
    const added = (connections || []).filter((c) => c.vendor === vendor.id);
    const keyed = vendor.methods.some((m) => m.supported && m.kind !== 'cli');
    let state;
    if (account) {
      state = account.activity ? { status: account.activity.kind === 'testing' ? 'Testing…' : account.activity.kind === 'installing' || account.activity.kind === 'waiting_install' ? 'Installing…' : 'Signing in…', tone: 'is-busy' }
        : account.setup === 'signed_in' && account.lastTest?.ok ? { status: 'Connected', tone: 'is-ready' }
        : TOOL_TEXT[account.setup] || TOOL_TEXT.missing;
      if (added.length && state.tone !== 'is-ready') state = { status: 'Connected', tone: 'is-ready' };
    } else if (added.length) state = { status: added.length > 1 ? `${added.length} connected` : 'Connected', tone: 'is-ready' };
    else if (cli && !account) state = { status: 'Looking…', tone: 'is-off' };
    else state = { status: keyed ? (vendor.methods.some((m) => m.supported && m.kind === 'api') ? 'API key' : 'Endpoint') : 'Not available', tone: 'is-off' };
    // How much of the plan is used, from the tool's own limits (the fullest one).
    const used = account?.setup === 'signed_in' && account.limits?.length ? Math.max(...account.limits.map((l) => l.usedPercent || 0)) : null;
    return {
      id: vendor.id,
      name: cli && account ? ({ claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', copilot: 'Copilot', kimi: 'Kimi' }[cli.tool] || vendor.name) : vendor.name,
      by: vendor.name,
      product: vendor.product,
      tool: cli?.tool || null,
      subscription: Boolean(cli),
      available: Boolean(cli) || keyed,
      ...state,
      plan: account?.setup === 'signed_in' ? account.plan || null : null,
      used: used === null ? null : Math.round(Math.min(100, Math.max(0, used))),
    };
  }).sort((a, b) => Number(b.subscription) - Number(a.subscription));
}
