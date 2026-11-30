-- Lead search cache, version 6. Businesses found by web search are now named
-- from the part of the page title that reads like a name (or from their web
-- address), not from "Dallas, TX" or an SEO tagline, so answers cached by
-- version 5 are dropped. The worker builds the same key in
-- apps/worker/src/cache-keys.ts; tests check they agree.

create or replace function public.lead_search_cache_key(category text, place text)
returns text
language sql immutable set search_path = ''
as $$
  select 'lead_search:v6:'
    || regexp_replace(lower(btrim(coalesce(category, ''))), '\s+', ' ', 'g')
    || '|'
    || regexp_replace(lower(btrim(coalesce(place, ''))), '\s+', ' ', 'g')
$$;

delete from public.worker_cache where key like 'lead_search:v5:%';
