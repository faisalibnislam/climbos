-- Public API, MCP server and outgoing webhooks (docs/Plan.md, "Public API").
--
-- API keys belong to a workspace. The full key is shown to the owner once;
-- only its SHA-256 hash and a short prefix are stored. Requests to /api/v1
-- and /api/mcp are resolved with resolve_api_key() by the server (service
-- role), which then scopes every query to the key's workspace.
--
-- Outgoing webhooks follow the Standard Webhooks / Svix scheme: each
-- delivery has an id, a timestamp and an HMAC-SHA256 signature over
-- "<id>.<timestamp>.<body>" with the endpoint's whsec_ secret. Events are
-- recorded as deliveries by triggers; the worker's deliver_webhooks task
-- claims due deliveries, sends them, and records every attempt, retrying
-- with backoff.

-- ---------------------------------------------------------------------------
-- API keys
-- ---------------------------------------------------------------------------

-- The scopes a key may carry. Keep in sync with API_SCOPES in apps/web/src/lib/api/spec.ts.
create function public.valid_api_scopes(s text[])
returns boolean
language sql immutable set search_path = ''
as $$
  select s is not null and cardinality(s) between 1 and 10
    and s <@ array['read', 'write:contacts', 'write:companies', 'write:deals', 'write:facts', 'write:leads']::text[]
$$;

create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  -- The first characters of the key ("cos_1a2b3c4d"), shown so owners can tell keys apart.
  prefix text not null check (prefix ~ '^cos_[0-9a-f]{8}$'),
  -- SHA-256 (hex) of the full key. The key itself is never stored.
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null check (public.valid_api_scopes(scopes)),
  -- Requests per minute.
  rate_limit integer not null default 120 check (rate_limit between 1 and 6000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null
);
create index api_keys_workspace_idx on public.api_keys (workspace_id, created_at desc);

-- Per-key request counters, one row per key per minute. Service role only.
create table public.api_rate_counters (
  key_id uuid not null references public.api_keys (id) on delete cascade,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key_id, window_start)
);

-- ---------------------------------------------------------------------------
-- Webhook endpoints, deliveries and attempts
-- ---------------------------------------------------------------------------

-- Event types. Keep in sync with WEBHOOK_EVENTS in apps/web/src/lib/api/spec.ts.
create function public.valid_webhook_events(e text[])
returns boolean
language sql immutable set search_path = ''
as $$
  select e is not null and cardinality(e) between 1 and 20
    and e <@ array['*', 'contact.created', 'deal.stage_changed']::text[]
$$;

create table public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  url text not null check (url ~ '^https://[^/?#@\s]+' and char_length(url) <= 2000),
  description text check (description is null or char_length(description) <= 200),
  events text[] not null default array['*'] check (public.valid_webhook_events(events)),
  -- "whsec_" + base64 of 32 random bytes. Readable only by the service role
  -- (to sign) and by owners through webhook_endpoint_secret().
  secret text not null check (secret ~ '^whsec_[A-Za-z0-9+/=]{40,}$'),
  enabled boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index webhook_endpoints_workspace_idx on public.webhook_endpoints (workspace_id);

create table public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  endpoint_id uuid not null references public.webhook_endpoints (id) on delete cascade,
  event_type text not null check (event_type ~ '^[a-z_]+\.[a-z_]+$'),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'succeeded', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  last_status_code integer,
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);
create index webhook_deliveries_due_idx on public.webhook_deliveries (next_attempt_at) where status in ('pending', 'sending');
create index webhook_deliveries_endpoint_idx on public.webhook_deliveries (endpoint_id, created_at desc);
create index webhook_deliveries_workspace_idx on public.webhook_deliveries (workspace_id, created_at desc);

create table public.webhook_attempts (
  id bigint generated always as identity primary key,
  delivery_id uuid not null references public.webhook_deliveries (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  attempt integer not null check (attempt >= 1),
  status_code integer,
  ok boolean not null,
  error text check (error is null or char_length(error) <= 500),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  -- When the next try is due (null: no more tries).
  next_attempt_at timestamptz,
  created_at timestamptz not null default now()
);
create index webhook_attempts_delivery_idx on public.webhook_attempts (delivery_id, attempt);

-- ---------------------------------------------------------------------------
-- Row-level security: owners read; writes go through the functions below
-- ---------------------------------------------------------------------------

alter table public.api_keys enable row level security;
alter table public.api_rate_counters enable row level security;
alter table public.webhook_endpoints enable row level security;
alter table public.webhook_deliveries enable row level security;
alter table public.webhook_attempts enable row level security;

create policy api_keys_select on public.api_keys for select to authenticated
  using (public.is_workspace_owner(workspace_id));
create policy webhook_endpoints_select on public.webhook_endpoints for select to authenticated
  using (public.is_workspace_owner(workspace_id));
create policy webhook_endpoints_update on public.webhook_endpoints for update to authenticated
  using (public.is_workspace_owner(workspace_id)) with check (public.is_workspace_owner(workspace_id));
create policy webhook_endpoints_delete on public.webhook_endpoints for delete to authenticated
  using (public.is_workspace_owner(workspace_id));
create policy webhook_deliveries_select on public.webhook_deliveries for select to authenticated
  using (public.is_workspace_owner(workspace_id));
create policy webhook_attempts_select on public.webhook_attempts for select to authenticated
  using (public.is_workspace_owner(workspace_id));
-- api_rate_counters: no policies; only the service role touches it.

-- 32 random hex characters from the server's strong random source.
create function public.random_hex32()
returns text
language sql volatile set search_path = ''
as $$
  select replace(gen_random_uuid()::text, '-', '')
$$;

-- ---------------------------------------------------------------------------
-- Owners: create and revoke keys
-- ---------------------------------------------------------------------------

-- Returns the full key once. It is "cos_" + 64 hex characters (two v4 UUIDs,
-- 244 random bits); only its hash is kept.
create function public.create_api_key(ws uuid, key_name text, key_scopes text[], expires_in_days integer default null)
returns table (id uuid, key text, prefix text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  full_key text := 'cos_' || public.random_hex32() || public.random_hex32();
  new_id uuid;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can create API keys.' using errcode = '42501';
  end if;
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
    (select array_agg(distinct s order by s) from unnest(key_scopes) s), (select auth.uid()),
    case when expires_in_days is null then null else now() + make_interval(days => expires_in_days) end)
  returning api_keys.id into new_id;
  perform public.write_audit(ws, 'api_key.created', 'api_key', new_id::text,
    jsonb_build_object('name', btrim(key_name), 'scopes', key_scopes, 'prefix', left(full_key, 12)));
  return query select new_id, full_key, left(full_key, 12);
end;
$$;

create function public.revoke_api_key(key_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  k public.api_keys;
begin
  select * into k from public.api_keys where api_keys.id = key_id for update;
  if k.id is null or not public.is_workspace_owner(k.workspace_id) then
    raise exception 'API key not found.' using errcode = 'P0002';
  end if;
  if k.revoked_at is null then
    update public.api_keys set revoked_at = now(), revoked_by = (select auth.uid()) where api_keys.id = key_id;
    perform public.write_audit(k.workspace_id, 'api_key.revoked', 'api_key', key_id::text, jsonb_build_object('prefix', k.prefix));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Server (service role): resolve keys and count requests
-- ---------------------------------------------------------------------------

-- Looks a key up by the SHA-256 hash of what the caller sent. Returns no row
-- for unknown, revoked or expired keys, or a suspended workspace. Updates
-- last_used_at at most once a minute.
create function public.resolve_api_key(hash text)
returns table (key_id uuid, workspace_id uuid, workspace_slug text, scopes text[], rate_limit integer)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  k public.api_keys;
  slug text;
  suspended boolean;
begin
  if hash is null or hash !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select * into k from public.api_keys a
  where a.key_hash = hash and a.revoked_at is null and (a.expires_at is null or a.expires_at > now());
  if k.id is null then
    return;
  end if;
  select w.slug, w.suspended_at is not null into slug, suspended from public.workspaces w where w.id = k.workspace_id;
  -- A suspended workspace (admin console) can't use the API.
  if suspended then
    return;
  end if;
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.api_keys set last_used_at = now() where api_keys.id = k.id;
  end if;
  return query select k.id, k.workspace_id, slug, k.scopes, k.rate_limit;
end;
$$;

-- Counts one request in the key's current one-minute window. allowed is
-- false once the key is over its limit; reset_at is when the window ends.
create function public.api_rate_limit_hit(key uuid, max_hits integer default null)
returns table (allowed boolean, hits integer, max integer, reset_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  win timestamptz := date_trunc('minute', now());
  lim integer;
  n integer;
begin
  select coalesce(max_hits, k.rate_limit) into lim from public.api_keys k where k.id = key;
  if lim is null then
    return query select false, 0, 0, win + interval '1 minute';
    return;
  end if;
  insert into public.api_rate_counters as c (key_id, window_start, hits) values (key, win, 1)
  on conflict (key_id, window_start) do update set hits = c.hits + 1
  returning c.hits into n;
  -- First hit of a new window: drop this key's older windows.
  if n = 1 then
    delete from public.api_rate_counters c where c.key_id = key and c.window_start < win;
  end if;
  return query select n <= lim, n, lim, win + interval '1 minute';
end;
$$;

-- Lead searches requested through the API: the same checks as enqueue_job()
-- (kind, payload size, 200 jobs an hour), without a signed-in user.
create function public.api_enqueue_job(ws uuid, kind text, payload jsonb default '{}')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r uuid;
begin
  if kind is null or kind <> 'lead_search' then
    raise exception 'Only lead searches can be started through the API.' using errcode = '22023';
  end if;
  payload := coalesce(payload, '{}');
  if jsonb_typeof(payload) <> 'object' or octet_length(payload::text) > 8192 then
    raise exception 'The job details are not valid.' using errcode = '22023';
  end if;
  if (select count(*) from public.job_requests j
      where j.workspace_id = ws and j.created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Too many background jobs this hour. Try again later.' using errcode = 'P0001';
  end if;
  insert into public.job_requests (workspace_id, kind, payload, requested_by)
  values (ws, kind, payload, null)
  returning id into r;
  perform public.dispatch_job_request(r);
  return r;
end;
$$;

-- ---------------------------------------------------------------------------
-- Owners: webhook endpoints
-- ---------------------------------------------------------------------------

create function public.create_webhook_endpoint(ws uuid, endpoint_url text, endpoint_events text[] default array['*'], endpoint_description text default null)
returns table (id uuid, secret text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  s text := 'whsec_' || encode(decode(public.random_hex32() || public.random_hex32(), 'hex'), 'base64');
  new_id uuid;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can add webhook endpoints.' using errcode = '42501';
  end if;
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
  values (ws, endpoint_url, nullif(btrim(endpoint_description), ''), coalesce(endpoint_events, array['*']), s, (select auth.uid()))
  returning webhook_endpoints.id into new_id;
  perform public.write_audit(ws, 'webhook_endpoint.created', 'webhook_endpoint', new_id::text, jsonb_build_object('url', endpoint_url));
  return query select new_id, s;
end;
$$;

-- Owners can see an endpoint's signing secret again (as in Svix).
create function public.webhook_endpoint_secret(endpoint uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  e public.webhook_endpoints;
begin
  select * into e from public.webhook_endpoints where webhook_endpoints.id = endpoint;
  if e.id is null or not public.is_workspace_owner(e.workspace_id) then
    raise exception 'Webhook endpoint not found.' using errcode = 'P0002';
  end if;
  return e.secret;
end;
$$;

-- Records a webhook for every enabled endpoint in the workspace that wants
-- this event. Internal: called by triggers and the service role.
create function public.emit_webhook_event(ws uuid, evt text, data jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  insert into public.webhook_deliveries (workspace_id, endpoint_id, event_type, payload)
  select ws, e.id, evt, jsonb_build_object('type', evt, 'timestamp', now(), 'data', data)
  from public.webhook_endpoints e
  where e.workspace_id = ws and e.enabled and (e.events @> array[evt] or e.events @> array['*']);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Owners: queue a test event for one endpoint. The worker sends it.
create function public.send_test_webhook(endpoint uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  e public.webhook_endpoints;
  d uuid;
begin
  select * into e from public.webhook_endpoints where webhook_endpoints.id = endpoint;
  if e.id is null or not public.is_workspace_owner(e.workspace_id) then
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
  return d;
end;
$$;

-- ---------------------------------------------------------------------------
-- Worker (service role): claim due deliveries and record attempts
-- ---------------------------------------------------------------------------

-- Claims up to max_count due deliveries for two minutes and returns what's
-- needed to send them. A delivery whose claim ran out (worker crashed) is
-- claimed again.
create function public.claim_webhook_deliveries(max_count integer default 50)
returns table (id uuid, workspace_id uuid, endpoint_id uuid, url text, secret text, event_type text, payload jsonb, attempts integer, created_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query
  with due as (
    select d.id from public.webhook_deliveries d
    join public.webhook_endpoints e on e.id = d.endpoint_id
    where e.enabled
      and ((d.status = 'pending' and d.next_attempt_at <= now())
        or (d.status = 'sending' and d.locked_until < now()))
    order by d.next_attempt_at
    limit least(greatest(coalesce(max_count, 50), 1), 500)
    for update of d skip locked
  ), claimed as (
    update public.webhook_deliveries d set status = 'sending', locked_until = now() + interval '2 minutes'
    from due where d.id = due.id
    returning d.*
  )
  select c.id, c.workspace_id, c.endpoint_id, e.url, e.secret, c.event_type, c.payload, c.attempts, c.created_at
  from claimed c join public.webhook_endpoints e on e.id = c.endpoint_id;
end;
$$;

-- Records one attempt. Failures are retried after 5 s, 5 min, 30 min, 2 h,
-- 5 h, 10 h and 10 h (the Svix schedule); after the 8th failed attempt the
-- delivery is marked failed. Returns the delivery's new status.
create function public.record_webhook_attempt(delivery uuid, ok boolean, status_code integer default null, error text default null, duration_ms integer default null)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  d public.webhook_deliveries;
  schedule integer[] := array[5, 300, 1800, 7200, 18000, 36000, 36000];
  n integer;
  next_at timestamptz;
  outcome text;
begin
  select * into d from public.webhook_deliveries where webhook_deliveries.id = delivery for update;
  if d.id is null then
    raise exception 'Delivery not found.' using errcode = 'P0002';
  end if;
  if d.status in ('succeeded', 'failed') then
    return d.status;
  end if;
  n := d.attempts + 1;
  if ok then
    outcome := 'succeeded';
  elsif n > cardinality(schedule) then
    outcome := 'failed';
  else
    outcome := 'pending';
    next_at := now() + make_interval(secs => schedule[n]);
  end if;
  insert into public.webhook_attempts (delivery_id, workspace_id, attempt, status_code, ok, error, duration_ms, next_attempt_at)
  values (d.id, d.workspace_id, n, status_code, ok, left(error, 500), duration_ms, next_at);
  update public.webhook_deliveries set
    status = outcome, attempts = n, locked_until = null,
    next_attempt_at = coalesce(next_at, webhook_deliveries.next_attempt_at),
    last_status_code = status_code, last_error = case when ok then null else left(error, 500) end,
    delivered_at = case when ok then now() else null end
  where webhook_deliveries.id = d.id;
  return outcome;
end;
$$;

-- ---------------------------------------------------------------------------
-- Events: contact created, deal stage changed
-- ---------------------------------------------------------------------------

create function public.webhook_contact_created()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.emit_webhook_event(new.workspace_id, 'contact.created', jsonb_build_object(
    'id', new.id, 'company_id', new.company_id, 'full_name', new.full_name, 'email', new.email,
    'phone', new.phone, 'role', new.role, 'kind', new.kind, 'consent', new.consent,
    'consent_source', new.consent_source, 'source', new.source ->> 'kind', 'created_at', new.created_at));
  return null;
end;
$$;
create trigger contacts_webhook_created after insert on public.contacts
  for each row execute function public.webhook_contact_created();

create function public.webhook_deal_stage_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.emit_webhook_event(new.workspace_id, 'deal.stage_changed', jsonb_build_object(
    'id', new.id, 'title', new.title, 'from', old.stage, 'to', new.stage,
    'value_cents', new.value_cents, 'currency', new.currency,
    'contact_id', new.contact_id, 'company_id', new.company_id,
    'closed_at', new.closed_at, 'changed_at', now()));
  return null;
end;
$$;
create trigger deals_webhook_stage after update of stage on public.deals
  for each row when (old.stage is distinct from new.stage)
  execute function public.webhook_deal_stage_changed();

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.api_keys, public.api_rate_counters, public.webhook_endpoints,
  public.webhook_deliveries, public.webhook_attempts from anon, authenticated;
revoke all on function public.valid_api_scopes(text[]), public.valid_webhook_events(text[]), public.random_hex32(),
  public.create_api_key(uuid, text, text[], integer), public.revoke_api_key(uuid),
  public.resolve_api_key(text), public.api_rate_limit_hit(uuid, integer), public.api_enqueue_job(uuid, text, jsonb),
  public.create_webhook_endpoint(uuid, text, text[], text), public.webhook_endpoint_secret(uuid),
  public.emit_webhook_event(uuid, text, jsonb), public.send_test_webhook(uuid),
  public.claim_webhook_deliveries(integer), public.record_webhook_attempt(uuid, boolean, integer, text, integer),
  public.webhook_contact_created(), public.webhook_deal_stage_changed()
  from public, anon, authenticated;

grant all on public.api_keys, public.api_rate_counters, public.webhook_endpoints,
  public.webhook_deliveries, public.webhook_attempts to service_role;
grant all on sequence public.webhook_attempts_id_seq to service_role;

-- Owners read keys without the hash, and endpoints without the secret.
grant select (id, workspace_id, name, prefix, scopes, rate_limit, created_by, created_at, last_used_at, expires_at, revoked_at, revoked_by)
  on public.api_keys to authenticated;
grant select (id, workspace_id, url, description, events, enabled, created_by, created_at, updated_at)
  on public.webhook_endpoints to authenticated;
grant update (enabled, events, description, updated_at) on public.webhook_endpoints to authenticated;
grant delete on public.webhook_endpoints to authenticated;
grant select on public.webhook_deliveries, public.webhook_attempts to authenticated;

grant execute on function public.valid_api_scopes(text[]), public.valid_webhook_events(text[]) to authenticated, service_role;
grant execute on function public.create_api_key(uuid, text, text[], integer), public.revoke_api_key(uuid),
  public.create_webhook_endpoint(uuid, text, text[], text), public.webhook_endpoint_secret(uuid),
  public.send_test_webhook(uuid)
  to authenticated, service_role;
grant execute on function public.random_hex32(), public.resolve_api_key(text), public.api_rate_limit_hit(uuid, integer),
  public.api_enqueue_job(uuid, text, jsonb), public.emit_webhook_event(uuid, text, jsonb),
  public.claim_webhook_deliveries(integer), public.record_webhook_attempt(uuid, boolean, integer, text, integer)
  to service_role;
