-- Invite-only access, and "Request a demo".
--
-- climbOS is not open for sign-ups for now. A new account is allowed only when:
--   * the platform setting signups_open is true (off from this migration on), or
--   * the email has a pending, unexpired workspace invite, or
--   * staff allowed the email (public.allowed_signups, e.g. by approving a demo request), or
--   * it is one of the bootstrap admin emails, or nobody has an account yet (a fresh install).
--
-- Two places enforce it:
--   1. public.hook_before_user_created, a Supabase Auth "Before User Created" hook.
--      Turn it on once per project: Authentication > Auth Hooks > Before User Created >
--      Postgres function public.hook_before_user_created. Auth then refuses the account.
--   2. The sign-in callback calls public.my_access_allowed() and signs out (and removes a
--      just-created account) when it is false, so the rule holds before the hook is on.
--
-- Visitors ask for access with public.request_demo (anon); staff see and handle the
-- requests in the admin console (admin_list_demo_requests, admin_handle_demo_request)
-- and can allow an email directly (admin_allow_signup / admin_remove_allowed_signup).

-- ---------------------------------------------------------------------------
-- Tables (server-side only: RLS on, no policies, no table grants)
-- ---------------------------------------------------------------------------

create table public.demo_requests (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  email text not null check (char_length(email) <= 254 and email = lower(email) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  company text check (char_length(company) <= 160),
  website text check (char_length(website) <= 300),
  message text check (char_length(message) <= 2000),
  status text not null default 'new' check (status in ('new', 'approved', 'declined')),
  handled_by uuid references auth.users (id) on delete set null,
  handled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One open request per email: asking again updates it.
create unique index demo_requests_open_email on public.demo_requests (email) where status = 'new';
create index demo_requests_created_idx on public.demo_requests (created_at desc);
alter table public.demo_requests enable row level security;
revoke all on table public.demo_requests from anon, authenticated;

create table public.allowed_signups (
  email text primary key check (char_length(email) <= 254 and email = lower(email) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  note text check (char_length(note) <= 300),
  demo_request_id uuid references public.demo_requests (id) on delete set null,
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.allowed_signups enable row level security;
revoke all on table public.allowed_signups from anon, authenticated;

-- Closed from now on; an owner can open it again in the admin console (Settings).
insert into public.platform_settings (key, value) values ('signups_open', 'false'::jsonb)
on conflict (key) do update set value = 'false'::jsonb, updated_at = now();

-- ---------------------------------------------------------------------------
-- The rule
-- ---------------------------------------------------------------------------

create function public.signup_allowed(email_in text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  with e as (select lower(btrim(coalesce(email_in, ''))) as v)
  select (select v from e) <> '' and (
    coalesce((select s.value = 'true'::jsonb from public.platform_settings s where s.key = 'signups_open'), false)
    or exists (select 1 from public.allowed_signups a where a.email = (select v from e))
    or exists (
      select 1 from public.workspace_invites i
      where lower(i.email) = (select v from e) and i.accepted_at is null and i.expires_at > now()
    )
    or exists (
      select 1 from public.platform_settings s,
        jsonb_array_elements_text(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) b(x)
      where s.key = 'bootstrap_admin_emails' and lower(b.x) = (select v from e)
    )
    or not exists (select 1 from auth.users)
  )
$$;
revoke all on function public.signup_allowed(text) from public, anon, authenticated;

-- Supabase Auth "Before User Created" hook. Returning {} lets the account be made;
-- an error object makes Auth refuse it with that message.
create function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if public.signup_allowed(event -> 'user' ->> 'email') then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'climbOS is invite-only for now. Request a demo at climbos.app/demo.'
  ));
end;
$$;
revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin';
  end if;
end;
$$;

-- For the sign-in callback: may the signed-in person use climbOS? Existing members
-- and staff always may; anyone else needs the rule above.
create function public.my_access_allowed()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select auth.uid()) is not null and (
    exists (select 1 from public.platform_admins a where a.user_id = (select auth.uid()))
    or exists (select 1 from public.workspace_members m where m.user_id = (select auth.uid()))
    or public.signup_allowed((select u.email from auth.users u where u.id = (select auth.uid())))
  )
$$;
revoke all on function public.my_access_allowed() from public, anon;
grant execute on function public.my_access_allowed() to authenticated;

-- ---------------------------------------------------------------------------
-- Request a demo (visitors)
-- ---------------------------------------------------------------------------

create function public.request_demo(
  name_in text, email_in text, company_in text default null, website_in text default null, message_in text default null
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  e text := lower(btrim(coalesce(email_in, '')));
  n text := btrim(coalesce(name_in, ''));
  c text := nullif(btrim(coalesce(company_in, '')), '');
  w text := nullif(btrim(coalesce(website_in, '')), '');
  m text := nullif(btrim(coalesce(message_in, '')), '');
begin
  if n = '' or char_length(n) > 120 then
    raise exception 'Enter your name.' using errcode = '22023';
  end if;
  if char_length(e) > 254 or e !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if char_length(c) > 160 or char_length(w) > 300 or char_length(m) > 2000 then
    raise exception 'That''s a bit long. Please shorten it.' using errcode = '22023';
  end if;
  -- A flood guard for the whole form; real volume is far below this.
  if (select count(*) from public.demo_requests where updated_at > now() - interval '1 hour') >= 60 then
    raise exception 'We''re getting a lot of requests right now. Please try again in an hour.' using errcode = 'P0001';
  end if;
  insert into public.demo_requests (name, email, company, website, message)
  values (n, e, c, w, m)
  on conflict (email) where status = 'new' do update
    set name = excluded.name, company = excluded.company, website = excluded.website,
        message = excluded.message, updated_at = now();
end;
$$;
revoke all on function public.request_demo(text, text, text, text, text) from public;
grant execute on function public.request_demo(text, text, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Staff
-- ---------------------------------------------------------------------------

create function public.admin_list_demo_requests(status_in text default null, lim integer default 50, off integer default 0)
returns table (
  id uuid, name text, email text, company text, website text, message text, status text,
  created_at timestamptz, updated_at timestamptz, handled_at timestamptz, handled_by_email text,
  has_account boolean, total bigint
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
    select r.id, r.name, r.email, r.company, r.website, r.message, r.status,
      r.created_at, r.updated_at, r.handled_at, hb.email,
      exists (select 1 from auth.users u where lower(u.email) = r.email),
      count(*) over ()
    from public.demo_requests r
    left join auth.users hb on hb.id = r.handled_by
    where status_in is null or r.status = status_in
    order by (r.status = 'new') desc, r.updated_at desc
    limit least(greatest(coalesce(lim, 50), 1), 200) offset greatest(coalesce(off, 0), 0);
end;
$$;

create function public.admin_handle_demo_request(req uuid, approve boolean)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r public.demo_requests;
begin
  perform public.require_platform_admin();
  select * into r from public.demo_requests where id = req for update;
  if r.id is null then
    raise exception 'Request not found.' using errcode = 'P0002';
  end if;
  if r.status <> 'new' then
    raise exception 'That request was already handled.' using errcode = 'P0001';
  end if;
  update public.demo_requests
  set status = case when approve then 'approved' else 'declined' end,
      handled_by = (select auth.uid()), handled_at = now(), updated_at = now()
  where id = req;
  if approve then
    insert into public.allowed_signups (email, note, demo_request_id, added_by)
    values (r.email, left('Demo request' || coalesce(': ' || r.company, ''), 300), r.id, (select auth.uid()))
    on conflict (email) do nothing;
  end if;
  perform public.write_platform_audit(null, case when approve then 'admin.demo_approved' else 'admin.demo_declined' end,
    'demo_request', req::text, jsonb_build_object('email', r.email, 'company', r.company));
end;
$$;

create function public.admin_list_allowed_signups()
returns table (email text, note text, added_by_email text, created_at timestamptz, has_account boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
    select a.email, a.note, ab.email, a.created_at,
      exists (select 1 from auth.users u where lower(u.email) = a.email)
    from public.allowed_signups a
    left join auth.users ab on ab.id = a.added_by
    order by a.created_at desc
    limit 500;
end;
$$;

create function public.admin_allow_signup(email_in text, note_in text default null)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  e text := lower(btrim(coalesce(email_in, '')));
begin
  perform public.require_platform_admin();
  if char_length(e) > 254 or e !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  insert into public.allowed_signups (email, note, added_by)
  values (e, nullif(left(btrim(coalesce(note_in, '')), 300), ''), (select auth.uid()))
  on conflict (email) do update set note = coalesce(excluded.note, public.allowed_signups.note);
  perform public.write_platform_audit(null, 'admin.signup_allowed', 'allowed_signup', e, '{}'::jsonb);
end;
$$;

create function public.admin_remove_allowed_signup(email_in text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  e text := lower(btrim(coalesce(email_in, '')));
begin
  perform public.require_platform_admin();
  delete from public.allowed_signups where email = e;
  if not found then
    raise exception 'That email isn''t on the list.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(null, 'admin.signup_removed', 'allowed_signup', e, '{}'::jsonb);
end;
$$;

revoke all on function public.admin_list_demo_requests(text, integer, integer) from public, anon;
revoke all on function public.admin_handle_demo_request(uuid, boolean) from public, anon;
revoke all on function public.admin_list_allowed_signups() from public, anon;
revoke all on function public.admin_allow_signup(text, text) from public, anon;
revoke all on function public.admin_remove_allowed_signup(text) from public, anon;
grant execute on function public.admin_list_demo_requests(text, integer, integer) to authenticated;
grant execute on function public.admin_handle_demo_request(uuid, boolean) to authenticated;
grant execute on function public.admin_list_allowed_signups() to authenticated;
grant execute on function public.admin_allow_signup(text, text) to authenticated;
grant execute on function public.admin_remove_allowed_signup(text) to authenticated;
