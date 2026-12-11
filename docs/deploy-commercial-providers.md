# Deploy the commercial AI providers safely

The desktop release and Supabase gateway deployment are separate. A green GitHub build does **not** deploy an Edge Function. Do not enable providers on the Dev project.

## Operator checklist

1. Update the checked-out `main` branch and verify the corresponding CI is green.
2. In the **orqestra-commercial** project, confirm the nine provider credentials by name only (do not print values). The existing OpenAI and Anthropic secrets and rates must remain untouched. Confirm `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `GROK_API_KEY` (or `XAI_API_KEY`), `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `KIMI_API_KEY` (or `MOONSHOT_API_KEY`).
3. Review current model availability and rates against the provider consoles. Review data-handling terms before enabling providers for other people. In particular, verify Groq Free and Workers Free (no paid plan); OpenRouter stays free-only.
4. Use the Supabase CLI from a clean checkout of this repository. Link to the verified **commercial** project. Never link to Dev (`wlwspolislzdkdqukdfd`). Inspect the remote migration history. Filter the local migration set using `supabase/migration-environments.json`: the commercial project must never receive a Dev-only migration. Use a disposable working copy for the filtered migration set. Run `supabase db push --dry-run` and inspect the planned migrations before applying. Do not repair migration history or reset the database as a workaround; investigate any unexpected difference first.
5. Apply all pending commercial migrations, including the eight provider accounting migrations (Google, DeepSeek, OpenRouter, xAI, Groq, Cloudflare, Kimi and Cohere trial) in timestamp order. Verify both provider constraints include all ten provider identifiers.
6. Deploy the updated function using `supabase functions deploy ai-gateway --project-ref <verified-commercial-ref>`. Preserve JWT verification and all existing secrets.
7. Only after the review in step 3, enable each approved integration with its individual server-side flag (literal `true`):

| Provider | Secret flag |
|---|---|
| Gemini | GATEWAY_GEMINI_ENABLED |
| DeepSeek | GATEWAY_DEEPSEEK_ENABLED |
| xAI / Grok | GATEWAY_GROK_ENABLED |
| Groq Free | GATEWAY_GROQ_FREE_ENABLED |
| OpenRouter Free | GATEWAY_OPENROUTER_ENABLED |
| Cloudflare Workers Free | GATEWAY_CLOUDFLARE_FREE_ENABLED |
| Kimi | GATEWAY_KIMI_ENABLED |
| Claude Fable 5.2 (on the existing Anthropic key; requires 30-day retention, see [fable.md](fable.md)) | GATEWAY_FABLE_ENABLED |

Keep unreviewed integrations disabled. Do not alter the master gateway setting or existing OpenAI/Anthropic rate table unless separately required. Do not add credit or change any provider's billing plan.

8. With a signed-in test user, refresh AI & Billing and verify the gateway model list. Make one small non-sensitive text request to each new route and confirm token usage and the ledger. Test one ordinary chat, one hard derivation using the two-model flow, and one direct project task involving a reviewer. Check a provider quota refusal switches to another compatible upstream without bypassing a user, project or run budget.
9. If a new provider is broken, disable its flag (set it to `false`; Gemini defaults to enabled when the key is present). Preserve existing data and the other providers. Record any failure instead of presenting the deployment as complete.

No additional payments are required for deployment. Live free-plan restrictions and actual provider usage remain independent of the desktop's routing estimates.

## Optional isolated Cohere evaluation

Do not include Cohere in the bulk enable command. The Trial API key is for evaluation, not production traffic. `COHERE_API_KEY` alone does not enable it. If testing, create a **dedicated non-customer test account**; use only synthetic, non-sensitive data. Explicitly set `GATEWAY_COHERE_TEST_USERS` to that account's verified auth user UUID and `GATEWAY_COHERE_TRIAL_ENABLED=true`. No shared project requests are allowed. The model is hidden and refused for other authenticated users. Disable the flag and remove the test UUID after evaluation. Do not use a paid production key with the zero-cost adapter or put real user UUIDs into the test list. Production Cohere requires a separately reviewed commercial deployment and rates. See https://docs.cohere.com/docs/command-a-plus and https://docs.cohere.com/docs/rate-limits.
