-- Grow pages: totals summed in the database instead of in the page.
--
-- PostgREST stops every response at 1,000 rows, so the pages that summed raw
-- rows in JavaScript went quietly wrong as a workspace grew
-- (docs/code-audit.md A11 and A23):
--
--  1. partner_totals(ws): clicks, earned, paid and balance per partner, for
--     the Partners list and a partner's page. They used to download every
--     tracked link and every commission row.
--  2. ad_campaign_totals(ws, since): spend, clicks, conversions, revenue and
--     impressions per campaign since a day, for the Ads list. It used to read
--     every campaign fact for 28 days with no order or limit.
--  3. ad_campaign_days(campaign, days): the same metrics per day for one
--     campaign, newest first, so the campaign page reads them in the same
--     round as the campaign itself.
--
-- Members only: each function checks membership of the workspace first, then
-- reads as its owner, so row-level security isn't evaluated row by row.

create function public.partner_totals(ws uuid)
returns table (partner_id uuid, clicks bigint, earned_cents bigint, paid_cents bigint, balance_cents bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select p.id,
      coalesce(l.clicks, 0)::bigint,
      coalesce(c.earned, 0)::bigint,
      coalesce(c.paid, 0)::bigint,
      coalesce(c.balance, 0)::bigint
    from public.partners p
    left join (
      select t.partner_id, sum(t.clicks) as clicks
      from public.tracked_links t
      where t.workspace_id = ws and t.partner_id is not null
      group by t.partner_id
    ) l on l.partner_id = p.id
    left join (
      select m.partner_id,
        sum(m.amount_cents) filter (where m.kind in ('sale', 'lead')) as earned,
        -- Payouts are stored as negative amounts; "paid" is the positive total.
        -sum(m.amount_cents) filter (where m.kind = 'payout') as paid,
        sum(m.amount_cents) as balance
      from public.commissions m
      where m.workspace_id = ws
      group by m.partner_id
    ) c on c.partner_id = p.id
    where p.workspace_id = ws;
end;
$$;

create function public.ad_campaign_totals(ws uuid, since date)
returns table (campaign_id uuid, spend numeric, clicks numeric, conversions numeric, revenue numeric, impressions numeric)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select d.id,
      coalesce(sum(f.value) filter (where f.metric = 'ad_spend'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'clicks'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'conversions'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'revenue'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'impressions'), 0)
    from public.ad_campaign_drafts d
    join public.daily_facts f
      on f.workspace_id = ws
      and f.dimension = 'campaign:' || d.platform_campaign_id
      and f.source in ('meta_ads', 'google_ads')
      and f.date >= coalesce(since, current_date - 28)
    where d.workspace_id = ws and d.platform_campaign_id is not null
    group by d.id;
end;
$$;

create function public.ad_campaign_days(campaign uuid, days integer default 14)
returns table (day date, spend numeric, impressions numeric, clicks numeric, conversions numeric, revenue numeric)
language plpgsql stable security definer set search_path = ''
as $$
declare
  d record;
begin
  select c.workspace_id, c.platform_campaign_id into d from public.ad_campaign_drafts c where c.id = campaign;
  if d.workspace_id is null or not public.is_workspace_member(d.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if d.platform_campaign_id is null then
    return;
  end if;
  return query
    select f.date,
      coalesce(sum(f.value) filter (where f.metric = 'ad_spend'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'impressions'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'clicks'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'conversions'), 0),
      coalesce(sum(f.value) filter (where f.metric = 'revenue'), 0)
    from public.daily_facts f
    where f.workspace_id = d.workspace_id
      and f.dimension = 'campaign:' || d.platform_campaign_id
      and f.source in ('meta_ads', 'google_ads')
    group by f.date
    order by f.date desc
    limit greatest(1, least(coalesce(days, 14), 366));
end;
$$;

revoke all on function public.partner_totals(uuid), public.ad_campaign_totals(uuid, date), public.ad_campaign_days(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.partner_totals(uuid), public.ad_campaign_totals(uuid, date), public.ad_campaign_days(uuid, integer)
  to authenticated, service_role;
