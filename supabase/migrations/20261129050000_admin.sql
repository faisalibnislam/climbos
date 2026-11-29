-- Staff admin console: platform admins, platform settings, platform API keys,
-- suspensions, and the functions the /admin pages call.
--
-- No service-role key reaches the app. Staff are rows in platform_admins, and
-- every admin capability is a SECURITY DEFINER function (empty search_path)
-- that checks the caller first and writes an audit_log row (platform = true).
--
-- Roles:
--   support  reads everything except secret values; suspends users and
--            workspaces, changes plans, grants and removes credits
--   owner    everything support can do, plus API keys, platform settings and
--            adding or removing admins
--
-- Bootstrap: claim_first_admin() makes the caller an owner only while the
-- table is empty and the caller's email is listed in the platform setting
-- 'bootstrap_admin_emails'.

-- ---------------------------------------------------------------------------
-- Columns on existing tables
-- ---------------------------------------------------------------------------

alter table public.profiles add column suspended_at timestamptz;
alter table public.profiles add column last_seen_at timestamptz;

alter table public.workspaces add column suspended_at timestamptz;
alter table public.workspaces add column plan_free_until timestamptz;
alter table public.workspaces add column plan_note text;

-- Platform events (admin actions) are marked so the platform audit viewer can
-- tell them apart; workspace_id stays null for events not about a workspace.
alter table public.audit_log add column platform boolean not null default false;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'support')),
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.platform_settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  value jsonb not null,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

-- API keys Climbos itself uses (not customers' own). The app encrypts each
-- key with AES-256-GCM (src/lib/secrets.ts) before it gets here.
create table public.platform_secrets (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in (
    'anthropic', 'openai', 'google_ai', 'dataforseo', 'bettercontact', 'resend', 'pagespeed'
  )),
  label text not null check (char_length(label) between 1 and 80),
  ciphertext text not null,
  last4 text not null check (char_length(last4) <= 4),
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  rotated_at timestamptz,
  active boolean not null default true
);
create index platform_secrets_provider_idx on public.platform_secrets (provider, active);

alter table public.platform_admins enable row level security;
alter table public.platform_settings enable row level security;
alter table public.platform_secrets enable row level security;
-- No policies: these tables are read and written only through the functions below.

insert into public.platform_settings (key, value) values
  ('bootstrap_admin_emails', '["faisalibnislam@gmail.com"]'),
  ('signups_open', 'true'),
  ('monthly_credits', '{"free": 0, "starter": 0, "growth": 0, "pro": 0, "agency": 0}');

-- ---------------------------------------------------------------------------
-- Who is calling
-- ---------------------------------------------------------------------------

create function public.is_user_suspended(uid uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = uid and p.suspended_at is not null)
$$;

-- The caller's platform role ('owner' or 'support'), or null.
create function public.platform_admin_role()
returns text
language sql stable security definer set search_path = ''
as $$
  select a.role from public.platform_admins a
  where a.user_id = (select auth.uid()) and not public.is_user_suspended(a.user_id)
$$;

create function public.is_platform_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.platform_admin_role() is not null
$$;

-- Raises unless the caller is an admin (an owner when need_owner); returns their id.
create function public.require_platform_admin(need_owner boolean default false)
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  r text := public.platform_admin_role();
begin
  if r is null then
    raise exception 'Only Climbos staff can do this.' using errcode = '42501';
  end if;
  if need_owner and r <> 'owner' then
    raise exception 'Only platform owners can do this.' using errcode = '42501';
  end if;
  return (select auth.uid());
end;
$$;

create function public.write_platform_audit(
  ws uuid, act text, t_type text default null, t_id text default null, det jsonb default '{}'
)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details, platform)
  values (ws, (select auth.uid()), act, t_type, t_id, coalesce(det, '{}'), true)
$$;

-- ---------------------------------------------------------------------------
-- Suspensions: redefine the membership helpers (same signatures, so every
-- existing policy and function picks this up)
-- ---------------------------------------------------------------------------

-- A suspended person has no role anywhere, so they lose all workspace access.
create or replace function public.workspace_role_of(ws uuid)
returns public.workspace_role
language sql stable security definer set search_path = ''
as $$
  select m.role from public.workspace_members m
  where m.workspace_id = ws and m.user_id = (select auth.uid())
    and not public.is_user_suspended(m.user_id)
$$;

create or replace function public.is_workspace_member(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.workspace_role_of(ws) is not null
$$;

create function public.workspace_is_active(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.workspaces w where w.id = ws and w.suspended_at is null)
$$;

-- A suspended workspace is read-only: nobody can edit it.
create or replace function public.can_edit_workspace(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(public.workspace_role_of(ws) in ('owner', 'editor'), false)
    and public.workspace_is_active(ws)
$$;

-- Owner-only writes also stop while a workspace is suspended. (is_workspace_owner
-- keeps answering for reads such as the audit log and invites list.)
drop policy workspaces_update on public.workspaces;
create policy workspaces_update on public.workspaces for update to authenticated
  using (public.is_workspace_owner(id) and public.workspace_is_active(id))
  with check (public.is_workspace_owner(id) and public.workspace_is_active(id));

drop policy members_update on public.workspace_members;
create policy members_update on public.workspace_members for update to authenticated
  using (public.is_workspace_owner(workspace_id) and public.workspace_is_active(workspace_id))
  with check (public.is_workspace_owner(workspace_id) and public.workspace_is_active(workspace_id));

drop policy members_delete on public.workspace_members;
create policy members_delete on public.workspace_members for delete to authenticated
  using ((public.is_workspace_owner(workspace_id) and public.workspace_is_active(workspace_id)) or user_id = (select auth.uid()));

drop policy invites_delete on public.workspace_invites;
create policy invites_delete on public.workspace_invites for delete to authenticated
  using (public.is_workspace_owner(workspace_id) and public.workspace_is_active(workspace_id));

create or replace function public.create_invite(ws uuid, invite_email text, invite_role public.workspace_role, token_hash_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  inv uuid;
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only owners can invite people.' using errcode = '42501';
  end if;
  if not public.workspace_is_active(ws) then
    raise exception 'This workspace is suspended, so it can''t invite people.' using errcode = '42501';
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

-- Suspended people can't create new workspaces either.
create function public.block_suspended_creator()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if public.is_user_suspended(new.created_by) then
    raise exception 'This account is suspended.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger workspaces_block_suspended_creator
  before insert on public.workspaces
  for each row execute function public.block_suspended_creator();

-- Records that the signed-in person used the app (at most once an hour).
create function public.touch_last_seen()
returns void
language sql security definer set search_path = ''
as $$
  update public.profiles set last_seen_at = now()
  where id = (select auth.uid()) and (last_seen_at is null or last_seen_at < now() - interval '1 hour')
$$;

-- ---------------------------------------------------------------------------
-- Admins and bootstrap
-- ---------------------------------------------------------------------------

-- The platform always keeps at least one owner once it has any admins.
create function public.keep_a_platform_owner()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and not exists (
       select 1 from public.platform_admins a
       where a.role = 'owner' and a.user_id <> old.user_id
     ) then
    raise exception 'Climbos needs at least one platform owner.' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger platform_admins_keep_owner
  before update or delete on public.platform_admins
  for each row execute function public.keep_a_platform_owner();

create function public.can_claim_first_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select auth.uid()) is not null
    and not exists (select 1 from public.platform_admins)
    and not public.is_user_suspended((select auth.uid()))
    and exists (
      select 1
      from auth.users u, public.platform_settings s,
           jsonb_array_elements_text(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) e(email)
      where u.id = (select auth.uid()) and s.key = 'bootstrap_admin_emails'
        and lower(trim(e.email)) = lower(u.email)
    )
$$;

create function public.claim_first_admin()
returns text
language plpgsql security definer set search_path = ''
as $$
begin
  -- Serialise claims so two people can't both become the first admin.
  lock table public.platform_admins in exclusive mode;
  if not public.can_claim_first_admin() then
    raise exception 'You can''t claim admin access.' using errcode = '42501';
  end if;
  insert into public.platform_admins (user_id, role, added_by) values ((select auth.uid()), 'owner', (select auth.uid()));
  perform public.write_platform_audit(null, 'admin.claimed', 'user', (select auth.uid())::text);
  return 'owner';
end;
$$;

create function public.admin_list_admins()
returns table (user_id uuid, email text, full_name text, role text, added_by_email text, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
    select a.user_id, p.email, p.full_name, a.role, ab.email, a.created_at
    from public.platform_admins a
    left join public.profiles p on p.id = a.user_id
    left join public.profiles ab on ab.id = a.added_by
    order by a.created_at;
end;
$$;

-- Adds an admin by email (they must have signed up), or changes their role.
create function public.admin_add_admin(target_email text, new_role text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  target uuid;
begin
  if new_role not in ('owner', 'support') then
    raise exception 'Choose owner or support.' using errcode = '22023';
  end if;
  select p.id into target from public.profiles p where lower(p.email) = lower(trim(target_email));
  if target is null then
    raise exception 'Nobody has signed up with that email yet.' using errcode = 'P0002';
  end if;
  insert into public.platform_admins (user_id, role, added_by) values (target, new_role, me)
  on conflict (user_id) do update set role = excluded.role;
  perform public.write_platform_audit(null, 'admin.admin_added', 'user', target::text,
    jsonb_build_object('email', lower(trim(target_email)), 'role', new_role));
  return target;
end;
$$;

create function public.admin_remove_admin(target uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  old_role text;
begin
  delete from public.platform_admins where user_id = target returning role into old_role;
  if old_role is null then
    raise exception 'That person isn''t an admin.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(null, 'admin.admin_removed', 'user', target::text,
    jsonb_build_object('role', old_role, 'self', target = me));
end;
$$;

-- ---------------------------------------------------------------------------
-- Overview
-- ---------------------------------------------------------------------------

create function public.admin_overview()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return jsonb_build_object(
    'users', (select count(*) from public.profiles),
    'users_new_7d', (select count(*) from public.profiles where created_at > now() - interval '7 days'),
    'users_active_7d', (select count(*) from public.profiles where last_seen_at > now() - interval '7 days'),
    'users_suspended', (select count(*) from public.profiles where suspended_at is not null),
    'workspaces', (select count(*) from public.workspaces),
    'workspaces_new_7d', (select count(*) from public.workspaces where created_at > now() - interval '7 days'),
    'workspaces_suspended', (select count(*) from public.workspaces where suspended_at is not null),
    'plans', coalesce((select jsonb_object_agg(plan, n) from (
      select w.plan, count(*) as n from public.workspaces w group by w.plan) t), '{}'),
    'credits_granted', (select coalesce(sum(delta), 0) from public.credit_ledger where delta > 0),
    'credits_granted_by_staff', (select coalesce(sum(delta), 0) from public.credit_ledger where reason = 'admin.grant'),
    'credits_used', (select coalesce(-sum(delta), 0) from public.credit_ledger where delta < 0),
    'audits_run', (select count(*) from public.site_audits),
    'leads_stored', (select count(*) from public.contacts)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Users
-- ---------------------------------------------------------------------------

create function public.admin_list_users(q text default null, lim integer default 50, off integer default 0)
returns table (
  id uuid, email text, full_name text, created_at timestamptz, last_seen_at timestamptz,
  suspended_at timestamptz, admin_role text, workspaces jsonb, total bigint
)
language plpgsql stable security definer set search_path = ''
as $$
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
    left join public.platform_admins a on a.user_id = p.id
    where coalesce(trim(q), '') = '' or p.email ilike pattern or p.full_name ilike pattern or p.id::text = trim(q)
    order by p.created_at desc
    limit least(greatest(coalesce(lim, 50), 1), 200) offset greatest(coalesce(off, 0), 0);
end;
$$;

create function public.admin_set_user_suspended(target uuid, suspend boolean, reason text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin();
  n integer;
begin
  if target = me then
    raise exception 'You can''t suspend yourself.' using errcode = '22023';
  end if;
  if suspend and exists (select 1 from public.platform_admins where user_id = target)
     and public.platform_admin_role() <> 'owner' then
    raise exception 'Only platform owners can suspend another admin.' using errcode = '42501';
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
-- Workspaces
-- ---------------------------------------------------------------------------

create function public.admin_list_workspaces(q text default null, lim integer default 50, off integer default 0)
returns table (
  id uuid, name text, slug text, plan text, plan_free_until timestamptz, plan_note text,
  created_at timestamptz, suspended_at timestamptz, member_count bigint, credit_balance bigint,
  owner_email text, total bigint
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  pattern text := '%' || replace(replace(replace(coalesce(trim(q), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.require_platform_admin();
  return query
    select w.id, w.name, w.slug, w.plan, w.plan_free_until, w.plan_note, w.created_at, w.suspended_at,
      (select count(*) from public.workspace_members m where m.workspace_id = w.id),
      (select coalesce(sum(l.delta), 0)::bigint from public.credit_ledger l where l.workspace_id = w.id),
      (select p.email from public.workspace_members m join public.profiles p on p.id = m.user_id
        where m.workspace_id = w.id and m.role = 'owner' order by m.created_at limit 1),
      count(*) over ()
    from public.workspaces w
    where coalesce(trim(q), '') = '' or w.name ilike pattern or w.slug ilike pattern or w.id::text = trim(q)
      or exists (select 1 from public.workspace_members m join public.profiles p on p.id = m.user_id
                 where m.workspace_id = w.id and p.email ilike pattern)
    order by w.created_at desc
    limit least(greatest(coalesce(lim, 50), 1), 200) offset greatest(coalesce(off, 0), 0);
end;
$$;

create function public.admin_workspace_detail(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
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
        'role', m.role, 'suspended_at', p.suspended_at, 'joined_at', m.created_at) order by m.created_at)
      from public.workspace_members m left join public.profiles p on p.id = m.user_id
      where m.workspace_id = ws), '[]'::jsonb),
    'ledger', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'delta', l.delta, 'reason', l.reason,
        'reference', l.reference, 'created_at', l.created_at) order by l.id desc)
      from (select * from public.credit_ledger where workspace_id = ws order by id desc limit 20) l), '[]'::jsonb)
  );
end;
$$;

create function public.admin_set_plan(ws uuid, new_plan text, free_until timestamptz default null, note text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  old_plan text;
begin
  perform public.require_platform_admin();
  if new_plan not in ('free', 'starter', 'growth', 'pro', 'agency') then
    raise exception 'Choose free, starter, growth, pro or agency.' using errcode = '22023';
  end if;
  if free_until is not null and free_until <= now() then
    raise exception 'Pick a free-until date in the future.' using errcode = '22023';
  end if;
  select plan into old_plan from public.workspaces where id = ws for update;
  if old_plan is null then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  update public.workspaces
  set plan = new_plan, plan_free_until = free_until, plan_note = nullif(trim(coalesce(note, '')), '')
  where id = ws;
  perform public.write_platform_audit(ws, 'admin.plan_changed', 'workspace', ws::text,
    jsonb_build_object('from', old_plan, 'to', new_plan, 'free_until', free_until, 'note', note));
end;
$$;

-- Grants (positive) or removes (negative) credits. Returns the new balance.
create function public.admin_adjust_credits(ws uuid, amount integer, note text default null, ref text default null)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  bal bigint;
  r text := coalesce(nullif(trim(coalesce(ref, '')), ''), 'admin:' || gen_random_uuid()::text);
begin
  perform public.require_platform_admin();
  if amount is null or amount = 0 or abs(amount) > 10000000 then
    raise exception 'Enter a whole number of credits, not zero.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = ws for update;
  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select coalesce(sum(delta), 0) into bal from public.credit_ledger where workspace_id = ws;
  if bal + amount < 0 then
    raise exception 'That would take the balance below zero (it is %).', bal using errcode = '22023';
  end if;
  insert into public.credit_ledger (workspace_id, delta, reason, reference)
  values (ws, amount, case when amount > 0 then 'admin.grant' else 'admin.remove' end, r);
  perform public.write_platform_audit(ws, case when amount > 0 then 'admin.credits_granted' else 'admin.credits_removed' end,
    'workspace', ws::text, jsonb_build_object('amount', amount, 'reference', r, 'note', note));
  return bal + amount;
end;
$$;

create function public.admin_set_workspace_suspended(ws uuid, suspend boolean, reason text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  perform public.require_platform_admin();
  update public.workspaces set suspended_at = case when suspend then coalesce(suspended_at, now()) else null end
  where id = ws;
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(ws, case when suspend then 'admin.workspace_suspended' else 'admin.workspace_unsuspended' end,
    'workspace', ws::text, jsonb_build_object('reason', reason));
end;
$$;

-- ---------------------------------------------------------------------------
-- Platform API keys (ciphertext never leaves except through admin_secret_ciphertext)
-- ---------------------------------------------------------------------------

create function public.admin_list_secrets()
returns table (
  id uuid, provider text, label text, last4 text, added_by_email text,
  created_at timestamptz, rotated_at timestamptz, active boolean
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
    select s.id, s.provider, s.label, s.last4, p.email, s.created_at, s.rotated_at, s.active
    from public.platform_secrets s left join public.profiles p on p.id = s.added_by
    order by s.provider, s.active desc, s.created_at desc;
end;
$$;

create function public.admin_add_secret(provider_in text, label_in text, ciphertext_in text, last4_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  sid uuid;
begin
  if coalesce(ciphertext_in, '') !~ '^v1\.' then
    raise exception 'Encrypt the key before storing it.' using errcode = '22023';
  end if;
  insert into public.platform_secrets (provider, label, ciphertext, last4, added_by)
  values (provider_in, trim(label_in), ciphertext_in, last4_in, me)
  returning id into sid;
  perform public.write_platform_audit(null, 'admin.secret_added', 'platform_secret', sid::text,
    jsonb_build_object('provider', provider_in, 'label', trim(label_in), 'last4', last4_in));
  return sid;
end;
$$;

create function public.admin_rotate_secret(secret_id uuid, ciphertext_in text, last4_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s public.platform_secrets;
begin
  perform public.require_platform_admin(true);
  if coalesce(ciphertext_in, '') !~ '^v1\.' then
    raise exception 'Encrypt the key before storing it.' using errcode = '22023';
  end if;
  update public.platform_secrets set ciphertext = ciphertext_in, last4 = last4_in, rotated_at = now(), active = true
  where id = secret_id returning * into s;
  if s.id is null then
    raise exception 'Key not found.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(null, 'admin.secret_rotated', 'platform_secret', secret_id::text,
    jsonb_build_object('provider', s.provider, 'label', s.label, 'last4', last4_in));
end;
$$;

create function public.admin_set_secret_active(secret_id uuid, make_active boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s public.platform_secrets;
begin
  perform public.require_platform_admin(true);
  update public.platform_secrets set active = make_active where id = secret_id returning * into s;
  if s.id is null then
    raise exception 'Key not found.' using errcode = 'P0002';
  end if;
  perform public.write_platform_audit(null, case when make_active then 'admin.secret_activated' else 'admin.secret_deactivated' end,
    'platform_secret', secret_id::text, jsonb_build_object('provider', s.provider, 'label', s.label));
end;
$$;

-- The newest active key for a provider, still encrypted, for server code
-- running in an admin's session. Every read is audited.
create function public.admin_secret_ciphertext(provider_in text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  s public.platform_secrets;
begin
  perform public.require_platform_admin();
  select * into s from public.platform_secrets
  where provider = provider_in and active
  order by coalesce(rotated_at, created_at) desc limit 1;
  if s.id is null then
    return null;
  end if;
  perform public.write_platform_audit(null, 'admin.secret_read', 'platform_secret', s.id::text,
    jsonb_build_object('provider', s.provider));
  return s.ciphertext;
end;
$$;

-- ---------------------------------------------------------------------------
-- Platform settings
-- ---------------------------------------------------------------------------

create function public.admin_get_settings()
returns table (key text, value jsonb, updated_by_email text, updated_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
    select s.key, s.value, p.email, s.updated_at
    from public.platform_settings s left join public.profiles p on p.id = s.updated_by
    order by s.key;
end;
$$;

create function public.admin_set_setting(key_in text, value_in jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
  old jsonb;
begin
  if value_in is null then
    raise exception 'Enter a value.' using errcode = '22023';
  end if;
  if key_in = 'bootstrap_admin_emails' and jsonb_typeof(value_in) <> 'array' then
    raise exception 'bootstrap_admin_emails must be a list of email addresses.' using errcode = '22023';
  end if;
  select value into old from public.platform_settings where key = key_in;
  insert into public.platform_settings (key, value, updated_by, updated_at) values (key_in, value_in, me, now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public.write_platform_audit(null, 'admin.setting_changed', 'platform_setting', key_in,
    jsonb_build_object('from', old, 'to', value_in));
end;
$$;

-- ---------------------------------------------------------------------------
-- Audit log across the platform, newest first, keyset-paginated by id
-- ---------------------------------------------------------------------------

create function public.admin_audit_log(
  action_prefix text default null, workspace_q text default null, user_q text default null,
  before_id bigint default null, lim integer default 50
)
returns table (
  id bigint, created_at timestamptz, action text, workspace_id uuid, workspace_slug text,
  actor_id uuid, actor_email text, target_type text, target_id text, details jsonb, platform boolean
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  ap text := nullif(trim(coalesce(action_prefix, '')), '');
  wq text := nullif(lower(trim(coalesce(workspace_q, ''))), '');
  uq text := nullif(lower(trim(coalesce(user_q, ''))), '');
begin
  perform public.require_platform_admin();
  return query
    select l.id, l.created_at, l.action, l.workspace_id, w.slug, l.actor_id, p.email,
      l.target_type, l.target_id, l.details, l.platform
    from public.audit_log l
    left join public.workspaces w on w.id = l.workspace_id
    left join public.profiles p on p.id = l.actor_id
    where (before_id is null or l.id < before_id)
      and (ap is null or left(l.action, char_length(ap)) = ap)
      and (wq is null or w.slug = wq or l.workspace_id::text = wq)
      and (uq is null or lower(p.email) = uq or l.actor_id::text = uq
           or (l.target_type = 'user' and l.target_id = uq))
    order by l.id desc
    limit least(greatest(coalesce(lim, 50), 1), 200);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.platform_admins, public.platform_settings, public.platform_secrets from anon, authenticated;
grant all on public.platform_admins, public.platform_settings, public.platform_secrets to service_role;

revoke all on function
  public.is_user_suspended(uuid),
  public.platform_admin_role(),
  public.is_platform_admin(),
  public.require_platform_admin(boolean),
  public.write_platform_audit(uuid, text, text, text, jsonb),
  public.workspace_is_active(uuid),
  public.block_suspended_creator(),
  public.touch_last_seen(),
  public.keep_a_platform_owner(),
  public.can_claim_first_admin(),
  public.claim_first_admin(),
  public.admin_list_admins(),
  public.admin_add_admin(text, text),
  public.admin_remove_admin(uuid),
  public.admin_overview(),
  public.admin_list_users(text, integer, integer),
  public.admin_set_user_suspended(uuid, boolean, text),
  public.admin_list_workspaces(text, integer, integer),
  public.admin_workspace_detail(uuid),
  public.admin_set_plan(uuid, text, timestamptz, text),
  public.admin_adjust_credits(uuid, integer, text, text),
  public.admin_set_workspace_suspended(uuid, boolean, text),
  public.admin_list_secrets(),
  public.admin_add_secret(text, text, text, text),
  public.admin_rotate_secret(uuid, text, text),
  public.admin_set_secret_active(uuid, boolean),
  public.admin_secret_ciphertext(text),
  public.admin_get_settings(),
  public.admin_set_setting(text, jsonb),
  public.admin_audit_log(text, text, text, bigint, integer)
from public, anon;

-- Internal helpers stay off the API.
revoke all on function
  public.is_user_suspended(uuid),
  public.require_platform_admin(boolean),
  public.write_platform_audit(uuid, text, text, text, jsonb),
  public.block_suspended_creator(),
  public.keep_a_platform_owner()
from authenticated;

grant execute on function
  public.platform_admin_role(),
  public.is_platform_admin(),
  public.workspace_is_active(uuid),
  public.touch_last_seen(),
  public.can_claim_first_admin(),
  public.claim_first_admin(),
  public.admin_list_admins(),
  public.admin_add_admin(text, text),
  public.admin_remove_admin(uuid),
  public.admin_overview(),
  public.admin_list_users(text, integer, integer),
  public.admin_set_user_suspended(uuid, boolean, text),
  public.admin_list_workspaces(text, integer, integer),
  public.admin_workspace_detail(uuid),
  public.admin_set_plan(uuid, text, timestamptz, text),
  public.admin_adjust_credits(uuid, integer, text, text),
  public.admin_set_workspace_suspended(uuid, boolean, text),
  public.admin_list_secrets(),
  public.admin_add_secret(text, text, text, text),
  public.admin_rotate_secret(uuid, text, text),
  public.admin_set_secret_active(uuid, boolean),
  public.admin_secret_ciphertext(text),
  public.admin_get_settings(),
  public.admin_set_setting(text, jsonb),
  public.admin_audit_log(text, text, text, bigint, integer)
to authenticated;

grant execute on all functions in schema public to service_role;
