-- Climbos foundation (slice 0): people, workspaces, roles, invites, business
-- profile, approvals, credits, notifications and the audit log.
--
-- Rules every table follows:
--   * row-level security is enabled (tests/rls.test.ts fails if a table lacks it)
--   * table access is granted explicitly; nothing is exposed by default
--   * workspace data carries workspace_id and is only visible to its members
--   * writes that need more than a row check go through SECURITY DEFINER
--     functions with an empty search_path

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------

create type public.workspace_role as enum ('owner', 'editor', 'viewer');

create type public.business_model as enum (
  'ecommerce', 'local_services', 'agency', 'saas', 'b2b', 'other'
);

create type public.approval_status as enum ('pending', 'approved', 'rejected', 'expired');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$'),
  plan text not null default 'free',
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.workspace_role not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_members_user_idx on public.workspace_members (user_id);

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null check (position('@' in email) > 1),
  role public.workspace_role not null check (role <> 'owner'),
  token_hash text not null unique,
  invited_by uuid not null references auth.users (id),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
create index workspace_invites_workspace_idx on public.workspace_invites (workspace_id);

create table public.business_profiles (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  website_url text,
  business_model public.business_model,
  offerings text,
  customers text,
  locations text[] not null default '{}',
  channels text[] not null default '{}',
  tools text[] not null default '{}',
  goal text,
  updated_by uuid references auth.users (id),
  updated_at timestamptz not null default now()
);

-- Anything that leaves Climbos waits here for an owner or editor.
create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null,
  title text not null,
  summary text,
  payload jsonb not null default '{}',
  -- Hash of exactly what was approved: kind, payload, destination and spend.
  payload_hash text not null,
  estimated_cost_cents integer not null default 0 check (estimated_cost_cents >= 0),
  status public.approval_status not null default 'pending',
  requested_by uuid references auth.users (id),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  check ((status = 'pending') = (decided_at is null))
);
create index approvals_workspace_status_idx on public.approvals (workspace_id, status, created_at desc);

-- Credits are an append-only ledger; the balance is the sum.
create table public.credit_ledger (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  delta integer not null check (delta <> 0),
  reason text not null,
  reference text,
  created_at timestamptz not null default now(),
  unique (workspace_id, reference)
);
create index credit_ledger_workspace_idx on public.credit_ledger (workspace_id, created_at desc);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, read_at, created_at desc);

create table public.audit_log (
  id bigint generated always as identity primary key,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  actor_id uuid references auth.users (id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_workspace_idx on public.audit_log (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row-level security on every table
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invites enable row level security;
alter table public.business_profiles enable row level security;
alter table public.approvals enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_log enable row level security;

-- ---------------------------------------------------------------------------
-- Membership helpers (used by policies; definer so they can read memberships
-- without recursing into the members table's own policy)
-- ---------------------------------------------------------------------------

create function public.workspace_role_of(ws uuid)
returns public.workspace_role
language sql stable security definer set search_path = ''
as $$
  select m.role from public.workspace_members m
  where m.workspace_id = ws and m.user_id = (select auth.uid())
$$;

create function public.is_workspace_member(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.workspace_role_of(ws) is not null
$$;

create function public.can_edit_workspace(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(public.workspace_role_of(ws) in ('owner', 'editor'), false)
$$;

create function public.is_workspace_owner(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(public.workspace_role_of(ws) = 'owner', false)
$$;

create function public.write_audit(
  ws uuid, act text, t_type text default null, t_id text default null, det jsonb default '{}'
)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details)
  values (ws, (select auth.uid()), act, t_type, t_id, coalesce(det, '{}'))
$$;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------

-- Profiles: yourself, and people you share a workspace with.
create policy profiles_select on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1 from public.workspace_members mine
      join public.workspace_members theirs on theirs.workspace_id = mine.workspace_id
      where mine.user_id = (select auth.uid()) and theirs.user_id = profiles.id
    )
  );
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Workspaces: members read; owners rename. Creation goes through create_workspace().
create policy workspaces_select on public.workspaces for select to authenticated
  using (public.is_workspace_member(id));
create policy workspaces_update on public.workspaces for update to authenticated
  using (public.is_workspace_owner(id)) with check (public.is_workspace_owner(id));

-- Members: members see each other; owners change roles and remove people.
create policy members_select on public.workspace_members for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy members_update on public.workspace_members for update to authenticated
  using (public.is_workspace_owner(workspace_id)) with check (public.is_workspace_owner(workspace_id));
create policy members_delete on public.workspace_members for delete to authenticated
  using (public.is_workspace_owner(workspace_id) or user_id = (select auth.uid()));

-- Invites: owners manage them. Accepting goes through accept_invite().
create policy invites_select on public.workspace_invites for select to authenticated
  using (public.is_workspace_owner(workspace_id));
create policy invites_delete on public.workspace_invites for delete to authenticated
  using (public.is_workspace_owner(workspace_id));

-- Business profile: members read, owners and editors write.
create policy business_profiles_select on public.business_profiles for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy business_profiles_insert on public.business_profiles for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy business_profiles_update on public.business_profiles for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

-- Approvals: members read. Requests come from the server; decisions go through decide_approval().
create policy approvals_select on public.approvals for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Credits: members read the ledger. Only the server (service role) writes it.
create policy credit_ledger_select on public.credit_ledger for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Notifications: your own, in workspaces you still belong to.
create policy notifications_select on public.notifications for select to authenticated
  using (user_id = (select auth.uid()) and public.is_workspace_member(workspace_id));
create policy notifications_update on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Audit log: owners read. Written only by write_audit().
create policy audit_log_select on public.audit_log for select to authenticated
  using (public.is_workspace_owner(workspace_id));

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- A workspace always keeps at least one owner.
create function public.keep_an_owner()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from public.workspaces w where w.id = old.workspace_id)
     and not exists (
       select 1 from public.workspace_members m
       where m.workspace_id = old.workspace_id and m.role = 'owner' and m.user_id <> old.user_id
     ) then
    raise exception 'A workspace needs at least one owner.' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger workspace_members_keep_owner
  before update or delete on public.workspace_members
  for each row execute function public.keep_an_owner();

-- New sign-ups get a profile.
create function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url'
  );
  return new;
end;
$$;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Actions people take
-- ---------------------------------------------------------------------------

create function public.create_workspace(ws_name text, ws_slug text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  ws uuid;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  insert into public.workspaces (name, slug, created_by) values (ws_name, ws_slug, me)
  returning id into ws;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, me, 'owner');
  insert into public.business_profiles (workspace_id, updated_by) values (ws, me);
  perform public.write_audit(ws, 'workspace.created', 'workspace', ws::text, jsonb_build_object('name', ws_name));
  return ws;
end;
$$;

-- Owners invite people by email. The server makes a random token, stores only
-- its SHA-256 hash here, and emails (or shows) the link with the token.
create function public.create_invite(ws uuid, invite_email text, invite_role public.workspace_role, token_hash_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  inv uuid;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can invite people.' using errcode = '42501';
  end if;
  if invite_role = 'owner' then
    raise exception 'Invite people as editors or viewers; you can make them owners after they join.' using errcode = '22023';
  end if;
  insert into public.workspace_invites (workspace_id, email, role, token_hash, invited_by)
  values (ws, lower(trim(invite_email)), invite_role, token_hash_in, (select auth.uid()))
  returning id into inv;
  perform public.write_audit(ws, 'member.invited', 'invite', inv::text,
    jsonb_build_object('email', lower(trim(invite_email)), 'role', invite_role));
  return inv;
end;
$$;

-- token_hash is the SHA-256 (hex) of the invite token the server emailed.
create function public.accept_invite(token_hash_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_email text;
  inv public.workspace_invites;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select lower(p.email) into my_email from public.profiles p where p.id = me;
  select * into inv from public.workspace_invites i
  where i.token_hash = token_hash_in and i.accepted_at is null and i.expires_at > now()
  for update;
  if inv.id is null then
    raise exception 'This invite has expired or was already used.' using errcode = 'P0002';
  end if;
  if lower(inv.email) <> my_email then
    raise exception 'This invite was sent to a different email address.' using errcode = '42501';
  end if;
  insert into public.workspace_members (workspace_id, user_id, role)
  values (inv.workspace_id, me, inv.role)
  on conflict (workspace_id, user_id) do nothing;
  update public.workspace_invites set accepted_at = now() where id = inv.id;
  perform public.write_audit(inv.workspace_id, 'member.joined', 'user', me::text, jsonb_build_object('role', inv.role));
  return inv.workspace_id;
end;
$$;

create function public.decide_approval(approval_id uuid, approve boolean, note text default null)
returns public.approval_status
language plpgsql security definer set search_path = ''
as $$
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
    raise exception 'Only owners and editors can approve or reject.' using errcode = '42501';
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

create function public.credit_balance(ws uuid)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(ws)
    then coalesce((select sum(delta) from public.credit_ledger where workspace_id = ws), 0)
    else null end
$$;

-- ---------------------------------------------------------------------------
-- Grants: nothing is reachable unless granted here
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

-- The server (service role) bypasses row-level security and writes system rows:
-- approval requests, credit entries, notifications.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

grant usage on schema public to authenticated;
grant select, update (full_name, avatar_url) on public.profiles to authenticated;
grant select, update (name) on public.workspaces to authenticated;
grant select, update (role), delete on public.workspace_members to authenticated;
grant select, delete on public.workspace_invites to authenticated;
grant select, insert, update on public.business_profiles to authenticated;
grant select on public.approvals to authenticated;
grant select on public.credit_ledger to authenticated;
grant select, update (read_at) on public.notifications to authenticated;
grant select on public.audit_log to authenticated;

grant execute on function public.create_workspace(text, text) to authenticated;
grant execute on function public.create_invite(uuid, text, public.workspace_role, text) to authenticated;
grant execute on function public.accept_invite(text) to authenticated;
grant execute on function public.decide_approval(uuid, boolean, text) to authenticated;
grant execute on function public.credit_balance(uuid) to authenticated;
grant execute on function public.is_workspace_member(uuid) to authenticated;
grant execute on function public.can_edit_workspace(uuid) to authenticated;
grant execute on function public.is_workspace_owner(uuid) to authenticated;
grant execute on function public.workspace_role_of(uuid) to authenticated;
