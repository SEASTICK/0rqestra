-- Add DeepSeek only to the existing commercial gateway accounting constraints.
alter table public.gateway_holds drop constraint gateway_holds_provider_check;
alter table public.gateway_holds add constraint gateway_holds_provider_check check (provider in ('anthropic', 'openai', 'google', 'deepseek'));
alter table public.ai_usage drop constraint ai_usage_provider_check;
alter table public.ai_usage add constraint ai_usage_provider_check check (provider in ('anthropic', 'openai', 'google', 'deepseek'));
