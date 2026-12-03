-- Admin › Assistant (climbOS for Mac 1.5.01, owner decisions 2026-12-03): OpenRouter joins Google Gemini, Anthropic
-- Claude and OpenAI as a provider the assistant can use, so Admin › API keys gets an "openrouter" slot.
--
-- The assistant's own settings need no table: its main and backup model are the platform_settings row
-- 'assistant_ai', and its optional assistant-only keys the row 'assistant_ai_keys', each key sealed by the Mac with
-- the team's connections key (so the row syncs to the team's Macs encrypted; only the last four characters are
-- stored in the clear). Both are written by the engine as the service role after it checked the caller is an Owner
-- or Admin.

do $$
declare
  def text;
  vals text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c
  where c.conname = 'platform_secrets_provider_check' and c.conrelid = 'public.platform_secrets'::regclass;
  select array_agg(distinct v order by v) into vals
  from (
    select (regexp_matches(coalesce(def, ''), '''([a-z0-9_]+)''', 'g'))[1] as v
    union select unnest(string_to_array((regexp_match(coalesce(def, ''), '''\{([a-z0-9_,]*)\}'''))[1], ','))
    union select 'openrouter'
  ) x
  where v <> '';
  if coalesce(cardinality(vals), 0) < 20 or not ('google_ai' = any (vals)) then
    raise exception 'platform_secrets_provider_check lists fewer values than expected (%); update this migration.', def;
  end if;
  alter table public.platform_secrets drop constraint if exists platform_secrets_provider_check;
  execute format('alter table public.platform_secrets add constraint platform_secrets_provider_check check (provider = any (%L::text[]))', vals);
end $$;
