/* global document, window, Node */
// The admin panel's page: sign-in (kept in this tab's memory only, never stored), the overview and the people. All
// numbers come from the admin_* database functions, which refuse anyone who is not in private.admins. Refunds, prices
// and products are changed in Stripe's Dashboard, not here.
import { HOLD_TEXT, alerts, dailyRows, errorText, kpis, planRows, userRow } from './admin-view.mjs';

const config = window.__ORQESTRA_WEB__ ?? {};
// Tells the web server to leave this page's session out of the app's HttpOnly cookie (another account may be signed in
// to the app in this browser).
const MEMORY = { 'x-orqestra-session': 'memory' };
let session = null;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'onclick' || k === 'onsubmit' || k === 'onchange') node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const child of [].concat(children)) if (child !== null && child !== undefined && child !== '') node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}

async function auth(path, body) {
  const res = await fetch(`/supabase/auth/v1/${path}`, { method: 'POST', headers: { apikey: config.publishableKey, 'content-type': 'application/json', ...MEMORY }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_code || data.msg || data.error_description || `Sign-in failed (${res.status}).`);
  return { access: data.access_token, refresh: data.refresh_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000, email: data.user?.email ?? '' };
}

async function token() {
  if (!session) throw new Error('Sign in first.');
  if (session.expires - 60_000 < Date.now()) session = { ...(await auth('token?grant_type=refresh_token', { refresh_token: session.refresh })), email: session.email };
  return session.access;
}

async function rpc(fn, args = {}) {
  const res = await fetch(`/supabase/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: config.publishableKey, authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message || `Request failed (${res.status}).`);
  return data;
}

const app = document.getElementById('admin');
const show = (...nodes) => app.replaceChildren(...nodes);
const problem = (error) => el('p', { class: 'error', role: 'alert' }, errorText(error?.message));

function signInView(message) {
  const email = el('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, placeholder: 'E-mail' });
  const password = el('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true, placeholder: 'Password' });
  const form = el('form', {
    class: 'signin',
    onsubmit: async (event) => {
      event.preventDefault();
      try {
        session = await auth('token?grant_type=password', { email: email.value.trim(), password: password.value });
        password.value = '';
        await overview(30);
      } catch (error) {
        show(signInView(error));
      }
    },
  }, [el('h1', {}, 'Orqestra admin'), email, password, el('button', { type: 'submit' }, 'Sign in'), message ? problem(message) : null]);
  return form;
}

function nav(active) {
  return el('header', { class: 'bar' }, [
    el('strong', {}, 'Orqestra admin'),
    el('nav', {}, [
      el('button', { class: active === 'overview' ? 'on' : '', onclick: () => overview(30) }, 'Overview'),
      el('button', { class: active === 'users' ? 'on' : '', onclick: () => users('') }, 'People'),
    ]),
    el('span', { class: 'muted' }, session?.email ?? ''),
    el('button', { onclick: () => { session = null; show(signInView()); } }, 'Sign out'),
  ]);
}

function table(columns, rows, onRow) {
  return el('table', {}, [
    el('thead', {}, el('tr', {}, columns.map(([, label]) => el('th', {}, label)))),
    el('tbody', {}, rows.map((r) => el('tr', onRow ? { class: 'link', onclick: () => onRow(r) } : {}, columns.map(([key]) => el('td', {}, r[key]))))),
  ]);
}

async function overview(days) {
  show(nav('overview'), el('p', { class: 'muted' }, 'Loading…'));
  let o;
  try {
    o = await rpc('admin_overview', { p_days: days });
  } catch (error) {
    if (/not_admin|JWT|token/i.test(error.message)) session = null;
    show(session ? nav('overview') : signInView(error), session ? problem(error) : '');
    return;
  }
  const period = el('select', { onchange: (e) => overview(Number(e.target.value)) }, [7, 30, 90, 365].map((d) => el('option', { value: d, selected: d === days }, `Last ${d} days`)));
  const warn = alerts(o);
  show(
    nav('overview'),
    el('div', { class: 'head' }, [el('h1', {}, 'Overview'), period]),
    el('section', { class: 'kpis' }, kpis(o).map((k) => el('div', { class: 'kpi' }, [el('span', { class: 'muted' }, k.label), el('strong', {}, k.value), el('small', { class: 'muted' }, k.hint)]))),
    warn.length ? el('section', { class: 'alerts' }, [el('h2', {}, 'Needs a look'), el('ul', {}, warn.map((w) => el('li', {}, w)))]) : el('p', { class: 'muted' }, 'Nothing needs a look.'),
    el('h2', {}, 'By plan'),
    table([['plan', 'Plan'], ['users', 'Accounts'], ['revenue', 'Revenue'], ['aiCost', 'AI cost'], ['charged', 'Credits used'], ['margin', 'Margin']], planRows(o)),
    el('h2', {}, 'By day'),
    table([['day', 'Day'], ['signups', 'New accounts'], ['revenue', 'Revenue'], ['aiCost', 'AI cost']], dailyRows(o)),
    el('p', { class: 'muted small' }, `Free accounts held: ${Object.entries(o.users?.free_held ?? {}).map(([k, v]) => `${HOLD_TEXT[k] ?? k}: ${v}`).join(', ') || 'none'}. Testers: ${o.users?.testers ?? 0}. New free accounts a day: ${o.limits?.free_claims_per_day ?? '—'}.`),
  );
}

async function users(search) {
  const box = el('input', { type: 'search', value: search, placeholder: 'E-mail, username or id' });
  const form = el('form', { class: 'search', onsubmit: (e) => { e.preventDefault(); void users(box.value.trim()); } }, [box, el('button', { type: 'submit' }, 'Search')]);
  show(nav('users'), el('h1', {}, 'People'), form, el('p', { class: 'muted' }, 'Loading…'));
  try {
    const list = await rpc('admin_users', { p_search: search || null, p_limit: 100, p_offset: 0 });
    show(nav('users'), el('h1', {}, 'People'), form,
      list.length ? table([['email', 'E-mail'], ['username', 'Username'], ['joined', 'Joined'], ['plan', 'Plan'], ['subscription', 'Subscription'], ['balance', 'Credits left'], ['paid', 'Paid'], ['aiCost', 'AI cost 30 d'], ['flags', 'Notes']], list.map(userRow), (r) => person(r.id))
        : el('p', { class: 'muted' }, 'No one found.'));
  } catch (error) {
    show(nav('users'), el('h1', {}, 'People'), form, problem(error));
  }
}

async function person(id) {
  show(nav('users'), el('p', { class: 'muted' }, 'Loading…'));
  let d;
  try {
    d = await rpc('admin_user', { p_user: id });
  } catch (error) {
    show(nav('users'), problem(error));
    return;
  }
  const act = async (fn, args, question) => {
    if (!window.confirm(question)) return;
    try {
      await rpc(fn, args);
      await person(id);
    } catch (error) {
      app.append(problem(error));
    }
  };
  const u = d.user ?? {};
  const a = d.account ?? {};
  show(
    nav('users'),
    el('h1', {}, u.email ?? id),
    el('p', { class: 'muted' }, `${u.username ? `@${u.username} · ` : ''}joined ${String(u.created_at ?? '').slice(0, 10)} · ${u.confirmed ? 'e-mail confirmed' : 'e-mail not confirmed'}`),
    el('section', { class: 'kpis' }, [
      ['Plan', a.plan ?? 'free'], ['Credits left', `$${((a.balance_micros ?? 0) / 1e6).toFixed(2)}`], ['Free credits', a.free_hold ? HOLD_TEXT[a.free_hold] ?? a.free_hold : 'Given'], ['Stripe test payments', u.tester ? 'Allowed (tester)' : 'Not allowed'],
    ].map(([label, value]) => el('div', { class: 'kpi' }, [el('span', { class: 'muted' }, label), el('strong', {}, value)]))),
    el('div', { class: 'actions' }, [
      el('button', { onclick: () => act('admin_set_tester', { p_user: id, p_on: !u.tester }, u.tester ? 'Stop this account paying in test mode?' : 'Let this account pay in Stripe test mode and get credits from it?') }, u.tester ? 'Remove tester' : 'Make tester'),
      el('button', { onclick: () => act('admin_hold_free', { p_user: id, p_hold: a.free_hold !== 'admin' }, a.free_hold === 'admin' ? 'Give Free credits back to this account?' : 'Take this account\'s Free credits (paid plans are not affected)?') }, a.free_hold === 'admin' ? 'Give free credits back' : 'Hold free credits'),
      el('span', { class: 'muted small' }, 'Refunds and plan changes: in Stripe\'s Dashboard.'),
    ]),
    el('h2', {}, 'Subscriptions'),
    table([['subscription_id', 'Id'], ['plan', 'Plan'], ['billing_interval', 'Interval'], ['status', 'Status'], ['period_end', 'Period ends']], (d.subscriptions ?? []).map((s) => ({ ...s, period_end: String(s.period_end).slice(0, 10) }))),
    el('h2', {}, 'Payments'),
    table([['id', 'Id'], ['kind', 'Kind'], ['amount', 'Amount'], ['mode', 'Mode'], ['paid_at', 'When']], (d.payments ?? []).map((p) => ({ ...p, amount: (p.amount_cents / 100).toFixed(2) + ' ' + String(p.currency).toUpperCase(), paid_at: String(p.paid_at).slice(0, 16).replace('T', ' ') }))),
    el('h2', {}, 'Credit ledger (last 50)'),
    table([['created_at', 'When'], ['kind', 'Kind'], ['micros', 'Change'], ['balance_after', 'Balance'], ['source_id', 'Source']], (d.ledger ?? []).map((l) => ({ ...l, created_at: String(l.created_at).slice(0, 16).replace('T', ' '), micros: `$${(l.micros / 1e6).toFixed(2)}`, balance_after: `$${(l.balance_after / 1e6).toFixed(2)}` }))),
    el('h2', {}, 'AI use, 30 days'),
    table([['provider', 'Provider'], ['model', 'Model'], ['requests', 'Requests'], ['cost', 'AI cost'], ['charged', 'Charged']], (d.usage ?? []).map((x) => ({ ...x, cost: `$${(x.cost_micros / 1e6).toFixed(4)}`, charged: `$${(x.charged_micros / 1e6).toFixed(4)}` }))),
  );
}

show(config.publishableKey ? signInView() : el('p', { class: 'error' }, 'The site is not configured.'));
