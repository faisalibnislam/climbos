-- Intelligence quality pass (step 6, docs/intelligence-plan.md).
--
-- 1. The daily alert digest catches up. alert_digest_due() asked for the
--    person's hour exactly, and the hourly alert_digest task runs on the Mac
--    holding the sending lease: a Mac asleep or closed at 8:05 sent nobody a
--    digest that day. Now a digest is due from the person's hour until the end
--    of their day, once (claim_alert_digest still takes the day's slot).

create or replace function public.alert_digest_due(at_time timestamptz default now())
returns table (user_id uuid, email text, name text, time_zone text, day date, since timestamptz)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.email, p.full_name, z.tz, (at_time at time zone z.tz)::date,
    greatest(coalesce((select max(d.until_at) from public.alert_digests d where d.user_id = p.id), at_time - interval '24 hours'), at_time - interval '48 hours')
  from public.profiles p
  left join public.user_settings s on s.user_id = p.id
  cross join lateral (select coalesce(s.time_zone, 'UTC') as tz) z
  where p.email is not null
    and not public.is_user_suspended(p.id)
    and exists (select 1 from public.workspace_members m where m.user_id = p.id)
    and public.alert_channel_on(p.id, 'digest', at_time)
    and extract(hour from at_time at time zone z.tz) >= coalesce((s.alert_prefs ->> 'digest_hour')::integer, 8)
    and not exists (select 1 from public.alert_digests d where d.user_id = p.id and d.day = (at_time at time zone z.tz)::date)
$$;
revoke all on function public.alert_digest_due(timestamptz) from public, anon, authenticated;
grant execute on function public.alert_digest_due(timestamptz) to service_role;
