-- Slice 8, "Ads and social": uploaded images and videos for posts, and alt
-- text that is part of what an approver signs off.
--
-- * Files go to the private Storage bucket content-media under
--   ws/<workspace_id>/<file>. Members can read their workspace's files;
--   owners and editors can add, replace and remove them. Nobody else sees
--   them: the posting runner (service role) hands networks short-lived signed
--   links when it posts.
-- * content_items.media_urls holds either https:// links or uploaded files as
--   "storage:ws/<workspace_id>/<file>", always inside the item's own workspace.
-- * content_items.media_meta holds what is known about each file, by
--   position: {kind, mime, bytes, duration_seconds, width, height}. The web
--   app fills bytes and mime from Storage itself (content_media_info) and the
--   rest from the browser; it feeds the per-network size, length and format
--   checks, which the networks enforce again anyway.
-- * The approval hash now covers alt text too, so changing a description after
--   approval needs a new approval. Waiting and approved requests whose content
--   still matched are re-hashed here, so nothing already approved is dropped.

-- ---------------------------------------------------------------------------
-- Storage
-- ---------------------------------------------------------------------------

-- 1 GB per file: Threads' video limit, the largest climbOS uses. The project's
-- global upload limit (Storage settings) must be at least this for big videos.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('content-media', 'content-media', false, 1000000000,
  array['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- The workspace an object path belongs to ("ws/<uuid>/<file>"), or null.
create function public.content_media_workspace(object_name text)
returns uuid
language sql immutable set search_path = ''
as $$
  select case
    when object_name ~* '^ws/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$'
    then split_part(object_name, '/', 2)::uuid
  end
$$;

create policy content_media_select on storage.objects for select to authenticated
  using (bucket_id = 'content-media' and public.is_workspace_member(public.content_media_workspace(name)));
create policy content_media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'content-media' and public.can_edit_workspace(public.content_media_workspace(name)));
create policy content_media_update on storage.objects for update to authenticated
  using (bucket_id = 'content-media' and public.can_edit_workspace(public.content_media_workspace(name)))
  with check (bucket_id = 'content-media' and public.can_edit_workspace(public.content_media_workspace(name)));
create policy content_media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'content-media' and public.can_edit_workspace(public.content_media_workspace(name)));

-- Size and type of uploaded files, as Storage recorded them, for members of the workspace.
create function public.content_media_info(ws uuid, paths text[])
returns table (path text, bytes bigint, mime text)
language sql stable security definer set search_path = ''
as $$
  select o.name, case when o.metadata ->> 'size' ~ '^[0-9]{1,15}$' then (o.metadata ->> 'size')::bigint end, o.metadata ->> 'mimetype'
  from storage.objects o
  where public.is_workspace_member(ws)
    and cardinality(paths) <= 20
    and o.bucket_id = 'content-media'
    and o.name = any (paths)
    and public.content_media_workspace(o.name) = ws
$$;

-- ---------------------------------------------------------------------------
-- content_items
-- ---------------------------------------------------------------------------

alter table public.content_items
  add column media_meta jsonb not null default '[]'
    check (case when jsonb_typeof(media_meta) = 'array'
      then jsonb_array_length(media_meta) <= 10 and char_length(media_meta::text) <= 10000 else false end);

-- As in the content migration, plus uploaded files and the media lists lining up.
create or replace function public.content_items_links()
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
    if u ~ '^storage:' then
      if public.content_media_workspace(substr(u, 9)) is distinct from new.workspace_id then
        raise exception 'Media files must be uploaded to this workspace.' using errcode = '23514';
      end if;
    elsif u !~ '^https://' or char_length(u) > 2000 then
      raise exception 'Media links must start with https://.' using errcode = '23514';
    end if;
  end loop;
  if cardinality(new.media_alt) > cardinality(new.media_urls)
     or jsonb_typeof(new.media_meta) is distinct from 'array'
     or jsonb_array_length(new.media_meta) > cardinality(new.media_urls) then
    raise exception 'Media details don''t match the media.' using errcode = '23514';
  end if;
  new.channels := coalesce((select array_agg(distinct c order by c) from unnest(new.channels) as c), '{}');
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- The approval hash covers alt text
-- ---------------------------------------------------------------------------

create function public.content_publish_hash_with_alt(item public.content_items)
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
    'alt', to_jsonb(item.media_alt),
    'at', extract(epoch from item.scheduled_at)
  )::text, 'UTF8')), 'hex')
$$;

-- Requests that still matched their item keep matching after the switch.
update public.approvals a
set payload_hash = public.content_publish_hash_with_alt(ci),
  payload = case when a.payload ? 'content_hash'
    then jsonb_set(a.payload, '{content_hash}', to_jsonb(public.content_publish_hash_with_alt(ci))) else a.payload end
from public.content_items ci
where ci.approval_id = a.id
  and a.workspace_id = ci.workspace_id
  and a.kind = 'content.publish'
  and a.status in ('pending', 'approved')
  and a.payload_hash = public.content_publish_hash(ci);

create or replace function public.content_publish_hash(item public.content_items)
returns text
language sql immutable set search_path = ''
as $$
  select public.content_publish_hash_with_alt(item)
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.content_media_workspace(text), public.content_media_info(uuid, text[]),
  public.content_publish_hash_with_alt(public.content_items)
  from public, anon, authenticated;
-- The storage policies run as the caller.
grant execute on function public.content_media_workspace(text) to authenticated, service_role;
grant execute on function public.content_media_info(uuid, text[]) to authenticated, service_role;
grant execute on function public.content_publish_hash_with_alt(public.content_items) to service_role;

grant insert (media_meta) on public.content_items to authenticated;
grant update (media_meta) on public.content_items to authenticated;
