# Orqestra AI (the built-in AI) and the API gateway

Orqestra AI lets a customer use AI without an AI account of their own: the app sends a request to Orqestra's server,
the server sends it to the AI company with Orqestra's own API key, and the customer's credits pay for it.

**Status (2026-12-03): built and tested locally, not deployed, not switched on.** Nothing in production uses it, and
no AI company has been called through it.

| Part | Where | Tested |
|---|---|---|
| Plans, credits, budget, usage | `supabase/migrations/20261203230000_ai_gateway_credits.sql` | Against a real PostgreSQL 16 with every migration (`supabase/tests/local/ai-gateway.local.mjs`, 10 checks). Not applied to any Supabase project. |
| Gateway logic | `supabase/functions/ai-gateway/core.ts` | Unit tests with a fake AI company and a fake database (`core.test.ts`, in `npm test`). |
| Edge Function | `supabase/functions/ai-gateway/index.ts` | Not run: it needs Deno and a Supabase project. |
| The app's "Orqestra AI" column | AI & Billing | Shows "Not on yet". The app does not call the gateway yet. |

## How it works

1. The app sends `POST /functions/v1/ai-gateway` with the person's Orqestra sign-in (`Authorization: Bearer <access
   token>`) and `{ model, system?, messages, max_tokens?, project_id? }`.
2. The function checks the sign-in, and refuses a model without a rate (`model_not_offered`).
3. It **holds** the most the request can cost (`gateway_reserve`): every character counted as a token, plus the full
   answer. Without enough credits, or past the person's own monthly budget, the request is refused (HTTP 402) before
   anything is sent.
4. It sends the request to Anthropic (Messages API) or OpenAI (Chat Completions) with Orqestra's key.
5. It **settles** (`gateway_settle`): the real cost from the AI company's token counts replaces what was held, never
   more. A failed request costs nothing. Each request is recorded in `ai_usage` (tokens and credits only; never the
   prompt or the answer).

Credits: **1 credit = 0.01 USD** of what the AI company charges Orqestra. A new month fills the credits up to the
plan's amount. The person can set their own monthly cap (`set_ai_budget`). The app reads its numbers with
`my_ai_billing()`. Only the service role can spend credits or change a plan; people can read only their own rows.

The plan sizes in the migration (Free 100, Pro 2 000, Team 10 000 credits a month) are **test values**. Every account
starts with `payments_mode = 'test'`; real customer payments are not built and stay off until switched on explicitly.

## What Philip has to do before it can be switched on

Nothing here creates an account or a paid resource. These are Philip's steps, when he decides:

1. **A separate Supabase project for the customer app** (the customer app must not share the Dev backend). Apply all
   migrations to it, and set the repository variables `COMMERCIAL_SUPABASE_URL` and
   `COMMERCIAL_SUPABASE_PUBLISHABLE_KEY` (see release.md).
2. **API accounts at the AI companies** (Anthropic Console, OpenAI Platform), with a spending limit set there.
3. **The rate table**, from the AI companies' current price lists, in credits per million tokens. For a model that
   costs 3 USD per million input tokens and 15 USD per million output tokens:
   `{"<model id>":{"provider":"anthropic","input":300,"output":1500}}`
4. **Secrets**, typed in a terminal (never in git, chat or a file in the repo):
   ```
   supabase secrets set --project-ref <customer project> GATEWAY_RATES='…' ANTHROPIC_API_KEY=… OPENAI_API_KEY=…
   supabase functions deploy ai-gateway --project-ref <customer project>
   supabase secrets set --project-ref <customer project> GATEWAY_ENABLED=true
   ```
   Until `GATEWAY_ENABLED=true` the function answers `not_enabled` to everyone. Removing it switches the gateway off.
5. **Payments** (later): a payment provider account in test mode; its webhook calls `gateway_set_plan`.

## Not done yet

- The app does not send requests to the gateway (an "Orqestra AI" provider in the app), and the AI & Billing tab
  does not read `my_ai_billing()` yet.
- No streaming: the answer comes back whole.
- No payment provider and no checkout.
- Anthropic's cached input tokens are charged at the normal input rate.
