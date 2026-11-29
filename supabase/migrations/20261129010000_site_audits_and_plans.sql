-- Slice 1, "Paste your URL": site audits and the growth plan built from them.
--
-- The audit runs on the server (a server action today, the Fly.io worker
-- later) as the signed-in editor, and results are stored through the
-- functions below. Results only ever affect the caller's own workspace.

create type public.audit_status as enum ('running', 'done', 'failed');
create type public.plan_item_status as enum ('suggested', 'accepted', 'dismissed', 'done');

create table public.site_audits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  url text not null,
  status public.audit_status not null default 'running',
  score integer check (score between 0 and 100),
  stats jsonb not null default '{}',
  pagespeed jsonb,
  issues jsonb not null default '[]',
  pages jsonb not null default '[]',
  error text,
  plan_summary text,
  created_by uuid references auth.users (id),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index site_audits_workspace_idx on public.site_audits (workspace_id, started_at desc);
-- One audit at a time per workspace.
create unique index site_audits_one_running on public.site_audits (workspace_id) where status = 'running';

create table public.plan_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  audit_id uuid not null references public.site_audits (id) on delete cascade,
  key text not null,
  module text not null,
  title text not null,
  why text not null,
  steps jsonb not null default '[]',
  evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) > 0),
  effort text not null check (effort in ('low', 'medium', 'high')),
  impact jsonb not null,
  confidence text not null check (confidence in ('low', 'medium', 'high')),
  cost_credits integer not null default 0 check (cost_credits >= 0),
  score numeric not null default 0,
  needs_approval boolean not null default false,
  status public.plan_item_status not null default 'suggested',
  rank integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (audit_id, key)
);
create index plan_items_workspace_idx on public.plan_items (workspace_id, audit_id, rank);

alter table public.site_audits enable row level security;
alter table public.plan_items enable row level security;

create policy site_audits_select on public.site_audits for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy plan_items_select on public.plan_items for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- Starts an audit. Editors and owners only; one running at a time; at most 20 a day.
create function public.start_site_audit(ws uuid, site_url text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  a uuid;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can run an audit.' using errcode = '42501';
  end if;
  if site_url !~ '^https?://[^/]+' then
    raise exception 'That website address does not look right.' using errcode = '22023';
  end if;
  -- An audit stuck for 15 minutes counts as failed, so it can't block new ones.
  update public.site_audits set status = 'failed', error = 'Timed out', finished_at = now()
  where workspace_id = ws and status = 'running' and started_at < now() - interval '15 minutes';
  if (select count(*) from public.site_audits where workspace_id = ws and started_at > now() - interval '1 day') >= 20 then
    raise exception 'You have run 20 audits today. Try again tomorrow.' using errcode = 'P0001';
  end if;
  insert into public.site_audits (workspace_id, url, created_by) values (ws, site_url, (select auth.uid()))
  returning id into a;
  perform public.write_audit(ws, 'audit.started', 'site_audit', a::text, jsonb_build_object('url', site_url));
  return a;
exception when unique_violation then
  raise exception 'An audit is already running for this workspace.' using errcode = 'P0001';
end;
$$;

-- Stores a finished audit and its plan. result = { score, stats, pagespeed, issues, pages, plan: { summary, items: [...] } }
create function public.finish_site_audit(audit_id uuid, result jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a public.site_audits;
  item jsonb;
  n integer := 0;
begin
  select * into a from public.site_audits where id = audit_id for update;
  if a.id is null or not public.can_edit_workspace(a.workspace_id) then
    raise exception 'Audit not found.' using errcode = 'P0002';
  end if;
  if a.status <> 'running' then
    raise exception 'This audit has already finished.' using errcode = 'P0001';
  end if;
  update public.site_audits set
    status = 'done',
    score = (result ->> 'score')::integer,
    stats = coalesce(result -> 'stats', '{}'),
    pagespeed = result -> 'pagespeed',
    issues = coalesce(result -> 'issues', '[]'),
    pages = coalesce(result -> 'pages', '[]'),
    plan_summary = result -> 'plan' ->> 'summary',
    finished_at = now()
  where id = audit_id;
  for item in select * from jsonb_array_elements(coalesce(result -> 'plan' -> 'items', '[]')) loop
    n := n + 1;
    insert into public.plan_items (workspace_id, audit_id, key, module, title, why, steps, evidence, effort, impact,
      confidence, cost_credits, score, needs_approval, rank)
    values (a.workspace_id, audit_id, item ->> 'key', item ->> 'module', item ->> 'title', item ->> 'why',
      coalesce(item -> 'steps', '[]'), item -> 'evidence', item ->> 'effort', item -> 'impact',
      item ->> 'confidence', coalesce((item ->> 'costCredits')::integer, 0), coalesce((item ->> 'score')::numeric, 0),
      coalesce((item ->> 'needsApproval')::boolean, false), n);
  end loop;
  perform public.write_audit(a.workspace_id, 'audit.finished', 'site_audit', audit_id::text,
    jsonb_build_object('score', result ->> 'score', 'plan_items', n));
end;
$$;

create function public.fail_site_audit(audit_id uuid, message text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a public.site_audits;
begin
  select * into a from public.site_audits where id = audit_id for update;
  if a.id is null or not public.can_edit_workspace(a.workspace_id) then
    raise exception 'Audit not found.' using errcode = 'P0002';
  end if;
  if a.status = 'running' then
    update public.site_audits set status = 'failed', error = left(message, 500), finished_at = now() where id = audit_id;
  end if;
end;
$$;

create function public.set_plan_item_status(item_id uuid, new_status public.plan_item_status)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  p public.plan_items;
begin
  select * into p from public.plan_items where id = item_id for update;
  if p.id is null or not public.can_edit_workspace(p.workspace_id) then
    raise exception 'Plan item not found.' using errcode = 'P0002';
  end if;
  update public.plan_items set status = new_status, updated_at = now() where id = item_id;
  perform public.write_audit(p.workspace_id, 'plan_item.' || new_status::text, 'plan_item', item_id::text,
    jsonb_build_object('key', p.key));
end;
$$;

revoke all on public.site_audits, public.plan_items from anon, authenticated;
revoke all on function public.start_site_audit(uuid, text), public.finish_site_audit(uuid, jsonb),
  public.fail_site_audit(uuid, text), public.set_plan_item_status(uuid, public.plan_item_status) from public, anon;
grant all on public.site_audits, public.plan_items to service_role;
grant execute on function public.start_site_audit(uuid, text), public.finish_site_audit(uuid, jsonb),
  public.fail_site_audit(uuid, text), public.set_plan_item_status(uuid, public.plan_item_status) to service_role, authenticated;
grant select on public.site_audits, public.plan_items to authenticated;
