-- Slice 3, "Creators and partners": creators, affiliates and referrers,
-- campaigns with deliverables, tracked links, and a commission ledger.
-- Climbos records payouts; money moves outside Climbos (owner pays partners).

create type public.partner_kind as enum ('creator', 'affiliate', 'referrer');
create type public.partner_stage as enum ('prospect', 'contacted', 'negotiating', 'active', 'paused', 'ended');
create type public.deliverable_status as enum ('planned', 'in_progress', 'submitted', 'approved', 'published');

create table public.partners (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind public.partner_kind not null default 'creator',
  name text not null check (char_length(name) between 1 and 200),
  email text check (email is null or position('@' in email) > 1),
  channels jsonb not null default '[]',      -- [{ network, handle, url, followers, avgViews }]
  niche text,
  location text,
  stage public.partner_stage not null default 'prospect',
  commission_rate numeric check (commission_rate is null or commission_rate between 0 and 100),
  notes text,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index partners_workspace_idx on public.partners (workspace_id, stage);

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  brief text,
  budget_cents bigint not null default 0 check (budget_cents >= 0),
  currency text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  starts_on date,
  ends_on date,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now()
);

create table public.deliverables (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  campaign_id uuid not null references public.campaigns (id) on delete cascade,
  partner_id uuid not null references public.partners (id) on delete cascade,
  title text not null,
  due_on date,
  fee_cents bigint not null default 0 check (fee_cents >= 0),
  status public.deliverable_status not null default 'planned',
  content_url text,
  -- Ads and sponsored posts must be labelled; Climbos asks the owner to confirm before marking published.
  disclosure_confirmed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'published' or disclosure_confirmed)
);
create index deliverables_campaign_idx on public.deliverables (campaign_id);

create table public.tracked_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  code text not null unique check (code ~ '^[A-Za-z0-9_-]{4,32}$'),
  destination text not null check (destination ~ '^https?://'),
  partner_id uuid references public.partners (id) on delete set null,
  campaign_id uuid references public.campaigns (id) on delete set null,
  label text,
  discount_code text,
  clicks integer not null default 0,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now()
);
create index tracked_links_workspace_idx on public.tracked_links (workspace_id);

create table public.link_clicks (
  id bigint generated always as identity primary key,
  link_id uuid not null references public.tracked_links (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- No IP addresses stored: only a coarse country and the referring site.
  country text,
  referrer_host text,
  created_at timestamptz not null default now()
);
create index link_clicks_link_idx on public.link_clicks (link_id, created_at desc);

-- Commission ledger: earned (+) and paid (-) per partner; the balance is what's owed.
create table public.commissions (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  partner_id uuid not null references public.partners (id) on delete cascade,
  amount_cents bigint not null check (amount_cents <> 0),
  currency text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  kind text not null check (kind in ('sale', 'lead', 'fee', 'payout', 'adjustment')),
  reference text,
  note text,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  unique (workspace_id, reference)
);
create index commissions_partner_idx on public.commissions (partner_id, created_at desc);

alter table public.partners enable row level security;
alter table public.campaigns enable row level security;
alter table public.deliverables enable row level security;
alter table public.tracked_links enable row level security;
alter table public.link_clicks enable row level security;
alter table public.commissions enable row level security;

do $$
declare t text;
begin
  foreach t in array array['partners', 'campaigns', 'deliverables', 'tracked_links', 'commissions'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.is_workspace_member(workspace_id))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_edit_workspace(workspace_id))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_edit_workspace(workspace_id))', t || '_delete', t);
  end loop;
end $$;
create policy link_clicks_select on public.link_clicks for select to authenticated using (public.is_workspace_member(workspace_id));

create trigger deliverables_links before insert or update on public.deliverables for each row execute function public.same_workspace_links();

-- Partner ids and campaign ids in other tables must stay inside the workspace too.
create function public.partner_links_same_workspace()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := to_jsonb(new);
begin
  if (r ->> 'partner_id') is not null
     and not exists (select 1 from public.partners p where p.id = (r ->> 'partner_id')::uuid and p.workspace_id = new.workspace_id) then
    raise exception 'That partner belongs to another workspace.' using errcode = '23514';
  end if;
  if (r ->> 'campaign_id') is not null
     and not exists (select 1 from public.campaigns c where c.id = (r ->> 'campaign_id')::uuid and c.workspace_id = new.workspace_id) then
    raise exception 'That campaign belongs to another workspace.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger deliverables_partner_links before insert or update on public.deliverables for each row execute function public.partner_links_same_workspace();
create trigger tracked_links_partner_links before insert or update on public.tracked_links for each row execute function public.partner_links_same_workspace();
create trigger commissions_partner_links before insert or update on public.commissions for each row execute function public.partner_links_same_workspace();

-- Public redirect: anyone can follow a tracked link. Records the click and returns where to go.
create function public.follow_link(link_code text, click_country text default null, click_referrer text default null)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  l public.tracked_links;
begin
  select * into l from public.tracked_links where code = link_code;
  if l.id is null then
    return null;
  end if;
  insert into public.link_clicks (link_id, workspace_id, country, referrer_host)
  values (l.id, l.workspace_id, left(click_country, 2), left(click_referrer, 120));
  update public.tracked_links set clicks = clicks + 1 where id = l.id;
  return l.destination;
end;
$$;

create function public.partner_balance(partner uuid)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select case when public.is_workspace_member(p.workspace_id)
    then coalesce((select sum(amount_cents) from public.commissions c where c.partner_id = p.id), 0) else null end
  from public.partners p where p.id = partner
$$;

revoke all on public.partners, public.campaigns, public.deliverables, public.tracked_links, public.link_clicks, public.commissions from anon, authenticated;
revoke all on function public.follow_link(text, text, text), public.partner_balance(uuid), public.partner_links_same_workspace() from public;
grant all on public.partners, public.campaigns, public.deliverables, public.tracked_links, public.link_clicks, public.commissions to service_role;
grant select, insert, update, delete on public.partners, public.campaigns, public.deliverables, public.tracked_links, public.commissions to authenticated;
grant select on public.link_clicks to authenticated;
grant execute on function public.follow_link(text, text, text) to anon, authenticated, service_role;
grant execute on function public.partner_balance(uuid) to authenticated, service_role;
