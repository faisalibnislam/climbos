-- Lead search cache, version 3. Map searches now ask Overture Maps Places as
-- well as OpenStreetMap, merge the two, and return the sources that answered
-- with a credit line for each, so answers cached by version 2 (OpenStreetMap
-- only) are dropped. The worker builds the same key in
-- apps/worker/src/cache-keys.ts; tests check they agree.

create or replace function public.lead_search_cache_key(category text, place text)
returns text
language sql immutable set search_path = ''
as $$
  select 'lead_search:v3:'
    || regexp_replace(lower(btrim(coalesce(category, ''))), '\s+', ' ', 'g')
    || '|'
    || regexp_replace(lower(btrim(coalesce(place, ''))), '\s+', ' ', 'g')
$$;

delete from public.worker_cache where key like 'lead_search:v2:%';
