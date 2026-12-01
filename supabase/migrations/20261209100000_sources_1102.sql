-- 1.1.02: new free and cheap data sources (docs/intelligence-plan.md, "Data sources").
--
-- 1. National registers (Norway's Brønnøysund, France's Recherche d'entreprises,
--    Finland's PRH, Australia's ABN Lookup): company facts during enrichment, and
--    the weekly "registers" detector in intent_watch (status, address, officer
--    roles -> registry and leadership signals). Signals from a register are
--    verified, like Companies House.
-- 2. Key slots: abr_guid (ABN Lookup), tomba (key:secret), snov
--    (client_id:client_secret), pdl (People Data Labs), usajobs (email:key).
-- 3. Monthly spend for Tomba, Snov.io and People Data Labs, with caps.
-- 4. Switches (default on; nothing that needs a key runs without it).
-- 5. Run now for the new sources (admin_run_source).
--
-- Every list is extended from its current definition in the database (constraint
-- or function), never rewritten from a fixed list, so values another branch
-- added survive in either order.

-- Helpers for this migration only (pg_temp: gone when the session ends) -----------

-- Adds values to a text column's "col = any(...)" / "col in (...)" check, keeping what is there.
create function pg_temp.s1102_extend_check(tbl regclass, con text, col text, additions text[], at_least integer)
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

-- Adds "when 'key' then value" branches right after `anchor` in a CASE function, for keys it doesn't have yet.
create function pg_temp.s1102_add_cases(fn regprocedure, anchor text, cases jsonb)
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

-- 1. National registers ------------------------------------------------------------

select pg_temp.s1102_extend_check('public.company_intent_checks', 'company_intent_checks_detector_check', 'detector', array['registers'], 17);

select pg_temp.s1102_add_cases('public.intent_detector_kinds(text)'::regprocedure, 'case detector',
  '{"registers": "array[''registry'', ''leadership'']"}');

-- Register (and USAJOBS, the US government's own board) signals are verified: added to the
-- verified source list of signal_verification() as it stands.
do $$
declare
  def text := pg_catalog.pg_get_functiondef('public.signal_verification(text, text, jsonb, text)'::regprocedure);
  head text;
  extra text := '';
  s text;
begin
  head := (regexp_match(def, 'when source in \(([^)]*)\) then ''verified'''))[1];
  if head is null then
    raise exception 'signal_verification() has no verified source list; update this migration.';
  end if;
  foreach s in array array['brreg', 'recherche_entreprises', 'prh', 'abr', 'usajobs'] loop
    if position(quote_literal(s) in head) = 0 then
      extra := extra || ', ' || quote_literal(s);
    end if;
  end loop;
  if extra <> '' then
    execute replace(def, head || ') then ''verified''', head || extra || ') then ''verified''');
  end if;
end;
$$;

-- 2. Key slots ------------------------------------------------------------------------

select pg_temp.s1102_extend_check('public.platform_secrets', 'platform_secrets_provider_check', 'provider', array['abr_guid', 'tomba', 'snov', 'pdl', 'usajobs'], 17);

-- 3. Spend of the new pay-per-use providers ----------------------------------------------

select pg_temp.s1102_extend_check('public.intel_provider_spend', 'intel_provider_spend_provider_check', 'provider', array['tomba', 'snov', 'pdl'], 5);

-- 4. Switches and caps -------------------------------------------------------------------------

insert into public.platform_settings (key, value) values
  ('source_registry_no', 'true'::jsonb),
  ('source_registry_fr', 'true'::jsonb),
  ('source_registry_fi', 'true'::jsonb),
  ('source_registry_au', 'true'::jsonb),
  ('source_tomba', 'true'::jsonb),
  ('source_snov', 'true'::jsonb),
  ('source_pdl', 'true'::jsonb),
  -- Credits a month: Tomba's free plan has 25 searches, Snov.io's paid plans start at 1,000 credits,
  -- People Data Labs' free plan 100 person and 100 company matches.
  ('tomba_monthly_cap_credits', '25'::jsonb),
  ('snov_monthly_cap_credits', '50'::jsonb),
  ('pdl_monthly_cap_credits', '100'::jsonb)
on conflict (key) do nothing;

-- 5. Run now ------------------------------------------------------------------------------------

select pg_temp.s1102_add_cases('public.admin_run_source(text)'::regprocedure, 'case src',
  '{"brreg": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_no''; payload := ''{\"only\": [\"registers\"]}'';",
    "recherche_entreprises": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_fr''; payload := ''{\"only\": [\"registers\"]}'';",
    "prh": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_fi''; payload := ''{\"only\": [\"registers\"]}'';",
    "abr": "run_task := ''intent_watch''; run_queue := ''signals''; switch_key := ''source_registry_au''; key_provider := ''abr_guid''; payload := ''{\"only\": [\"registers\"]}'';"}');
