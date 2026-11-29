-- Cleanup jobs run by the worker's crontab (apps/worker/src/tasks/cleanup.ts).
-- Service role only.
--
-- * expire_stuck_ai_runs(): an AI run left in 'running' (the server died or
--   timed out between start_ai_run() and finish_ai_run()) is failed after 15
--   minutes and its credits are given back, exactly as finish_ai_run() does
--   for a failed run. Until then it counts towards the daily cap.
-- * prune_old_rows(): deletes history nobody needs any more, in batches:
--     webhook deliveries (and their attempts) older than 30 days; failed
--     ones are kept 90 days so owners can see what went wrong; pending ones
--     older than 90 days (an endpoint disabled mid-retry) go too,
--     api_rate_counters windows older than an hour,
--     read notifications older than 180 days (unread ones stay).
--   Expired worker_cache rows and finished job_requests are already pruned
--   by the worker_cleanup task (apps/worker/src/tasks/maintenance.ts).

create index if not exists ai_runs_running_idx on public.ai_runs (created_at) where status = 'running';
create index if not exists notifications_read_created_idx on public.notifications (created_at) where read_at is not null;
create index if not exists webhook_deliveries_created_idx on public.webhook_deliveries (created_at);

-- Fails AI runs that have been running longer than older_than and refunds
-- their credits. Returns how many runs were failed.
create function public.expire_stuck_ai_runs(older_than interval default interval '15 minutes', max_count integer default 500)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if older_than is null or older_than < interval '5 minutes' then
    raise exception 'AI runs can only be expired after at least 5 minutes.' using errcode = '22023';
  end if;
  with stuck as (
    select r.id from public.ai_runs r
    where r.status = 'running' and r.created_at < now() - older_than
    order by r.created_at
    limit least(greatest(coalesce(max_count, 500), 1), 5000)
    for update skip locked
  ), failed as (
    update public.ai_runs r set
      status = 'failed',
      error = 'Timed out: the AI run did not finish.',
      output = null,
      finished_at = now()
    from stuck where r.id = stuck.id
    returning r.id, r.workspace_id, r.feature, r.credits, r.own_key
  ), refunds as (
    insert into public.credit_ledger (workspace_id, delta, reason, reference)
    select f.workspace_id, f.credits, 'AI refund: ' || f.feature, 'ai_refund:' || f.id::text
    from failed f where not f.own_key and f.credits > 0
    on conflict (workspace_id, reference) do nothing
  )
  select count(*) into n from failed;
  return n;
end;
$$;

-- Deletes old rows, at most batch_size per kind per call. Returns the counts;
-- call again while any count equals batch_size.
create function public.prune_old_rows(batch_size integer default 5000)
returns table (webhook_deliveries integer, webhook_attempts integer, api_rate_counters integer, notifications integer)
language plpgsql security definer set search_path = ''
as $$
declare
  lim integer := least(greatest(coalesce(batch_size, 5000), 1), 50000);
  doomed uuid[];
  n_deliveries integer;
  n_attempts integer;
  n_counters integer;
  n_notifications integer;
begin
  select coalesce(array_agg(d.id), '{}') into doomed from (
    select d.id from public.webhook_deliveries d
    where (d.status = 'succeeded' and d.created_at < now() - interval '30 days')
       or (d.status in ('failed', 'pending', 'sending') and d.created_at < now() - interval '90 days')
    order by d.created_at
    limit lim
  ) d;
  -- Attempts go with their delivery (on delete cascade); count them first.
  select count(*) into n_attempts from public.webhook_attempts a where a.delivery_id = any (doomed);
  delete from public.webhook_deliveries d where d.id = any (doomed);
  get diagnostics n_deliveries = row_count;

  delete from public.api_rate_counters c where (c.key_id, c.window_start) in (
    select x.key_id, x.window_start from public.api_rate_counters x
    where x.window_start < now() - interval '1 hour'
    limit lim
  );
  get diagnostics n_counters = row_count;

  delete from public.notifications x where x.id in (
    select y.id from public.notifications y
    where y.read_at is not null and y.created_at < now() - interval '180 days'
    order by y.created_at
    limit lim
  );
  get diagnostics n_notifications = row_count;

  return query select n_deliveries, n_attempts, n_counters, n_notifications;
end;
$$;

revoke all on function public.expire_stuck_ai_runs(interval, integer), public.prune_old_rows(integer)
  from public, anon, authenticated;
grant execute on function public.expire_stuck_ai_runs(interval, integer), public.prune_old_rows(integer)
  to service_role;
