-- Slice 8, "Ads and social": posting approved content to social networks.
--
-- * The posting runner (the worker's publish_due_posts task, service role)
--   claims scheduled posts whose time has come with claim_due_posts(), which
--   takes a short lease using FOR UPDATE SKIP LOCKED so two runners never post
--   the same item. A post is claimed only while its approval is still the
--   approved one and its content still matches the approved hash.
-- * The runner posts to each channel and reports with mark_post_result().
--   post_attempts keeps one row per post and network (status, the network's
--   post id and link, the last error, attempt count). The item becomes
--   'published' only when every channel succeeded; failed channels are retried
--   with backoff up to five attempts; channels already published are never
--   posted again. When nothing is left to retry, publish_state says what
--   happened: 'partial', 'failed' or 'dry_run' (no account connected).
-- * Members read post_attempts; only the service role writes them.
-- * media_alt holds alt text for media_urls, by position.

alter table public.content_items
  add column media_alt text[] not null default '{}'
    check (cardinality(media_alt) <= 10 and char_length(array_to_string(media_alt, '')) <= 20000),
  -- Set by the posting runner only. null: not tried yet.
  add column publish_state text
    check (publish_state in ('retrying', 'partial', 'failed', 'dry_run', 'done')),
  -- While set and in the future, no runner claims the item (a lease or a retry backoff).
  add column publish_lease_until timestamptz;

create index content_items_due_idx on public.content_items (scheduled_at)
  where status = 'scheduled';

create type public.post_attempt_status as enum ('published', 'failed', 'skipped');

create table public.post_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  content_id uuid not null references public.content_items (id) on delete cascade,
  network text not null check (network in ('linkedin', 'x', 'facebook', 'instagram', 'threads', 'bluesky')),
  status public.post_attempt_status not null,
  connection_id uuid references public.connections (id) on delete set null,
  platform_post_id text check (char_length(platform_post_id) <= 500),
  platform_url text check (platform_url ~ '^https://' and char_length(platform_url) <= 2000),
  error text check (char_length(error) <= 1000),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  attempted_at timestamptz not null default now(),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (content_id, network),
  check (status <> 'published' or (platform_post_id is not null and published_at is not null))
);
create index post_attempts_workspace_idx on public.post_attempts (workspace_id, attempted_at desc);

alter table public.post_attempts enable row level security;
create policy post_attempts_select on public.post_attempts for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Unscheduling (or cancelling) a post clears the runner's state, so a
-- re-approved post is tried afresh. Channels already published stay recorded
-- and are skipped.
create function public.content_items_publish_reset()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status = 'scheduled' and new.status in ('idea', 'draft', 'cancelled') then
    new.publish_state := null;
    new.publish_lease_until := null;
  end if;
  return new;
end;
$$;
create trigger content_items_d_publish_reset before update on public.content_items
  for each row execute function public.content_items_publish_reset();

-- ---------------------------------------------------------------------------
-- The posting runner's functions (service role only)
-- ---------------------------------------------------------------------------

create function public.claim_due_posts(max_items integer default 10, lease interval default interval '5 minutes')
returns table (
  content_id uuid,
  workspace_id uuid,
  title text,
  channels text[],
  texts jsonb,
  media_urls text[],
  media_alt text[],
  done_networks text[]
)
language plpgsql security definer set search_path = ''
as $$
begin
  if max_items is null or max_items < 1 or max_items > 100 then
    raise exception 'max_items must be from 1 to 100.' using errcode = '22023';
  end if;
  if lease is null or lease < interval '30 seconds' or lease > interval '1 hour' then
    raise exception 'The lease must be from 30 seconds to an hour.' using errcode = '22023';
  end if;
  return query
  with due as (
    select ci.id
    from public.content_items ci
    join public.approvals a on a.id = ci.approval_id and a.workspace_id = ci.workspace_id
    where ci.status = 'scheduled'
      and ci.scheduled_at <= now()
      and public.content_goes_out(ci.kind, ci.channels)
      and cardinality(ci.channels) > 0
      and (ci.publish_state is null or ci.publish_state = 'retrying')
      and (ci.publish_lease_until is null or ci.publish_lease_until <= now())
      and a.kind = 'content.publish'
      and a.status = 'approved'
      and a.payload_hash = public.content_publish_hash(ci)
    order by ci.scheduled_at
    limit max_items
    for update of ci skip locked
  ), leased as (
    update public.content_items ci
    set publish_lease_until = now() + lease
    from due
    where ci.id = due.id
    returning ci.id
  )
  select ci.id, ci.workspace_id, ci.title, ci.channels,
    coalesce((select jsonb_object_agg(c, public.content_text_for(ci, c)) from unnest(ci.channels) as c), '{}'::jsonb),
    ci.media_urls, ci.media_alt,
    coalesce((select array_agg(pa.network order by pa.network) from public.post_attempts pa
              where pa.content_id = ci.id and pa.status = 'published'), '{}')
  from public.content_items ci
  join leased on leased.id = ci.id
  order by ci.scheduled_at;
end;
$$;

-- Records what happened on each channel: results is
-- [{network, status: published|failed|skipped, post_id?, url?, error?, connection_id?}].
-- Returns the item's publish_state afterwards ('done' when it is published).
create function public.mark_post_result(item uuid, results jsonb)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  max_attempts constant integer := 5;
  ci public.content_items;
  r jsonb;
  ch text;
  st text;
  conn uuid;
  n_channels integer;
  n_published integer;
  n_retry integer;
  n_failed integer;
  most integer;
  outcome text;
begin
  select * into ci from public.content_items where id = item for update;
  if ci.id is null then
    raise exception 'Post not found.' using errcode = 'P0002';
  end if;
  if ci.status <> 'scheduled' then
    raise exception 'Only scheduled posts can be marked.' using errcode = 'P0001';
  end if;
  if jsonb_typeof(results) is distinct from 'array' then
    raise exception 'Results must be a list.' using errcode = '22023';
  end if;

  for r in select value from jsonb_array_elements(results) loop
    ch := r ->> 'network';
    st := r ->> 'status';
    if ch is null or not (ch = any (ci.channels)) then
      raise exception 'That channel isn''t on this post.' using errcode = '22023';
    end if;
    if st is null or st not in ('published', 'failed', 'skipped') then
      raise exception 'Unknown result status.' using errcode = '22023';
    end if;
    if st = 'published' and nullif(btrim(r ->> 'post_id'), '') is null then
      raise exception 'A published result needs the network''s post id.' using errcode = '22023';
    end if;
    conn := null;
    if r ? 'connection_id' and r ->> 'connection_id' ~* '^[0-9a-f-]{36}$' then
      select c.id into conn from public.connections c
      where c.id = (r ->> 'connection_id')::uuid and c.workspace_id = ci.workspace_id;
    end if;

    insert into public.post_attempts as pa (workspace_id, content_id, network, status, connection_id,
      platform_post_id, platform_url, error, attempt_count, attempted_at, published_at)
    values (ci.workspace_id, ci.id, ch, st::public.post_attempt_status, conn,
      case when st = 'published' then left(r ->> 'post_id', 500) end,
      case when st = 'published' and r ->> 'url' ~ '^https://' then left(r ->> 'url', 2000) end,
      case when st <> 'published' then left(coalesce(nullif(r ->> 'error', ''), 'Unknown error'), 1000) end,
      case when st = 'skipped' then 0 else 1 end,
      now(),
      case when st = 'published' then now() end)
    on conflict (content_id, network) do update set
      status = excluded.status,
      connection_id = coalesce(excluded.connection_id, pa.connection_id),
      platform_post_id = excluded.platform_post_id,
      platform_url = excluded.platform_url,
      error = excluded.error,
      attempt_count = pa.attempt_count + excluded.attempt_count,
      attempted_at = now(),
      published_at = excluded.published_at,
      updated_at = now()
    -- A channel that already went out is never overwritten.
    where pa.status <> 'published';
  end loop;

  select count(*),
    count(*) filter (where pa.status = 'published'),
    count(*) filter (where pa.status is null or (pa.status = 'failed' and pa.attempt_count < max_attempts)),
    count(*) filter (where pa.status = 'failed'),
    coalesce(max(pa.attempt_count), 0)
  into n_channels, n_published, n_retry, n_failed, most
  from unnest(ci.channels) as c
  left join public.post_attempts pa on pa.content_id = ci.id and pa.network = c;

  if n_published = n_channels then
    outcome := 'done';
    update public.content_items set status = 'published', published_at = now(), publish_state = 'done', publish_lease_until = null
    where id = ci.id;
    perform public.write_audit(ci.workspace_id, 'content.published', 'content_item', ci.id::text,
      jsonb_build_object('channels', to_jsonb(ci.channels)));
  elsif n_retry > 0 then
    outcome := 'retrying';
    -- 2, 4, 8, 16 minutes between tries.
    update public.content_items set publish_state = 'retrying',
      publish_lease_until = now() + least(interval '1 hour', interval '1 minute' * power(2, greatest(most, 1)))
    where id = ci.id;
  else
    outcome := case when n_published > 0 then 'partial' when n_failed > 0 then 'failed' else 'dry_run' end;
    update public.content_items set publish_state = outcome, publish_lease_until = null where id = ci.id;
    perform public.write_audit(ci.workspace_id, 'content.publish_' || outcome, 'content_item', ci.id::text,
      jsonb_build_object('published', n_published, 'channels', n_channels));
    if outcome in ('partial', 'failed') then
      perform public.notify(ci.workspace_id, 'content.publish_' || outcome,
        case when outcome = 'partial' then 'Posted to some channels only: ' else 'Couldn''t post: ' end || ci.title,
        'Open the post to see what each network said.', public.workspace_path(ci.workspace_id, 'calendar/' || ci.id::text), 'editors');
    end if;
  end if;
  return outcome;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.post_attempts from anon, authenticated;
grant all on public.post_attempts to service_role;
grant select on public.post_attempts to authenticated;

-- People write alt text; publish_state and the lease belong to the runner.
grant insert (media_alt) on public.content_items to authenticated;
grant update (media_alt) on public.content_items to authenticated;

revoke all on function public.content_items_publish_reset(),
  public.claim_due_posts(integer, interval),
  public.mark_post_result(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.claim_due_posts(integer, interval), public.mark_post_result(uuid, jsonb) to service_role;
