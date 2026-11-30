-- Lead search cache, version 4. Find now also asks the US NPI registry (for
-- healthcare kinds of business in the US) and city business licence open data
-- (for configured US cities), so answers cached by version 3 (maps and web
-- search only) are dropped. The worker builds the same key in
-- apps/worker/src/cache-keys.ts; tests check they agree.

create or replace function public.lead_search_cache_key(category text, place text)
returns text
language sql immutable set search_path = ''
as $$
  select 'lead_search:v4:'
    || regexp_replace(lower(btrim(coalesce(category, ''))), '\s+', ' ', 'g')
    || '|'
    || regexp_replace(lower(btrim(coalesce(place, ''))), '\s+', ' ', 'g')
$$;

delete from public.worker_cache where key like 'lead_search:v3:%';
