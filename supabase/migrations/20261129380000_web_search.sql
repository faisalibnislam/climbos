-- LinkedIn lookups by web search (packages/leads/src/profile-search.ts).
--
-- Staff add a Serper or Brave Search key in the admin console (API keys); the
-- worker uses the newest active one during enrichment to find likely LinkedIn
-- profiles for people the company's website doesn't link, and the company's own
-- LinkedIn page. Each search is an enrichment_log row with source 'web_search',
-- which is how the monthly allowance per workspace is counted (platform setting
-- web_search_monthly_cap, default 300).

alter table public.platform_secrets drop constraint platform_secrets_provider_check;
alter table public.platform_secrets add constraint platform_secrets_provider_check check (provider in (
  'anthropic', 'openai', 'google_ai', 'dataforseo', 'bettercontact', 'resend', 'pagespeed', 'serper', 'brave_search'
));

insert into public.platform_settings (key, value) values ('web_search_monthly_cap', '300'::jsonb)
on conflict (key) do nothing;

create index if not exists enrichment_log_search_idx on public.enrichment_log (workspace_id, created_at) where source = 'web_search';
