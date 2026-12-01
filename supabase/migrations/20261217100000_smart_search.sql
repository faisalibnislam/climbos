-- Smart search (docs/intelligence-reference.md "Search").
--
-- 1. Leads › People's search takes the chips smart search reads from plain
--    language, as a filter `f` beside the keywords (from 20261201020000_leads_area.sql):
--      roles      exact job titles (a "Title like" chip: the nearest titles by meaning), any case
--      role_any   words the job title contains (a "Title" chip: "CTO")
--      seniority  contacts.seniority values (owner, director, manager, staff)
--      has_email  'any' or 'verified'
-- 2. ⌘K's workspace search also finds signals, opportunities, tenders, lists and
--    topics (from 20261129200000_polish.sql), with the same signature and checks.

drop function if exists public.contact_search(uuid, text, text, jsonb, integer);

create function public.contact_search(ws uuid, q text default null, sort text default 'new', after jsonb default null, lim integer default 100, f jsonb default '{}')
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
  v_f jsonb := case when jsonb_typeof(f) = 'object' then f else '{}'::jsonb end;
  v_roles text[];
  v_role_any text[];
  v_seniority text[];
  v_email text := v_f ->> 'has_email';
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
        and (cardinality(v_roles) = 0 or lower(btrim(coalesce(p.role, ''))) = any(v_roles))
        and (cardinality(v_role_any) = 0 or exists (select 1 from unnest(v_role_any) w where strpos(lower(coalesce(p.role, '')), w) > 0))
        and (cardinality(v_seniority) = 0 or p.seniority = any(v_seniority))
        and (v_email is distinct from 'any' or p.email is not null)
        and (v_email is distinct from 'verified' or p.email_status = 'valid')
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
revoke all on function public.contact_search(uuid, text, text, jsonb, integer, jsonb) from public, anon, authenticated;
grant execute on function public.contact_search(uuid, text, text, jsonb, integer, jsonb) to authenticated, service_role;

create or replace function public.search_workspace(ws uuid, q text, per_kind integer default 5)
returns table (kind text, id uuid, title text, subtitle text, parent_id uuid, rank integer)
language plpgsql stable security definer set search_path = ''
as $$
declare
  term text := btrim(coalesce(q, ''));
  pat text;
  pre text;
  n integer := least(greatest(coalesce(per_kind, 5), 1), 20);
begin
  if not public.is_workspace_member(ws) then
    return;
  end if;
  if char_length(term) < 1 or char_length(term) > 100 then
    return;
  end if;
  -- Treat %, _ and \ in what was typed as plain characters.
  term := replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_');
  pat := '%' || term || '%';
  pre := term || '%';

  return query
  (select 'company'::text, c.id, c.name, coalesce(c.domain, c.city, c.category), null::uuid,
          case when c.name ilike pre then 0 else 1 end
     from public.companies c
    where c.workspace_id = ws and (c.name ilike pat or c.domain ilike pat or c.email ilike pat)
    order by 6, c.updated_at desc limit n)
  union all
  (select 'contact', p.id, coalesce(nullif(p.full_name, ''), p.email, 'Unnamed contact'), coalesce(p.email, p.role), p.company_id,
          case when p.full_name ilike pre or p.email ilike pre then 0 else 1 end
     from public.contacts p
    where p.workspace_id = ws and (p.full_name ilike pat or p.email ilike pat or p.role ilike pat)
    order by 6, p.updated_at desc limit n)
  union all
  (select 'signal', s.id, s.title, c.name, s.company_id,
          case when s.title ilike pre or c.name ilike pre then 0 else 1 end
     from public.company_signals s
     left join public.companies c on c.id = s.company_id
    where s.workspace_id = ws and (s.title ilike pat or c.name ilike pat)
    order by 6, s.detected_at desc limit n)
  union all
  (select 'opportunity', o.id, o.problem, c.name, o.company_id,
          case when o.problem ilike pre or c.name ilike pre then 0 else 1 end
     from public.opportunities o
     join public.companies c on c.id = o.company_id
    where o.workspace_id = ws and o.status in ('new', 'saved', 'reviewed') and (o.problem ilike pat or c.name ilike pat)
    order by 6, o.last_updated_at desc limit n)
  union all
  (select 'tender', t.id, t.title, t.buyer, x.company_id,
          case when t.title ilike pre or t.buyer ilike pre then 0 else 1 end
     from public.tender_matches x
     join public.tenders t on t.id = x.tender_id
    where x.workspace_id = ws and (t.title ilike pat or t.buyer ilike pat)
    order by 6, x.matched_at desc limit n)
  union all
  (select 'list', l.id, l.name, l.kind, null::uuid,
          case when l.name ilike pre then 0 else 1 end
     from public.lead_lists l
    where l.workspace_id = ws and l.name ilike pat
    order by 6, l.updated_at desc limit n)
  union all
  (select 'topic', t.id, t.name, t.kind, t.parent_id,
          case when t.name ilike pre then 0 else 1 end
     from public.intent_topics t
    where (t.workspace_id = ws or t.workspace_id is null) and t.archived_at is null and t.name ilike pat
    order by 6, t.name limit n)
  union all
  (select 'deal', d.id, d.title, d.stage::text, d.company_id,
          case when d.title ilike pre then 0 else 1 end
     from public.deals d
    where d.workspace_id = ws and d.title ilike pat
    order by 6, d.updated_at desc limit n)
  union all
  (select 'partner', r.id, r.name, coalesce(r.niche, r.email, r.kind::text), null::uuid,
          case when r.name ilike pre then 0 else 1 end
     from public.partners r
    where r.workspace_id = ws and (r.name ilike pat or r.email ilike pat or r.niche ilike pat)
    order by 6, r.updated_at desc limit n)
  union all
  (select 'journey', j.id, j.name, j.status::text, null::uuid,
          case when j.name ilike pre then 0 else 1 end
     from public.journeys j
    where j.workspace_id = ws and j.name ilike pat
    order by 6, j.updated_at desc limit n)
  union all
  (select 'content', i.id, i.title, i.status::text, null::uuid,
          case when i.title ilike pre then 0 else 1 end
     from public.content_items i
    where i.workspace_id = ws and i.title ilike pat
    order by 6, i.updated_at desc limit n)
  union all
  (select 'page', l.id, l.title, '/' || l.slug, null::uuid,
          case when l.title ilike pre or l.slug ilike pre then 0 else 1 end
     from public.landing_pages l
    where l.workspace_id = ws and (l.title ilike pat or l.slug ilike pat)
    order by 6, l.updated_at desc limit n)
  union all
  (select 'experiment', e.id, e.name, e.metric_name, null::uuid,
          case when e.name ilike pre then 0 else 1 end
     from public.experiments e
    where e.workspace_id = ws and (e.name ilike pat or e.hypothesis ilike pat)
    order by 6, e.updated_at desc limit n)
  union all
  (select 'plan_item', t.id, t.title, t.module, null::uuid,
          case when t.title ilike pre then 0 else 1 end
     from public.plan_items t
    where t.workspace_id = ws and t.title ilike pat
    order by 6, t.rank limit n);
end;
$$;
revoke all on function public.search_workspace(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.search_workspace(uuid, text, integer) to authenticated, service_role;
