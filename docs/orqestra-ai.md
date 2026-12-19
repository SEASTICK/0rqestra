# Orqestra AI (the built-in AI) and the API gateway

Orqestra AI lets a customer use AI without an AI account of their own: the app sends a request to Orqestra's server,
the server sends it to the AI company with Orqestra's own API key, and the customer's credits pay for it.

**Status (2026-12-03): built and tested locally, not deployed, not switched on.** Nothing in production uses it, and
no AI company has been called through it.

| Part | Where | Tested |
|---|---|---|
| Plans, credits, limits, usage | `supabase/migrations/20261203230000_ai_gateway_credits.sql` | Against a real PostgreSQL 16 with every migration (`supabase/tests/local/ai-gateway.local.mjs`, 22 checks, including 60 and 100 reservations at the same time). Not applied to any Supabase project. |
| Follow-up, shared project budgets, cost per agent and task | `supabase/migrations/20261204100000_ai_gateway_followup_budgets.sql` | The same local checks. Not applied to any Supabase project. |
| Gateway logic | `supabase/functions/ai-gateway/core.ts` | Unit tests with a fake AI company (streamed answers, tool calls, pictures and PDFs in both companies' formats) and a fake database (`core.test.ts`, in `npm test`). |
| Edge Function | `supabase/functions/ai-gateway/index.ts` | Type-checked only. Not run: it needs Deno and a Supabase project. |
| The customer app | `apps/desktop/src/main/orqestra-ai/` | Unit tests with a fake gateway, and a contract test against the gateway's real logic (`app-contract.test.ts`). Screenshots with a simulated window. Not tried against a real server. |

## The API

The gateway speaks the OpenAI Chat Completions format, so the app (or any OpenAI-compatible client) reaches it at
`<customer project>/functions/v1/ai-gateway` with the person's Orqestra sign-in as the key
(`Authorization: Bearer <access token>`):

- `GET …/models`: the models offered (only those with a rate and an AI-company key). Each has
  `orqestra: { tools, vision, pdf, reasoning, efforts?, api, input_per_million, output_per_million }`, what it can do
  and what it costs the person in USD, so the app's router can choose a model per task. `api` is the AI company's
  API the gateway uses for it (`messages`, `chat` or `responses`), and `efforts` the reasoning levels it takes.
- `POST …/chat/completions`: `{ model, messages, tools?, tool_choice?, reasoning_effort?, max_completion_tokens? |
  max_tokens?, stream?, metadata?: { project_id, agent, task } }`.
  - System and developer messages become the system text.
  - **Tool calls** in the OpenAI format: `tools` (at most 64), assistant messages with `tool_calls`, and `tool` messages
    with the results. For an Anthropic model they are translated to `tool_use` and `tool_result` blocks and back, so
    the app sees the same format for both companies. A model whose rate says `"tools": false` is refused.
  - **Pictures and PDFs** inline only: `image_url` with a `data:` URL (PNG, JPEG, GIF, WebP) and `file` with a PDF
    `data:` URL, at most 20 per request and 20 MB each. The gateway never fetches a link.
  - `reasoning_effort` is passed on only to a model whose rate says `"reasoning": true`, and only a level it takes:
    low, medium and high, and for a Responses model the levels in its rate's `efforts` (by default none, low,
    medium, high and xhigh; GPT-6.2 Sol takes low to max, not none). Another level is left out, and the model uses
    its own default.
  - `metadata.agent` and `metadata.task` are recorded with the usage (cost per agent and per task).
  - With `"stream": true` the answer comes back as `chat.completion.chunk` events as the AI company writes it (text in
    `delta.content`, tool calls in `delta.tool_calls`); the last chunk carries `usage` and
    `orqestra: { charged_micros, balance_micros, estimated? }`, then `data: [DONE]`.

Errors use the OpenAI shape, `{ error: { message, type: "orqestra_error", code } }`:

| Code | HTTP | Meaning |
|---|---|---|
| `not_enabled` | 503 | Switched off, or no key for that model's AI company. |
| `model_not_offered`, `invalid_messages`, `too_long`, `model_cannot_see`, `model_cannot_read_pdf`, `model_without_tools`, `too_many_files`, `file_too_large`, `invalid_image`, `invalid_file`, `invalid_tools`, `invalid_tool_calls`, `invalid_tool_choice`, … | 400 | The request. |
| `no_credits`, `budget`, `project_budget` | 402 | Nothing left this month, the person's own cap, or the project's shared budget. |
| `rate_limited`, `too_many_open` | 429 | Too many requests a minute, or at the same time, for the plan. |
| `unconfirmed` | 403 | The email address is not confirmed. |
| `service_cap`, `free_cap` | 503 | Optional service spending safeguard, or the shared free-account subsidy cap. |
| `provider_error`, `provider_unreachable`, `provider_busy` | 502/503 | The AI company. Nothing is charged. |

## In the customer app

Orqestra AI is part of the customer app only (flavor `commercial`); Orqestra Dev is unchanged.

- It is a built-in connection (`conn_orqestraai`) listed first, so the chat picker, the agent editor, the Manager's
  model choice and team routing use it like any AI. Its models are the ones the gateway lists (`GET …/models`).
- Every request uses the person's Orqestra sign-in, fetched fresh; nothing extra is stored. The answer streams in.
  Stop aborts the request, and the gateway charges only what was written.
- **Work directly** works with Orqestra AI too: the Tool Engine (docs/tool-engine.md) lets its models read, write and
  test in the project folder with several agents, each turn paid from the credits and recorded per agent and task.
- The chat's **Auto** uses it when no subscription tool is connected. **Set up the team** gives it to the agents
  (per-use API keys are still never given to agents automatically).
- **AI & Billing** shows its state (Sign in, Not on yet, Offline, On) and, when on, the credits left this month,
  what was used per model, and that the credits are test credits. The numbers come from `my_ai_billing()`; when they
  cannot be read, none are shown.
- Until Philip deploys the gateway and sets `GATEWAY_ENABLED=true`, it shows "Not on yet" and is never called for a
  chat. A gateway that is not deployed answers 404 from Supabase, which the app treats the same way.

## The Responses API (GPT-6)

An OpenAI model whose rate says `"api":"responses"` goes through OpenAI's Responses API (`/v1/responses`) instead of
Chat Completions. The app does not notice: it still talks Chat Completions to the gateway, and the gateway
translates. Every other model, and Anthropic's Messages API, works as before.

- Text, pictures and PDFs become `input_text`, `input_image` and `input_file`; the system text becomes
  `instructions`. Tools are sent flat (`{type:"function", name, parameters}`); calls and results become
  `function_call` and `function_call_output`, streamed or not.
- **Nothing is stored at OpenAI** (`store: false`). OpenAI returns the model's reasoning encrypted
  (`include: ["reasoning.encrypted_content"]`); the gateway passes it to the app as `orqestra_reasoning` on the answer
  (a delta in the chunk just before the last one, or on the message when not streamed). The app keeps it on that
  answer and hands it back with it, so the model can keep reasoning between tool calls. Orqestra cannot read it.
  The gateway checks it (form, at most 256 items and 4 MB) and passes it on only to a Responses model; the app sends
  it only to Orqestra AI, never to a person's own connection.
- **Cost** comes from the Responses usage: `input_tokens` includes cached tokens and tokens written to the cache,
  which are priced at `cache_read` and `cache_write`; `output_tokens` includes the hidden reasoning. Above 272K input
  tokens, the rate's `long` prices apply to the whole request. Reasoning handed back counts toward the hold.
- **Stopped by the person**: OpenAI sends no usage then, and the reasoning is hidden. The output is estimated as the
  most of what was written and 200 reasoning tokens a second while it ran, never more than the token limit, and the
  row is marked estimated.
- `safety_identifier` is a one-way hash of the person (never their account id) and `prompt_cache_key` is the run, so
  requests of one run share OpenAI's cache.
- An answer cut off by the token limit ends with `length`; a `response.failed` is `unknown` and not charged.

`"listed": false` on a rate keeps the model out of `GET /models`, so the app's router does not choose it, while the
gateway still answers a request that names it (for testing a model before the router is ready for it). Since
December 2026, all five models are listed: Sol and Luna were added once routing used their levels and prices (see
[routing.md](routing.md)).

A rate for a GPT-6 model, from OpenAI's price list (USD per million tokens):
`"gpt-6.2-sol":{"provider":"openai","api":"responses","reasoning":true,"efforts":["low","medium","high","xhigh","max"],"input":2,"output":10,"cache_read":0.1,"cache_write":2.5,"long":{"above":272000,"input":4,"output":15,"cache_read":0.2,"cache_write":5}}`.

## One request

1. The function checks the sign-in and the request, and refuses a model without a rate.
2. It **holds** the most the request can cost (`gateway_reserve`): every UTF-8 byte of the input as a token at the
   dearest input price (a cache write), plus the full answer. Each hold has its own id (`gateway_holds`). The checks,
   in order: confirmed email, requests in the last minute, open requests, credits, the person's own budget, then
   Orqestra's own monthly caps. A refusal comes before anything is sent.
3. It streams the request from Anthropic (Messages API) or OpenAI (Chat Completions, or the Responses API for a rate
   with `"api":"responses"`) with Orqestra's key.
4. It **settles** that hold, once (`gateway_settle`), with one of these outcomes:
   - `ok`: the real cost from the AI company's token counts. **The cost is recorded as it is, also when it is more
     than was held** (the row is then listed for follow-up as `over_hold`); the person is never charged more than was
     held. When the AI company did not send every count (a stream that ended without them), the missing ones are
     estimated (a token per four bytes of what was written, and of the request for the input), and the row is marked
     `estimated`.
   - `cancelled`: the person stopped the answer. The request to the AI company is aborted. The person is charged for
     the input and what was written so far; numbers the AI company had not sent yet are estimated, so the row is
     marked estimated.
   - `failed`: the AI company refused before doing any work (HTTP 400, 401, 403, 404, 413, 422 or 429). It bills
     nothing for that, so neither does Orqestra. The status is recorded, and the row is listed for follow-up as
     `assumed_free` so that the invoice can confirm it.
   - `unknown`: sent, but the answer broke off, could not be read, or the AI company failed with another status (a
     server error or a timeout, which may have cost something). The status is recorded when there was one. The
     person is not charged; Orqestra's month counts the most it could have cost, and it is listed for follow-up.
   Settling is tried three times. A hold that is still not settled (the server stopped in the middle, or the database
   could not be reached) is released after 15 minutes as `expired`, counted and listed the same way as `unknown`.
   A second settle of the same hold changes nothing.

Each request is recorded in `ai_usage`: tokens (new input, cached reads, cache writes, output), the outcome, the AI
company's status for a refusal, what it cost Orqestra, what was held for it, what the person was charged, whether the
counts were estimated, and the agent and task when the app sent them. Never the prompt, the pictures or the answer.

## Money

**Money is counted in micro-dollars** (1 micro = 0.000001 USD), so a request to a cheap model costs what it really
cost, rounded up to the next micro-dollar, not to a cent.

- **Cost and charge are kept apart.** `provider_cost_micros` is what the AI company charges Orqestra;
  `charged_micros` is what the person pays: the cost times `GATEWAY_MARKUP` (1 to 10, default 1), never more than was
  held. People can read only their own charge, never the cost.
- **Cached input** is priced at the cache rates: `cache_read` and `cache_write` in the rate table, or else Anthropic's
  published multipliers (0.1 and 1.25 times input) and, for OpenAI, the full input price for reads and 1.25 times it
  for writes. OpenAI reports tokens written to its cache (`cache_write_tokens`, GPT-5.6 and later) and they are billed
  at the write price.
  The gateway turns on Anthropic's automatic prompt caching (`cache_control` on the request), because an agent resends
  its growing conversation at every step. OpenAI caches without being asked. In the real E2E test (December 2026),
  this halved the cost of a run.
- **Long input**: a model whose price list is higher for long input gets a `long` entry, for example
  `"long":{"above":272000,"input":4,"output":15,"cache_read":0.2,"cache_write":5}`. A request whose input (cached or
  not) is above `above` tokens is priced with it; the hold uses it whenever the input could be that long.
- **A new month** fills the balance up to the plan's amount. A hold from last month that settles in the new month is
  counted in the month it was made, and does not refund last month's money into the new balance.
- The person can set their own monthly cap (`set_ai_budget`). The app reads its numbers with `my_ai_billing()`.
- **A shared project budget**: the team owner sets a monthly budget for a shared project
  (`set_project_ai_budget(project, micros)`, `null` removes it). Every member's Orqestra AI use in that project counts
  against it, and a request that would go over is refused with `project_budget` before anything is sent. Members read
  it with `project_ai_usage(project)`: the budget, what is spent, and the use per member and per agent. The project
  budget comes on top of each person's own credits and cap; it never pays for anyone.
- **In the app** (AI & Billing): the Orqestra AI card has *Your own monthly cap* (empty means no cap), and *Shared
  project budgets* lists each shared project the person is in, with what is spent this month, by whom and by which
  agent. The owner can set or remove the budget there; others only read it. A chat in a project linked to a shared
  project sends the project's id (`sharedProjectId` in the app, `metadata.project_id` to the gateway), so its use
  counts against that budget. The app checks that the id looks like a project id; the server checks that the person
  is a member before it counts anything.

## Protection against runaway cost

- **Optional service spending safeguard** (`gateway_limits`): the old 10 USD shared monthly test cap is disabled (`NULL`), so one account's spending cannot exhaust every paying account's access. An operator can still configure an emergency cap. The separate free-account subsidy cap remains in force (initial test value 2 USD). Set the caps with `select gateway_set_limits(<monthly micros or null>, <free micros>)` (service role only). Zero-provider-cost reservations bypass these two spending caps, not the other account and request checks.
- **Per plan**: requests a minute and requests open at the same time (Free 10/4, Pro 60/20, Team 120/40; test values).
- **A confirmed email address** is required, so new free accounts cost an attacker a real inbox each.
- **Locks** are always taken in the same order (the account, the project's budget, the month's spend, then the hold), so requests at
  the same time wait for each other instead of deadlocking. Tested with 60 parallel reservations on one account,
  40 settles and 40 reservations at the same time, and 100 reservations from four accounts against the global cap.
- **Follow-up**: `gateway_followup` (service role only) lists every request to compare with the AI companies'
  invoices, with a `reason`: `estimated` (`unknown`, `cancelled`, `expired`, or counts that were estimated),
  `over_hold` (the real cost was more than was held) and `assumed_free` (refused by the AI company with a status,
  counted as free).

Only the service role can spend, settle, change a plan or change the limits; people can read only their own rows.

The plan sizes and limits in the migration are **test values**. Set the real ones only after measuring what real work
costs (see below). Every account starts with `payments_mode = 'test'`; real customer payments are not built and stay
off until switched on explicitly.

## Proxies and certificates

The app makes every AI call through Electron's `net.fetch` (`apps/desktop/src/main/net/system-fetch.ts`). That
includes the gateway (`/models`, `/chat/completions` with streaming) and the RPC calls. It also covers the Tool
Engine's model clients and a person's own API connections, with their model lists.

`net.fetch` uses Chromium's network stack, so it follows the computer's proxy settings: the system proxy, a PAC script
or `--proxy-server`. It also trusts the system's certificates, just as sign-in and Teams already did. Node's built-in
`fetch` ignores both. Behind a company proxy, a customer could sign in, but Orqestra AI said it "could not be
reached".

Outside Electron (unit tests), Node's `fetch` is used.

Not changed: the browse tool (`redirect: "manual"`) and update downloads still use Node's `fetch`.

## The customer app never uses the Dev backend

The gateway, its tables and its keys belong in a separate Supabase project for the customer app. The Dev project
(Orqestra Dev) does not have the gateway migration and must not get it.

## What Philip has to do before it can be switched on

Nothing here creates an account or a paid resource. These are Philip's steps, when he decides:

The full step-by-step guide, in Swedish, with every setting: [kom-igang-kundapp.md](kom-igang-kundapp.md).

1. **A separate Supabase project for the customer app**. Apply all migrations to it, and set the repository variables
   `COMMERCIAL_SUPABASE_URL` and `COMMERCIAL_SUPABASE_PUBLISHABLE_KEY` (see release.md).
2. **API accounts at the AI companies** (Anthropic Console, OpenAI Platform), with a spending limit set there as well.
3. **The rate table**, copied from the AI companies' current price lists, in USD per million tokens. For a model that
   costs 3 USD per million input tokens and 15 USD per million output tokens:
   `{"<model id>":{"provider":"anthropic","input":3,"output":15}}`. Add `"cache_read"` and `"cache_write"` where the
   price list gives them.
4. **Secrets**, typed in a terminal (never in git, chat or a file in the repo):
   ```
   supabase secrets set --project-ref <customer project> GATEWAY_RATES='…' ANTHROPIC_API_KEY=… OPENAI_API_KEY=…
   supabase functions deploy ai-gateway --project-ref <customer project>
   supabase secrets set --project-ref <customer project> GATEWAY_ENABLED=true
   ```
   Until `GATEWAY_ENABLED=true` the function answers `not_enabled` to everyone. Removing it switches the gateway off.
   `GATEWAY_MARKUP` stays unset (1, at cost) until prices are decided.
5. **Payments** (later): a payment provider account in test mode; its webhook calls `gateway_set_plan`.

## Measure before setting prices

Use Orqestra Dev as usual, and use the customer app only to test the customer experience and measure real API costs,
with a small spending limit at each AI company. Measure at least: one ordinary chat, one programming task, and one
large project with many agents. `ai_usage` holds the cost of each request; compare its total and `gateway_followup`
with the AI companies' own usage pages. Set the plan sizes and prices only from those numbers.

## Not done yet

- No payment provider and no checkout.
- Nothing here has been run against a real Supabase project, Deno or a real AI company.

## Google Gemini (December 2026)

The native Gemini GenerateContent streaming integration uses the server-only `GEMINI_API_KEY` secret. Apply `20261208123000_ai_gateway_google.sql` to the commercial project **before** deploying `ai-gateway`. No Dev project changes. Existing `GATEWAY_RATES` entries are preserved. When the key exists, the three Gemini models are offered with the published standard paid-tier rates, including Flash's scheduled January 2027 increase. Optionally set `GATEWAY_GEMINI_RATES` to a separate JSON rate table to override the Gemini defaults; `GATEWAY_GEMINI_ENABLED=false` disables the new models without affecting the other providers. Verify the models and costs against https://ai.google.dev/gemini-api/docs/pricing before production use.

Gemini supports ordinary chat, planning and text-output agent tasks, as well as native inline images and PDFs. The new models are deliberately not advertised for direct tool calls: Gemini 3's thought signatures require a separately tested round trip through the Tool Engine. The gateway counts cached input and thought tokens separately from visible output, and a provider-side 429 is mapped to provider_busy. No external grounding tools or explicit cache storage are enabled. The native integration is covered by fake-provider tests; verify each actual model and its availability using the deployed gateway and a small real request before considering it production-tested.

## DeepSeek (December 2026)

Apply the Google and DeepSeek commercial-only migrations in order before deploying the gateway. Store `DEEPSEEK_API_KEY` as a server secret. Set `GATEWAY_DEEPSEEK_ENABLED=true` only after review of customer data handling and disclosure; the key alone does not activate routing. The default `deepseekRates()` table uses published peak rates as fixed conservative Orqestra billing prices (off-peak upstream invoices may be lower). An operator may separately configure `GATEWAY_DEEPSEEK_RATES` without replacing `GATEWAY_RATES`. See https://api-docs.deepseek.com/quick_start/pricing/. Flash accepts images; Pro is text only; PDFs are not advertised. Text replies support reasoning effort; direct tools run in non-thinking mode to avoid storing and replaying private reasoning. No provider-side web tools are enabled. Verify actual model access, data protection requirements, pricing and live billing before commercial use. Provider credit exhaustion (HTTP 402) and rate limits (429) are eligible for chat failover; Orqestra account caps remain enforced.

## The whole GPT family (December 2026)

`GATEWAY_GPT_FAMILY_ENABLED=true` offers the GPT models that ChatGPT lists, on the existing `OPENAI_API_KEY`, through
the Responses API. It never replaces a `GATEWAY_RATES` entry, so prices that the operator set for GPT-6.2 Sol, GPT-6 Luna
and GPT-5.6 Terra stay. The prices are the Standard rates on https://developers.openai.com/api/docs/pricing
(USD per million tokens, input / cached input / output). Long context above 272K input tokens costs more, as the page
shows.

| Model | Price | Reasoning levels |
|---|---|---|
| gpt-6.2-astra | 8 / 0.40 / 40 | low to max (model page) |
| gpt-6.2-sol | 2 / 0.10 / 10 | low to max (model page) |
| gpt-6.1-terra | 1 / 0.05 / 5 | none to max (model page) |
| gpt-6.1-sol | 2 / 0.10 / 10 | low, medium, high |
| gpt-6-astra | 10 / 1 / 50 | low, medium, high |
| gpt-6-sol | 2 / 0.20 / 10 | low, medium, high |
| gpt-6-luna | 0.10 / 0.01 / 0.50 | none to max (model page) |
| gpt-5.6-luna | 0.20 / 0.02 / 1.20 | low, medium, high |
| gpt-5.6-terra | 2 / 0.20 / 12 | low, medium, high |

OpenAI's model catalog has its own pages only for 6.2 Astra, 6.2 Sol, 6.1 Terra and 6 Luna. The other five get the
three levels that every reasoning model takes. Picture input is on every model page. PDFs are sent as `input_file`, as
for GPT-6.2 Sol. Until each model has answered a real request, it is not tested. Auto keeps to the newest model of each
size, because an older one costs the same or more. The older models are there for a person who chooses them.

## OpenRouter free router

Apply all three commercial provider migrations in timestamp order, then deploy the gateway. Store `OPENROUTER_API_KEY` server-side. After review of the provider's data terms, set `GATEWAY_OPENROUTER_ENABLED=true`. The only initial option, `openrouter-free`, maps to upstream `openrouter/free`, with zero token prices, text-only input/output, no tool calls, and conservative quality estimates. Requests require data_collection=deny, zdr=true and a zero prompt/completion max_price; these filters can reduce availability, and do not replace the operator's data-protection review. No paid OpenRouter models or automatic paid OpenRouter fallback are enabled. Existing account/request limits still apply. Verify actual free-route availability and usage with a non-sensitive test prompt. See https://openrouter.ai/collections/free-models and https://openrouter.ai/docs/guides/routing/provider-selection.

## Grok (xAI)

Apply the commercial provider migrations in timestamp order. The existing `GROK_API_KEY` secret is supported directly, with `XAI_API_KEY` as an alternate name. After reviewing customer data handling, set `GATEWAY_GROK_ENABLED=true`. The two initial models use the global standard rates in https://docs.x.ai/developers/pricing with long-context thresholds; override with `GATEWAY_GROK_RATES` if needed. No server-side paid search, priority processing, or image generation is enabled. Live availability and the provider's streaming token accounting must be verified before commercial activation. OpenRouter is a separate optional integration and does not use this key or balance.

## Groq (Free plan)

Store `GROQ_API_KEY` server-side. Apply the commercial-only migrations in order. Only set `GATEWAY_GROQ_FREE_ENABLED=true` after confirming the dedicated upstream project is on the free plan and reviewing customer data terms. The gateway cannot verify the upstream account's subscription; do not upgrade this project while the zero-rate configuration is active. The two local model IDs map to `openai/gpt-oss-20b` and `openai/gpt-oss-120b`. Only text and reasoning are offered initially, with a 2048-token output cap, no attachments, tools, priority or paid tier. Quotas are enforced upstream, and a 429 allows chat fallback. Account controls remain active. Consult https://console.groq.com/docs/rate-limits and verify the actual project limits and a non-sensitive live request before enabling commercial routing.

## Cloudflare Workers AI (Workers Free)

Store `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as server secrets. Apply the commercial-only migrations in order. Only set `GATEWAY_CLOUDFLARE_FREE_ENABLED=true` after confirming the Workers account is on the free plan and reviewing customer data terms. Do not upgrade the account while this zero-rate gateway is enabled. The API cannot verify the subscription. The text-only allowlist includes Gemma 4 26B, GLM 4.7 Flash, Llama 3.3 70B and Mistral Small 3.1. The latter two reuse the existing Cloudflare credentials; no extra provider account or migration is required. Verify their actual Workers Free availability with a live test. Nemotron 3 Super 120B was removed upstream on 2026-11-20 (https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/) and is not offered; its display name remains for old chat history. Output is capped at 2048 tokens and direct tools, attachments and paid-only models are excluded until tested. Cloudflare enforces its daily Neuron allowance; 429 allows fallback. Confirm actual model availability and a live non-sensitive streaming request before commercial routing. See https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/ and https://developers.cloudflare.com/workers-ai/platform/pricing/.

## Quality-first automatic orchestration

The commercial Auto router raises the minimum expected quality for substantive work, treats trivial arithmetic proportionately, and accounts for free-model reasoning latency rather than treating maximum effort as free. A complex Auto chat (not a project plan or visual) may use one strong model from a different upstream to independently critique and return a complete answer. The draft stays hidden and the two usage records are combined. Failure of the optional check leaves the original answer and an explicit caveat. This is a bounded heuristic, not evidence that Orqestra beats any particular subscription.

For direct Tool Engine work the current message, not unrelated conversation history, drives routing and the agent count. Workers receive complementary areas and acceptance checks; independent review is preferred when a capable separate upstream exists. An explicit provider_busy refusal triggers a fresh reservation on another compatible tool-capable upstream in the same run; actual account/project/run limits are not bypassed. Text-only providers cannot be selected for unsupported tool calls. The planner no longer requests a panel for every ordinary document. The next step is a real evaluation corpus of easy, expert and multi-file tasks with independently graded correctness, cost and latency, before making comparative quality claims.

## Kimi / Moonshot AI

Apply the commercial-only Kimi accounting migration in order with the other provider migrations. Store `KIMI_API_KEY` (or `MOONSHOT_API_KEY`) on the server. After reviewing commercial data protection, set `GATEWAY_KIMI_ENABLED=true`. The initial model is `kimi-k3.1-pro`, using the standard published USD/MTok rates ($2 input, $10 output, $0.20 cache hit and $2 cache write; https://platform.kimi.ai/). Optional separate `GATEWAY_KIMI_RATES` overrides that table. Native reasoning is not advertised as adjustable. Text-only chat and text-output agent tasks are supported initially; direct tools, attachments, paid built-in tools and highspeed are not enabled. Verify the model ID, actual rate, streaming usage and account limits with a non-sensitive real request before activation for customers. A 402/429 allows provider fallback, not bypass of account budgets.

## Cohere Command A+ (isolated trial)

`command-a-plus-05-2026` uses the native V2 chat stream. Only the server-side trial flag and dedicated auth test UUID allowlist can enable it. It is not a production or shared-project model. See docs/deploy-commercial-providers.md for the isolated evaluation procedure. Text only; thinking is disabled, output capped at 2048 tokens, and usage comes from message-end. Verify using synthetic prompts and the free trial key. No additional payments or automatic upgrades. Do not enable for customers. Cohere's public documentation describes trial/evaluation use and production through Model Vault: https://docs.cohere.com/docs/command-a-plus.

## Voice input: speech to text (December 2026)

Status: **built, not switched on.** Deploying the function and turning this on wait for Philip's approval of the cost.

`POST …/ai-gateway/audio/transcriptions` (`supabase/functions/ai-gateway/transcribe.ts`) turns a short voice message from the chat's microphone button into text. The app sends `{ audio: <base64>, mime_type, language?, project_id? }`. The gateway checks that it is audio (WebM, Ogg, MP4, WAV or MP3, by its first bytes, at most 4 MB) and sends it to OpenAI's `/v1/audio/transcriptions` with Orqestra's `OPENAI_API_KEY`. It returns `{ text, model, charged_micros }`.

- **Cost:** gpt-4o-mini-transcribe is billed per token: USD 3 per million audio tokens, 1.25 per million text tokens and 5 per million output tokens. That is about USD 0.003 a minute (an estimate from those prices, not measured). WAV files must be uncompressed PCM/IEEE-float of at most 150 seconds; for compressed containers the hold scales conservatively from a 150-second floor with byte size so low-bitrate files stay covered. The person pays the real token cost times `GATEWAY_MARKUP`, from their credits. Without token counts in the answer, the hold is charged and marked `estimated` for follow-up; settlement retries up to three times on the same hold.
- **Nothing is stored:** the audio is held in memory for one request and is not logged. OpenAI's API data handling applies to what it receives.
- **To switch it on** (Philip, after approving the cost; the commands are typed in a terminal, never put in git or chat):
  1. `supabase functions deploy ai-gateway`
  2. `supabase secrets set GATEWAY_TRANSCRIBE_ENABLED=true`

  Optional: `GATEWAY_TRANSCRIBE_MODEL=gpt-4o-transcribe` (twice the price). No migration is needed: the provider is `openai`.
- `GET …/models` answers `orqestra.transcription: true` when it is on. The app shows the microphone button only then.
