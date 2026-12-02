-- Job start date and geo location (owner, 2026-12-02; docs/intelligence-reference.md
-- "Job start date, Time in role and New in role", "Geo location and distance").
--
-- 1. Contacts keep the Directory's job start date ("2017-06-01", "2017-06" or
--    "2017": the precision the file gave) and the centre of their geo location,
--    rounded to two decimals (about 1 km; never more precise). Directory people
--    (public.directory_people, the hosted Directory and the Mac engine's copy
--    for adding to leads) keep the same, and adding a person to leads copies
--    them over (a trigger on public.directory_reveals, so
--    directory_add_to_leads() itself is unchanged).
-- 2. Leads › People's search (contact_search) filters by Time in role
--    (f.time_in_role: a preset or a from/to range of start days; a month counts
--    from its 1st, a year from 1 January) and by distance (f.near: lat, lng, km;
--    a box on the rounded columns, then the great-circle distance), returns
--    job_start_date, and contact_filter_counts() gives the Time in role counts.
-- 3. A new signal kind, new_in_role (category leadership): a contact who
--    started within 90 days, written to company_signals when the job start
--    date arrives, with the person (contact_id), dated from the start
--    (event_at), and "Started as <title> in <Mon YYYY>" as its title.

-- 1. Columns ------------------------------------------------------------------

alter table public.contacts
  add column if not exists job_start_date text check (job_start_date ~ '^[0-9]{4}(-[0-9]{2}(-[0-9]{2})?)?$'),
  add column if not exists geo_lat numeric(5, 2) check (geo_lat between -90 and 90),
  add column if not exists geo_lng numeric(5, 2) check (geo_lng between -180 and 180);

alter table public.directory_people
  add column if not exists job_start_date text check (job_start_date ~ '^[0-9]{4}(-[0-9]{2}(-[0-9]{2})?)?$'),
  add column if not exists geo_lat numeric(5, 2) check (geo_lat between -90 and 90),
  add column if not exists geo_lng numeric(5, 2) check (geo_lng between -180 and 180);

-- The day a stored start means for filters: a month's 1st, a year's 1 January.
create or replace function public.job_start_day(v text)
returns date
language sql immutable set search_path = ''
as $$
  select case
    when v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then v::date
    when v ~ '^[0-9]{4}-[0-9]{2}$' then (v || '-01')::date
    when v ~ '^[0-9]{4}$' then (v || '-01-01')::date
  end
$$;

create index if not exists contacts_job_start_idx on public.contacts (workspace_id, public.job_start_day(job_start_date)) where job_start_date is not null;
create index if not exists contacts_geo_idx on public.contacts (workspace_id, geo_lat, geo_lng) where geo_lat is not null;

-- Adding a Directory person to leads brings the job start date and the rounded centre along.
create or replace function public.directory_reveal_copy_fields()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.contact_id is null then
    return new;
  end if;
  update public.contacts c
     set job_start_date = coalesce(c.job_start_date, p.job_start_date),
         geo_lat = coalesce(c.geo_lat, p.geo_lat),
         geo_lng = coalesce(c.geo_lng, p.geo_lng)
    from public.directory_people p
   where p.id = new.person_id and c.id = new.contact_id
     and (p.job_start_date is not null or p.geo_lat is not null);
  return new;
end;
$$;

drop trigger if exists directory_reveals_copy_fields on public.directory_reveals;
create trigger directory_reveals_copy_fields after insert on public.directory_reveals
  for each row execute function public.directory_reveal_copy_fields();

-- 2. People search ------------------------------------------------------------

-- A Time in role filter as a range of start days, on `today`: {"preset": "3m" | "6m" | "12m" | "1-3y" | "3y+"} or {"from", "to"}.
create or replace function public.time_in_role_range(t jsonb, today date default current_date)
returns table (from_day date, to_day date)
language plpgsql immutable set search_path = ''
as $$
declare
  p text := t ->> 'preset';
begin
  if t is null or jsonb_typeof(t) <> 'object' then
    return;
  end if;
  if p = '3m' then from_day := (today - interval '3 months')::date; to_day := today;
  elsif p = '6m' then from_day := (today - interval '6 months')::date; to_day := today;
  elsif p = '12m' then from_day := (today - interval '12 months')::date; to_day := today;
  elsif p = '1-3y' then from_day := (today - interval '36 months')::date; to_day := (today - interval '12 months')::date;
  elsif p = '3y+' then from_day := null; to_day := (today - interval '36 months')::date;
  elsif p is null then
    begin
      from_day := case when t ->> 'from' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (t ->> 'from')::date end;
      to_day := case when t ->> 'to' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (t ->> 'to')::date end;
    exception when others then
      return;
    end;
    if from_day is null and to_day is null then
      return;
    end if;
  else
    return;
  end if;
  return next;
end;
$$;

-- Great-circle distance in km (directory-fields/geo.ts haversineKm).
create or replace function public.geo_km(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision
language sql immutable set search_path = ''
as $$
  select 2 * 6371.0088 * asin(least(1, sqrt(power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))
$$;

-- True when a contact's rounded centre is within f.near (lat, lng, km at most 500): a box first, then the distance.
-- Across the antimeridian the box's longitude wraps.
create or replace function public.geo_within(lat numeric, lng numeric, near jsonb)
returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  c_lat double precision;
  c_lng double precision;
  km double precision;
  d_lat double precision;
  d_lng double precision;
  w double precision;
  e double precision;
begin
  if lat is null or lng is null or near is null or jsonb_typeof(near) <> 'object' then
    return false;
  end if;
  begin
    c_lat := (near ->> 'lat')::double precision;
    c_lng := (near ->> 'lng')::double precision;
    km := least(500, greatest(1, (near ->> 'km')::double precision));
  exception when others then
    return false;
  end;
  if c_lat is null or c_lng is null or km is null or abs(c_lat) > 90 or abs(c_lng) > 180 then
    return false;
  end if;
  d_lat := km / 6371.0088 * 180 / pi();
  if lat < c_lat - d_lat or lat > c_lat + d_lat then
    return false;
  end if;
  d_lng := case when abs(c_lat) + d_lat >= 89.9 then 180 else least(180, d_lat / cos(radians(abs(c_lat) + d_lat))) end;
  if d_lng < 180 then
    w := c_lng - d_lng; e := c_lng + d_lng;
    if w < -180 then w := w + 360; end if;
    if e > 180 then e := e - 360; end if;
    if w <= e and (lng < w or lng > e) then return false; end if;
    if w > e and lng < w and lng > e then return false; end if;
  end if;
  return public.geo_km(lat, lng, c_lat, c_lng) <= km;
end;
$$;

drop function if exists public.contact_search(uuid, text, text, jsonb, integer, jsonb);

create function public.contact_search(ws uuid, q text default null, sort text default 'new', after jsonb default null, lim integer default 100, f jsonb default '{}')
returns table (
  id uuid, full_name text, role text, email text, email_status text, email_check jsonb, consent text,
  company_id uuid, company_name text, company_intent_score smallint, company_intent_reasons jsonb,
  intent_score smallint, intent_reasons jsonb, created_at timestamptz, job_start_date text, k1 numeric, total bigint
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_q text := nullif(lower(btrim(coalesce(q, ''))), '');
  v_intent boolean := sort = 'intent';
  v_f jsonb := case when jsonb_typeof(f) = 'object' then f else '{}'::jsonb end;
  v_roles text[];
  v_role_any text[];
  v_seniority text[];
  v_email text := v_f ->> 'has_email';
  v_tir boolean := coalesce(jsonb_typeof(v_f -> 'time_in_role') = 'object', false);
  v_from date;
  v_to date;
  v_near jsonb := case when jsonb_typeof(v_f -> 'near') = 'object' then v_f -> 'near' end;
  a1 numeric;
  a_at timestamptz;
  a_id uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  -- Lists of strings only, trimmed and lowercased, capped.
  select coalesce(array_agg(lower(btrim(x)) order by o), '{}') into v_roles
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'roles') = 'array' then v_f -> 'roles' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 100 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(lower(btrim(x)) order by o), '{}') into v_role_any
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'role_any') = 'array' then v_f -> 'role_any' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 20 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(x), '{}') into v_seniority
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'seniority') = 'array' then v_f -> 'seniority' else '[]'::jsonb end) as t(x)
    where x in ('owner', 'director', 'manager', 'staff');
  if v_tir then
    select r.from_day, r.to_day into v_from, v_to from public.time_in_role_range(v_f -> 'time_in_role') r;
    -- Not a filter it can read: no rows rather than every row.
    if v_from is null and v_to is null then
      v_from := 'infinity'::date;
    end if;
  end if;
  if after is not null then
    begin
      a1 := (after ->> 'k1')::numeric;
      a_at := (after ->> 'at')::timestamptz;
      a_id := (after ->> 'id')::uuid;
    exception when others then
      a1 := null;
    end;
  end if;
  return query
    with m as (
      select p.id, p.full_name, p.role, p.email, p.email_status::text as email_status, p.email_check, p.consent::text as consent,
        p.company_id, c.name as company_name, c.intent_score as company_intent_score, c.intent_reasons as company_intent_reasons,
        p.intent_score, p.intent_reasons, p.created_at, p.job_start_date,
        (case when v_intent then coalesce(p.intent_score, -1) else 0 end)::numeric as sk1,
        count(*) over () as n
      from public.contacts p
      left join public.companies c on c.id = p.company_id and c.workspace_id = ws
      where p.workspace_id = ws
        and (v_q is null
          or strpos(lower(coalesce(p.full_name, '')), v_q) > 0
          or strpos(lower(coalesce(p.email, '')), v_q) > 0
          or strpos(lower(coalesce(p.role, '')), v_q) > 0
          or strpos(lower(coalesce(c.name, '')), v_q) > 0)
        and (cardinality(v_roles) = 0 or lower(btrim(coalesce(p.role, ''))) = any(v_roles))
        and (cardinality(v_role_any) = 0 or exists (select 1 from unnest(v_role_any) w where strpos(lower(coalesce(p.role, '')), w) > 0))
        and (cardinality(v_seniority) = 0 or p.seniority = any(v_seniority))
        and (v_email is distinct from 'any' or p.email is not null)
        and (v_email is distinct from 'verified' or p.email_status = 'valid')
        and (not v_tir or (p.job_start_date is not null
          and (v_from is null or public.job_start_day(p.job_start_date) >= v_from)
          and (v_to is null or public.job_start_day(p.job_start_date) <= v_to)))
        and (v_near is null or public.geo_within(p.geo_lat, p.geo_lng, v_near))
    )
    select m.id, m.full_name, m.role, m.email, m.email_status, m.email_check, m.consent,
      m.company_id, m.company_name, m.company_intent_score, m.company_intent_reasons,
      m.intent_score, m.intent_reasons, m.created_at, m.job_start_date, m.sk1, m.n
    from m
    where a1 is null or (m.sk1, m.created_at, m.id) < (a1, a_at, a_id)
    order by m.sk1 desc, m.created_at desc, m.id desc
    limit greatest(1, least(coalesce(lim, 100), 500));
end;
$$;
revoke all on function public.contact_search(uuid, text, text, jsonb, integer, jsonb) from public, anon, authenticated;
grant execute on function public.contact_search(uuid, text, text, jsonb, integer, jsonb) to authenticated, service_role;

-- How many contacts each Time in role choice would show, with the other filters applied (contact_search's, without its page limit).
create or replace function public.contact_filter_counts(ws uuid, q text default null, f jsonb default '{}')
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_q text := nullif(lower(btrim(coalesce(q, ''))), '');
  v_f jsonb := case when jsonb_typeof(f) = 'object' then f else '{}'::jsonb end;
  v_roles text[];
  v_role_any text[];
  v_seniority text[];
  v_email text := v_f ->> 'has_email';
  v_near jsonb := case when jsonb_typeof(v_f -> 'near') = 'object' then v_f -> 'near' end;
  out jsonb;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select coalesce(array_agg(lower(btrim(x))), '{}') into v_roles
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'roles') = 'array' then v_f -> 'roles' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 100 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(lower(btrim(x))), '{}') into v_role_any
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'role_any') = 'array' then v_f -> 'role_any' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 20 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(x), '{}') into v_seniority
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'seniority') = 'array' then v_f -> 'seniority' else '[]'::jsonb end) as t(x)
    where x in ('owner', 'director', 'manager', 'staff');
  with m as (
    select public.job_start_day(p.job_start_date) as d
    from public.contacts p
    left join public.companies c on c.id = p.company_id and c.workspace_id = ws
    where p.workspace_id = ws and p.job_start_date is not null
      and (v_q is null
        or strpos(lower(coalesce(p.full_name, '')), v_q) > 0
        or strpos(lower(coalesce(p.email, '')), v_q) > 0
        or strpos(lower(coalesce(p.role, '')), v_q) > 0
        or strpos(lower(coalesce(c.name, '')), v_q) > 0)
      and (cardinality(v_roles) = 0 or lower(btrim(coalesce(p.role, ''))) = any(v_roles))
      and (cardinality(v_role_any) = 0 or exists (select 1 from unnest(v_role_any) w where strpos(lower(coalesce(p.role, '')), w) > 0))
      and (cardinality(v_seniority) = 0 or p.seniority = any(v_seniority))
      and (v_email is distinct from 'any' or p.email is not null)
      and (v_email is distinct from 'verified' or p.email_status = 'valid')
      and (v_near is null or public.geo_within(p.geo_lat, p.geo_lng, v_near))
  ),
  r as (select k, (select from_day from public.time_in_role_range(jsonb_build_object('preset', k))) as lo,
           (select to_day from public.time_in_role_range(jsonb_build_object('preset', k))) as hi
        from unnest(array['3m', '6m', '12m', '1-3y', '3y+']) k)
  select jsonb_build_object('time_in_role', coalesce(jsonb_object_agg(x.k, x.n) filter (where x.n > 0), '{}'::jsonb)) into out
  from (select r.k, (select count(*) from m where (r.lo is null or m.d >= r.lo) and (r.hi is null or m.d <= r.hi)) as n from r) x;
  return out;
end;
$$;
revoke all on function public.contact_filter_counts(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.contact_filter_counts(uuid, text, jsonb) to authenticated, service_role;

-- 3. The "New in role" signal -------------------------------------------------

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

select pg_temp.extend_check('public.company_signals', 'company_signals_kind_check', 'kind', array['new_in_role'], 18);

-- Keep in step with DEFAULT_STRENGTH in packages/leads/src/intent/kinds.ts.
select pg_temp.add_cases('public.intent_default_strength(text)'::regprocedure, 'case kind', '{"new_in_role": "0.75"}');

select pg_temp.add_to_array('public.save_intent_settings(uuid, jsonb, jsonb, text[], boolean)'::regprocedure, 'known text[] := array[', array['new_in_role']);

-- Keep in step with KIND_CATEGORY in packages/leads/src/intel/taxonomy.ts.
select pg_temp.add_cases('public.signal_category(text)'::regprocedure, 'case kind', '{"new_in_role": "''leadership''"}');

-- "Started as CTO in Oct 2026": the signal for a contact who started within 90 days (a year alone is too rough to say).
create or replace function public.contact_new_in_role_signal()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_day date := public.job_start_day(new.job_start_date);
  v_when text;
begin
  if new.company_id is null or v_day is null or new.job_start_date ~ '^[0-9]{4}$'
     or v_day > current_date or v_day < current_date - 90 then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.job_start_date is not distinct from old.job_start_date and new.company_id is not distinct from old.company_id then
    return new;
  end if;
  v_when := to_char(v_day, 'Mon YYYY');
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, reason, detail, strength, event_at, source, dedupe_key)
  values (
    new.workspace_id, new.company_id, new.id, 'new_in_role',
    left(case when nullif(btrim(new.role), '') is not null then 'Started as ' || btrim(new.role) || ' in ' || v_when else 'Started in a new role in ' || v_when end, 300),
    left(case when nullif(btrim(new.role), '') is not null then 'Started as ' || btrim(new.role) || ' in ' || v_when else 'Started in a new role in ' || v_when end, 200),
    jsonb_strip_nulls(jsonb_build_object('title', left(new.role, 120), 'job_start_date', new.job_start_date, 'seniority', new.seniority)),
    0.75, v_day::timestamptz, 'directory', 'role:' || new.id::text || ':' || new.job_start_date
  )
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists contacts_new_in_role on public.contacts;
create trigger contacts_new_in_role after insert or update of job_start_date, company_id, role on public.contacts
  for each row when (new.job_start_date is not null) execute function public.contact_new_in_role_signal();
