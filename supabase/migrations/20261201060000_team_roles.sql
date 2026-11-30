-- One team, three roles (owner decision, 2026-11-30).
--
-- climbOS is internal now (a Mac app for our own team, docs/Plan.md section
-- 10). The two role systems (platform_admins owner/support for the Admin
-- area, and workspace_members owner/editor/viewer per workspace) become one
-- team-wide role per person:
--
--   owner   exactly one. Everything, including handing over ownership and
--           anything that removes the Owner.
--   admin   almost everything: approve what goes live, manage people
--           (Member/Admin), create and delete workspaces, the Admin area
--           (directory, devices, API keys, settings…). Not: changing or
--           removing the Owner, or making someone Owner.
--   member  works in every workspace and area, prepares work and asks for
--           approval, but can't approve anything that goes live, send
--           replies, raise the ad cap, or use the Admin area.
--
-- Everyone on the team sees and works in every workspace. There is no
-- read-only role any more.
--
-- How the old helpers keep working: workspace_role_of() now derives a
-- workspace role from the team role (owner/admin -> 'owner', member ->
-- 'editor'), so is_workspace_member, can_edit_workspace, is_workspace_owner
-- and every policy built on them follow the team. workspace_members stays as
-- a derived table (one row per team member per workspace, kept by triggers)
-- for the places that list people; nothing grants access through it any more.
-- platform_admins becomes a read-only view of the team's Owner and Admins.
--
-- Data: the earliest platform owner becomes Owner; other platform owners and
-- support become Admins; workspace owners become Admins; editors and viewers
-- become Members (the highest role wins). If there was no platform owner, the
-- earliest Admin (else the earliest Member) becomes Owner.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.team_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'member')),
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
comment on table public.team_members is 'Everyone on the team and their one team-wide role. Exactly one owner whenever the table is not empty.';

-- People added by email before they have signed in on a Mac; their role is
-- applied when they first sign in (team_admit).
create table public.team_invites (
  email text primary key check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+$'),
  role text not null check (role in ('admin', 'member')),
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.team_members enable row level security;
alter table public.team_invites enable row level security;
revoke all on public.team_members, public.team_invites from anon, authenticated;
grant all on public.team_members, public.team_invites to service_role;
grant select on public.team_members, public.team_invites to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- A person's team role, or null (not on the team, or suspended). Internal.
create function public.team_role_of(uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select t.role from public.team_members t
  where t.user_id = uid and not public.is_user_suspended(t.user_id)
$$;

-- The signed-in person's team role ('owner', 'admin', 'member') or null.
create function public.team_role() returns text
language sql stable security definer set search_path = '' as $$
  select public.team_role_of((select auth.uid()))
$$;

create function public.is_team_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.team_role() in ('owner', 'admin'), false)
$$;

create function public.is_team_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.team_role() = 'owner', false)
$$;

-- The workspace role the old code expects, derived from a team role.
create function public.team_workspace_role(team_role text) returns public.workspace_role
language sql immutable set search_path = '' as $$
  select case team_role when 'owner' then 'owner'::public.workspace_role
                        when 'admin' then 'owner'::public.workspace_role
                        when 'member' then 'editor'::public.workspace_role end
$$;

create policy team_members_select on public.team_members for select to authenticated
  using (public.team_role() is not null);
create policy team_invites_select on public.team_invites for select to authenticated
  using (public.is_team_admin());

-- ---------------------------------------------------------------------------
-- Data: old roles -> team roles
-- ---------------------------------------------------------------------------

-- Platform owners: the earliest becomes Owner, the rest Admins.
insert into public.team_members (user_id, role, added_by, created_at)
select a.user_id, case when a.rn = 1 then 'owner' else 'admin' end, a.added_by, a.created_at
from (
  select p.*, row_number() over (order by p.created_at, p.user_id) as rn
  from public.platform_admins p where p.role = 'owner'
) a;

-- Support staff become Admins.
insert into public.team_members (user_id, role, added_by, created_at)
select p.user_id, 'admin', p.added_by, p.created_at from public.platform_admins p where p.role = 'support'
on conflict (user_id) do nothing;

-- Workspace owners become Admins; editors and viewers Members.
insert into public.team_members (user_id, role, created_at)
select m.user_id, case when bool_or(m.role = 'owner') then 'admin' else 'member' end, min(m.created_at)
from public.workspace_members m
group by m.user_id
on conflict (user_id) do nothing;

-- No platform owner: the earliest Admin, else the earliest Member, becomes Owner.
update public.team_members set role = 'owner'
where not exists (select 1 from public.team_members where role = 'owner')
  and user_id = (
    select t.user_id from public.team_members t
    order by (t.role = 'admin') desc, t.created_at, t.user_id
    limit 1
  );

-- ---------------------------------------------------------------------------
-- Rules on the team table
-- ---------------------------------------------------------------------------

-- Signed-in changes (the team_* functions run as the person who called them):
-- only the ownership hand-over may make someone Owner or change or remove the
-- Owner's row. The engine, migrations and the service role (no auth.uid())
-- are trusted. Sync applies rows with triggers off, so peers' rows aren't
-- checked twice.
create function public.team_members_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  handing_over boolean := coalesce(current_setting('climbos.team_handover', true), '') = 'on';
begin
  if (select auth.uid()) is null or handing_over then
    return coalesce(new, old);
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.role = 'owner' then
    raise exception 'Only the Owner can hand over ownership, and the Owner can''t be removed.' using errcode = '42501';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.role = 'owner'
     and exists (select 1 from public.team_members t where t.role = 'owner' and t.user_id <> new.user_id) then
    raise exception 'The team already has an Owner. The Owner can hand over ownership in Settings › Team.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger team_members_guard before insert or update or delete on public.team_members
  for each row execute function public.team_members_guard();

-- Exactly one Owner whenever anyone is on the team, checked at commit so a
-- hand-over can demote and promote in either order.
create function public.team_members_one_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.team_members)
     and (select count(*) from public.team_members where role = 'owner') <> 1 then
    raise exception 'The team needs exactly one Owner.' using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger team_members_one_owner after insert or update or delete on public.team_members
  deferrable initially deferred
  for each row execute function public.team_members_one_owner();

-- Keep workspace_members in step: one row per team member per workspace.
create function public.team_members_fan_out() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    delete from public.workspace_members where user_id = old.user_id;
    return old;
  end if;
  insert into public.workspace_members (workspace_id, user_id, role)
  select w.id, new.user_id, public.team_workspace_role(new.role) from public.workspaces w
  on conflict (workspace_id, user_id) do update set role = excluded.role
  where public.workspace_members.role is distinct from excluded.role;
  return new;
end;
$$;

create trigger team_members_fan_out after insert or update of role or delete on public.team_members
  for each row execute function public.team_members_fan_out();

create function public.workspaces_fan_out() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.workspace_members (workspace_id, user_id, role)
  select new.id, t.user_id, public.team_workspace_role(t.role) from public.team_members t
  on conflict (workspace_id, user_id) do nothing;
  return null;
end;
$$;

create trigger workspaces_fan_out after insert on public.workspaces
  for each row execute function public.workspaces_fan_out();

-- API keys belong to Owners and Admins: when someone stops being one (or
-- leaves), the keys they created stop working.
create function public.team_members_revoke_keys() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role in ('owner', 'admin') and (tg_op = 'DELETE' or new.role = 'member') then
    update public.api_keys set revoked_at = now(), revoked_by = (select auth.uid())
    where created_by = old.user_id and revoked_at is null;
  end if;
  return coalesce(new, old);
end;
$$;

create trigger team_members_revoke_keys after update of role or delete on public.team_members
  for each row execute function public.team_members_revoke_keys();

-- workspace_members is derived now: the per-workspace owner rule and key
-- revocation move to the team table.
drop trigger workspace_members_keep_owner on public.workspace_members;
drop trigger workspace_members_revoke_keys on public.workspace_members;
drop function public.keep_an_owner();
drop function public.revoke_former_owner_keys();

-- Rebuild the derived rows: everyone on the team, in every workspace.
delete from public.workspace_members m
where not exists (select 1 from public.team_members t where t.user_id = m.user_id);
insert into public.workspace_members (workspace_id, user_id, role)
select w.id, t.user_id, public.team_workspace_role(t.role)
from public.workspaces w cross join public.team_members t
on conflict (workspace_id, user_id) do update set role = excluded.role
where public.workspace_members.role is distinct from excluded.role;

-- Direct writes to workspace_members from trusted code (old seeds, tests,
-- scripts) join the person to the team instead: owner -> Admin, editor or
-- viewer -> Member, never lowering a role. The team triggers then add the rows.
create function public.workspace_members_to_team() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  want text := case when new.role = 'owner' then 'admin' else 'member' end;
  have text;
begin
  -- Rows written by the team triggers go through.
  if pg_trigger_depth() > 1 then
    return new;
  end if;
  select t.role into have from public.team_members t where t.user_id = new.user_id;
  if have is null then
    insert into public.team_members (user_id, role, added_by) values (new.user_id, want, (select auth.uid()));
  elsif have = 'member' and want = 'admin' then
    update public.team_members set role = 'admin' where user_id = new.user_id;
  end if;
  -- The team triggers wrote (or already had) this row.
  return null;
end;
$$;

create trigger workspace_members_to_team before insert on public.workspace_members
  for each row execute function public.workspace_members_to_team();

drop policy members_update on public.workspace_members;
drop policy members_delete on public.workspace_members;
revoke insert, update, delete on public.workspace_members from authenticated;

-- ---------------------------------------------------------------------------
-- platform_admins -> a view of the team's Owner and Admins
-- ---------------------------------------------------------------------------

drop trigger platform_admins_keep_owner on public.platform_admins;
drop function public.keep_a_platform_owner();
drop function public.admin_add_admin(text, text);
drop function public.admin_remove_admin(uuid);
drop function public.admin_list_admins();
drop table public.platform_admins;

create view public.platform_admins with (security_invoker = true) as
  select t.user_id, t.role, t.added_by, t.created_at
  from public.team_members t where t.role in ('owner', 'admin');
comment on view public.platform_admins is 'Old name, kept for scripts and tests: the team''s Owner and Admins. Change roles in team_members.';
revoke all on public.platform_admins from anon, authenticated;
grant select on public.platform_admins to service_role;

-- Inserting through the old name (scripts, tests) adds an Admin, or the Owner
-- when the team has none.
create function public.platform_admins_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.team_members (user_id, role, added_by)
  values (new.user_id,
          case when not exists (select 1 from public.team_members where role = 'owner') then 'owner' else 'admin' end,
          new.added_by)
  on conflict (user_id) do update set role = 'admin' where public.team_members.role = 'member';
  return new;
end;
$$;

create trigger platform_admins_insert instead of insert on public.platform_admins
  for each row execute function public.platform_admins_insert();

-- ---------------------------------------------------------------------------
-- Access helpers, redefined in terms of the team
-- ---------------------------------------------------------------------------

-- Every team member has every workspace: Owners and Admins as 'owner',
-- Members as 'editor'. Null when the workspace doesn't exist or the person
-- isn't on the team (or is suspended).
create or replace function public.workspace_role_of(ws uuid) returns public.workspace_role
language sql stable security definer set search_path = '' as $$
  select public.team_workspace_role(public.team_role())
  from public.workspaces w where w.id = ws
$$;

create or replace function public.my_workspace_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select w.id from public.workspaces w where public.team_role() is not null
$$;

create or replace function public.my_editable_workspace_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select w.id from public.workspaces w where w.suspended_at is null and public.team_role() is not null
$$;

-- The Admin area: Owners and Admins. Returns 'owner' or 'admin', else null.
create or replace function public.platform_admin_role() returns text
language sql stable security definer set search_path = '' as $$
  select r from (select public.team_role() as r) x where r in ('owner', 'admin')
$$;

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_team_admin()
$$;

-- need_owner is kept for the old callers: Admins may do everything the Admin
-- area offers (owner decision 2026-11-30). Owner-only actions check
-- is_team_owner() themselves.
create or replace function public.require_platform_admin(need_owner boolean default false) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.team_role() is null then
    raise exception 'Only an Owner or Admin can do this. You''re not on the climbOS staff team.' using errcode = '42501';
  end if;
  if not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can do this.' using errcode = '42501';
  end if;
  return (select auth.uid());
end;
$$;

create or replace function public.signup_allowed(email_in text) returns boolean
language sql stable security definer set search_path = '' as $$
  with e as (select lower(btrim(coalesce(email_in, ''))) as v)
  select (select v from e) <> '' and (
    coalesce((select s.value = 'true'::jsonb from public.platform_settings s where s.key = 'signups_open'), false)
    or exists (select 1 from public.allowed_signups a where a.email = (select v from e))
    or exists (select 1 from public.team_invites i where i.email = (select v from e))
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

create or replace function public.my_access_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) is not null and (
    exists (select 1 from public.team_members t where t.user_id = (select auth.uid()))
    or public.signup_allowed((select u.email from auth.users u where u.id = (select auth.uid())))
  )
$$;

-- Bootstrap on a hosted database: the first person on the bootstrap list
-- becomes Owner while the team is empty.
create or replace function public.can_claim_first_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) is not null
    and not exists (select 1 from public.team_members)
    and not public.is_user_suspended((select auth.uid()))
    and exists (
      select 1
      from auth.users u, public.platform_settings s,
           jsonb_array_elements_text(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) e(email)
      where u.id = (select auth.uid()) and s.key = 'bootstrap_admin_emails'
        and u.email_confirmed_at is not null
        and lower(trim(e.email)) = lower(u.email)
    )
$$;

create or replace function public.claim_first_admin() returns text
language plpgsql security definer set search_path = '' as $$
begin
  -- Serialise claims so two people can't both become the first Owner.
  lock table public.team_members in exclusive mode;
  if not public.can_claim_first_admin() then
    raise exception 'You can''t claim admin access.' using errcode = '42501';
  end if;
  insert into public.team_members (user_id, role, added_by) values ((select auth.uid()), 'owner', (select auth.uid()));
  perform public.write_platform_audit(null, 'admin.claimed', 'user', (select auth.uid())::text);
  return 'owner';
end;
$$;

-- ---------------------------------------------------------------------------
-- Joining the team
-- ---------------------------------------------------------------------------

-- Called by the Mac engine when someone signs in on a Mac (not granted to
-- signed-in people): the first person on an empty team becomes Owner; later
-- people get the role they were invited with, else Member. Returns the role.
create function public.team_admit(uid uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  r text;
  em text;
  inv public.team_invites;
begin
  select t.role into r from public.team_members t where t.user_id = uid;
  if r is not null then
    return r;
  end if;
  lock table public.team_members in exclusive mode;
  select lower(u.email) into em from auth.users u where u.id = uid;
  if em is null then
    raise exception 'No such person.' using errcode = 'P0002';
  end if;
  select * into inv from public.team_invites i where i.email = em;
  r := case when not exists (select 1 from public.team_members) then 'owner' else coalesce(inv.role, 'member') end;
  insert into public.team_members (user_id, role, added_by) values (uid, r, coalesce(inv.invited_by, uid))
  on conflict (user_id) do nothing;
  delete from public.team_invites where email = em;
  return (select t.role from public.team_members t where t.user_id = uid);
end;
$$;

-- Workspace invite links (the hosted sign-in flow) now join the team as a
-- Member (editor and viewer invites alike); an Owner or Admin can make them
-- an Admin afterwards.
create or replace function public.create_invite(ws uuid, invite_email text, invite_role public.workspace_role, token_hash_in text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  inv uuid;
begin
  if not public.is_team_admin() or public.workspace_role_of(ws) is null then
    raise exception 'Only an Owner or Admin can invite people.' using errcode = '42501';
  end if;
  if not public.workspace_is_active(ws) then
    raise exception 'This workspace is suspended, so it can''t invite people.' using errcode = '42501';
  end if;
  if invite_role = 'owner' then
    raise exception 'Invite people as Members; you can make them Admins after they join.' using errcode = '22023';
  end if;
  insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
  values (ws, lower(trim(invite_email)), invite_role, token_hash_in, (select auth.uid()))
  returning id into inv;
  perform public.write_audit(ws, 'member.invited', 'invite', inv::text,
    jsonb_build_object('email', lower(trim(invite_email)), 'role', 'member'));
  return inv;
end;
$$;

create or replace function public.accept_invite(token_hash_in text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  my_email text;
  inv public.workspace_invites;
  want text;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select lower(u.email) into my_email from auth.users u where u.id = me and u.email_confirmed_at is not null;
  if my_email is null then
    raise exception 'Confirm your email address first.' using errcode = '42501';
  end if;
  select * into inv from public.workspace_invites i
  where i.token_hash = token_hash_in and i.accepted_at is null and i.expires_at > now()
  for update;
  if inv.id is null then
    raise exception 'This invite has expired or was already used.' using errcode = 'P0002';
  end if;
  if lower(inv.email) <> my_email then
    raise exception 'This invite was sent to a different email address.' using errcode = '42501';
  end if;
  want := 'member';
  insert into public.team_members (user_id, role, added_by) values (me, want, inv.invited_by)
  on conflict (user_id) do nothing;
  update public.workspace_invites set accepted_at = now() where id = inv.id;
  perform public.write_audit(inv.workspace_id, 'member.joined', 'user', me::text, jsonb_build_object('role', want));
  return inv.workspace_id;
end;
$$;

-- Owners and Admins create workspaces. On an empty team the first person to
-- create one becomes Owner (a hosted database's first sign-in).
create or replace function public.create_workspace(ws_name text, ws_slug text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  ws uuid;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  lock table public.team_members in share row exclusive mode;
  if not exists (select 1 from public.team_members) and not public.is_user_suspended(me) then
    insert into public.team_members (user_id, role, added_by) values (me, 'owner', me);
  end if;
  if not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can create workspaces. Ask one of them to add it.' using errcode = '42501';
  end if;
  insert into public.workspaces (name, slug, created_by) values (ws_name, ws_slug, me)
  returning id into ws;
  insert into public.business_profiles (workspace_id, updated_by) values (ws, me);
  perform public.write_audit(ws, 'workspace.created', 'workspace', ws::text, jsonb_build_object('name', ws_name));
  return ws;
end;
$$;

-- ---------------------------------------------------------------------------
-- Managing the team (Settings › Team)
-- ---------------------------------------------------------------------------

-- Everyone on the team sees the team; Owners and Admins also see people
-- added by email who haven't signed in yet (user_id null).
create function public.team_list()
returns table (user_id uuid, email text, full_name text, avatar_path text, avatar_url text, role text,
               added_by_email text, created_at timestamptz, last_seen_at timestamptz, suspended_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.team_role() is null then
    raise exception 'You''re not on the team.' using errcode = '42501';
  end if;
  return query
    select t.user_id, coalesce(p.email, u.email::text), p.full_name, p.avatar_path, p.avatar_url, t.role,
           ab.email, t.created_at, p.last_seen_at, p.suspended_at
    from public.team_members t
    left join public.profiles p on p.id = t.user_id
    left join auth.users u on u.id = t.user_id
    left join public.profiles ab on ab.id = t.added_by
    union all
    select null::uuid, i.email, null, null, null, i.role, ab.email, i.created_at, null::timestamptz, null::timestamptz
    from public.team_invites i
    left join public.profiles ab on ab.id = i.invited_by
    where public.is_team_admin()
    order by 8;
end;
$$;

-- Adds someone by email as an Admin or Member: straight away when they have
-- signed in before, otherwise when they first sign in. Returns 'added' or 'invited'.
create function public.team_add(email_in text, role_in text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  em text := lower(btrim(coalesce(email_in, '')));
  target uuid;
begin
  if not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can add people.' using errcode = '42501';
  end if;
  if role_in is null or role_in not in ('admin', 'member') then
    raise exception 'Choose Admin or Member. To make someone Owner, the Owner hands over ownership.' using errcode = '22023';
  end if;
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  select u.id into target from auth.users u where lower(u.email) = em limit 1;
  if target is null then
    select p.id into target from public.profiles p where lower(p.email) = em limit 1;
  end if;
  if target is not null then
    if exists (select 1 from public.team_members t where t.user_id = target) then
      raise exception 'They''re already on the team. Change their role instead.' using errcode = 'P0001';
    end if;
    insert into public.team_members (user_id, role, added_by) values (target, role_in, me);
    delete from public.team_invites where email = em;
    perform public.write_platform_audit(null, 'team.added', 'user', target::text, jsonb_build_object('email', em, 'role', role_in));
    return 'added';
  end if;
  insert into public.team_invites (email, role, invited_by) values (em, role_in, me)
  on conflict (email) do update set role = excluded.role, invited_by = excluded.invited_by;
  perform public.write_platform_audit(null, 'team.invited', 'email', em, jsonb_build_object('role', role_in));
  return 'invited';
end;
$$;

create function public.team_cancel_invite(email_in text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can do this.' using errcode = '42501';
  end if;
  delete from public.team_invites where email = lower(btrim(coalesce(email_in, '')));
  if not found then
    raise exception 'That invite is gone already.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(null, 'team.invite_cancelled', 'email', lower(btrim(email_in)));
end;
$$;

-- Admin <-> Member. Nobody changes the Owner here (that's a hand-over).
create function public.team_set_role(target uuid, role_in text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  old_role text;
begin
  if not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can change roles.' using errcode = '42501';
  end if;
  if role_in is null or role_in not in ('admin', 'member') then
    raise exception 'Choose Admin or Member. To make someone Owner, the Owner hands over ownership.' using errcode = '22023';
  end if;
  select t.role into old_role from public.team_members t where t.user_id = target for update;
  if old_role is null then
    raise exception 'They''re not on the team.' using errcode = 'P0002';
  end if;
  if old_role = 'owner' then
    raise exception 'The Owner''s role can''t be changed. The Owner can hand over ownership instead.' using errcode = '42501';
  end if;
  if old_role = role_in then
    return;
  end if;
  update public.team_members set role = role_in where user_id = target;
  perform public.write_platform_audit(null, 'team.role_changed', 'user', target::text,
    jsonb_build_object('from', old_role, 'to', role_in));
end;
$$;

create function public.team_remove(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  old_role text;
begin
  if not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can remove people.' using errcode = '42501';
  end if;
  select t.role into old_role from public.team_members t where t.user_id = target for update;
  if old_role is null then
    raise exception 'They''re not on the team.' using errcode = 'P0002';
  end if;
  if old_role = 'owner' then
    raise exception 'The Owner can''t be removed. The Owner can hand over ownership first.' using errcode = '42501';
  end if;
  delete from public.team_members where user_id = target;
  perform public.write_platform_audit(null, 'team.removed', 'user', target::text,
    jsonb_build_object('role', old_role, 'self', target = (select auth.uid())));
end;
$$;

-- The Owner hands the team to someone already on it; the old Owner becomes Admin.
create function public.team_transfer_ownership(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if not public.is_team_owner() then
    raise exception 'Only the Owner can hand over ownership.' using errcode = '42501';
  end if;
  if target is null or target = me then
    raise exception 'Choose someone else on the team.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.team_members t where t.user_id = target) then
    raise exception 'They''re not on the team. Add them first.' using errcode = 'P0002';
  end if;
  if public.is_user_suspended(target) then
    raise exception 'They''re suspended. Unsuspend them first.' using errcode = '22023';
  end if;
  perform set_config('climbos.team_handover', 'on', true);
  update public.team_members set role = 'admin' where user_id = me;
  update public.team_members set role = 'owner' where user_id = target;
  perform set_config('climbos.team_handover', 'off', true);
  perform public.write_platform_audit(null, 'team.ownership_transferred', 'user', target::text,
    jsonb_build_object('from', me));
end;
$$;

-- A Member's nudge: tells the Owner and Admins an approval is waiting.
-- At most once an hour per approval.
create function public.remind_approvers(approval_id uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  a public.approvals;
  target_link text;
begin
  select * into a from public.approvals where id = approval_id;
  if a.id is null or not public.is_workspace_member(a.workspace_id) then
    raise exception 'Approval not found.' using errcode = 'P0002';
  end if;
  if a.status <> 'pending' then
    raise exception 'This was already decided.' using errcode = 'P0001';
  end if;
  target_link := public.workspace_path(a.workspace_id, 'approvals');
  if exists (select 1 from public.notifications n
             where n.workspace_id = a.workspace_id and n.kind = 'approval.reminder'
               and n.link = target_link and n.title = left('Waiting for your approval: ' || a.title, 200)
               and n.created_at > now() - interval '1 hour') then
    return 0;
  end if;
  return public.notify(a.workspace_id, 'approval.reminder', 'Waiting for your approval: ' || a.title,
    a.summary, target_link, 'owners', null, (select auth.uid()));
end;
$$;

-- ---------------------------------------------------------------------------
-- Approvals that go live: Owners and Admins only
-- ---------------------------------------------------------------------------

-- Approving needs an Owner or Admin. Rejecting too, except that whoever asked
-- may withdraw their own request.
create or replace function public.decide_approval(approval_id uuid, approve boolean, note text default null)
returns public.approval_status language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  a public.approvals;
  outcome public.approval_status := case when approve then 'approved' else 'rejected' end;
begin
  select * into a from public.approvals where id = approval_id for update;
  if a.id is null or not public.is_workspace_member(a.workspace_id) then
    raise exception 'Approval not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(a.workspace_id) then
    raise exception 'This workspace is suspended.' using errcode = '42501';
  end if;
  if not public.is_team_admin() and (approve or a.requested_by is distinct from me) then
    raise exception 'Only an Owner or Admin can approve. Ask one of them to approve it.' using errcode = '42501';
  end if;
  if a.status <> 'pending' then
    raise exception 'This was already decided.' using errcode = 'P0001';
  end if;
  update public.approvals
  set status = outcome, decided_by = me, decided_at = now(), decision_note = note
  where id = approval_id;
  perform public.write_audit(a.workspace_id, 'approval.' || outcome::text, 'approval', approval_id::text,
    jsonb_build_object('kind', a.kind, 'payload_hash', a.payload_hash));
  return outcome;
end;
$$;

create or replace function public.approvals_ads_owner_only() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind in ('ads.launch', 'ads.budget') and new.status = 'approved' and old.status = 'pending'
     and not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can approve ad spend.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.approvals_outreach_owner_only() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'outreach.email' and new.status = 'approved' and old.status = 'pending'
     and not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can approve outreach.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Notifications and people lists follow the team
-- ---------------------------------------------------------------------------

-- Audiences: members and editors = everyone on the team, owners = Owner and
-- Admins, user = one person on the team.
create or replace function public.notify(ws uuid, kind text, title text, body text default null, link text default null,
  audience text default 'members', target_user uuid default null, skip_user uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  if ws is null or kind is null or title is null then
    return 0;
  end if;
  if audience not in ('members', 'editors', 'owners', 'user') then
    raise exception 'Unknown notification audience.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.workspaces w where w.id = ws) then
    return 0;
  end if;
  insert into public.notifications (workspace_id, user_id, kind, title, body, link)
  select ws, t.user_id, left(kind, 100), left(title, 200), left(body, 1000),
    case when link ~ '^/' and link !~ '^//' then left(link, 500) end
  from public.team_members t
  where (skip_user is null or t.user_id <> skip_user)
    and case audience
      when 'members' then true
      when 'editors' then true
      when 'owners' then t.role in ('owner', 'admin')
      when 'user' then t.user_id = target_user
    end;
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function public.workspace_member_profiles(ws uuid)
returns table (id uuid, email text, full_name text, avatar_path text, avatar_url text)
language sql stable set search_path = '' as $$
  select p.id, p.email, p.full_name, p.avatar_path, p.avatar_url
  from public.team_members t
  join public.profiles p on p.id = t.user_id
  where exists (select 1 from public.workspaces w where w.id = ws)
  order by p.email
$$;

create or replace function public.my_workspace_summaries()
returns table (workspace_id uuid, visits_30d numeric, leads_30d integer, pending_approvals integer)
language sql stable security definer set search_path = '' as $$
  select w.id,
         coalesce((select sum(f.value) from public.daily_facts f
                    where f.workspace_id = w.id and f.metric = 'sessions' and f.dimension = ''
                      and f.date > current_date - 30), 0),
         (select count(*)::integer from public.contacts c
           where c.workspace_id = w.id and c.created_at > now() - interval '30 days'),
         (select count(*)::integer from public.approvals a
           where a.workspace_id = w.id and a.status = 'pending')
    from public.workspaces w
   where public.team_role() is not null
$$;

drop policy profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (
  id = (select auth.uid())
  or (public.team_role() is not null and exists (select 1 from public.team_members t where t.user_id = profiles.id))
);

-- The Owner can't delete their account while others are on the team: they
-- hand over ownership first. Lists every workspace in that case.
create or replace function public.account_deletion_blockers()
returns table (workspace_id uuid, name text, slug text, members integer)
language sql stable security definer set search_path = '' as $$
  select w.id, w.name, w.slug, (select count(*)::integer from public.team_members)
  from public.workspaces w
  where public.team_role_of((select auth.uid())) = 'owner'
    and exists (select 1 from public.team_members t where t.user_id <> (select auth.uid()))
  order by w.name
$$;

-- Admins may suspend anyone but the Owner (and not themselves).
create or replace function public.admin_set_user_suspended(target uuid, suspend boolean, reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.require_platform_admin();
  n integer;
begin
  if target = me then
    raise exception 'You can''t suspend yourself.' using errcode = '22023';
  end if;
  if suspend and exists (select 1 from public.team_members where user_id = target and role = 'owner') then
    raise exception 'The Owner can''t be suspended.' using errcode = '42501';
  end if;
  update public.profiles set suspended_at = case when suspend then coalesce(suspended_at, now()) else null end
  where id = target;
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'User not found.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(null, case when suspend then 'admin.user_suspended' else 'admin.user_unsuspended' end,
    'user', target::text, jsonb_build_object('reason', reason));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.team_role_of(uuid), public.team_workspace_role(text), public.team_admit(uuid),
  public.team_members_guard(), public.team_members_one_owner(), public.team_members_fan_out(),
  public.workspaces_fan_out(), public.team_members_revoke_keys(), public.workspace_members_to_team(),
  public.platform_admins_insert()
  from public, anon, authenticated;
grant execute on function public.team_role_of(uuid), public.team_workspace_role(text), public.team_admit(uuid)
  to service_role;

revoke all on function public.team_role(), public.is_team_admin(), public.is_team_owner(), public.team_list(),
  public.team_add(text, text), public.team_cancel_invite(text), public.team_set_role(uuid, text),
  public.team_remove(uuid), public.team_transfer_ownership(uuid), public.remind_approvers(uuid)
  from public, anon;
grant execute on function public.team_role(), public.is_team_admin(), public.is_team_owner(), public.team_list(),
  public.team_add(text, text), public.team_cancel_invite(text), public.team_set_role(uuid, text),
  public.team_remove(uuid), public.team_transfer_ownership(uuid), public.remind_approvers(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Inline role checks, rewritten for the team (copies of the latest versions
-- with only the role check changed)
-- ---------------------------------------------------------------------------

create or replace function public.complete_woocommerce_link(token_hash_in text, external_id_in text, label text, secret text, settings_in jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r public.commerce_link_requests;
  cid uuid;
begin
  select * into r from public.commerce_link_requests
  where token_hash = token_hash_in and provider = 'woocommerce' and completed_at is null and expires_at >= now()
  for update;
  if r.id is null then
    return null;
  end if;
  -- The person who started it must still be on the team.
  if public.team_role_of(r.created_by) is null then
    return null;
  end if;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (r.workspace_id, 'woocommerce', external_id_in, label, '{read}', secret,
          coalesce(settings_in, '{}') || jsonb_build_object('siteUrl', r.site_url), r.created_by, 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    account_label = excluded.account_label, scopes = excluded.scopes, secret_ciphertext = excluded.secret_ciphertext,
    settings = public.connections.settings || excluded.settings, status = 'connected', last_error = null, updated_at = now()
  returning id into cid;
  update public.commerce_link_requests set completed_at = now(), connection_id = cid where id = r.id;
  insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details)
  values (r.workspace_id, r.created_by, 'connection.saved', 'connection', cid::text, jsonb_build_object('provider', 'woocommerce', 'account', label));
  return cid;
end;
$function$;

create or replace function public.start_ai_run(ws uuid, actor uuid, feature_in text, target_in text, provider_in text, model_in text, own_key_in boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cost integer := public.ai_feature_cost(feature_in);
  run uuid;
begin
  if actor is null or not exists (
    select 1 from public.workspaces w
    where w.id = ws and public.team_role_of(actor) is not null
  ) then
    raise exception 'Only people on the team can use AI.' using errcode = '42501';
  end if;
  if cost is null then
    raise exception 'Unknown AI feature.' using errcode = '22023';
  end if;
  if own_key_in and not exists (
    select 1 from public.connections c
    where c.workspace_id = ws and c.provider in ('ai_anthropic', 'ai_openai') and c.status = 'connected'
  ) then
    raise exception 'This workspace has no AI key of its own.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = ws for update;
  if public.ai_failed_today_internal(ws) >= public.ai_failed_run_cap() then
    raise exception 'Too many AI runs failed in this workspace today. AI is paused until midnight UTC.' using errcode = 'P0001', hint = 'failed_cap';
  end if;
  if public.ai_used_today_internal(ws) + cost > public.ai_daily_cap_internal(ws) then
    raise exception 'The daily AI limit for this workspace is reached. It resets at midnight UTC, or an owner can raise it.' using errcode = 'P0001', hint = 'daily_cap';
  end if;
  insert into public.ai_runs (workspace_id, feature, target, provider, model, credits, own_key, created_by)
  values (ws, feature_in, target_in, provider_in, model_in, cost, coalesce(own_key_in, false), actor)
  returning id into run;
  if not coalesce(own_key_in, false) then
    perform public.charge_credits(ws, cost, 'AI: ' || feature_in, 'ai_run:' || run::text);
  end if;
  return run;
end;
$function$;

create or replace function public.start_playbook_ai_run(run uuid, feature_in text, target_in text, provider_in text, model_in text, own_key_in boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r public.playbook_runs;
  cost integer := public.ai_feature_cost(feature_in);
  ai uuid;
begin
  select * into r from public.playbook_runs where id = run for update;
  if r.id is null or r.status <> 'running' then
    raise exception 'That run isn''t running.' using errcode = 'P0002';
  end if;
  if r.started_by is null or not exists (
    select 1 from public.workspaces w
    where w.id = r.workspace_id and public.team_role_of(r.started_by) is not null
  ) then
    raise exception 'Only people on the team can use AI.' using errcode = '42501';
  end if;
  if cost is null or feature_in not like 'playbook_%' then
    raise exception 'Unknown AI feature.' using errcode = '22023';
  end if;
  if own_key_in and not exists (
    select 1 from public.connections c
    where c.workspace_id = r.workspace_id and c.provider in ('ai_anthropic', 'ai_openai') and c.status = 'connected'
  ) then
    raise exception 'This workspace has no AI key of its own.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = r.workspace_id for update;
  if public.ai_failed_today_internal(r.workspace_id) >= public.ai_failed_run_cap() then
    raise exception 'Too many AI runs failed in this workspace today. AI is paused until midnight UTC.' using errcode = 'P0001', hint = 'failed_cap';
  end if;
  if public.ai_used_today_internal(r.workspace_id) + cost > public.ai_daily_cap_internal(r.workspace_id) then
    raise exception 'The daily AI limit for this workspace is reached. It resets at midnight UTC, or an owner can raise it.' using errcode = 'P0001', hint = 'daily_cap';
  end if;
  if not coalesce(own_key_in, false) and r.used_credits + cost > r.reserved_credits then
    raise exception 'The credits reserved for this run are used up.' using errcode = 'P0001', hint = 'insufficient_credits';
  end if;
  insert into public.ai_runs (workspace_id, feature, target, provider, model, credits, own_key, created_by, playbook_run_id)
  values (r.workspace_id, feature_in, target_in, provider_in, model_in, cost, coalesce(own_key_in, false), r.started_by, r.id)
  returning id into ai;
  if not coalesce(own_key_in, false) then
    update public.playbook_runs set used_credits = used_credits + cost, updated_at = now() where id = run;
  end if;
  return ai;
end;
$function$;

create or replace function public.start_scheduled_playbook_runs(max_count integer DEFAULT 20)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s public.playbook_schedules;
  run uuid;
  n integer := 0;
begin
  for s in
    select * from public.playbook_schedules
    where status = 'active' and next_run_at <= now()
    order by next_run_at
    limit least(greatest(coalesce(max_count, 20), 1), 200)
    for update skip locked
  loop
    update public.playbook_schedules set next_run_at = greatest(s.next_run_at, now()) + make_interval(days => s.every_days), updated_at = now()
    where id = s.id;
    if s.created_by is null or not exists (
      select 1 from public.workspaces w where w.id = s.workspace_id and public.team_role_of(s.created_by) is not null) then
      update public.playbook_schedules set status = 'paused', last_error = 'Paused: the person who set it up is no longer on the team.' where id = s.id;
      continue;
    end if;
    if exists (select 1 from public.playbook_runs p where p.schedule_id = s.id and p.status in ('queued', 'running', 'needs_input')) then
      continue;
    end if;
    begin
      insert into public.playbook_runs (workspace_id, recommendation_id, schedule_id, playbook_key, title, status, params, estimate, created_by, started_by, started_at)
      values (s.workspace_id, s.recommendation_id, s.id, s.playbook_key, s.title, 'queued', s.params, s.estimate, s.created_by, s.created_by, now())
      returning id into run;
      perform public.reserve_playbook_credits(run);
      perform public.enqueue_playbook_job(run);
      update public.playbook_schedules set last_run_id = run, last_error = null where id = s.id;
      n := n + 1;
    exception when others then
      update public.playbook_schedules set last_error = left('Skipped this week: ' || sqlerrm, 500) where id = s.id;
      perform public.notify(s.workspace_id, 'playbook.skipped', left('Weekly repeat skipped: ' || s.title, 200), left(sqlerrm, 500),
        public.workspace_path(s.workspace_id, 'plan'), 'user', s.created_by, null);
    end;
  end loop;
  return n;
end;
$function$;

create or replace function public.resolve_api_key(hash text)
 RETURNS TABLE(key_id uuid, workspace_id uuid, workspace_slug text, scopes text[], rate_limit integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if k.id is null or k.created_by is null or public.is_user_suspended(k.created_by) then
    return;
  end if;
  -- Keys work while whoever made them is still an Owner or Admin.
  if coalesce(public.team_role_of(k.created_by) in ('owner', 'admin'), false) is not true then
    return;
  end if;
  select w.slug, w.suspended_at is not null into slug, suspended from public.workspaces w where w.id = k.workspace_id;
  if suspended then
    return;
  end if;
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.api_keys set last_used_at = now() where api_keys.id = k.id;
  end if;
  return query select k.id, k.workspace_id, slug, k.scopes, k.rate_limit;
end;
$function$;

create or replace function public.content_items_links()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    select 1 from public.team_members t where t.user_id = new.owner_id
  ) then
    raise exception 'The owner must be on the team.' using errcode = '23514';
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
$function$;

create or replace function public.send_outreach_reply(thread uuid, body_in text, request_key uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  t public.outreach_threads;
  m public.outreach_mailboxes;
  b text := btrim(replace(coalesce(body_in, ''), E'\r\n', E'\n'));
  last public.outreach_messages;
  refs text[];
  subj text;
  mid uuid;
  sig text;
begin
  select * into t from public.outreach_threads where id = thread for update;
  if t.id is null or not public.is_workspace_member(t.workspace_id) then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if not (public.can_edit_workspace(t.workspace_id) and public.is_team_admin()) then raise exception 'Only an Owner or Admin can send replies. Save a draft and ask one of them to send it.' using errcode = '42501'; end if;
  if request_key is null then raise exception 'Missing request key.' using errcode = '22023'; end if;
  select id into mid from public.outreach_messages where idempotency_key = 'reply:' || request_key::text and workspace_id = t.workspace_id;
  if mid is not null then return mid; end if;
  if char_length(b) not between 1 and 10000 then raise exception 'Write the reply (under 10,000 characters).' using errcode = '22023'; end if;
  select * into m from public.outreach_mailboxes where id = t.mailbox_id;
  if m.id is null or m.status = 'error' then
    raise exception '% needs you to sign in again before you can reply from it.', coalesce(m.address, 'This mailbox') using errcode = 'P0001';
  end if;
  if t.counterpart is null then raise exception 'This conversation has no one to reply to.' using errcode = 'P0001'; end if;
  if public.address_suppressed(t.workspace_id, t.counterpart) or public.outreach_platform_suppressed(t.counterpart) then
    raise exception 'This person asked not to be emailed.' using errcode = 'P0001';
  end if;
  select * into last from public.outreach_messages x where x.thread_id = t.id and x.direction = 'in' and x.kind = 'reply' order by x.received_at desc nulls last, x.created_at desc limit 1;
  if last.id is null then
    select * into last from public.outreach_messages x where x.thread_id = t.id order by x.created_at desc limit 1;
  end if;
  select coalesce(array_agg(r order by n), '{}') into refs
  from (select distinct on (r) r, n from unnest(coalesce(last.references_ids, '{}') || array_remove(array[last.rfc_message_id], null)) with ordinality u(r, n)) z;
  subj := coalesce(nullif(t.subject, ''), last.subject, '');
  subj := case when subj ~* '^re:' then subj else 'Re: ' || subj end;
  sig := m.signature;
  insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, idempotency_key,
    rfc_message_id, in_reply_to, references_ids, provider_thread_id, from_address, from_name, to_address, subject, body_text, snippet, queued_by)
  values (t.workspace_id, m.id, t.id, t.batch_id, t.item_id, t.contact_id, 'out', 'reply', 'queued', 'reply:' || request_key::text,
    '<climbos.r' || replace(gen_random_uuid()::text, '-', '') || '@' || split_part(m.address, '@', 2) || '>',
    last.rfc_message_id, refs[greatest(1, cardinality(refs) - 19):], coalesce(t.provider_thread_id, last.provider_thread_id),
    m.address, coalesce(m.sender_name, (select s.sender_name from public.outreach_sender(t.workspace_id) s)), t.counterpart,
    left(subj, 400), left(b || case when sig is not null then E'\n\n' || sig else '' end, 20000), left(b, 300), (select auth.uid()))
  returning id into mid;
  update public.outreach_threads set draft_body = null, draft_source = null, draft_at = null, unread = false, updated_at = now() where id = t.id;
  perform public.write_audit(t.workspace_id, 'outreach.reply_queued', 'outreach_thread', t.id::text, jsonb_build_object('message_id', mid));
  return mid;
end;
$function$;

create or replace function public.set_ad_spend_cap(ws uuid, cap_minor bigint, currency_in text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cur public.ad_spend_caps;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can change the ad cap.' using errcode = '42501';
  end if;
  if cap_minor is null or cap_minor <= 0 or cap_minor > 2000000000 then
    raise exception 'Enter a monthly cap above zero.' using errcode = '22023';
  end if;
  if not public.ad_currency_ok(currency_in) then
    raise exception 'climbOS can''t run ads in that currency yet.' using errcode = '22023';
  end if;
  select * into cur from public.ad_spend_caps where workspace_id = ws for update;
  if not public.is_workspace_owner(ws)
     and (cur.workspace_id is null or currency_in <> cur.currency or cap_minor > cur.monthly_cap_minor) then
    raise exception 'Only an Owner or Admin can set or raise the monthly ad cap. Members may lower it.' using errcode = '42501';
  end if;
  if cur.workspace_id is not null and currency_in <> cur.currency and exists (
    select 1 from public.ad_campaign_drafts d where d.workspace_id = ws and d.status in ('pending', 'approved', 'live', 'paused')
  ) then
    raise exception 'Pause or end your campaigns before changing the cap''s currency.' using errcode = 'P0001';
  end if;
  insert into public.ad_spend_caps (workspace_id, monthly_cap_minor, currency, updated_by, updated_at)
  values (ws, cap_minor, currency_in, (select auth.uid()), now())
  on conflict (workspace_id) do update set monthly_cap_minor = excluded.monthly_cap_minor,
    currency = excluded.currency, updated_by = excluded.updated_by, updated_at = now();
  perform public.write_audit(ws, 'ads.cap_set', 'workspace', ws::text,
    jsonb_build_object('monthly_cap_minor', cap_minor, 'currency', currency_in, 'previous', cur.monthly_cap_minor));
end;
$function$;

create or replace function public.admin_list_users(q text DEFAULT NULL::text, lim integer DEFAULT 50, off integer DEFAULT 0)
 RETURNS TABLE(id uuid, email text, full_name text, created_at timestamp with time zone, last_seen_at timestamp with time zone, suspended_at timestamp with time zone, admin_role text, workspaces jsonb, total bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  pattern text := '%' || replace(replace(replace(coalesce(trim(q), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.require_platform_admin();
  return query
    select p.id, p.email, p.full_name, p.created_at, p.last_seen_at, p.suspended_at, a.role,
      coalesce((
        select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'slug', w.slug, 'role', m.role) order by m.created_at)
        from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
        where m.user_id = p.id
      ), '[]'::jsonb),
      count(*) over ()
    from public.profiles p
    left join public.team_members a on a.user_id = p.id
    where coalesce(trim(q), '') = '' or p.email ilike pattern or p.full_name ilike pattern or p.id::text = trim(q)
    order by p.created_at desc
    limit least(greatest(coalesce(lim, 50), 1), 200) offset greatest(coalesce(off, 0), 0);
end;
$function$;

create or replace function public.notify_approval_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op = 'INSERT' and new.status = 'pending' then
    perform public.notify(new.workspace_id, 'approval.requested', 'Approval needed: ' || new.title,
      new.summary, public.workspace_path(new.workspace_id, 'approvals'), 'owners', null, new.requested_by);
  elsif tg_op = 'UPDATE' and old.status = 'pending' and new.status in ('approved', 'rejected')
    and new.requested_by is not null and new.requested_by is distinct from new.decided_by then
    perform public.notify(new.workspace_id, 'approval.' || new.status::text,
      case new.status when 'approved' then 'Approved: ' else 'Not approved: ' end || new.title,
      new.decision_note, public.workspace_path(new.workspace_id, 'approvals'), 'user', new.requested_by);
  end if;
  return null;
end;
$function$;

-- Members of a workspace are shown with their team role.
create or replace function public.admin_workspace_detail(ws uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  w public.workspaces;
begin
  perform public.require_platform_admin();
  select * into w from public.workspaces where id = ws;
  if w.id is null then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'id', w.id, 'name', w.name, 'slug', w.slug, 'plan', w.plan, 'plan_free_until', w.plan_free_until,
    'plan_note', w.plan_note, 'created_at', w.created_at, 'suspended_at', w.suspended_at,
    'credit_balance', (select coalesce(sum(delta), 0) from public.credit_ledger where workspace_id = ws),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', p.email, 'full_name', p.full_name,
        'role', coalesce((select t.role from public.team_members t where t.user_id = m.user_id), m.role::text), 'suspended_at', p.suspended_at, 'joined_at', m.created_at) order by m.created_at)
      from public.workspace_members m left join public.profiles p on p.id = m.user_id
      where m.workspace_id = ws), '[]'::jsonb),
    'ledger', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'delta', l.delta, 'reason', l.reason,
        'reference', l.reference, 'created_at', l.created_at) order by l.id desc)
      from (select * from public.credit_ledger where workspace_id = ws order by id desc limit 20) l), '[]'::jsonb)
  );
end;
$function$;
