-- Web app security fixes (not yet applied):
--   workspace_rate_counters + workspace_rate_hit(): per-workspace limits for
--     actions that call outside services from the web app (inline lead search).
--   webhook_receipts: Shopify webhook replay protection.

-- Per-workspace rate limits for actions that call outside services straight
-- from the web app (the inline lead search hits the public map services).
-- One row per workspace, bucket and window; old windows are dropped on the
-- first hit of a new one.

create table public.workspace_rate_counters (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  bucket text not null check (char_length(bucket) between 1 and 40),
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (workspace_id, bucket, window_start)
);

alter table public.workspace_rate_counters enable row level security;
-- No policies: only the function below (security definer) reads or writes it.

-- Counts one hit for the caller's workspace. Returns false once the workspace
-- is over max_hits in the current window. Owners and editors only.
create function public.workspace_rate_hit(ws uuid, bucket_in text, max_hits integer, window_seconds integer default 3600)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  win timestamptz;
  n integer;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can do this.' using errcode = '42501';
  end if;
  if bucket_in is null or char_length(bucket_in) not between 1 and 40
     or max_hits is null or max_hits < 1 or window_seconds is null or window_seconds not between 60 and 86400 then
    raise exception 'Invalid rate limit.' using errcode = '22023';
  end if;
  win := to_timestamp(floor(extract(epoch from now()) / window_seconds) * window_seconds);
  insert into public.workspace_rate_counters as c (workspace_id, bucket, window_start, hits)
  values (ws, bucket_in, win, 1)
  on conflict (workspace_id, bucket, window_start) do update set hits = c.hits + 1
  returning c.hits into n;
  if n = 1 then
    delete from public.workspace_rate_counters c
    where c.workspace_id = ws and c.bucket = bucket_in and c.window_start < win;
  end if;
  return n <= max_hits;
end;
$$;

revoke all on function public.workspace_rate_hit(uuid, text, integer, integer) from public, anon;
grant execute on function public.workspace_rate_hit(uuid, text, integer, integer) to authenticated, service_role;

-- Webhook deliveries already handled, by provider and delivery id (Shopify's
-- X-Shopify-Webhook-Id), so a captured delivery can't be replayed. Rows older
-- than a week are dropped by the web app; the route also refuses deliveries
-- triggered more than two days ago, so older ids never need remembering.
create table public.webhook_receipts (
  provider text not null check (char_length(provider) between 1 and 40),
  id text not null check (char_length(id) between 1 and 200),
  received_at timestamptz not null default now(),
  primary key (provider, id)
);
create index webhook_receipts_received_idx on public.webhook_receipts (received_at);

alter table public.webhook_receipts enable row level security;
-- No policies: service role only.
