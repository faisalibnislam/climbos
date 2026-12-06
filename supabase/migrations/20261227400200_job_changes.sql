-- Job changes (docs/gaps-2026-12.md G8): a lead the Directory now shows with
-- a different title or at a different company.
--
-- When a Directory import, edit or enrichment changes a linked person, the
-- Mac's engine (links.rs propagate()) compares the lead's stored title and
-- company with the Directory's before copying the new values, and writes a
-- job_change signal for the lead ("Now CMO at Globex (was VP Marketing at
-- Acme)"). A company change also marks the lead's old work email unverified,
-- so outreach checks it again before the next send. No paid calls: it only
-- compares data already on the Mac.
--
-- This migration adds the kind (category leadership) next to new_in_role.

create or replace function pg_temp.extend_check(tbl regclass, con text, col text, additions text[], at_least integer)
returns void
language plpgsql
as $$
declare
  def text;
  vals text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c where c.conname = con and c.conrelid = tbl;
  select array_agg(distinct v order by v) into vals
  from (
    select (regexp_matches(coalesce(def, ''), '''([a-z0-9_]+)''', 'g'))[1] as v
    union select unnest(string_to_array((regexp_match(coalesce(def, ''), '''\{([a-z0-9_,]*)\}'''))[1], ','))
    union select unnest(additions)
  ) x
  where v <> '';
  if coalesce(cardinality(vals), 0) < at_least then
    raise exception '% lists fewer values than expected (%); update this migration.', con, def;
  end if;
  execute format('alter table %s drop constraint if exists %I', tbl, con);
  execute format('alter table %s add constraint %I check (%I = any (%L::text[]))', tbl, con, col, vals);
end;
$$;

create or replace function pg_temp.add_cases(fn regprocedure, anchor text, cases jsonb)
returns void
language plpgsql
as $$
declare
  def text := pg_catalog.pg_get_functiondef(fn);
  extra text := '';
  k text;
  v text;
begin
  if position(anchor in def) = 0 then
    raise exception '% has no "%"; update this migration.', fn, anchor;
  end if;
  for k, v in select * from jsonb_each_text(cases) loop
    if position(format('when %L then', k) in def) = 0 then
      extra := extra || format(E'\n    when %L then %s', k, v);
    end if;
  end loop;
  if extra <> '' then
    execute replace(def, anchor, anchor || extra);
  end if;
end;
$$;

create or replace function pg_temp.add_to_array(fn regprocedure, anchor text, items text[])
returns void
language plpgsql
as $$
declare
  def text := pg_catalog.pg_get_functiondef(fn);
  extra text := '';
  i text;
begin
  if position(anchor in def) = 0 then
    raise exception '% has no "%"; update this migration.', fn, anchor;
  end if;
  foreach i in array items loop
    if position(quote_literal(i) in def) = 0 then
      extra := extra || quote_literal(i) || ', ';
    end if;
  end loop;
  if extra <> '' then
    execute replace(def, anchor, anchor || extra);
  end if;
end;
$$;

select pg_temp.extend_check('public.company_signals', 'company_signals_kind_check', 'kind', array['job_change'], 19);

-- Keep in step with DEFAULT_STRENGTH in packages/leads/src/intent/kinds.ts.
select pg_temp.add_cases('public.intent_default_strength(text)'::regprocedure, 'case kind', '{"job_change": "0.8"}');

select pg_temp.add_to_array('public.save_intent_settings(uuid, jsonb, jsonb, text[], boolean)'::regprocedure, 'known text[] := array[', array['job_change']);

-- Keep in step with KIND_CATEGORY in packages/leads/src/intel/taxonomy.ts.
select pg_temp.add_cases('public.signal_category(text)'::regprocedure, 'case kind', '{"job_change": "''leadership''"}');
