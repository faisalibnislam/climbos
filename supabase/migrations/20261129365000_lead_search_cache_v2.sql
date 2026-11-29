-- Lead search cache, version 2. Map searches now cover the largest cities of a
-- country or state and understand more business-to-business kinds, so answers
-- cached by version 1 (often empty) are dropped. The worker builds the same key
-- in apps/worker/src/cache-keys.ts; tests check they agree.

create or replace function public.lead_search_cache_key(category text, place text)
returns text
language sql immutable set search_path = ''
as $$
  select 'lead_search:v2:'
    || regexp_replace(lower(btrim(coalesce(category, ''))), '\s+', ' ', 'g')
    || '|'
    || regexp_replace(lower(btrim(coalesce(place, ''))), '\s+', ' ', 'g')
$$;

delete from public.worker_cache where key like 'lead_search:v1:%';
