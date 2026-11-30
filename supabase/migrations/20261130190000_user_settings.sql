-- Personal settings: what each signed-in person sets for themselves, across
-- every workspace they belong to.
--
-- 1. Name and photo live on public.profiles, which teammates can already read
--    (profiles_select). full_name is the display name: it starts as the
--    Google account's name (handle_new_user) and the person can change it.
--    avatar_path is a photo they uploaded to the public "avatars" bucket;
--    without one the Google photo (avatar_url) is shown, and removing the
--    photo clears both.
-- 2. public.user_settings: one private row per person (theme, time zone,
--    language, notification preferences). Only its owner reads or writes it.
-- 3. Notification preferences: each notification kind belongs to a category
--    (notification_category); notification_wanted() says whether a person
--    wants email or push for it, falling back to notification_defaults().
--    claim_notification_deliveries() hands push and email senders only what
--    people asked for. The bell (in-app list) always shows everything.
-- 4. A notification when someone replies to outreach (it had none).
-- 5. shell_context() also returns the caller's name, photo, theme and the
--    workspace's credits (for the account menu); workspace_member_profiles()
--    returns photos.

-- ---------------------------------------------------------------------------
-- 1. Name and photo
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column avatar_path text,
  add constraint profiles_avatar_path_check check (
    avatar_path is null
    or (avatar_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9_-]{1,64}\.(png|jpg|webp)$' and split_part(avatar_path, '/', 1) = id::text)
  ),
  add constraint profiles_full_name_len check (full_name is null or char_length(full_name) between 1 and 80) not valid;

grant update (avatar_path) on public.profiles to authenticated;

-- Photos: public (teammates' browsers load them by address, and they're cached),
-- 1 MB, PNG/JPEG/WebP. Paths are "<user uuid>/<file>"; only that person writes there.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 1000000, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy avatars_select on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text);
create policy avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text
    and name ~ '^[0-9a-f-]{36}/[A-Za-z0-9_-]{1,64}\.(png|jpg|webp)$');
create policy avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text)
  with check (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text);
create policy avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and split_part(name, '/', 1) = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- 2. Personal settings
-- ---------------------------------------------------------------------------

create table public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  theme text not null default 'system' check (theme in ('light', 'dark', 'system')),
  -- null: the browser's own time zone.
  time_zone text check (time_zone is null or (char_length(time_zone) <= 64 and time_zone ~ '^[A-Za-z0-9_+/-]+$')),
  language text not null default 'en' check (language in ('en')),
  -- { category: { email: bool, push: bool } }; missing entries use notification_defaults().
  notification_prefs jsonb not null default '{}' check (jsonb_typeof(notification_prefs) = 'object' and octet_length(notification_prefs::text) <= 2000),
  updated_at timestamptz not null default now()
);

alter table public.user_settings enable row level security;
create policy user_settings_select on public.user_settings for select to authenticated
  using (user_id = (select auth.uid()));
create policy user_settings_insert on public.user_settings for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy user_settings_update on public.user_settings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.user_settings from anon, authenticated;
grant all on public.user_settings to service_role;
grant select, insert (user_id, theme, time_zone, language), update (theme, time_zone, language) on public.user_settings to authenticated;

-- The categories people choose for, and what they get until they choose.
-- Keep in step with NOTIFICATION_CATEGORIES in apps/web/src/lib/user-settings.ts.
create function public.notification_defaults()
returns jsonb
language sql immutable set search_path = ''
as $$
  select '{
    "approvals":  {"email": true,  "push": true},
    "jobs":       {"email": false, "push": true},
    "outreach":   {"email": true,  "push": true},
    "responses":  {"email": false, "push": true},
    "publishing": {"email": false, "push": true},
    "ads":        {"email": true,  "push": true},
    "weekly":     {"email": true,  "push": false}
  }'::jsonb
$$;

-- Which category a notification kind belongs to (null: none, always pushed, never emailed).
create function public.notification_category(kind text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when kind like 'approval.%' then 'approvals'
    when kind like 'job.%' or kind like 'audit.%' then 'jobs'
    when kind like 'outreach.%' then 'outreach'
    when kind in ('page.submission', 'feedback.received') then 'responses'
    when kind like 'content.%' then 'publishing'
    when kind like 'ads.%' then 'ads'
    when kind like 'weekly.%' then 'weekly'
  end
$$;

-- Time zones must be real; categories and channels must be known.
create function public.user_settings_check()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  cat text;
  val jsonb;
begin
  if new.time_zone is not null and not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = new.time_zone) then
    raise exception 'Choose a time zone from the list.' using errcode = '22023';
  end if;
  for cat, val in select * from jsonb_each(new.notification_prefs) loop
    if not (public.notification_defaults() ? cat) or jsonb_typeof(val) <> 'object'
      or exists (select 1 from jsonb_each(val) c where c.key not in ('email', 'push') or jsonb_typeof(c.value) <> 'boolean') then
      raise exception 'Unknown notification setting.' using errcode = '22023';
    end if;
  end loop;
  new.updated_at := now();
  return new;
end;
$$;
create trigger user_settings_check before insert or update on public.user_settings
  for each row execute function public.user_settings_check();

-- Turns one channel of one category on or off for the caller, leaving the
-- rest as they are (two tabs changing different switches don't clash).
create function public.set_my_notification_pref(category text, channel text, enabled boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  prefs jsonb;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if not (public.notification_defaults() ? category) or channel not in ('email', 'push') or enabled is null then
    raise exception 'Unknown notification setting.' using errcode = '22023';
  end if;
  insert into public.user_settings (user_id) values (me) on conflict (user_id) do nothing;
  update public.user_settings s
  set notification_prefs = jsonb_set(s.notification_prefs, array[category],
    coalesce(s.notification_prefs -> category, '{}'::jsonb) || jsonb_build_object(channel, enabled))
  where s.user_id = me
  returning s.notification_prefs into prefs;
  return prefs;
end;
$$;

-- Whether this person wants this kind of notification by email or push.
create function public.notification_wanted(uid uuid, kind text, channel text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when public.notification_category(kind) is null then channel = 'push'
    else coalesce(
      (select (s.notification_prefs -> public.notification_category(kind) ->> channel)::boolean
       from public.user_settings s where s.user_id = uid),
      (public.notification_defaults() -> public.notification_category(kind) ->> channel)::boolean,
      false)
  end
$$;

-- For the senders (service role): claims up to max_count unread notifications
-- from the last hour not yet handed to this channel, marks them handled, and
-- returns the ones their people want on it, with the address for email.
-- Unwanted ones are marked too, so they are never looked at again.
alter table public.notifications add column if not exists emailed_at timestamptz;

create function public.claim_notification_deliveries(channel text, max_count integer default 100)
returns table (id uuid, user_id uuid, workspace_id uuid, kind text, title text, body text, link text, email text, name text)
language plpgsql security definer set search_path = ''
as $$
begin
  if channel not in ('email', 'push') then
    raise exception 'Unknown channel.' using errcode = '22023';
  end if;
  return query
  with picked as (
    select n.id from public.notifications n
    where n.read_at is null
      and n.created_at > now() - interval '1 hour'
      and case channel when 'push' then n.pushed_at is null else n.emailed_at is null end
    order by n.created_at
    limit least(greatest(coalesce(max_count, 100), 1), 500)
    for update skip locked
  ), claimed as (
    update public.notifications n
    set pushed_at = case when channel = 'push' then now() else n.pushed_at end,
        emailed_at = case when channel = 'email' then now() else n.emailed_at end
    from picked
    where n.id = picked.id
    returning n.id, n.user_id, n.workspace_id, n.kind, n.title, n.body, n.link, n.created_at
  )
  select c.id, c.user_id, c.workspace_id, c.kind, c.title, c.body, c.link, p.email, p.full_name
  from claimed c
  join public.profiles p on p.id = c.user_id
  where public.notification_wanted(c.user_id, c.kind, channel)
  order by c.created_at;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Outreach replies
-- ---------------------------------------------------------------------------

-- Whoever made the batch hears about a reply; if they've left, owners and editors do.
create function public.notify_outreach_reply()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  creator uuid;
  who text := coalesce(nullif(btrim(new.vars ->> 'full_name'), ''), new.email);
  title text := left('Reply from ' || who, 200);
  link text := public.workspace_path(new.workspace_id, 'leads/outreach/' || new.batch_id::text);
  n integer := 0;
begin
  if new.status <> 'replied' or old.status = 'replied' then
    return null;
  end if;
  select b.created_by into creator from public.outreach_batches b where b.id = new.batch_id;
  if creator is not null then
    n := public.notify(new.workspace_id, 'outreach.reply', title, left(new.reply_excerpt, 300), link, 'user', creator);
  end if;
  if n = 0 then
    perform public.notify(new.workspace_id, 'outreach.reply', title, left(new.reply_excerpt, 300), link, 'editors');
  end if;
  return null;
end;
$$;
create trigger outreach_items_notify_reply after update of status on public.outreach_items
  for each row execute function public.notify_outreach_reply();

-- ---------------------------------------------------------------------------
-- 5. The sidebar and member lists
-- ---------------------------------------------------------------------------

-- As before, plus me: { name, email, avatar_path, avatar_url, theme } and the
-- workspace's credit balance.
create or replace function public.shell_context(ws_slug text, max_items integer default 10)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with w as (
    select x.id from public.workspaces x where x.slug = ws_slug and public.is_workspace_member(x.id)
  )
  select jsonb_build_object(
    'admin_role', public.platform_admin_role(),
    'can_claim_admin', public.can_claim_first_admin(),
    'notifications', coalesce((
      select jsonb_agg(to_jsonb(n) order by n.created_at desc, n.id)
      from (
        select x.id, x.workspace_id, x.kind, x.title, x.body, x.link, x.read_at, x.created_at
        from public.notifications x
        where x.workspace_id = (select w.id from w) and x.user_id = (select auth.uid())
        order by x.created_at desc, x.id
        limit least(greatest(coalesce(max_items, 10), 1), 50)
      ) n
    ), '[]'),
    'unread', (
      select count(*) from public.notifications x
      where x.workspace_id = (select w.id from w) and x.user_id = (select auth.uid()) and x.read_at is null
    ),
    'me', (
      select jsonb_build_object('name', p.full_name, 'email', p.email, 'avatar_path', p.avatar_path, 'avatar_url', p.avatar_url,
        'theme', coalesce((select s.theme from public.user_settings s where s.user_id = p.id), 'system'))
      from public.profiles p where p.id = (select auth.uid())
    ),
    'credits', (select public.credit_balance(w.id) from w)
  )
$$;

drop function public.workspace_member_profiles(uuid);
create function public.workspace_member_profiles(ws uuid)
returns table (id uuid, email text, full_name text, avatar_path text, avatar_url text)
language sql stable security invoker set search_path = ''
as $$
  select p.id, p.email, p.full_name, p.avatar_path, p.avatar_url
  from public.workspace_members m
  join public.profiles p on p.id = m.user_id
  where m.workspace_id = ws
  order by p.email
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.notification_defaults(), public.notification_category(text), public.user_settings_check(),
  public.set_my_notification_pref(text, text, boolean), public.notification_wanted(uuid, text, text),
  public.claim_notification_deliveries(text, integer), public.notify_outreach_reply(),
  public.workspace_member_profiles(uuid)
  from public, anon, authenticated;
grant execute on function public.notification_defaults(), public.notification_category(text), public.notification_wanted(uuid, text, text),
  public.claim_notification_deliveries(text, integer), public.set_my_notification_pref(text, text, boolean),
  public.workspace_member_profiles(uuid)
  to service_role;
grant execute on function public.set_my_notification_pref(text, text, boolean), public.workspace_member_profiles(uuid) to authenticated;
