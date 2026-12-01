-- Leads › Tenders (intelligence step 2): the open tenders matched to the
-- workspace, read as the signed-in person (security invoker: row-level
-- security on tender_matches and tenders decides what they see).
-- f: { q (title or buyer), source, status (new | saved | dismissed; default: not dismissed),
--      open ('true' (default): open or planned with the deadline not passed; 'false': all),
--      tracked ('true': only tenders published by a company the workspace tracks) }.
-- sort: deadline (soonest first, default) | score | newest. Returns the page and the total.
create function public.tender_search(ws uuid, f jsonb default '{}', sort text default 'deadline', lim integer default 50, off integer default 0)
returns table (tender_id uuid, source text, notice_id text, title text, buyer text, country text, location text, cpv text[], naics text[],
  categories text[], procedure text, notice_type text, budget_amount numeric, budget_max numeric, budget_currency text,
  published_at timestamptz, deadline_at timestamptz, tender_status text, url text, score real, terms text[], reason text,
  company_id uuid, company_name text, status text, matched_at timestamptz, total bigint)
language sql stable security invoker set search_path = ''
as $$
  with m as (
    select t.*, x.score, x.terms, x.reason, x.company_id, c.name as company_name, x.status as match_status, x.matched_at
    from public.tender_matches x
    join public.tenders t on t.id = x.tender_id
    left join public.companies c on c.id = x.company_id
    where x.workspace_id = ws
      and (case when nullif(f ->> 'status', '') is null then x.status <> 'dismissed' else x.status = f ->> 'status' end)
      and (nullif(f ->> 'source', '') is null or t.source = f ->> 'source')
      and (coalesce(f ->> 'open', 'true') <> 'true' or (t.status in ('open', 'planned') and (t.deadline_at is null or t.deadline_at >= now() - interval '1 day')))
      and (coalesce(f ->> 'tracked', '') <> 'true' or x.company_id is not null)
      and (nullif(f ->> 'q', '') is null or t.title ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%'
           or t.buyer ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%')
  )
  select m.id, m.source, m.notice_id, m.title, m.buyer, m.country, m.location, m.cpv, m.naics, m.categories, m.procedure, m.notice_type,
    m.budget_amount, m.budget_max, m.budget_currency, m.published_at, m.deadline_at, m.status, m.url, m.score, m.terms, m.reason,
    m.company_id, m.company_name, m.match_status, m.matched_at, count(*) over () as total
  from m
  order by
    case when sort = 'score' then m.score end desc nulls last,
    case when sort = 'newest' then coalesce(m.published_at, m.first_seen_at) end desc nulls last,
    m.deadline_at asc nulls last, m.score desc, m.id
  limit greatest(least(lim, 200), 1) offset greatest(least(off, 10000), 0)
$$;

revoke all on function public.tender_search(uuid, jsonb, text, integer, integer) from public, anon, authenticated;
grant execute on function public.tender_search(uuid, jsonb, text, integer, integer) to authenticated, service_role;
