-- Performance: set-based writes and grouped reads, so pages and actions make
-- one round trip instead of one per row, and nothing is silently cut at the
-- API's 1,000-row cap.
--
--  1. import_leads(): a CSV import in one call. Companies are resolved once
--     per domain (or name), rows go in with ON CONFLICT DO NOTHING, and the
--     import is recorded in lead_imports. lead_import_batches holds a file
--     for the worker (leads_import job) when WORKER_ENABLED=true.
--  2. apply_fit_scores(): writes many companies' scores in one UPDATE.
--  3. shell_context(): the sidebar's admin role, claim check and
--     notifications in one call.
--  4. Grouped counts: outreach_batch_counts(), journey_enrollment_counts(),
--     landing_pages_overview() (with has_changes worked out here, so the
--     list doesn't download every Puck document).
--  5. fact_totals(): daily facts for just the window a page shows, as one
--     JSON value (no paging, no row cap).
--  6. Small helpers: workspace_member_profiles(), contacts_by_email() (hits
--     the lower(email) index), add_companies().
--  7. Job kinds for work that is too long for a page request:
--     leads_import, rescore_companies, commerce_sync, livoform_import.
--
-- Everything here is SECURITY INVOKER: row-level security and the existing
-- policies decide what each caller can read and write. No policy changes.

-- ---------------------------------------------------------------------------
-- 1. CSV import
-- ---------------------------------------------------------------------------

-- Parses the people rows the web app sends (already mapped and checked by
-- @climbos/leads mapPeople). key is how the person's company is matched:
-- by domain when there is one, otherwise by name.
create function public.import_people_rows(rows jsonb)
returns table (
  ord integer, full_name text, email text, phone text, role text, linkedin_url text,
  company text, company_domain text, key text, consent public.consent_basis, consent_source text
)
language sql immutable set search_path = ''
as $$
  select
    e.ord::integer,
    left(nullif(btrim(e.v ->> 'full_name'), ''), 200),
    lower(nullif(btrim(e.v ->> 'email'), '')),
    left(nullif(btrim(e.v ->> 'phone'), ''), 60),
    left(nullif(btrim(e.v ->> 'role'), ''), 120),
    left(nullif(btrim(e.v ->> 'linkedin_url'), ''), 300),
    left(nullif(btrim(e.v ->> 'company'), ''), 200),
    d.domain,
    case
      when d.domain is not null then 'd:' || d.domain
      when nullif(btrim(e.v ->> 'company'), '') is not null then 'n:' || lower(left(btrim(e.v ->> 'company'), 200))
    end,
    case when e.v ->> 'consent' in ('opted_in', 'legitimate_interest', 'customer')
      then (e.v ->> 'consent')::public.consent_basis else 'none'::public.consent_basis end,
    left(nullif(btrim(e.v ->> 'consent_source'), ''), 300)
  from jsonb_array_elements(rows) with ordinality as e(v, ord),
    lateral (select case when lower(btrim(e.v ->> 'company_domain')) ~ '^[a-z0-9.-]+\.[a-z]{2,}$'
      then lower(btrim(e.v ->> 'company_domain')) end as domain) d
$$;

-- Imports mapped CSV rows in one transaction and records the import.
--   kind:         'companies' or 'people'
--   rows:         companies { name, website, domain, email, phone, address, city, postcode,
--                 country, category, notes } or people { full_name, email, phone, role,
--                 linkedin_url, company, company_domain, consent, consent_source }
--   contact_kind: what imported people are ('business' or 'consumer')
--   attested:     the importer confirmed the consent the file states. Consumers can only
--                 be imported with it, since they may only be contacted with consent.
--   pre_skipped:  rows the web app already skipped ({ line, reason }), for the record
-- People get consent only when the file states it (otherwise 'none'), with where it
-- came from and when. Returns { added, with_consent, skipped: [{ line, reason }] }.
create function public.import_leads(
  ws uuid,
  kind text,
  rows jsonb,
  contact_kind text default 'business',
  attested boolean default false,
  filename text default null,
  mapping jsonb default '{}',
  rows_total integer default null,
  pre_skipped jsonb default '[]'
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_source jsonb := jsonb_build_object('kind', 'csv', 'filename', left(filename, 200));
  v_uid uuid := (select auth.uid());
  v_now timestamptz := now();
  v_added integer := 0;
  v_consent integer := 0;
  v_skipped jsonb := '[]';
  v_all jsonb;
  v_stored jsonb;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change leads. Ask an owner or editor.' using errcode = '42501';
  end if;
  if kind is null or kind not in ('companies', 'people') then
    raise exception 'Choose companies or people.' using errcode = '22023';
  end if;
  if contact_kind is null or contact_kind not in ('business', 'consumer') then
    raise exception 'People are either business contacts or consumers.' using errcode = '22023';
  end if;
  if rows is null or jsonb_typeof(rows) <> 'array' then
    raise exception 'The rows are not valid.' using errcode = '22023';
  end if;
  if jsonb_array_length(rows) > 5000 then
    raise exception 'Import at most 5,000 rows at a time.' using errcode = '22023';
  end if;
  if kind = 'people' and contact_kind = 'consumer' and not coalesce(attested, false) then
    raise exception 'Confirm that these people agreed to hear from you before importing consumers.' using errcode = '22023';
  end if;
  pre_skipped := case when jsonb_typeof(pre_skipped) = 'array' then pre_skipped else '[]' end;

  if kind = 'companies' then
    with input as (
      select
        e.ord::integer as ord,
        nullif(btrim(e.v ->> 'name'), '') as name,
        left(nullif(btrim(e.v ->> 'website'), ''), 300) as website,
        case when lower(btrim(e.v ->> 'domain')) ~ '^[a-z0-9.-]+\.[a-z]{2,}$' then lower(btrim(e.v ->> 'domain')) end as domain,
        lower(left(nullif(btrim(e.v ->> 'email'), ''), 300)) as email,
        left(nullif(btrim(e.v ->> 'phone'), ''), 300) as phone,
        left(nullif(btrim(e.v ->> 'address'), ''), 300) as address,
        left(nullif(btrim(e.v ->> 'city'), ''), 300) as city,
        left(nullif(btrim(e.v ->> 'postcode'), ''), 300) as postcode,
        left(nullif(btrim(e.v ->> 'country'), ''), 300) as country,
        left(nullif(btrim(e.v ->> 'category'), ''), 300) as category,
        left(nullif(btrim(e.v ->> 'notes'), ''), 2000) as notes
      from jsonb_array_elements(rows) with ordinality as e(v, ord)
    ),
    checked as (
      select i.*,
        case
          when i.name is null or char_length(i.name) > 200 then 'A row has no company name.'
          when i.domain is not null and exists (
            select 1 from public.companies c where c.workspace_id = ws and c.domain = i.domain
          ) then i.name || ': already in your leads.'
          when i.domain is not null and row_number() over (partition by i.domain order by i.ord) > 1
            then i.name || ': listed twice in this file.'
        end as problem
      from input i
    ),
    ins as (
      insert into public.companies (workspace_id, name, website, domain, email, phone, address, city, postcode, country, category, notes, source, created_by)
      select ws, c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.notes, v_source, v_uid
      from checked c
      where c.problem is null
      order by c.ord
      on conflict (workspace_id, domain) where domain is not null do nothing
      returning domain
    )
    select
      (select count(*) from ins),
      coalesce((
        select jsonb_agg(jsonb_build_object('line', 0, 'reason', coalesce(c.problem, c.name || ': already in your leads.')) order by c.ord)
        from checked c
        where c.problem is not null
           or (c.domain is not null and not exists (select 1 from ins where ins.domain = c.domain))
      ), '[]')
    into v_added, v_skipped;
  else
    -- Each company the file names, once: matched by domain (or by name when there is
    -- no domain), and created when it isn't in the workspace yet.
    insert into public.companies (workspace_id, name, domain, website, source, created_by)
    select ws, left(coalesce(k.company, k.company_domain), 200), k.company_domain,
      case when k.company_domain is not null then 'https://' || k.company_domain end, v_source, v_uid
    from (
      select distinct on (p.key) p.key, p.company, p.company_domain
      from public.import_people_rows(rows) p
      where p.key is not null
      order by p.key, p.ord
    ) k
    where not exists (
      select 1 from public.companies c
      where c.workspace_id = ws
        and ((k.company_domain is not null and c.domain = k.company_domain)
          or (k.company_domain is null and lower(c.name) = lower(k.company)))
    )
    on conflict (workspace_id, domain) where domain is not null do nothing;

    with input as (
      select * from public.import_people_rows(rows)
    ),
    company_ids as (
      select distinct on (x.key) x.key, x.id
      from (
        select 'd:' || c.domain as key, c.id, c.created_at
        from public.companies c
        where c.workspace_id = ws and c.domain in (select i.company_domain from input i where i.company_domain is not null)
        union all
        select 'n:' || lower(c.name), c.id, c.created_at
        from public.companies c
        where c.workspace_id = ws and lower(c.name) in (select lower(i.company) from input i where i.company_domain is null and i.company is not null)
      ) x
      order by x.key, x.created_at, x.id
    ),
    checked as (
      select i.*, ci.id as company_id,
        case
          when i.email is not null and exists (
            select 1 from public.contacts c where c.workspace_id = ws and lower(c.email) = i.email
          ) then i.email || ': already in your leads.'
          when i.email is not null and row_number() over (partition by i.email order by i.ord) > 1
            then i.email || ': listed twice in this file.'
        end as problem
      from input i
      left join company_ids ci on ci.key = i.key
    ),
    ins as (
      insert into public.contacts (
        workspace_id, company_id, full_name, email, email_status, phone, role, linkedin_url, kind,
        consent, consent_source, consent_at, source, enrichment, created_by
      )
      select ws, c.company_id, c.full_name, c.email, case when c.email is not null then 'unverified' end, c.phone, c.role,
        case when c.linkedin_url ~ '^https://www\.linkedin\.com/in/' then c.linkedin_url end,
        contact_kind,
        c.consent,
        case when c.consent <> 'none' then coalesce(c.consent_source, 'CSV import' || coalesce(': ' || left(filename, 200), '')) end,
        case when c.consent <> 'none' then v_now end,
        v_source,
        jsonb_build_object('full_name', jsonb_build_object('source', 'csv', 'at', v_now, 'cost_credits', 0)),
        v_uid
      from checked c
      where c.problem is null
      order by c.ord
      on conflict (workspace_id, lower(email)) where email is not null do nothing
      returning email, consent
    )
    select
      (select count(*) from ins),
      (select count(*) from ins where ins.consent <> 'none'),
      coalesce((
        select jsonb_agg(jsonb_build_object('line', 0, 'reason', coalesce(c.problem, c.email || ': already in your leads.')) order by c.ord)
        from checked c
        where c.problem is not null
           or (c.email is not null and not exists (select 1 from ins where ins.email = c.email))
      ), '[]')
    into v_added, v_consent, v_skipped;
  end if;

  -- The record keeps the first 200 skipped rows, within the column's 20 KB limit.
  v_all := pre_skipped || v_skipped;
  select coalesce(jsonb_agg(t.x order by t.o), '[]') into v_stored
  from jsonb_array_elements(v_all) with ordinality as t(x, o) where t.o <= 200;
  while octet_length(v_stored::text) > 20000 loop
    select coalesce(jsonb_agg(t.x order by t.o), '[]') into v_stored
    from jsonb_array_elements(v_stored) with ordinality as t(x, o) where t.o <= (jsonb_array_length(v_stored) * 3) / 4;
  end loop;

  insert into public.lead_imports (workspace_id, kind, filename, mapping, rows_total, rows_added, rows_skipped, rows_with_consent, skipped)
  values (
    ws, kind, left(filename, 200),
    case when jsonb_typeof(mapping) = 'object' then mapping else '{}' end,
    greatest(coalesce(rows_total, jsonb_array_length(rows) + jsonb_array_length(pre_skipped)), 0),
    v_added, jsonb_array_length(v_all), v_consent, v_stored
  );

  return jsonb_build_object('added', v_added, 'with_consent', v_consent, 'skipped', v_skipped);
end;
$$;

-- A mapped file waiting for the worker (leads_import job). Only the person who
-- uploaded it can see it; import_lead_batch() deletes it once it has run.
create table public.lead_import_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('companies', 'people')),
  contact_kind text not null default 'business' check (contact_kind in ('business', 'consumer')),
  attested boolean not null default false,
  filename text check (char_length(filename) <= 200),
  mapping jsonb not null default '{}' check (jsonb_typeof(mapping) = 'object'),
  data jsonb not null check (jsonb_typeof(data) = 'array' and jsonb_array_length(data) <= 5000),
  pre_skipped jsonb not null default '[]' check (jsonb_typeof(pre_skipped) = 'array'),
  rows_total integer not null default 0 check (rows_total >= 0),
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index lead_import_batches_workspace_idx on public.lead_import_batches (workspace_id, created_at);

alter table public.lead_import_batches enable row level security;
create policy lead_import_batches_insert on public.lead_import_batches for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and created_by = (select auth.uid()));
create policy lead_import_batches_select on public.lead_import_batches for select to authenticated
  using (created_by = (select auth.uid()) and public.is_workspace_member(workspace_id));
create policy lead_import_batches_delete on public.lead_import_batches for delete to authenticated
  using (created_by = (select auth.uid()) and public.is_workspace_member(workspace_id));

-- Runs a waiting batch through import_leads() and removes it, in one transaction,
-- so a retried job can't import the same file twice.
create function public.import_lead_batch(ws uuid, batch uuid)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  b public.lead_import_batches;
begin
  -- Taking the row out first claims it: a second run finds nothing, and if the
  -- import fails the transaction puts it back.
  delete from public.lead_import_batches where id = batch and workspace_id = ws returning * into b;
  if b.id is null then
    raise exception 'This import has already run or was removed.' using errcode = 'P0002';
  end if;
  return public.import_leads(b.workspace_id, b.kind, b.data, b.contact_kind, b.attested, b.filename, b.mapping, b.rows_total, b.pre_skipped);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Scores, written in one statement
-- ---------------------------------------------------------------------------

-- scores: [{ id, score (0-100), reasons: [] }], at most 5,000. Returns how many changed.
create function public.apply_fit_scores(ws uuid, scores jsonb)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  n integer;
begin
  if scores is null or jsonb_typeof(scores) <> 'array' or jsonb_array_length(scores) > 5000 then
    raise exception 'Send at most 5,000 scores at a time.' using errcode = '22023';
  end if;
  with s as (
    select x.id, greatest(0, least(100, x.score)) as score,
      case when jsonb_typeof(x.reasons) = 'array' then x.reasons else '[]' end as reasons
    from jsonb_to_recordset(scores) as x(id uuid, score integer, reasons jsonb)
    where x.id is not null and x.score is not null
  ),
  u as (
    update public.companies c
    set fit_score = s.score, score_reasons = s.reasons, scored_at = now()
    from s
    where c.id = s.id and c.workspace_id = ws
    returning 1
  )
  select count(*)::integer into n from u;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The sidebar in one call
-- ---------------------------------------------------------------------------

-- { admin_role, can_claim_admin, notifications: [the caller's newest in the
-- workspace], unread }. Takes the workspace's slug so the sidebar can ask in
-- parallel with loading the workspace list; a workspace the caller isn't a
-- member of has no notifications here.
create function public.shell_context(ws_slug text, max_items integer default 10)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with w as (
    select x.id from public.workspaces x where x.slug = ws_slug and public.is_workspace_member(x.id)
  )
  select jsonb_build_object(
    'admin_role', public.platform_admin_role(),
    'can_claim_admin', public.can_claim_first_admin(),
    'notifications', coalesce((
      select jsonb_agg(to_jsonb(n) order by n.created_at desc, n.id)
      from (
        select x.id, x.workspace_id, x.kind, x.title, x.body, x.link, x.read_at, x.created_at
        from public.notifications x
        where x.workspace_id = (select w.id from w) and x.user_id = (select auth.uid())
        order by x.created_at desc, x.id
        limit least(greatest(coalesce(max_items, 10), 1), 50)
      ) n
    ), '[]'),
    'unread', (
      select count(*) from public.notifications x
      where x.workspace_id = (select w.id from w) and x.user_id = (select auth.uid()) and x.read_at is null
    )
  )
$$;

-- ---------------------------------------------------------------------------
-- 4. Grouped counts
-- ---------------------------------------------------------------------------

-- People, emailed and replied for the workspace's newest batches (the ones the
-- Outreach page lists), so the page can ask at the same time as it loads them.
create function public.outreach_batch_counts(ws uuid, max_batches integer default 50)
returns table (batch_id uuid, people integer, emailed integer, replied integer)
language sql stable security invoker set search_path = ''
as $$
  select i.batch_id,
    count(*)::integer,
    (count(*) filter (where i.status not in ('queued', 'pushed', 'skipped')))::integer,
    (count(*) filter (where i.status = 'replied'))::integer
  from public.outreach_items i
  where i.workspace_id = ws
    and i.batch_id in (
      select b.id from public.outreach_batches b
      where b.workspace_id = ws
      order by b.created_at desc
      limit least(greatest(coalesce(max_batches, 50), 1), 500)
    )
  group by i.batch_id
$$;

-- Active and total people per journey.
create function public.journey_enrollment_counts(ws uuid)
returns table (journey_id uuid, active integer, total integer)
language sql stable security invoker set search_path = ''
as $$
  select e.journey_id, (count(*) filter (where e.state = 'active'))::integer, count(*)::integer
  from public.journey_enrollments e
  where e.workspace_id = ws
  group by e.journey_id
$$;

-- The landing pages list: no Puck documents, just whether the draft differs
-- from what is live (same test as pageState() in the web app), and views and
-- responses since a date.
create function public.landing_pages_overview(ws uuid, since date)
returns table (
  id uuid, slug text, title text, status public.page_status, theme_color text, publish_approval_id uuid,
  updated_at timestamptz, has_changes boolean, views integer, responses integer
)
language sql stable security invoker set search_path = ''
as $$
  select p.id, p.slug, p.title, p.status, p.theme_color, p.publish_approval_id, p.updated_at,
    p.status = 'published' and (
      p.data is distinct from p.published_data
      or p.title is distinct from (p.published_seo ->> 'title')
      or p.seo_title is distinct from (p.published_seo ->> 'seo_title')
      or p.seo_description is distinct from (p.published_seo ->> 'seo_description')
      or p.theme_color is distinct from (p.published_seo ->> 'theme_color')
    ),
    coalesce((select sum(v.views) from public.page_views v where v.page_id = p.id and v.day >= since), 0)::integer,
    (select count(*) from public.page_submissions s where s.page_id = p.id and s.created_at >= since)::integer
  from public.landing_pages p
  where p.workspace_id = ws
  order by p.updated_at desc
$$;

-- ---------------------------------------------------------------------------
-- 5. Daily facts for a window, in one value
-- ---------------------------------------------------------------------------

-- Facts from since to until (both inclusive; until null = no end), plus
-- long_metrics from long_since (for 12-month numbers such as LTV). Totals only
-- unless with_dimensions. Returns [[date, metric, dimension, source, value], ...]
-- ordered by date and metric. daily_facts has one row per day, metric,
-- dimension and source, so these are the stored daily totals.
create function public.fact_totals(
  ws uuid,
  since date,
  until date default null,
  long_since date default null,
  long_metrics text[] default null,
  with_dimensions boolean default false
)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(f.date, f.metric, f.dimension, f.source, f.value) order by f.date, f.metric, f.dimension, f.source), '[]')
  from public.daily_facts f
  where f.workspace_id = ws
    and f.date >= least(since, coalesce(long_since, since))
    and (until is null or f.date <= until)
    and (coalesce(with_dimensions, false) or f.dimension = '')
    and (f.date >= since or (long_since is not null and f.metric = any(coalesce(long_metrics, '{}'::text[]))))
$$;

-- ---------------------------------------------------------------------------
-- 6. Small helpers
-- ---------------------------------------------------------------------------

-- The members of a workspace with their names (for pickers).
create function public.workspace_member_profiles(ws uuid)
returns table (id uuid, email text, full_name text)
language sql stable security invoker set search_path = ''
as $$
  select p.id, p.email, p.full_name
  from public.workspace_members m
  join public.profiles p on p.id = m.user_id
  where m.workspace_id = ws
  order by p.email
$$;

-- { lower(email): contact id } for these addresses, through the lower(email) index.
create function public.contacts_by_email(ws uuid, emails text[])
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select coalesce(jsonb_object_agg(lower(c.email), c.id), '{}')
  from public.contacts c
  where c.workspace_id = ws
    and c.email is not null
    and lower(c.email) = any(array(select lower(btrim(e)) from unnest(emails[1:10000]) e))
$$;

-- Saves companies picked from a search in one statement, skipping ones already
-- saved (same domain). Returns how many were added.
create function public.add_companies(ws uuid, rows jsonb)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  n integer;
begin
  if rows is null or jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 500 then
    raise exception 'Add at most 500 companies at a time.' using errcode = '22023';
  end if;
  with ins as (
    insert into public.companies (workspace_id, name, domain, website, phone, email, address, city, postcode, country, category, lat, lon, source, created_by)
    select ws, left(btrim(e.v ->> 'name'), 200),
      case when lower(e.v ->> 'domain') ~ '^[a-z0-9.-]+\.[a-z]{2,}$' then lower(e.v ->> 'domain') end,
      e.v ->> 'website', e.v ->> 'phone', e.v ->> 'email', e.v ->> 'address', e.v ->> 'city', e.v ->> 'postcode',
      e.v ->> 'country', e.v ->> 'category',
      case when jsonb_typeof(e.v -> 'lat') = 'number' then (e.v ->> 'lat')::double precision end,
      case when jsonb_typeof(e.v -> 'lon') = 'number' then (e.v ->> 'lon')::double precision end,
      case when jsonb_typeof(e.v -> 'source') = 'object' then e.v -> 'source' else '{"kind":"manual"}'::jsonb end,
      (select auth.uid())
    from jsonb_array_elements(rows) with ordinality as e(v, ord)
    where nullif(btrim(e.v ->> 'name'), '') is not null
    order by e.ord
    on conflict (workspace_id, domain) where domain is not null do nothing
    returning 1
  )
  select count(*)::integer into n from ins;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Job kinds
-- ---------------------------------------------------------------------------
--   leads_import:      { batch_id }        a lead_import_batches row
--   rescore_companies: { company_ids? }    all companies when omitted
--   commerce_sync:     { connection_id }
--   livoform_import:   { }
-- Other migrations change these two lists too, so both are extended in place
-- (the kinds already allowed stay) rather than restated here.

do $$
declare
  extra text[] := array['leads_import', 'rescore_companies', 'commerce_sync', 'livoform_import'];
  kinds text[];
  def text;
  patched text;
begin
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(pg_catalog.pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g'))[1] as k
    from pg_catalog.pg_constraint c
    where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass
    union
    select unnest(extra)
  ) x;
  alter table public.job_requests drop constraint job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);

  def := pg_catalog.pg_get_functiondef('public.enqueue_job(uuid, text, jsonb)'::regprocedure);
  if position('''leads_import''' in def) > 0 then
    return;
  end if;
  patched := regexp_replace(def, '(kind not in \()([^)]*)(\))', '\1\2, ''leads_import'', ''rescore_companies'', ''commerce_sync'', ''livoform_import''\3');
  if patched = def then
    raise exception 'enqueue_job() no longer lists its kinds as "kind not in (...)"; update this migration.';
  end if;
  execute patched;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.lead_import_batches from anon, authenticated;
grant select, insert, delete on public.lead_import_batches to authenticated;
grant all on public.lead_import_batches to service_role;

revoke all on function
  public.import_people_rows(jsonb),
  public.import_leads(uuid, text, jsonb, text, boolean, text, jsonb, integer, jsonb),
  public.import_lead_batch(uuid, uuid),
  public.apply_fit_scores(uuid, jsonb),
  public.shell_context(text, integer),
  public.outreach_batch_counts(uuid, integer),
  public.journey_enrollment_counts(uuid),
  public.landing_pages_overview(uuid, date),
  public.fact_totals(uuid, date, date, date, text[], boolean),
  public.workspace_member_profiles(uuid),
  public.contacts_by_email(uuid, text[]),
  public.add_companies(uuid, jsonb)
from public, anon;
grant execute on function
  public.import_people_rows(jsonb),
  public.import_leads(uuid, text, jsonb, text, boolean, text, jsonb, integer, jsonb),
  public.import_lead_batch(uuid, uuid),
  public.apply_fit_scores(uuid, jsonb),
  public.shell_context(text, integer),
  public.outreach_batch_counts(uuid, integer),
  public.journey_enrollment_counts(uuid),
  public.landing_pages_overview(uuid, date),
  public.fact_totals(uuid, date, date, date, text[], boolean),
  public.workspace_member_profiles(uuid),
  public.contacts_by_email(uuid, text[]),
  public.add_companies(uuid, jsonb)
to authenticated, service_role;
