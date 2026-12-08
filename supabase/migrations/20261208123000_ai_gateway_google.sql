-- Gemini uses the same credit holds and accounting as the existing AI providers.
-- No data, RLS policy, budget or RPC changes.
begin;
alter table public.gateway_holds drop constraint gateway_holds_provider_check;
alter table public.gateway_holds add constraint gateway_holds_provider_check check (provider in ('anthropic', 'openai', 'google'));
alter table public.ai_usage drop constraint ai_usage_provider_check;
alter table public.ai_usage add constraint ai_usage_provider_check check (provider in ('anthropic', 'openai', 'google'));
commit;
