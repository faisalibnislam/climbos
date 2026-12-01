-- Per-person alert type filters (docs/intelligence-plan.md, leftovers).
--
-- Each person picks which alert types reach them on each channel (in-app, Mac,
-- digest), within the types the workspace has on (intent_settings.alert_rules).
-- Stored as what they turned off, user_settings.alert_types_off:
--   { "in_app": ["job_post"], "mac": ["funding", "tender"], "digest": [] }
-- so the default (nothing off) keeps today's behaviour: every enabled type on
-- every channel that is on.
--
-- record_intel_alerts() (the bell) and alert_digest_items() (the digest) are
-- patched from their current definitions; the Mac notifier asks alert_type_on()
-- itself (apps/mac/src/engine/alert-notifier.ts). Known types are checked with
-- alert_rules_clean(), so the list stays in one place.

alter table public.user_settings
  add column alert_types_off jsonb not null default '{}'
    check (jsonb_typeof(alert_types_off) = 'object' and octet_length(alert_types_off::text) <= 2000);

-- Whether a person gets an alert type on a channel (in_app, mac or digest). The channel itself is
-- alert_channel_on(); this is only the type filter.
create function public.alert_type_on(uid uuid, channel text, alert_type text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select not coalesce((
    select coalesce(s.alert_types_off -> channel, '[]'::jsonb) ? alert_type
    from public.user_settings s where s.user_id = uid), false)
$$;

-- Turns one alert type on or off on one channel for the caller. Returns the new filters.
create function public.set_my_alert_type(channel text, alert_type text, on_in boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  off jsonb;
  prefs jsonb;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if channel is null or channel not in ('in_app', 'mac', 'digest') then
    raise exception 'Unknown alert channel.' using errcode = '22023';
  end if;
  if alert_type is null or alert_type !~ '^[a-z_]{1,40}$' or on_in is null then
    raise exception 'Unknown alert type.' using errcode = '22023';
  end if;
  -- Raises for a type the alert rules don't know.
  perform public.alert_rules_clean(jsonb_build_object('types', jsonb_build_object(alert_type, '{}'::jsonb)));
  insert into public.user_settings (user_id) values (me) on conflict (user_id) do nothing;
  select coalesce(s.alert_types_off -> channel, '[]'::jsonb) into off from public.user_settings s where s.user_id = me for update;
  off := coalesce((select jsonb_agg(x order by x) from jsonb_array_elements_text(off) x where x <> alert_type), '[]'::jsonb);
  if not on_in then
    off := coalesce((select jsonb_agg(x order by x) from (select jsonb_array_elements_text(off) as x union select alert_type) y), '[]'::jsonb);
  end if;
  update public.user_settings s
  set alert_types_off = case when jsonb_array_length(off) = 0 then s.alert_types_off - channel else s.alert_types_off || jsonb_build_object(channel, off) end
  where s.user_id = me
  returning s.alert_types_off into prefs;
  return prefs;
end;
$$;

do $$
declare
  def text;
  patched text;
begin
  -- The bell: only people who keep this type on in the app.
  def := pg_catalog.pg_get_functiondef('public.record_intel_alerts(uuid, jsonb)'::regprocedure);
  if position('alert_type_on' in def) = 0 then
    patched := replace(def, $q$where public.alert_channel_on(m.user_id, 'in_app')$q$,
      $q$where public.alert_channel_on(m.user_id, 'in_app') and public.alert_type_on(m.user_id, 'in_app', ins.type)$q$);
    if patched = def then
      raise exception 'record_intel_alerts() no longer checks the in-app channel as expected; update this migration.';
    end if;
    execute patched;
  end if;

  -- The digest: only the types this person keeps on in it (an empty digest is skipped, as before).
  def := pg_catalog.pg_get_functiondef('public.alert_digest_items(uuid, timestamptz, timestamptz, integer)'::regprocedure);
  if position('alert_type_on' in def) = 0 then
    patched := replace(def, $q$where a.created_at > since_in and a.created_at <= until_in$q$,
      $q$where a.created_at > since_in and a.created_at <= until_in and public.alert_type_on(uid, 'digest', a.type)$q$);
    if patched = def then
      raise exception 'alert_digest_items() no longer filters by time as expected; update this migration.';
    end if;
    execute patched;
  end if;
end;
$$;

revoke all on function public.alert_type_on(uuid, text, text), public.set_my_alert_type(text, text, boolean) from public, anon, authenticated;
grant execute on function public.set_my_alert_type(text, text, boolean) to authenticated, service_role;
grant execute on function public.alert_type_on(uuid, text, text) to service_role;
