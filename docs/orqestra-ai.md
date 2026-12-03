# Orqestra AI (the built-in AI) and the API gateway

Orqestra AI lets a customer use AI without an AI account of their own: the app sends a request to Orqestra's server,
the server sends it to the AI company with Orqestra's own API key, and the customer's credits pay for it.

**Status (2026-12-03): built and tested locally, not deployed, not switched on.** Nothing in production uses it, and
no AI company has been called through it.

| Part | Where | Tested |
|---|---|---|
| Plans, credits, budget, usage | `supabase/migrations/20261203230000_ai_gateway_credits.sql` | Against a real PostgreSQL 16 with every migration (`supabase/tests/local/ai-gateway.local.mjs`, 14 checks). Not applied to any Supabase project. |
| Gateway logic | `supabase/functions/ai-gateway/core.ts` | Unit tests with a fake AI company and a fake database (`core.test.ts`, in `npm test`). |
| Edge Function | `supabase/functions/ai-gateway/index.ts` | Not run: it needs Deno and a Supabase project. |
| The app's "Orqestra AI" column | AI & Billing | Shows "Not on yet". The app does not call the gateway yet. |

## How it works

1. The app sends `POST /functions/v1/ai-gateway` with the person's Orqestra sign-in (`Authorization: Bearer <access
   token>`) and `{ model, system?, messages, max_tokens?, project_id? }`.
2. The function checks the sign-in, and refuses a model without a rate (`model_not_offered`).
3. It **holds** the most the request can cost (`gateway_reserve`): every character counted as a token, plus the full
   answer. Each hold has its own id (`gateway_holds`). Without enough left, or past the person's own monthly budget,
   the request is refused (HTTP 402) before anything is sent.
4. It sends the request to Anthropic (Messages API) or OpenAI (Chat Completions) with Orqestra's key.
5. It **settles** that hold, once (`gateway_settle`), with one of three outcomes:
   - `ok`: the real cost from the AI company's token counts, never more than was held.
   - `failed`: the AI company refused with an error status. It bills nothing for that, so neither does Orqestra.
   - `unknown`: the request was sent but no readable answer came back (network, timeout). The AI company may have
     billed Orqestra. The person is not charged, but the request is recorded in `ai_usage` with outcome `unknown`, so
     these can be compared with the AI company's invoice.
   A second settle of the same hold changes nothing. A hold that is never settled (the server stopped in the middle,
   or the database could not be reached) is released after 15 minutes and marked `expired`.

Each request is recorded in `ai_usage` (tokens and cost only; never the prompt or the answer).

**Money is counted in micro-dollars** (1 micro = 0.000001 USD of what the AI company charges Orqestra), so a request
to a cheap model costs what it really cost, rounded up to the next micro-dollar, not to a cent. The app can show
credits as 1 credit = 0.01 USD = 10 000 micros. A new month fills the balance up to the plan's amount. The person can
set their own monthly cap (`set_ai_budget`). The app reads its numbers with `my_ai_billing()`. Only the service role
can spend, settle or change a plan; people can read only their own rows.

The plan sizes in the migration (Free 1 USD, Pro 20 USD, Team 100 USD of AI a month) are **test values**. Set the real
ones only after measuring what real work costs (see below). Every account starts with `payments_mode = 'test'`; real
customer payments are not built and stay off until switched on explicitly.

## What Philip has to do before it can be switched on

Nothing here creates an account or a paid resource. These are Philip's steps, when he decides:

1. **A separate Supabase project for the customer app** (the customer app must not share the Dev backend). Apply all
   migrations to it, and set the repository variables `COMMERCIAL_SUPABASE_URL` and
   `COMMERCIAL_SUPABASE_PUBLISHABLE_KEY` (see release.md).
2. **API accounts at the AI companies** (Anthropic Console, OpenAI Platform), with a spending limit set there.
3. **The rate table**, copied from the AI companies' current price lists, in USD per million tokens. For a model that
   costs 3 USD per million input tokens and 15 USD per million output tokens:
   `{"<model id>":{"provider":"anthropic","input":3,"output":15}}`
4. **Secrets**, typed in a terminal (never in git, chat or a file in the repo):
   ```
   supabase secrets set --project-ref <customer project> GATEWAY_RATES='…' ANTHROPIC_API_KEY=… OPENAI_API_KEY=…
   supabase functions deploy ai-gateway --project-ref <customer project>
   supabase secrets set --project-ref <customer project> GATEWAY_ENABLED=true
   ```
   Until `GATEWAY_ENABLED=true` the function answers `not_enabled` to everyone. Removing it switches the gateway off.
5. **Payments** (later): a payment provider account in test mode; its webhook calls `gateway_set_plan`.

## Measure before setting prices

Use Orqestra Dev as usual, and use the customer app only to test the customer experience and measure real API costs,
with a small spending limit at each AI company. Measure at least: one ordinary chat, one programming task, and one
large project with many agents. `ai_usage` holds the cost of each request; compare its `unknown` rows and its total
with the AI companies' own usage pages. Set the plan sizes and prices only from those numbers.

## Not done yet

- The customer app does not send requests to the gateway (an "Orqestra AI" provider in the app), and the AI &
  Billing tab does not read `my_ai_billing()` yet.
- No streaming: the answer comes back whole.
- No payment provider and no checkout.
- A shared budget for a project (several people's spending on one project).
- Anthropic's cached input tokens are charged at the normal input rate (more than they cost Orqestra, never less).
