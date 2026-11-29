-- In-app notifications and web push subscriptions.
--
-- public.notifications (foundation migration) already holds one row per
-- person: workspace, user, kind, title, body, link, read_at. This migration
-- adds the ways rows get there and leave:
--
--   * public.notify(): internal helper that writes one row per person in an
--     audience (members, editors, owners, or one user), for members only.
--   * triggers: approval requested (owners and editors), approval decided
--     (whoever asked), site audit finished or failed (whoever ran it), job
--     request finished or failed (whoever asked), landing page form and
--     feedback received (owners and editors; only if those tables exist).
--   * public.mark_notifications_read(): marks your own rows read.
--   * public.web_push_subscriptions: browser push endpoints, each person
--     manages only their own. The web app (apps/web/src/lib/push.ts) sends
--     to them only when VAPID keys are configured; pushed_at on a
--     notification records that it was handed to push.
--
-- Notifications and job requests are also published to Supabase Realtime
-- (when the supabase_realtime publication exists), so the bell and pages
-- waiting on background work update live. Realtime applies the select
-- policies, so people only receive rows they could read anyway.

alter table public.notifications
  add column if not exists pushed_at timestamptz,
  add constraint notifications_title_len check (char_length(title) <= 200),
  add constraint notifications_body_len check (body is null or char_length(body) <= 1000),
  add constraint notifications_link_check check (link is null or (link ~ '^/' and link !~ '^//' and char_length(link) <= 500));

create index if not exists notifications_unread_idx on public.notifications (user_id, workspace_id, created_at desc)
  where read_at is null;

-- Writes one notification per person in the audience. Internal (definer):
-- triggers and other definer functions call it; signed-in users can't.
--   audience: 'members' | 'editors' (owners and editors) | 'owners' | 'user'
--   target_user: the person, for audience 'user'
--   skip_user: someone to leave out (usually whoever caused the event)
-- Returns how many rows were written.
create function public.notify(
  ws uuid,
  kind text,
  title text,
  body text default null,
  link text default null,
  audience text default 'members',
  target_user uuid default null,
  skip_user uuid default null
)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if ws is null or kind is null or title is null then
    return 0;
  end if;
  if audience not in ('members', 'editors', 'owners', 'user') then
    raise exception 'Unknown notification audience.' using errcode = '22023';
  end if;
  insert into public.notifications (workspace_id, user_id, kind, title, body, link)
  select ws, m.user_id, left(kind, 100), left(title, 200), left(body, 1000),
    case when link ~ '^/' and link !~ '^//' then left(link, 500) end
  from public.workspace_members m
  where m.workspace_id = ws
    and (skip_user is null or m.user_id <> skip_user)
    and case audience
      when 'members' then true
      when 'editors' then m.role in ('owner', 'editor')
      when 'owners' then m.role = 'owner'
      when 'user' then m.user_id = target_user
    end;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The app path for a workspace page, like /app/acme/plan.
create function public.workspace_path(ws uuid, page text)
returns text
language sql stable security definer set search_path = ''
as $$
  select '/app/' || w.slug || coalesce('/' || nullif(page, ''), '') from public.workspaces w where w.id = ws
$$;

-- Marks your own notifications read: the given ids, or all of them (in one
-- workspace when ws is given) when ids is null. Returns how many changed.
create function public.mark_notifications_read(ids uuid[] default null, ws uuid default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  n integer;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if ids is not null and cardinality(ids) > 500 then
    raise exception 'Too many notifications at once.' using errcode = '22023';
  end if;
  update public.notifications set read_at = now()
  where user_id = me
    and read_at is null
    and (ids is null or id = any (ids))
    and (ws is null or workspace_id = ws);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

create function public.notify_approval_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.status = 'pending' then
    perform public.notify(new.workspace_id, 'approval.requested', 'Approval needed: ' || new.title,
      new.summary, public.workspace_path(new.workspace_id, 'approvals'), 'editors', null, new.requested_by);
  elsif tg_op = 'UPDATE' and old.status = 'pending' and new.status in ('approved', 'rejected')
    and new.requested_by is not null and new.requested_by is distinct from new.decided_by then
    perform public.notify(new.workspace_id, 'approval.' || new.status::text,
      case new.status when 'approved' then 'Approved: ' else 'Not approved: ' end || new.title,
      new.decision_note, public.workspace_path(new.workspace_id, 'approvals'), 'user', new.requested_by);
  end if;
  return null;
end;
$$;

create trigger approvals_notify after insert or update of status on public.approvals
  for each row execute function public.notify_approval_changed();

create function public.notify_site_audit_finished()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.status = 'running' and new.status in ('done', 'failed') then
    perform public.notify(new.workspace_id, 'audit.' || new.status::text,
      case new.status
        when 'done' then 'Site audit finished' || coalesce(': score ' || new.score::text, '')
        else 'Site audit failed'
      end,
      case new.status when 'done' then coalesce(new.plan_summary, new.url) else coalesce(new.error, new.url) end,
      public.workspace_path(new.workspace_id, 'plan'),
      case when new.created_by is null then 'editors' else 'user' end, new.created_by);
  end if;
  return null;
end;
$$;

create trigger site_audits_notify after update of status on public.site_audits
  for each row execute function public.notify_site_audit_finished();

-- Site audits notify through their own trigger, so their job requests don't.
-- Lead searches answered straight from the cache finish while the person is
-- still on the page, so they don't either. Retries (status back to queued)
-- don't; only the final failure does.
create function public.notify_job_request_finished()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  what text;
  page text;
begin
  if new.kind = 'site_audit' or new.requested_by is null
    or old.status not in ('queued', 'running') or new.status not in ('done', 'failed') then
    return null;
  end if;
  if new.status = 'done' and coalesce((new.result ->> 'cached')::boolean, false) then
    return null;
  end if;
  what := case new.kind
    when 'lead_search' then 'Lead search for ' || coalesce(new.payload ->> 'category', 'businesses')
      || coalesce(' in ' || (new.payload ->> 'place'), '')
    when 'google_sync' then 'Google data sync'
    else 'Background job'
  end;
  page := case new.kind
    when 'lead_search' then 'leads?request=' || new.id::text
    when 'google_sync' then 'measure'
    else null
  end;
  perform public.notify(new.workspace_id, 'job.' || new.status,
    left(what, 150) || case new.status when 'done' then ' finished' else ' failed' end,
    case
      when new.status = 'failed' then new.error
      when new.kind = 'lead_search' and jsonb_typeof(new.result -> 'companies') = 'array'
        then jsonb_array_length(new.result -> 'companies')::text || ' businesses found'
    end,
    public.workspace_path(new.workspace_id, page), 'user', new.requested_by);
  return null;
end;
$$;

create trigger job_requests_notify after update of status on public.job_requests
  for each row execute function public.notify_job_request_finished();

-- Landing page form submissions and feedback. Those tables come from other
-- migrations (page_submissions, feedback); the triggers are only created if
-- the tables exist when this runs. The function reads the row as JSON so it
-- doesn't depend on their columns beyond workspace_id.
create function public.notify_inbound_message()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := to_jsonb(new);
  ws uuid;
begin
  ws := nullif(r ->> 'workspace_id', '')::uuid;
  if ws is null then
    return null;
  end if;
  if tg_table_name = 'page_submissions' then
    perform public.notify(ws, 'page.submission', 'New form response',
      left(coalesce(r -> 'fields' ->> 'email', r -> 'fields' ->> 'name', r ->> 'email', r ->> 'name',
        'Someone filled in a landing page form.'), 300),
      public.workspace_path(ws, coalesce('pages/' || (r ->> 'page_id'), 'pages')), 'editors');
  else
    perform public.notify(ws, 'feedback.received', 'New feedback',
      left(coalesce(r ->> 'message', r ->> 'body', r ->> 'comment', 'Someone left feedback.'), 300),
      public.workspace_path(ws, 'insights'), 'editors');
  end if;
  return null;
end;
$$;

do $$
begin
  if to_regclass('public.page_submissions') is not null then
    execute 'create trigger page_submissions_notify after insert on public.page_submissions
      for each row execute function public.notify_inbound_message()';
  end if;
  if to_regclass('public.feedback') is not null then
    execute 'create trigger feedback_notify after insert on public.feedback
      for each row execute function public.notify_inbound_message()';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Web push subscriptions
-- ---------------------------------------------------------------------------

create table public.web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) between 20 and 200),
  auth text not null check (char_length(auth) between 8 and 100),
  user_agent text check (char_length(user_agent) <= 300),
  created_at timestamptz not null default now()
);
create index web_push_subscriptions_user_idx on public.web_push_subscriptions (user_id);

alter table public.web_push_subscriptions enable row level security;

create policy web_push_subscriptions_select on public.web_push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
create policy web_push_subscriptions_insert on public.web_push_subscriptions for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy web_push_subscriptions_delete on public.web_push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));

-- Saves this browser's subscription for the signed-in person. A browser's
-- endpoint belongs to whoever uses it now, so an endpoint saved earlier by
-- someone else on the same browser moves to the caller.
create function public.save_push_subscription(endpoint_in text, p256dh_in text, auth_in text, user_agent_in text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  sid uuid;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if (select count(*) from public.web_push_subscriptions where user_id = me and endpoint <> endpoint_in) >= 20 then
    raise exception 'Too many devices have notifications on. Turn some off first.' using errcode = 'P0001';
  end if;
  insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (me, endpoint_in, p256dh_in, auth_in, left(user_agent_in, 300))
  on conflict (endpoint) do update set
    user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
    user_agent = excluded.user_agent, created_at = now()
  returning id into sid;
  return sid;
end;
$$;

-- ---------------------------------------------------------------------------
-- Realtime and grants
-- ---------------------------------------------------------------------------

-- Job requests too, so pages waiting on background work hear when it ends
-- (they also poll, so this is only a speed-up).
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;
  foreach t in array array['notifications', 'job_requests'] loop
    if not exists (select 1 from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;

revoke all on public.web_push_subscriptions from anon, authenticated;
revoke all on function public.notify(uuid, text, text, text, text, text, uuid, uuid), public.workspace_path(uuid, text),
  public.mark_notifications_read(uuid[], uuid), public.save_push_subscription(text, text, text, text),
  public.notify_approval_changed(), public.notify_site_audit_finished(),
  public.notify_job_request_finished(), public.notify_inbound_message() from public, anon, authenticated;
grant all on public.web_push_subscriptions to service_role;
grant select, insert (endpoint, p256dh, auth, user_agent), delete on public.web_push_subscriptions to authenticated;
grant execute on function public.mark_notifications_read(uuid[], uuid), public.save_push_subscription(text, text, text, text)
  to authenticated, service_role;
grant execute on function public.notify(uuid, text, text, text, text, text, uuid, uuid), public.workspace_path(uuid, text)
  to service_role;
