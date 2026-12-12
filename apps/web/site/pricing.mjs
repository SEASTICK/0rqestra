/* global document, window, Node */
// The website's pricing section: the plans, prices and monthly AI credits come from the backend (public_plans in
// supabase/migrations/20261213100000_beta_guard.sql), the same table the app's plan chooser reads. Nothing is shown when
// they cannot be loaded: no made-up prices. The words for each plan are the app's (CUSTOMER_PLAN_PREVIEW in
// apps/desktop/src/ui/ai-settings.mjs; pricing.test.mjs checks they agree).

export const PLAN_COPY = [
  { id: 'free', name: 'Free', subtitle: 'Discover Orqestra', features: ['Automatic AI routing', 'A small monthly AI allowance', 'Shared projects'] },
  { id: 'pro', name: 'Pro', subtitle: 'For everyday work', features: ['Everything in Free', 'More AI credits every month', 'Larger agent teams'] },
  { id: 'max', name: 'Max', subtitle: 'For ambitious projects', features: ['Everything in Pro', 'Much more AI usage', 'Higher parallel capacity'] },
  { id: 'business', name: 'Business', subtitle: 'For teams that build a lot', features: ['Everything in Max', 'The most AI usage', 'The highest limits'] },
];

export function formatPrice(cents, currency = 'usd') {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return null;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: String(currency).toUpperCase(), minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return null;
  }
}

// Monthly AI credits, which the gateway counts in micro-dollars.
export function formatCredits(micros) {
  if (typeof micros !== 'number' || !Number.isFinite(micros) || micros < 0) return null;
  const dollars = micros / 1_000_000;
  return `$${dollars % 1 ? dollars.toFixed(2) : dollars} in AI credits every month`;
}

// The cards for an interval ('month' or 'year') from the backend's answer. Plans the backend does not offer are left
// out; a plan without a price for the interval says so.
export function pricingCards(data, interval = 'month') {
  const plans = Array.isArray(data?.plans) ? data.plans : [];
  return plans
    .filter((p) => p && typeof p.id === 'string')
    .map((p) => {
      const copy = PLAN_COPY.find((c) => c.id === p.id);
      const cents = interval === 'year' ? p.price_year_cents : p.price_month_cents;
      const amount = formatPrice(cents, p.currency);
      return {
        id: p.id,
        name: p.name || copy?.name || p.id,
        subtitle: copy?.subtitle ?? '',
        features: copy?.features ?? [],
        price: amount === null ? 'Price to be announced' : cents === 0 ? 'Free' : amount,
        per: amount === null || cents === 0 ? '' : interval === 'year' ? 'per year' : 'per month',
        credits: formatCredits(p.monthly_micros),
      };
    });
}

export function pricingNote(data) {
  if (!data) return 'Prices could not be loaded right now. Try again in a moment.';
  return data.prices_final ? 'Prices in US dollars. Cancel any time.' : 'Test prices during the private beta: not final, and no real payments are taken.';
}

// ---- In the browser ------------------------------------------------------------------------------------------------

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const child of [].concat(children)) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}

async function load() {
  const config = window.__ORQESTRA_WEB__;
  if (!config?.publishableKey) return null;
  try {
    const res = await fetch('/supabase/rest/v1/rpc/public_plans', { method: 'POST', headers: { apikey: config.publishableKey, 'content-type': 'application/json' }, body: '{}' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function render(root, data, interval) {
  const cards = root.querySelector('[data-cards]');
  const note = root.querySelector('[data-note]');
  cards.replaceChildren(
    ...pricingCards(data, interval).map((c) =>
      el('article', { class: `plan${c.id === 'pro' ? ' plan-featured' : ''}` }, [
        el('h3', {}, c.name),
        el('p', { class: 'muted' }, c.subtitle),
        el('p', { class: 'plan-price' }, [el('strong', {}, c.price), c.per ? el('span', { class: 'muted' }, ` ${c.per}`) : '']),
        c.credits ? el('p', { class: 'plan-credits' }, c.credits) : '',
        el('ul', {}, c.features.map((f) => el('li', {}, f))),
        el('a', { class: c.id === 'free' ? 'btn btn-ghost' : 'btn', href: '/app/' }, c.id === 'free' ? 'Start free' : `Choose ${c.name}`),
      ]),
    ),
  );
  note.textContent = pricingNote(data);
}

export async function mount(root) {
  if (!root) return;
  let interval = 'month';
  const data = await load();
  const toggle = root.querySelector('[data-interval]');
  if (toggle) {
    toggle.hidden = !data;
    toggle.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      interval = button.dataset.value;
      for (const b of toggle.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === button));
      render(root, data, interval);
    });
  }
  render(root, data, interval);
}

if (typeof document !== 'undefined') void mount(document.getElementById('pricing'));
