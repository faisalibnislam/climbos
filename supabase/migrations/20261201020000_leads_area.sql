-- Leads area: lists, pages and bulk actions that stay right past PostgREST's
-- 1,000-row cap, in fewer round trips (docs/code-audit.md WP2).
--
--  1. companies_matching(ws, f): the ids a Companies filter keeps. Internal:
--     the page, "select all matching" and list counts all use it, so they can
--     never disagree about which companies a filter means.
--  2. company_search(ws, f, sort, after, lim): one page of Companies with
--     people counts, the first three tools and the total, keyset-paged on
--     (sort key, created_at, id) so every row is reachable (A9, A19).
--  3. company_ids_matching(ws, f, lim): the ids behind "Select all N matching",
--     for bulk enrich.
--  4. add_companies_to_list(ws, list_name, ids, f): ticked or all matching
--     companies into a hand-picked list in one statement, with the real count
--     (A18).
--  5. lead_list_counts(ws, ranges): companies per list, hand-picked or saved
--     filter, in one call (A5).
--  6. contact_search(ws, q, sort, after, lim): one page of People (A9).
--  7. pipeline_board(ws, per_stage, closed_days, expand) and
--     pipeline_totals(ws, closed_days): the board's cards (newest per stage)
--     and its exact counts and values, open deals of any age plus won and
--     lost in the last closed_days days (A10).
--  8. delete_company(company, erase_people, suppress): one atomic call
--     instead of an erase_contact round trip per person (A7).
--  9. has_duplicates(ws, kind): a cheap yes or no for the Duplicates banner,
--     instead of the full trigram scan on every list view (A8).
--
-- Members only: each public function checks membership (editing ones check
-- can_edit_workspace) first, then reads as its owner.

-- ---------------------------------------------------------------------------
-- 1. The filter
-- ---------------------------------------------------------------------------

-- f: { q, category, city, min_score, has_email: any|verified, enriched: yes|no,
--      intent_lo, intent_hi, signal, list, saved_list, intent_ranges }.
-- saved_list: a list's id. A hand-picked list keeps its members; a saved
-- filter's own filters apply under the ones in f (f wins, as on the page),
-- with its intent tier read through intent_ranges ({ "hot": [lo, hi], ... },
-- from the app). Unknown or malformed values are ignored, the way the page
-- ignores them.
create function public.companies_matching(ws uuid, f jsonb)
returns setof uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_f jsonb := case when jsonb_typeof(f) = 'object' then f else '{}'::jsonb end;
  v_saved uuid;
  l record;
  v_tier jsonb;
  v_q text;
  v_category text;
  v_city text;
  v_min integer;
  v_email text;
  v_enriched text;
  v_lo integer;
  v_hi integer;
  v_signal text;
  v_list uuid;
begin
  if coalesce(v_f ->> 'saved_list', '') ~* uuid_re then
    v_saved := (v_f ->> 'saved_list')::uuid;
    select x.kind, x.filters into l from public.lead_lists x where x.id = v_saved and x.workspace_id = ws;
    if not found then
      -- A list that isn't there (deleted, or another workspace's) matches nothing.
      return;
    elsif l.kind = 'static' then
      v_f := v_f || jsonb_build_object('list', v_saved);
    else
      v_tier := v_f -> 'intent_ranges' -> (l.filters ->> 'intent');
      v_f := (case when jsonb_typeof(l.filters) = 'object' then l.filters else '{}'::jsonb end - 'intent' - 'list' - 'saved_list')
        || (case when jsonb_typeof(v_tier) = 'array' then jsonb_build_object('intent_lo', v_tier ->> 0, 'intent_hi', v_tier ->> 1) else '{}'::jsonb end)
        || v_f;
    end if;
  end if;
  v_q := nullif(lower(btrim(coalesce(v_f ->> 'q', ''))), '');
  v_category := nullif(lower(btrim(coalesce(v_f ->> 'category', ''))), '');
  v_city := nullif(lower(btrim(coalesce(v_f ->> 'city', ''))), '');
  v_min := case when coalesce(v_f ->> 'min_score', '') ~ '^\d{1,3}$' then least((v_f ->> 'min_score')::integer, 100) end;
  v_email := v_f ->> 'has_email';
  v_enriched := v_f ->> 'enriched';
  v_lo := case when coalesce(v_f ->> 'intent_lo', '') ~ '^\d{1,3}$' then (v_f ->> 'intent_lo')::integer end;
  v_hi := case when coalesce(v_f ->> 'intent_hi', '') ~ '^\d{1,3}$' then (v_f ->> 'intent_hi')::integer end;
  v_signal := nullif(btrim(coalesce(v_f ->> 'signal', '')), '');
  v_list := case when coalesce(v_f ->> 'list', '') ~* uuid_re then (v_f ->> 'list')::uuid end;
  return query
    select c.id
    from public.companies c
    where c.workspace_id = ws
      and (v_q is null or strpos(lower(c.name), v_q) > 0 or strpos(coalesce(c.domain, ''), v_q) > 0)
      and (v_category is null or strpos(lower(coalesce(c.category, '')), v_category) > 0)
      and (v_city is null or strpos(lower(coalesce(c.city, '')), v_city) > 0)
      and (v_min is null or c.fit_score >= v_min)
      and (v_enriched is null or v_enriched not in ('yes', 'no') or (v_enriched = 'yes') = (c.enriched_at is not null))
      and (v_email is distinct from 'any' or c.email is not null)
      and (v_email is distinct from 'verified' or exists (
        select 1 from public.contacts p where p.company_id = c.id and p.workspace_id = ws and p.email_status = 'valid'))
      and (v_lo is null or v_hi is null or (c.intent_score >= v_lo and c.intent_score < v_hi))
      and (v_signal is null or c.intent_kinds @> array[v_signal])
      and (v_list is null or exists (
        select 1 from public.lead_list_members m where m.list_id = v_list and m.company_id = c.id and m.workspace_id = ws));
end;
$$;

-- The default sort (best score, newest first) without a sort step.
create index companies_workspace_score_page_idx on public.companies (workspace_id, (coalesce(fit_score, -1)) desc, created_at desc, id desc);

-- ---------------------------------------------------------------------------
-- 2. A page of Companies
-- ---------------------------------------------------------------------------

-- sort: score (default) | intent | priority | new. after: the last row's
-- { k1, k2, at, id } from the previous page, or null for the first page.
create function public.company_search(ws uuid, f jsonb, sort text default 'score', after jsonb default null, lim integer default 100)
returns table (
  id uuid, name text, domain text, website text, city text, category text, email text, phone text,
  tools text[], enriched_at timestamptz, fit_score integer, intent_score smallint, intent_reasons jsonb, hiring jsonb,
  people bigint, created_at timestamptz, k1 numeric, k2 numeric, total bigint
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_sort text := case when sort in ('score', 'intent', 'priority', 'new') then sort else 'score' end;
  v_ids uuid[];
  v_total bigint;
  a1 numeric;
  a2 numeric;
  a_at timestamptz;
  a_id uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if after is not null then
    begin
      a1 := (after ->> 'k1')::numeric;
      a2 := (after ->> 'k2')::numeric;
      a_at := (after ->> 'at')::timestamptz;
      a_id := (after ->> 'id')::uuid;
    exception when others then
      a1 := null;
    end;
  end if;
  v_ids := array(select public.companies_matching(ws, f));
  v_total := cardinality(v_ids);
  return query
    with m as (
      select c.*,
        (case v_sort
          when 'score' then coalesce(c.fit_score, -1)
          when 'intent' then coalesce(c.intent_score, -1)
          when 'priority' then coalesce(c.intent_priority, -1)
          else 0 end)::numeric as sk1,
        (case v_sort when 'intent' then coalesce(c.fit_score, -1) else 0 end)::numeric as sk2
      from public.companies c
      where c.workspace_id = ws and c.id = any (v_ids)
    )
    select m.id, m.name, m.domain, m.website, m.city, m.category, m.email, m.phone,
      array(
        select t ->> 'name' from jsonb_array_elements(case when jsonb_typeof(m.tech) = 'array' then m.tech else '[]'::jsonb end) t
        where t ->> 'name' is not null limit 3
      ),
      m.enriched_at, m.fit_score, m.intent_score, m.intent_reasons, m.hiring,
      (select count(*) from public.contacts p where p.company_id = m.id and p.workspace_id = ws),
      m.created_at, m.sk1, m.sk2, v_total
    from m
    where a1 is null or (m.sk1, m.sk2, m.created_at, m.id) < (a1, a2, a_at, a_id)
    order by m.sk1 desc, m.sk2 desc, m.created_at desc, m.id desc
    limit greatest(1, least(coalesce(lim, 100), 500));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The ids behind "Select all N matching"
-- ---------------------------------------------------------------------------

create function public.company_ids_matching(ws uuid, f jsonb, lim integer default 5000)
returns uuid[]
language plpgsql stable security definer set search_path = ''
as $$
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return array(
    select c.id from public.companies c
    where c.workspace_id = ws and c.id in (select public.companies_matching(ws, f))
    order by coalesce(c.fit_score, -1) desc, c.created_at desc, c.id desc
    limit greatest(1, least(coalesce(lim, 5000), 20000))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Into a hand-picked list
-- ---------------------------------------------------------------------------

-- ids: the ticked companies; null means every company f matches. The list
-- is made when no list has that name; a saved filter's name is refused.
create function public.add_companies_to_list(ws uuid, list_name text, ids uuid[] default null, f jsonb default null)
returns table (list_id uuid, added bigint, total bigint)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_name text := left(btrim(coalesce(list_name, '')), 80);
  v_list public.lead_lists;
  v_added bigint;
  v_total bigint;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change lists.' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'Name the list.' using errcode = '22023';
  end if;
  select * into v_list from public.lead_lists l where l.workspace_id = ws and l.name = v_name for update;
  if v_list.id is not null and v_list.kind <> 'static' then
    raise exception 'That name belongs to a saved filter. Pick another name.' using errcode = '23505';
  end if;
  if v_list.id is null then
    insert into public.lead_lists (workspace_id, name, kind) values (ws, v_name, 'static') returning * into v_list;
  end if;
  with picked as (
    select c.id from public.companies c
    where c.workspace_id = ws
      and (case when ids is null then c.id in (select public.companies_matching(ws, coalesce(f, '{}'))) else c.id = any (ids) end)
  ),
  ins as (
    insert into public.lead_list_members (list_id, company_id, workspace_id)
    select v_list.id, p.id, ws from picked p
    on conflict (list_id, company_id) do nothing
    returning 1
  )
  select (select count(*) from ins), (select count(*) from picked) into v_added, v_total;
  return query select v_list.id, v_added, v_total;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Companies per list
-- ---------------------------------------------------------------------------

-- ranges: the intent tiers' score ranges from the app, { "hot": [lo, hi], ... },
-- so a saved filter on "Hot" counts with the same range the page uses.
create function public.lead_list_counts(ws uuid, ranges jsonb default '{}')
returns table (list_id uuid, companies bigint)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select x.id, (select count(*) from public.companies_matching(ws, jsonb_build_object('saved_list', x.id, 'intent_ranges', coalesce(ranges, '{}'))))
    from public.lead_lists x
    where x.workspace_id = ws;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. A page of People
-- ---------------------------------------------------------------------------

-- sort: new (default) | intent. q matches name, email, job title or company.
create function public.contact_search(ws uuid, q text default null, sort text default 'new', after jsonb default null, lim integer default 100)
returns table (
  id uuid, full_name text, role text, email text, email_status text, email_check jsonb, consent text,
  company_id uuid, company_name text, company_intent_score smallint, company_intent_reasons jsonb,
  intent_score smallint, intent_reasons jsonb, created_at timestamptz, k1 numeric, total bigint
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_q text := nullif(lower(btrim(coalesce(q, ''))), '');
  v_intent boolean := sort = 'intent';
  a1 numeric;
  a_at timestamptz;
  a_id uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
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
        p.intent_score, p.intent_reasons, p.created_at,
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
    )
    select m.id, m.full_name, m.role, m.email, m.email_status, m.email_check, m.consent,
      m.company_id, m.company_name, m.company_intent_score, m.company_intent_reasons,
      m.intent_score, m.intent_reasons, m.created_at, m.sk1, m.n
    from m
    where a1 is null or (m.sk1, m.created_at, m.id) < (a1, a_at, a_id)
    order by m.sk1 desc, m.created_at desc, m.id desc
    limit greatest(1, least(coalesce(lim, 100), 500));
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. The pipeline board
-- ---------------------------------------------------------------------------

-- Open deals of any age, and won or lost deals closed in the last
-- closed_days days. Cards: the per_stage most recently updated per stage
-- (expand: one stage that shows up to 2,000).
create function public.pipeline_board(ws uuid, per_stage integer default 50, closed_days integer default 90, expand text default null)
returns table (
  id uuid, title text, stage text, value_cents bigint, currency text, company_id uuid, company_name text,
  next_step text, created_at timestamptz, updated_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_per integer := greatest(1, least(coalesce(per_stage, 50), 500));
  v_days integer := greatest(1, least(coalesce(closed_days, 90), 3650));
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select d.id, d.title, d.stage::text, d.value_cents, d.currency, d.company_id, c.name, d.next_step, d.created_at, d.updated_at
    from (
      select x.*, row_number() over (partition by x.stage order by x.updated_at desc, x.id desc) as rn
      from public.deals x
      where x.workspace_id = ws
        and (x.stage::text not in ('won', 'lost') or coalesce(x.closed_at, x.updated_at) >= now() - make_interval(days => v_days))
    ) d
    left join public.companies c on c.id = d.company_id and c.workspace_id = ws
    where d.rn <= case when d.stage::text = expand then 2000 else v_per end
    order by d.stage, d.updated_at desc, d.id desc;
end;
$$;

create function public.pipeline_totals(ws uuid, closed_days integer default 90)
returns table (stage text, currency text, deals bigint, value_cents numeric)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_days integer := greatest(1, least(coalesce(closed_days, 90), 3650));
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select x.stage::text, x.currency, count(*), coalesce(sum(x.value_cents), 0)::numeric
    from public.deals x
    where x.workspace_id = ws
      and (x.stage::text not in ('won', 'lost') or coalesce(x.closed_at, x.updated_at) >= now() - make_interval(days => v_days))
    group by x.stage, x.currency;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Deleting a company
-- ---------------------------------------------------------------------------

-- Everything in one transaction: the domain onto the do-not-contact list
-- (suppress), every person at the company erased with erase_contact
-- (erase_people; otherwise they stay without a company), then the company.
-- Deals stay, without the company. Returns how many people were erased.
create function public.delete_company(company uuid, erase_people boolean default true, suppress boolean default false)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  c public.companies;
  p record;
  n integer := 0;
begin
  select * into c from public.companies x where x.id = company for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only owners and editors can delete companies.' using errcode = '42501';
  end if;
  if coalesce(suppress, false) and c.domain is not null then
    insert into public.suppressions (workspace_id, value, reason, created_by)
    values (c.workspace_id, c.domain, 'deleted', auth.uid())
    on conflict (workspace_id, value) do nothing;
  end if;
  if coalesce(erase_people, true) then
    for p in select x.id from public.contacts x where x.workspace_id = c.workspace_id and x.company_id = c.id order by x.id loop
      perform public.erase_contact(p.id, coalesce(suppress, false));
      n := n + 1;
    end loop;
  end if;
  delete from public.companies where id = c.id;
  perform public.write_audit(c.workspace_id, 'company.deleted', 'company', c.id::text, jsonb_build_object('people_erased', n));
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Are there duplicates?
-- ---------------------------------------------------------------------------

-- The exact-key half of duplicate_companies and duplicate_contacts (same
-- website, phone, name in the same place; same email, LinkedIn profile, name
-- at the same company), stopping at the first pair nobody dismissed. Similar
-- but not equal names are left to the Duplicates page's full scan.
create function public.has_duplicates(ws uuid, kind text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v boolean;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if kind = 'companies' then
    with c as materialized (
      select x.id, public.domain_root(x.domain) as droot, public.phone_key(x.phone) as ph,
        public.company_name_key(x.name) as nk,
        nullif(lower(btrim(x.city)), '') as city,
        nullif(upper(regexp_replace(coalesce(x.postcode, ''), '\s', '', 'g')), '') as pc
      from public.companies x
      where x.workspace_id = ws
    ),
    pairs as (
      select a.id as a, b.id as b from c a join c b on b.droot = a.droot and a.id < b.id
      where a.droot in (select c2.droot from c c2 where c2.droot is not null group by c2.droot having count(*) <= 10)
      union all
      select a.id, b.id from c a join c b on b.ph = a.ph and a.id < b.id
      where a.ph in (select c2.ph from c c2 where c2.ph is not null group by c2.ph having count(*) <= 5)
      union all
      select a.id, b.id from c a join c b on b.nk = a.nk and a.id < b.id
      where a.nk is not null
        and case
          when a.pc is not null and b.pc is not null then a.pc = b.pc
          when a.city is not null and b.city is not null then a.city = b.city
          else true
        end
        and (a.droot is null or b.droot is null or a.droot = b.droot)
    )
    select exists (
      select 1 from pairs p
      where not exists (
        select 1 from public.duplicate_dismissals d
        where d.workspace_id = ws and d.kind = 'companies' and d.a = p.a and d.b = p.b)
    ) into v;
  elsif kind = 'people' then
    with c as materialized (
      select x.id, nullif(lower(btrim(x.email)), '') as em, public.linkedin_key(x.linkedin_url) as li,
        public.person_name_key(x.full_name, x.first_name, x.last_name) as nm, x.company_id
      from public.contacts x
      where x.workspace_id = ws
    ),
    pairs as (
      select a.id as a, b.id as b from c a join c b on b.em = a.em and a.id < b.id
      where a.em in (select c2.em from c c2 where c2.em is not null group by c2.em having count(*) <= 10)
      union all
      select a.id, b.id from c a join c b on b.li = a.li and a.id < b.id
      where a.li in (select c2.li from c c2 where c2.li is not null group by c2.li having count(*) <= 10)
      union all
      select a.id, b.id from c a join c b on b.nm = a.nm and b.company_id = a.company_id and a.id < b.id
      where a.nm is not null and a.company_id is not null
    )
    select exists (
      select 1 from pairs p
      where not exists (
        select 1 from public.duplicate_dismissals d
        where d.workspace_id = ws and d.kind = 'people' and d.a = p.a and d.b = p.b)
    ) into v;
  else
    raise exception 'Unknown kind.' using errcode = '22023';
  end if;
  return coalesce(v, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

-- The filter itself is internal: the public functions call it as its owner.
revoke all on function public.companies_matching(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.companies_matching(uuid, jsonb) to service_role;

revoke all on function
  public.company_search(uuid, jsonb, text, jsonb, integer),
  public.company_ids_matching(uuid, jsonb, integer),
  public.add_companies_to_list(uuid, text, uuid[], jsonb),
  public.lead_list_counts(uuid, jsonb),
  public.contact_search(uuid, text, text, jsonb, integer),
  public.pipeline_board(uuid, integer, integer, text),
  public.pipeline_totals(uuid, integer),
  public.delete_company(uuid, boolean, boolean),
  public.has_duplicates(uuid, text)
  from public, anon, authenticated;
grant execute on function
  public.company_search(uuid, jsonb, text, jsonb, integer),
  public.company_ids_matching(uuid, jsonb, integer),
  public.add_companies_to_list(uuid, text, uuid[], jsonb),
  public.lead_list_counts(uuid, jsonb),
  public.contact_search(uuid, text, text, jsonb, integer),
  public.pipeline_board(uuid, integer, integer, text),
  public.pipeline_totals(uuid, integer),
  public.delete_company(uuid, boolean, boolean),
  public.has_duplicates(uuid, text)
  to authenticated, service_role;
