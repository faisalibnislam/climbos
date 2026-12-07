-- Revenue from the pipeline (docs/gaps-2026-12.md G32; owner, 2026-12-07: won deals are the source of truth for
-- revenue). Money › Revenue and Forecast › Revenue read revenue_report(); Pipeline › Reports keeps pipeline_report().
--
-- revenue_report(ws, months): money by currency (climbOS never converts), over the last `months` calendar months
-- including this one:
--   totals         won deals, won value, average deal and days to close (created to won), with the same span before
--   by_month       won value, deals and average days to close per month
--   by_source      won value per deal source (outreach, import, by hand…)
--   by_campaign    won value per outreach campaign: the person's latest campaign before the deal, as pipeline_report
--   open           open deals: value, and weighted by the chance of winning (the deal's own, else its stage's)
--   open_by_month  the same weighted value by expected close month (null when the deal has no date)
--   open_by_stage  the same per open stage, in board order

create function public.revenue_report(ws uuid, months integer default 12)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  m integer := greatest(1, least(coalesce(months, 12), 36));
  since timestamptz := date_trunc('month', now()) - make_interval(months => m - 1);
  before timestamptz := date_trunc('month', now()) - make_interval(months => 2 * m - 1);
  out jsonb;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  with
  won as (
    select d.*, greatest(0, extract(epoch from (d.closed_at - d.created_at)) / 86400.0) as days
    from public.deals d
    where d.workspace_id = ws and d.stage = 'won' and d.closed_at is not null and d.closed_at >= before
  ),
  cur as (select * from won where closed_at >= since),
  prev as (select * from won where closed_at < since),
  open_deals as (
    select d.*, ps.name as stage_name, ps.position as stage_position, ps.probability as stage_probability,
      coalesce(d.probability, ps.probability, 0) as chance
    from public.deals d
    left join public.pipeline_stages ps on ps.workspace_id = ws and ps.key = d.stage
    where d.workspace_id = ws and d.stage not in ('won', 'lost')
  )
  select jsonb_build_object(
    'since', since,
    'months', m,
    'totals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'currency', x.currency,
        'deals', x.deals, 'value_cents', x.value_cents,
        'avg_cents', case when x.deals > 0 then round(x.value_cents::numeric / x.deals) end,
        'avg_days', x.avg_days,
        'prev_deals', x.prev_deals, 'prev_value_cents', x.prev_value_cents
      ) order by x.value_cents desc, x.currency)
      from (
        select c.currency,
          (select count(*) from cur where cur.currency = c.currency) as deals,
          (select coalesce(sum(value_cents), 0) from cur where cur.currency = c.currency) as value_cents,
          (select round(avg(days)::numeric, 1) from cur where cur.currency = c.currency) as avg_days,
          (select count(*) from prev where prev.currency = c.currency) as prev_deals,
          (select coalesce(sum(value_cents), 0) from prev where prev.currency = c.currency) as prev_value_cents
        from (select distinct currency from won union select distinct currency from open_deals) c
      ) x), '[]'::jsonb),
    'by_month', coalesce((
      select jsonb_agg(jsonb_build_object('month', b.month, 'currency', b.currency, 'deals', b.n, 'value_cents', b.v, 'avg_days', b.avg_days) order by b.month, b.currency)
      from (select to_char(date_trunc('month', closed_at), 'YYYY-MM') as month, currency, count(*) as n, sum(value_cents) as v, round(avg(days)::numeric, 1) as avg_days
            from cur group by 1, 2) b), '[]'::jsonb),
    'by_source', coalesce((
      select jsonb_agg(jsonb_build_object('source', b.source, 'currency', b.currency, 'deals', b.n, 'value_cents', b.v) order by b.v desc, b.source)
      from (select coalesce(nullif(source, ''), 'manual') as source, currency, count(*) as n, sum(value_cents) as v from cur group by 1, 2) b), '[]'::jsonb),
    'by_campaign', coalesce((
      select jsonb_agg(jsonb_build_object('campaign_id', b.batch_id, 'name', b.name, 'currency', b.currency, 'deals', b.n, 'value_cents', b.v) order by b.v desc, b.name)
      from (
        select c.batch_id, ob.name, cur.currency, count(*) as n, sum(cur.value_cents) as v
        from cur
        cross join lateral (
          select i.batch_id from public.outreach_items i
          where i.workspace_id = ws and i.contact_id = cur.contact_id and i.created_at <= cur.created_at + interval '1 day'
          order by i.created_at desc limit 1
        ) c
        join public.outreach_batches ob on ob.id = c.batch_id
        where cur.contact_id is not null
        group by c.batch_id, ob.name, cur.currency
      ) b), '[]'::jsonb),
    'open', coalesce((
      select jsonb_agg(jsonb_build_object('currency', b.currency, 'deals', b.n, 'value_cents', b.v, 'weighted_cents', b.w) order by b.currency)
      from (select currency, count(*) as n, sum(value_cents) as v, round(sum(value_cents * chance / 100.0)) as w from open_deals group by currency) b), '[]'::jsonb),
    'open_by_month', coalesce((
      select jsonb_agg(jsonb_build_object('month', b.month, 'currency', b.currency, 'deals', b.n, 'value_cents', b.v, 'weighted_cents', b.w) order by b.month nulls last, b.currency)
      from (select to_char(date_trunc('month', expected_close_on), 'YYYY-MM') as month, currency, count(*) as n, sum(value_cents) as v,
              round(sum(value_cents * chance / 100.0)) as w
            from open_deals group by 1, 2) b), '[]'::jsonb),
    'open_by_stage', coalesce((
      select jsonb_agg(jsonb_build_object('key', b.stage, 'name', b.stage_name, 'probability', b.stage_probability, 'currency', b.currency, 'deals', b.n, 'value_cents', b.v, 'weighted_cents', b.w)
                       order by b.stage_position nulls last, b.stage, b.currency)
      from (select stage, coalesce(stage_name, stage) as stage_name, stage_position, coalesce(stage_probability, 0) as stage_probability, currency,
              count(*) as n, sum(value_cents) as v, round(sum(value_cents * chance / 100.0)) as w
            from open_deals group by stage, stage_name, stage_position, stage_probability, currency) b), '[]'::jsonb)
  ) into out;
  return out;
end;
$$;

revoke all on function public.revenue_report(uuid, integer) from public, anon;
grant execute on function public.revenue_report(uuid, integer) to authenticated, service_role;
