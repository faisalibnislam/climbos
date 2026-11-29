-- Slice 7, "Retain and learn": the content calendar.
--
-- * content_items are ideas, drafts and planned posts (blog, social, email,
--   video). Members read them; owners and editors write them.
-- * An item that goes out through Climbos (kind 'social' or any social
--   channel) can only become 'scheduled' through an approval of kind
--   'content.publish'. request_content_publish() pins a hash of the post text
--   for every channel, the channels, the media and the time; the item is
--   scheduled only when an owner or editor approves that exact content.
--   Editing the text, channels, media or time while the request waits expires
--   it, and editing a scheduled item puts it back to draft.
-- * Only the posting runner (service role) marks those items 'published'.
--   There is no posting runner yet, so nothing is posted.
-- * Items without channels (a blog post, a video) are plain planning records:
--   editors move them through any status themselves.

create type public.content_kind as enum ('blog', 'social', 'email', 'video', 'other');
create type public.content_status as enum ('idea', 'draft', 'scheduled', 'published', 'cancelled');

create table public.content_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  -- The main text; channel_text holds per-network versions ({"x": "..."}).
  body text not null default '' check (char_length(body) <= 20000),
  kind public.content_kind not null default 'social',
  channels text[] not null default '{}'
    check (channels <@ array['linkedin', 'x', 'facebook', 'instagram', 'threads', 'bluesky']::text[]),
  channel_text jsonb not null default '{}' check (jsonb_typeof(channel_text) = 'object'),
  status public.content_status not null default 'idea',
  scheduled_at timestamptz,
  published_at timestamptz,
  owner_id uuid references auth.users (id) on delete set null,
  plan_item_id uuid references public.plan_items (id) on delete set null,
  campaign_id uuid references public.campaigns (id) on delete set null,
  media_urls text[] not null default '{}' check (cardinality(media_urls) <= 10),
  approval_id uuid references public.approvals (id) on delete set null,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'scheduled' or scheduled_at is not null),
  check (status <> 'published' or published_at is not null)
);
create index content_items_workspace_idx on public.content_items (workspace_id, scheduled_at);
create index content_items_status_idx on public.content_items (workspace_id, status, created_at desc);
create index content_items_plan_item_idx on public.content_items (plan_item_id) where plan_item_id is not null;

alter table public.content_items enable row level security;

create policy content_items_select on public.content_items for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy content_items_insert on public.content_items for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy content_items_update on public.content_items for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy content_items_delete on public.content_items for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Posted through Climbos (so it needs an approval) or only a planning record.
create function public.content_goes_out(k public.content_kind, chans text[])
returns boolean
language sql immutable set search_path = ''
as $$
  select k = 'social' or cardinality(coalesce(chans, '{}')) > 0
$$;

-- The text that would go to one channel: its own version, or the main text.
create function public.content_text_for(item public.content_items, channel text)
returns text
language sql immutable set search_path = ''
as $$
  select coalesce(nullif(btrim(item.channel_text ->> channel), ''), item.body)
$$;

-- A fingerprint of exactly what an approver signs off: the text per channel,
-- the channels, the media and the time.
create function public.content_publish_hash(item public.content_items)
returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'channels', to_jsonb(item.channels),
    'texts', coalesce((
      select jsonb_object_agg(c, public.content_text_for(item, c))
      from unnest(item.channels) as c
    ), '{}'::jsonb),
    'media', to_jsonb(item.media_urls),
    'at', extract(epoch from item.scheduled_at)
  )::text, 'UTF8')), 'hex')
$$;

create function public.expire_content_request(appr uuid, why text)
returns void
language sql security definer set search_path = ''
as $$
  update public.approvals set status = 'expired', decided_at = now(),
    decision_note = coalesce(decision_note, why)
  where id = appr and status = 'pending' and kind = 'content.publish'
$$;

-- ---------------------------------------------------------------------------
-- Integrity triggers (before triggers run in name order: a, b, c)
-- ---------------------------------------------------------------------------

-- Links stay inside the workspace; channels are de-duplicated and sorted.
create function public.content_items_links()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  u text;
begin
  if tg_op = 'UPDATE' and new.workspace_id <> old.workspace_id then
    raise exception 'Content can''t move between workspaces.' using errcode = '23514';
  end if;
  if new.plan_item_id is not null and not exists (
    select 1 from public.plan_items p where p.id = new.plan_item_id and p.workspace_id = new.workspace_id
  ) then
    raise exception 'That plan item belongs to another workspace.' using errcode = '23514';
  end if;
  if new.campaign_id is not null and not exists (
    select 1 from public.campaigns c where c.id = new.campaign_id and c.workspace_id = new.workspace_id
  ) then
    raise exception 'That campaign belongs to another workspace.' using errcode = '23514';
  end if;
  if new.owner_id is not null and not exists (
    select 1 from public.workspace_members m where m.workspace_id = new.workspace_id and m.user_id = new.owner_id
  ) then
    raise exception 'The owner must be a member of this workspace.' using errcode = '23514';
  end if;
  if new.approval_id is not null and (tg_op = 'INSERT' or new.approval_id is distinct from old.approval_id) and not exists (
    select 1 from public.approvals a where a.id = new.approval_id and a.workspace_id = new.workspace_id
  ) then
    raise exception 'That approval belongs to another workspace.' using errcode = '23514';
  end if;
  foreach u in array new.media_urls loop
    if u !~ '^https://' or char_length(u) > 2000 then
      raise exception 'Media links must start with https://.' using errcode = '23514';
    end if;
  end loop;
  new.channels := coalesce((select array_agg(distinct c order by c) from unnest(new.channels) as c), '{}');
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end;
$$;
create trigger content_items_a_links before insert or update on public.content_items
  for each row execute function public.content_items_links();

-- Changing what was (or is waiting to be) approved: a waiting request expires,
-- and a scheduled item goes back to draft.
create function public.content_items_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if public.content_publish_hash(new) is distinct from public.content_publish_hash(old)
     or new.kind is distinct from old.kind then
    if old.approval_id is not null then
      perform public.expire_content_request(old.approval_id, 'The post changed after the request.');
    end if;
    if old.status = 'scheduled' and new.status = 'scheduled' and public.content_goes_out(new.kind, new.channels) then
      new.status := 'draft';
    end if;
  elsif new.status = 'cancelled' and old.status <> 'cancelled' and old.approval_id is not null then
    perform public.expire_content_request(old.approval_id, 'The post was cancelled.');
  end if;
  return new;
end;
$$;
create trigger content_items_b_changed before update on public.content_items
  for each row execute function public.content_items_changed();

-- People (the authenticated and anon roles) can't schedule or publish a post
-- that goes out through Climbos; only approvals and the posting runner can.
-- Not security definer on purpose: current_user is the caller here, and the
-- approval trigger runs as the function owner.
create function public.content_items_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  by_person boolean := current_user in ('authenticated', 'anon');
  goes_out boolean := public.content_goes_out(new.kind, new.channels);
begin
  if by_person and tg_op = 'UPDATE' and old.status = 'published' and public.content_goes_out(old.kind, old.channels) then
    raise exception 'This post was already published and can''t be changed.' using errcode = '42501';
  end if;
  if by_person and goes_out and new.status in ('scheduled', 'published')
     and (tg_op = 'INSERT' or new.status is distinct from old.status
          or not public.content_goes_out(old.kind, old.channels)) then
    raise exception 'Posts are scheduled only through an approval. Ask for approval instead.' using errcode = '42501';
  end if;
  if new.status = 'published' and new.published_at is null then
    new.published_at := now();
  end if;
  return new;
end;
$$;
create trigger content_items_c_guard before insert or update on public.content_items
  for each row execute function public.content_items_guard();

create function public.content_items_deleted()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.approval_id is not null then
    perform public.expire_content_request(old.approval_id, 'The post was deleted.');
  end if;
  return old;
end;
$$;
create trigger content_items_deleted after delete on public.content_items
  for each row execute function public.content_items_deleted();

-- ---------------------------------------------------------------------------
-- Scheduling through approvals
-- ---------------------------------------------------------------------------

create function public.request_content_publish(item uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ci public.content_items;
  appr uuid;
  h text;
  c text;
  preview text;
begin
  select * into ci from public.content_items where id = item for update;
  if ci.id is null or not public.is_workspace_member(ci.workspace_id) then
    raise exception 'Post not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ci.workspace_id) then
    raise exception 'Only owners and editors can ask to schedule a post.' using errcode = '42501';
  end if;
  if ci.status not in ('idea', 'draft') then
    raise exception 'Only ideas and drafts can be sent for approval.' using errcode = 'P0001';
  end if;
  if cardinality(ci.channels) = 0 then
    raise exception 'Pick at least one channel first.' using errcode = 'P0001';
  end if;
  if ci.scheduled_at is null or ci.scheduled_at <= now() then
    raise exception 'Pick a time in the future first.' using errcode = 'P0001';
  end if;
  foreach c in array ci.channels loop
    if btrim(public.content_text_for(ci, c)) = '' then
      raise exception 'Write the post for every channel first.' using errcode = 'P0001';
    end if;
  end loop;

  if ci.approval_id is not null then
    perform public.expire_content_request(ci.approval_id, 'Replaced by a newer request.');
  end if;
  h := public.content_publish_hash(ci);
  preview := left(regexp_replace(public.content_text_for(ci, ci.channels[1]), '\s+', ' ', 'g'), 140);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ci.workspace_id, 'content.publish', 'Schedule post: ' || ci.title,
    'To ' || array_to_string(ci.channels, ', ') || ' at '
      || to_char(ci.scheduled_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC. "' || preview
      || case when char_length(preview) = 140 then '…' else '' end || '"',
    jsonb_build_object(
      'content_id', ci.id,
      'channels', to_jsonb(ci.channels),
      'scheduled_at', ci.scheduled_at,
      'texts', (select jsonb_object_agg(x, public.content_text_for(ci, x)) from unnest(ci.channels) as x),
      'media', to_jsonb(ci.media_urls),
      'content_hash', h),
    h, (select auth.uid()))
  returning id into appr;
  update public.content_items set approval_id = appr,
    status = case when status = 'idea' then 'draft'::public.content_status else status end
  where id = item;
  perform public.write_audit(ci.workspace_id, 'content.publish_requested', 'content_item', item::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h));
  return appr;
end;
$$;

-- Runs when decide_approval() approves: schedules the post if its content still
-- matches the approved hash and its time hasn't passed.
create function public.apply_content_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
begin
  if new.kind <> 'content.publish' or new.status <> 'approved' or old.status <> 'pending' then
    return new;
  end if;
  cid := (new.payload ->> 'content_id')::uuid;
  update public.content_items ci
  set status = 'scheduled'
  where ci.id = cid and ci.workspace_id = new.workspace_id
    and ci.status in ('idea', 'draft')
    and ci.approval_id = new.id
    and ci.scheduled_at > now()
    and public.content_publish_hash(ci) = new.payload_hash;
  if found then
    perform public.write_audit(new.workspace_id, 'content.scheduled', 'content_item', cid::text,
      jsonb_build_object('approval_id', new.id));
  end if;
  return new;
end;
$$;
create trigger approvals_content_publish after update of status on public.approvals
  for each row execute function public.apply_content_approval();

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.content_items from anon, authenticated;
revoke all on function
  public.content_goes_out(public.content_kind, text[]),
  public.content_text_for(public.content_items, text),
  public.content_publish_hash(public.content_items),
  public.expire_content_request(uuid, text),
  public.content_items_links(), public.content_items_changed(), public.content_items_guard(),
  public.content_items_deleted(), public.request_content_publish(uuid), public.apply_content_approval()
  from public, anon, authenticated;

grant all on public.content_items to service_role;

grant select, delete on public.content_items to authenticated;
grant insert (workspace_id, title, body, kind, channels, channel_text, status, scheduled_at, owner_id,
  plan_item_id, campaign_id, media_urls, created_by)
  on public.content_items to authenticated;
grant update (title, body, kind, channels, channel_text, status, scheduled_at, owner_id,
  plan_item_id, campaign_id, media_urls)
  on public.content_items to authenticated;

-- The guard runs as the caller, so the caller needs these helpers.
grant execute on function public.content_goes_out(public.content_kind, text[]) to authenticated, service_role;
grant execute on function public.content_text_for(public.content_items, text),
  public.content_publish_hash(public.content_items) to service_role;
grant execute on function public.request_content_publish(uuid) to authenticated, service_role;
-- Trigger functions run as their owner (or, for the guard, as the caller); no one calls them directly.
