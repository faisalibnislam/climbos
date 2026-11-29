-- Background jobs on the Fly.io worker (apps/worker, Graphile Worker).
--
-- The web app never talks to the worker directly. It records a job request
-- with public.enqueue_job(), which checks the caller may edit the workspace
-- and hands the job to Graphile Worker's queue (the graphile_worker schema,
-- created by the worker the first time it starts). The worker reads the
-- request back by id, does the work with the service role, and writes the
-- status and result onto the request, which workspace members can read.
--
-- If the graphile_worker schema doesn't exist yet (worker never started, or
-- a test database), the request is still recorded; the worker's sweep task
-- picks up requests that were never handed over.

-- ---------------------------------------------------------------------------
-- Cache for slow public lookups (Overpass, Nominatim). Worker only.
-- ---------------------------------------------------------------------------

create table public.worker_cache (
  key text primary key check (length(key) <= 500),
  value jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index worker_cache_expires_idx on public.worker_cache (expires_at);

alter table public.worker_cache enable row level security;
-- No policies: only the service role (which bypasses RLS) reads or writes it.

-- The cache key for a lead search. The worker builds the same key in
-- apps/worker/src/cache-keys.ts; tests check they agree.
create function public.lead_search_cache_key(category text, place text)
returns text
language sql immutable set search_path = ''
as $$
  select 'lead_search:v1:'
    || regexp_replace(lower(btrim(coalesce(category, ''))), '\s+', ' ', 'g')
    || '|'
    || regexp_replace(lower(btrim(coalesce(place, ''))), '\s+', ' ', 'g')
$$;

-- ---------------------------------------------------------------------------
-- Job requests: what the web app asked the worker to do, and how it went.
-- ---------------------------------------------------------------------------

create table public.job_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('lead_search', 'site_audit', 'google_sync')),
  payload jsonb not null default '{}'
    check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 8192),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  result jsonb,
  error text check (length(error) <= 1000),
  attempts integer not null default 0,
  requested_by uuid references auth.users (id) on delete set null default auth.uid(),
  -- When the request was handed to Graphile Worker; null means not yet.
  enqueued_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);
create index job_requests_workspace_idx on public.job_requests (workspace_id, created_at desc);
create index job_requests_pending_idx on public.job_requests (created_at)
  where status = 'queued' and enqueued_at is null;

alter table public.job_requests enable row level security;

-- Members see their workspace's requests (and so the results).
create policy job_requests_select on public.job_requests for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Owners and editors may insert directly (the sweep hands them to the worker),
-- but only as themselves and only as a fresh request. enqueue_job() is the
-- usual way in; it also hands the job over immediately.
create policy job_requests_insert on public.job_requests for insert to authenticated
  with check (
    public.can_edit_workspace(workspace_id)
    and requested_by = (select auth.uid())
    and status = 'queued'
  );

-- Hands one request to Graphile Worker, if its schema exists. A lead search
-- with a fresh cached answer is finished on the spot instead. Returns true
-- if the request was handed over or answered. Internal: called by
-- enqueue_job() and by the worker's sweep (as the service role).
create function public.dispatch_job_request(request_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r public.job_requests;
  cached jsonb;
  max_tries integer;
begin
  select * into r from public.job_requests where id = request_id for update;
  if r.id is null or r.status <> 'queued' or r.enqueued_at is not null then
    return false;
  end if;

  if r.kind = 'lead_search' then
    select c.value into cached from public.worker_cache c
    where c.key = public.lead_search_cache_key(r.payload ->> 'category', r.payload ->> 'place')
      and c.expires_at > now();
    if cached is not null then
      update public.job_requests set
        status = 'done', result = cached || '{"cached": true}', enqueued_at = now(),
        started_at = now(), finished_at = now(), updated_at = now()
      where id = r.id;
      return true;
    end if;
  end if;

  if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'graphile_worker') then
    return false;
  end if;

  -- A site audit row can only be finished once, so it isn't retried.
  max_tries := case r.kind when 'site_audit' then 1 else 3 end;
  -- Dynamic SQL so this function compiles (and tests run) without the schema.
  execute 'select graphile_worker.add_job(identifier => $1, payload => $2, max_attempts => $3, job_key => $4)'
    using r.kind,
      json_build_object('request_id', r.id, 'workspace_id', r.workspace_id),
      max_tries,
      'job_request:' || r.id::text;
  update public.job_requests set enqueued_at = now(), updated_at = now() where id = r.id;
  return true;
end;
$$;

-- The web app's way to ask for background work. Owners and editors only.
-- Returns the request id; poll public.job_requests for status and result.
--   lead_search: { category, place }
--   site_audit:  { audit_id }   (start it first with public.start_site_audit)
--   google_sync: { connection_id }
create function public.enqueue_job(ws uuid, kind text, payload jsonb default '{}')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r uuid;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can start background work.' using errcode = '42501';
  end if;
  if kind is null or kind not in ('lead_search', 'site_audit', 'google_sync') then
    raise exception 'Unknown kind of job.' using errcode = '22023';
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
  values (ws, kind, payload, (select auth.uid()))
  returning id into r;
  perform public.dispatch_job_request(r);
  return r;
end;
$$;

-- For the worker's sweep: hands over requests that were recorded while the
-- worker's schema was missing (or inserted directly). Returns how many.
create function public.dispatch_pending_job_requests(max_count integer default 100)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  rid uuid;
  n integer := 0;
begin
  for rid in
    select id from public.job_requests
    where status = 'queued' and enqueued_at is null
    order by created_at
    limit least(greatest(coalesce(max_count, 100), 1), 1000)
  loop
    if public.dispatch_job_request(rid) then
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;

revoke all on public.worker_cache, public.job_requests from anon, authenticated;
revoke all on function public.lead_search_cache_key(text, text), public.dispatch_job_request(uuid),
  public.enqueue_job(uuid, text, jsonb), public.dispatch_pending_job_requests(integer) from public, anon, authenticated;
grant all on public.worker_cache, public.job_requests to service_role;
grant select on public.job_requests to authenticated;
grant insert (workspace_id, kind, payload) on public.job_requests to authenticated;
grant execute on function public.enqueue_job(uuid, text, jsonb) to authenticated, service_role;
grant execute on function public.lead_search_cache_key(text, text), public.dispatch_job_request(uuid),
  public.dispatch_pending_job_requests(integer) to service_role;
