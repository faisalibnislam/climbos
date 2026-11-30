-- Lead search cache, version 5. Found businesses now carry a flag when they
-- are a big chain's branch or a public body (ranked last, tagged in Find, left
-- out of Make it happen shortlists), so answers cached by version 4 (without
-- flags) are dropped. The worker builds the same key in
-- apps/worker/src/cache-keys.ts; tests check they agree.

create or replace function public.lead_search_cache_key(category text, place text)
returns text
language sql immutable set search_path = ''
as $$
  select 'lead_search:v5:'
    || regexp_replace(lower(btrim(coalesce(category, ''))), '\s+', ' ', 'g')
    || '|'
    || regexp_replace(lower(btrim(coalesce(place, ''))), '\s+', ' ', 'g')
$$;

delete from public.worker_cache where key like 'lead_search:v4:%';
