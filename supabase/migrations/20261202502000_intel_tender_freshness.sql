-- Intelligence engine, a step 1-2 leftover (docs/intelligence-plan.md): the SQL intent
-- score counts a tender fully until its deadline and not at all after, as the four
-- scores do (packages/leads/src/intel/decay.ts signalFreshness with the deadline). A
-- tender without a published deadline decays by the tender profile (KIND_DECAY.tender:
-- 100/100/95/85/50/10). Every other kind keeps intent_recency().
--
-- intent_company_scores() and intent_contact_scores() are patched from their current
-- definitions: the recency call is swapped for intent_signal_freshness().

create function public.intent_signal_freshness(kind text, at timestamptz, detail jsonb, now_at timestamptz)
returns double precision
language sql immutable set search_path = ''
as $$
  select case
    when kind = 'tender' and coalesce(detail ->> 'deadline', '') ~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?(Z|[+-]\d{2}(:?\d{2})?)?$'
      then case when now_at <= (detail ->> 'deadline')::timestamptz then 1 else 0 end
    when kind = 'tender' then case
      when at is null then 0.5
      when extract(epoch from (now_at - at)) / 86400 < -1 then 0.1
      when extract(epoch from (now_at - at)) / 86400 <= 30 then 1
      when extract(epoch from (now_at - at)) / 86400 <= 60 then 0.95
      when extract(epoch from (now_at - at)) / 86400 <= 90 then 0.85
      when extract(epoch from (now_at - at)) / 86400 <= 180 then 0.5
      else 0.1 end
    else public.intent_recency(at, now_at)
  end::double precision
$$;

do $$
declare
  fn regprocedure;
  def text;
  old_call constant text := 'public.intent_recency(coalesce(cs.event_at, cs.detected_at), at_time)';
  new_call constant text := 'public.intent_signal_freshness(cs.kind, coalesce(cs.event_at, cs.detected_at), cs.detail, at_time)';
begin
  foreach fn in array array['public.intent_company_scores(uuid, uuid[], timestamptz)'::regprocedure, 'public.intent_contact_scores(uuid, uuid[], timestamptz)'::regprocedure] loop
    def := pg_catalog.pg_get_functiondef(fn);
    if position(new_call in def) > 0 then
      continue;
    end if;
    if position(old_call in def) = 0 then
      raise exception '% no longer calls intent_recency as expected; update this migration.', fn;
    end if;
    execute replace(def, old_call, new_call);
  end loop;
end $$;

revoke all on function public.intent_signal_freshness(text, timestamptz, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.intent_signal_freshness(text, timestamptz, jsonb, timestamptz) to authenticated, service_role;
