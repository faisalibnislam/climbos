-- Admin scope: customers only sign in and use climbOS; platform staff set up
-- everything technical from the admin console.
--
-- * Business profile defaults: the sender name, postal address and time zone
--   that Journeys, outreach and landing page footers read.
-- * Platform defaults for sending limits (journey daily cap, outreach daily
--   maximum, quiet hours), stored in platform_settings and editable by
--   platform owners. platform_defaults() lets the app and the worker read
--   them; customers can't change them.
-- * Staff counterparts of the workspace-owner functions for API keys,
--   webhooks, the own AI key and daily AI cap, and sending domains. Each is
--   SECURITY DEFINER, checks require_platform_admin() first (owners only for
--   anything that creates or reveals a credential) and writes the platform
--   audit log. The owner-only originals stay so the public API, MCP server
--   and existing tests keep working; the customer app no longer calls them.

-- ---------------------------------------------------------------------------
-- Business profile defaults
-- ---------------------------------------------------------------------------

alter table public.business_profiles
  add column sender_name text
    check (sender_name is null or char_length(btrim(sender_name)) between 1 and 120),
  add column postal_address text
    check (postal_address is null or char_length(btrim(postal_address)) between 5 and 500),
  -- An IANA name such as Europe/London; the app checks it with Intl before saving.
  add column time_zone text
    check (time_zone is null or (char_length(time_zone) between 1 and 64
      and time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$'));

-- The sender details shown in a published landing page's footer, or nothing.
create function public.get_published_page_footer(ws_slug text, page_slug text)
returns table (sender_name text, postal_address text)
language sql stable security definer set search_path = ''
as $$
  select nullif(btrim(b.sender_name), ''), nullif(btrim(b.postal_address), '')
  from public.landing_pages p
  join public.workspaces w on w.id = p.workspace_id
  left join public.business_profiles b on b.workspace_id = w.id
  where w.slug = ws_slug and p.slug = page_slug and p.status = 'published' and p.published_data is not null
$$;

-- ---------------------------------------------------------------------------
-- Platform defaults for limits
-- ---------------------------------------------------------------------------

insert into public.platform_settings (key, value) values
  -- Journey emails per workspace per day on the shared sending domain.
  ('journey_daily_cap', '50'),
  -- The most new people a day a workspace may set for outreach.
  ('outreach_daily_max', '100'),
  -- Quiet hours new journeys start with, in the business's time zone.
  ('quiet_hours_default', '{"start": 21, "end": 8}')
on conflict (key) do nothing;

-- The limits every workspace works within. Not secret, so any signed-in
-- person (and the worker) may read them.
create function public.platform_defaults()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'journey_daily_cap', coalesce((select s.value from public.platform_settings s where s.key = 'journey_daily_cap'), '50'::jsonb),
    'outreach_daily_max', coalesce((select s.value from public.platform_settings s where s.key = 'outreach_daily_max'), '100'::jsonb),
    'quiet_hours_default', coalesce((select s.value from public.platform_settings s where s.key = 'quiet_hours_default'), '{"start": 21, "end": 8}'::jsonb)
  )
$$;

-- Same as before, plus checks for the limit settings so a typo can't switch
-- every workspace's sending off or past what the database allows.
create or replace function public.admin_set_setting(key_in text, value_in jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  old jsonb;
begin
  if value_in is null then
    raise exception 'Enter a value.' using errcode = '22023';
  end if;
  if key_in = 'bootstrap_admin_emails' and jsonb_typeof(value_in) <> 'array' then
    raise exception 'bootstrap_admin_emails must be a list of email addresses.' using errcode = '22023';
  end if;
  if key_in = 'journey_daily_cap' and not (jsonb_typeof(value_in) = 'number'
      and (value_in #>> '{}')::numeric = trunc((value_in #>> '{}')::numeric)
      and (value_in #>> '{}')::numeric between 1 and 10000) then
    raise exception 'journey_daily_cap must be a whole number from 1 to 10000.' using errcode = '22023';
  end if;
  if key_in = 'outreach_daily_max' and not (jsonb_typeof(value_in) = 'number'
      and (value_in #>> '{}')::numeric = trunc((value_in #>> '{}')::numeric)
      and (value_in #>> '{}')::numeric between 1 and 100) then
    raise exception 'outreach_daily_max must be a whole number from 1 to 100.' using errcode = '22023';
  end if;
  if key_in = 'quiet_hours_default' and not (jsonb_typeof(value_in) = 'object'
      and jsonb_typeof(value_in -> 'start') = 'number' and jsonb_typeof(value_in -> 'end') = 'number'
      and (value_in ->> 'start')::numeric in (0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23)
      and (value_in ->> 'end')::numeric in (0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23)) then
    raise exception 'quiet_hours_default must look like {"start": 21, "end": 8}, with whole hours from 0 to 23.' using errcode = '22023';
  end if;
  select value into old from public.platform_settings where key = key_in;
  insert into public.platform_settings (key, value, updated_by, updated_at) values (key_in, value_in, me, now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public.write_platform_audit(null, 'admin.setting_changed', 'platform_setting', key_in,
    jsonb_build_object('from', old, 'to', value_in));
end;
$$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create function public.admin_require_workspace(ws uuid)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if ws is null or not exists (select 1 from public.workspaces w where w.id = ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Everything technical about one workspace, for the console's tabs.
-- Never includes key hashes, webhook secrets or sealed credentials.
-- ---------------------------------------------------------------------------

create function public.admin_workspace_setup(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  own public.connections;
  cap integer;
begin
  perform public.require_platform_admin();
  perform public.admin_require_workspace(ws);
  select * into own from public.connections c
   where c.workspace_id = ws and c.provider in ('ai_anthropic', 'ai_openai')
   order by c.updated_at desc limit 1;
  select s.daily_credit_cap into cap from public.workspace_ai_settings s where s.workspace_id = ws;
  return jsonb_build_object(
    'api_keys', coalesce((
      select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'prefix', k.prefix, 'scopes', k.scopes,
        'created_at', k.created_at, 'last_used_at', k.last_used_at, 'expires_at', k.expires_at,
        'revoked_at', k.revoked_at, 'created_by_email', p.email) order by k.created_at desc)
      from public.api_keys k left join public.profiles p on p.id = k.created_by
      where k.workspace_id = ws), '[]'::jsonb),
    'webhook_endpoints', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'url', e.url, 'description', e.description, 'events', e.events,
        'enabled', e.enabled, 'created_at', e.created_at) order by e.created_at)
      from public.webhook_endpoints e where e.workspace_id = ws), '[]'::jsonb),
    'webhook_deliveries', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'endpoint_id', d.endpoint_id, 'event_type', d.event_type,
        'status', d.status, 'attempts', d.attempts, 'last_status_code', d.last_status_code, 'last_error', d.last_error,
        'created_at', d.created_at) order by d.created_at desc)
      from (select * from public.webhook_deliveries x where x.workspace_id = ws order by x.created_at desc limit 15) d), '[]'::jsonb),
    'ai', jsonb_build_object(
      'daily_credit_cap', cap,
      'cap', coalesce(cap, 100),
      'used_today', coalesce((
        select sum(r.credits)::integer from public.ai_runs r
        where r.workspace_id = ws and r.status <> 'failed'
          and r.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), 0),
      'own_key', case when own.id is null then null else jsonb_build_object(
        'provider', own.provider, 'last4', own.settings ->> 'last4', 'status', own.status, 'updated_at', own.updated_at) end
    ),
    'sending_domains', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'domain', d.domain, 'from_local', d.from_local, 'status', d.status,
        'provider_id', d.provider_id, 'records', d.records, 'last_checked_at', d.last_checked_at,
        'verified_at', d.verified_at, 'created_at', d.created_at) order by d.created_at)
      from public.sending_domains d where d.workspace_id = ws), '[]'::jsonb),
    'connections', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'provider', c.provider, 'account_label', c.account_label,
        'status', c.status, 'last_synced_at', c.last_synced_at, 'last_error', c.last_error,
        'updated_at', c.updated_at, 'connected_by_email', p.email) order by c.provider)
      from public.connections c left join public.profiles p on p.id = c.connected_by
      where c.workspace_id = ws), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- API keys (create: platform owners; revoke: any staff)
-- ---------------------------------------------------------------------------

-- Returns the full key once, exactly like create_api_key(); only its hash is kept.
create function public.admin_create_api_key(ws uuid, key_name text, key_scopes text[], expires_in_days integer default null)
returns table (id uuid, key text, prefix text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  full_key text := 'cos_' || public.random_hex32() || public.random_hex32();
  new_id uuid;
begin
  perform public.admin_require_workspace(ws);
  if key_name is null or char_length(btrim(key_name)) not between 1 and 80 then
    raise exception 'Give the key a name (up to 80 characters).' using errcode = '22023';
  end if;
  if not public.valid_api_scopes(key_scopes) then
    raise exception 'Choose at least one valid scope.' using errcode = '22023';
  end if;
  if expires_in_days is not null and expires_in_days not between 1 and 3650 then
    raise exception 'Keys can expire after 1 to 3650 days.' using errcode = '22023';
  end if;
  if (select count(*) from public.api_keys k where k.workspace_id = ws and k.revoked_at is null) >= 25 then
    raise exception 'A workspace can have 25 active keys. Revoke one first.' using errcode = 'P0001';
  end if;
  insert into public.api_keys (workspace_id, name, prefix, key_hash, scopes, created_by, expires_at)
  values (ws, btrim(key_name), left(full_key, 12), encode(sha256(convert_to(full_key, 'UTF8')), 'hex'),
    (select array_agg(distinct s order by s) from unnest(key_scopes) s), me,
    case when expires_in_days is null then null else now() + make_interval(days => expires_in_days) end)
  returning api_keys.id into new_id;
  perform public.write_platform_audit(ws, 'admin.api_key_created', 'api_key', new_id::text,
    jsonb_build_object('name', btrim(key_name), 'scopes', key_scopes, 'prefix', left(full_key, 12)));
  return query select new_id, full_key, left(full_key, 12);
end;
$$;

create function public.admin_revoke_api_key(key_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  k public.api_keys;
begin
  select * into k from public.api_keys where api_keys.id = key_id for update;
  if k.id is null then
    raise exception 'API key not found.' using errcode = 'P0002';
  end if;
  if k.revoked_at is null then
    update public.api_keys set revoked_at = now(), revoked_by = me where api_keys.id = key_id;
    perform public.write_platform_audit(k.workspace_id, 'admin.api_key_revoked', 'api_key', key_id::text, jsonb_build_object('prefix', k.prefix));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Webhook endpoints (create and reveal secret: owners; the rest: any staff)
-- ---------------------------------------------------------------------------

create function public.admin_create_webhook_endpoint(ws uuid, endpoint_url text, endpoint_events text[] default array['*'], endpoint_description text default null)
returns table (id uuid, secret text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  s text := 'whsec_' || encode(decode(public.random_hex32() || public.random_hex32(), 'hex'), 'base64');
  new_id uuid;
begin
  perform public.admin_require_workspace(ws);
  if endpoint_url is null or endpoint_url !~ '^https://[^/?#@\s]+' or char_length(endpoint_url) > 2000 then
    raise exception 'Webhook addresses must start with https://.' using errcode = '22023';
  end if;
  if not public.valid_webhook_events(coalesce(endpoint_events, array['*'])) then
    raise exception 'Choose valid event types.' using errcode = '22023';
  end if;
  if (select count(*) from public.webhook_endpoints e where e.workspace_id = ws) >= 10 then
    raise exception 'A workspace can have 10 webhook endpoints.' using errcode = 'P0001';
  end if;
  insert into public.webhook_endpoints (workspace_id, url, description, events, secret, created_by)
  values (ws, endpoint_url, nullif(btrim(endpoint_description), ''), coalesce(endpoint_events, array['*']), s, me)
  returning webhook_endpoints.id into new_id;
  perform public.write_platform_audit(ws, 'admin.webhook_endpoint_created', 'webhook_endpoint', new_id::text, jsonb_build_object('url', endpoint_url));
  return query select new_id, s;
end;
$$;

create function public.admin_set_webhook_endpoint_enabled(endpoint uuid, make_enabled boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e public.webhook_endpoints;
begin
  perform public.require_platform_admin();
  select * into e from public.webhook_endpoints where webhook_endpoints.id = endpoint for update;
  if e.id is null then
    raise exception 'Webhook endpoint not found.' using errcode = 'P0002';
  end if;
  update public.webhook_endpoints set enabled = coalesce(make_enabled, false), updated_at = now() where webhook_endpoints.id = endpoint;
  perform public.write_platform_audit(e.workspace_id, case when make_enabled then 'admin.webhook_endpoint_enabled' else 'admin.webhook_endpoint_paused' end,
    'webhook_endpoint', endpoint::text, jsonb_build_object('url', e.url));
end;
$$;

create function public.admin_delete_webhook_endpoint(endpoint uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e public.webhook_endpoints;
begin
  perform public.require_platform_admin();
  delete from public.webhook_endpoints where webhook_endpoints.id = endpoint returning * into e;
  if e.id is null then
    raise exception 'Webhook endpoint not found.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(e.workspace_id, 'admin.webhook_endpoint_deleted', 'webhook_endpoint', endpoint::text, jsonb_build_object('url', e.url));
end;
$$;

-- Shows an endpoint's signing secret again. Every read is audited.
create function public.admin_webhook_endpoint_secret(endpoint uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  e public.webhook_endpoints;
begin
  perform public.require_platform_admin(true);
  select * into e from public.webhook_endpoints where webhook_endpoints.id = endpoint;
  if e.id is null then
    raise exception 'Webhook endpoint not found.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(e.workspace_id, 'admin.webhook_secret_read', 'webhook_endpoint', endpoint::text, jsonb_build_object('url', e.url));
  return e.secret;
end;
$$;

-- Queues a test event for one endpoint. The worker sends it.
create function public.admin_send_test_webhook(endpoint uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  e public.webhook_endpoints;
  d uuid;
begin
  perform public.require_platform_admin();
  select * into e from public.webhook_endpoints where webhook_endpoints.id = endpoint;
  if e.id is null then
    raise exception 'Webhook endpoint not found.' using errcode = 'P0002';
  end if;
  if (select count(*) from public.webhook_deliveries x
      where x.endpoint_id = endpoint and x.event_type = 'webhook.test' and x.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'That is enough test events for this hour.' using errcode = 'P0001';
  end if;
  insert into public.webhook_deliveries (workspace_id, endpoint_id, event_type, payload)
  values (e.workspace_id, e.id, 'webhook.test', jsonb_build_object('type', 'webhook.test', 'timestamp', now(),
    'data', jsonb_build_object('message', 'This is a test event from climbOS.')))
  returning id into d;
  perform public.write_platform_audit(e.workspace_id, 'admin.webhook_test_sent', 'webhook_endpoint', endpoint::text, '{}');
  return d;
end;
$$;

-- ---------------------------------------------------------------------------
-- AI: daily cap (any staff), own key (save: owners; remove: any staff)
-- ---------------------------------------------------------------------------

create function public.admin_set_ai_daily_cap(ws uuid, cap integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
begin
  perform public.admin_require_workspace(ws);
  if cap is not null and (cap < 0 or cap > 100000) then
    raise exception 'The daily limit must be between 0 and 100000 credits.' using errcode = '22023';
  end if;
  insert into public.workspace_ai_settings (workspace_id, daily_credit_cap, updated_by, updated_at)
  values (ws, cap, me, now())
  on conflict (workspace_id) do update set daily_credit_cap = excluded.daily_credit_cap, updated_by = excluded.updated_by, updated_at = now();
  perform public.write_platform_audit(ws, 'admin.ai_cap_set', 'workspace', ws::text, jsonb_build_object('daily_credit_cap', cap));
end;
$$;

-- Saves a workspace's own AI key (already sealed by the app). Replaces any other provider's key.
create function public.admin_save_ai_key(ws uuid, provider_in text, label text, secret text, last4 text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  cid uuid;
begin
  perform public.admin_require_workspace(ws);
  if provider_in not in ('ai_anthropic', 'ai_openai') then
    raise exception 'Unsupported AI provider.' using errcode = '22023';
  end if;
  if secret is null or char_length(secret) < 10 or last4 is null or char_length(last4) > 4 then
    raise exception 'Invalid key.' using errcode = '22023';
  end if;
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai') and provider <> provider_in;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (ws, provider_in, 'own_key', left(coalesce(label, 'Own key'), 80), '{}', secret, jsonb_build_object('last4', last4), me, 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    account_label = excluded.account_label, secret_ciphertext = excluded.secret_ciphertext,
    settings = public.connections.settings || excluded.settings, status = 'connected', last_error = null,
    connected_by = excluded.connected_by, updated_at = now()
  returning id into cid;
  perform public.write_platform_audit(ws, 'admin.ai_key_saved', 'connection', cid::text, jsonb_build_object('provider', provider_in, 'last4', last4));
  return cid;
end;
$$;

create function public.admin_remove_ai_key(ws uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  perform public.admin_require_workspace(ws);
  delete from public.connections where workspace_id = ws and provider in ('ai_anthropic', 'ai_openai');
  perform public.write_platform_audit(ws, 'admin.ai_key_removed', 'workspace', ws::text, '{}');
end;
$$;

-- ---------------------------------------------------------------------------
-- Sending domains (any staff). The console asks Resend, then records its
-- answer with admin_record_sending_domain(), as the service role did before.
-- ---------------------------------------------------------------------------

create function public.admin_add_sending_domain(ws uuid, domain_in text, from_local_in text default 'hello')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  d uuid;
  dom text := lower(btrim(coalesce(domain_in, '')));
begin
  perform public.admin_require_workspace(ws);
  if exists (select 1 from public.sending_domains x where x.workspace_id = ws and x.domain = dom) then
    raise exception 'That domain is already added to this workspace.' using errcode = 'P0001';
  end if;
  if dom !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' or char_length(dom) not between 4 and 253 then
    raise exception 'Enter a domain like yourbusiness.com.' using errcode = '22023';
  end if;
  insert into public.sending_domains (workspace_id, domain, from_local, created_by)
  values (ws, dom, lower(btrim(coalesce(nullif(btrim(from_local_in), ''), 'hello'))), me)
  returning id into d;
  perform public.write_platform_audit(ws, 'admin.sending_domain_added', 'sending_domain', d::text, jsonb_build_object('domain', dom));
  return d;
end;
$$;

create function public.admin_record_sending_domain(domain_id uuid, provider_id_in text, status_in text, records_in jsonb default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.sending_domains;
begin
  perform public.require_platform_admin();
  select * into d from public.sending_domains where id = domain_id for update;
  if d.id is null then
    raise exception 'Sending domain not found.' using errcode = 'P0002';
  end if;
  if status_in not in ('not_started', 'pending', 'verified', 'failed', 'temporary_failure') then
    raise exception 'Unknown domain status.' using errcode = '22023';
  end if;
  update public.sending_domains set
    provider_id = coalesce(nullif(btrim(provider_id_in), ''), provider_id),
    status = status_in,
    records = coalesce(records_in, records),
    last_checked_at = now(),
    verified_at = case when status_in = 'verified' then coalesce(verified_at, now()) else null end
  where id = domain_id;
end;
$$;

create function public.admin_remove_sending_domain(domain_id uuid)
returns table (domain text, provider_id text)
language plpgsql security definer set search_path = ''
as $$
declare
  d public.sending_domains;
begin
  perform public.require_platform_admin();
  delete from public.sending_domains x where x.id = domain_id returning * into d;
  if d.id is null then
    raise exception 'Sending domain not found.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(d.workspace_id, 'admin.sending_domain_removed', 'sending_domain', domain_id::text, jsonb_build_object('domain', d.domain));
  return query select d.domain, d.provider_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.get_published_page_footer(text, text),
  public.platform_defaults(),
  public.admin_require_workspace(uuid),
  public.admin_workspace_setup(uuid),
  public.admin_create_api_key(uuid, text, text[], integer),
  public.admin_revoke_api_key(uuid),
  public.admin_create_webhook_endpoint(uuid, text, text[], text),
  public.admin_set_webhook_endpoint_enabled(uuid, boolean),
  public.admin_delete_webhook_endpoint(uuid),
  public.admin_webhook_endpoint_secret(uuid),
  public.admin_send_test_webhook(uuid),
  public.admin_set_ai_daily_cap(uuid, integer),
  public.admin_save_ai_key(uuid, text, text, text, text),
  public.admin_remove_ai_key(uuid),
  public.admin_add_sending_domain(uuid, text, text),
  public.admin_record_sending_domain(uuid, text, text, jsonb),
  public.admin_remove_sending_domain(uuid)
from public, anon;

-- Internal helper stays off the API.
revoke all on function public.admin_require_workspace(uuid) from authenticated;

grant execute on function public.get_published_page_footer(text, text) to anon, authenticated, service_role;
grant execute on function public.platform_defaults() to authenticated, service_role;

grant execute on function
  public.admin_workspace_setup(uuid),
  public.admin_create_api_key(uuid, text, text[], integer),
  public.admin_revoke_api_key(uuid),
  public.admin_create_webhook_endpoint(uuid, text, text[], text),
  public.admin_set_webhook_endpoint_enabled(uuid, boolean),
  public.admin_delete_webhook_endpoint(uuid),
  public.admin_webhook_endpoint_secret(uuid),
  public.admin_send_test_webhook(uuid),
  public.admin_set_ai_daily_cap(uuid, integer),
  public.admin_save_ai_key(uuid, text, text, text, text),
  public.admin_remove_ai_key(uuid),
  public.admin_add_sending_domain(uuid, text, text),
  public.admin_record_sending_domain(uuid, text, text, jsonb),
  public.admin_remove_sending_domain(uuid)
to authenticated;

grant execute on function
  public.admin_require_workspace(uuid),
  public.admin_workspace_setup(uuid),
  public.admin_create_api_key(uuid, text, text[], integer),
  public.admin_revoke_api_key(uuid),
  public.admin_create_webhook_endpoint(uuid, text, text[], text),
  public.admin_set_webhook_endpoint_enabled(uuid, boolean),
  public.admin_delete_webhook_endpoint(uuid),
  public.admin_webhook_endpoint_secret(uuid),
  public.admin_send_test_webhook(uuid),
  public.admin_set_ai_daily_cap(uuid, integer),
  public.admin_save_ai_key(uuid, text, text, text, text),
  public.admin_remove_ai_key(uuid),
  public.admin_add_sending_domain(uuid, text, text),
  public.admin_record_sending_domain(uuid, text, text, jsonb),
  public.admin_remove_sending_domain(uuid)
to service_role;
