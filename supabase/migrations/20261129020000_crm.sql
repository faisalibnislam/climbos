-- Slice 2, "Find leads": the light CRM. Companies, contacts (with consent and
-- where each detail came from), a deal pipeline, an activity timeline and a
-- workspace-wide do-not-contact list. Members read; owners and editors write.

create type public.deal_stage as enum ('lead', 'qualified', 'booked', 'won', 'lost');
create type public.consent_basis as enum ('opted_in', 'legitimate_interest', 'customer', 'none');

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  domain text check (domain is null or domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  website text,
  phone text,
  email text,
  address text,
  city text,
  postcode text,
  country text,
  category text,
  lat double precision,
  lon double precision,
  socials jsonb not null default '[]',
  tech jsonb not null default '[]',
  source jsonb not null default '{"kind":"manual"}',
  -- field name -> { source, at, cost_credits } for every enriched field
  enrichment jsonb not null default '{}',
  fit_score integer check (fit_score between 0 and 100),
  notes text,
  enriched_at timestamptz,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index companies_workspace_domain on public.companies (workspace_id, domain) where domain is not null;
create index companies_workspace_idx on public.companies (workspace_id, created_at desc);

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  company_id uuid references public.companies (id) on delete set null,
  full_name text,
  email text check (email is null or position('@' in email) > 1),
  phone text,
  role text,
  -- Climbos only prospects business contacts; consumers come in through opt-in forms and stores.
  kind text not null default 'business' check (kind in ('business', 'consumer')),
  consent public.consent_basis not null default 'none',
  consent_source text,
  consent_at timestamptz,
  email_status text check (email_status in ('unverified', 'valid', 'risky', 'invalid')),
  source jsonb not null default '{"kind":"manual"}',
  enrichment jsonb not null default '{}',
  lead_score integer check (lead_score between 0 and 100),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index contacts_workspace_email on public.contacts (workspace_id, lower(email)) where email is not null;
create index contacts_workspace_idx on public.contacts (workspace_id, created_at desc);
create index contacts_company_idx on public.contacts (company_id);

create table public.deals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null,
  contact_id uuid references public.contacts (id) on delete set null,
  company_id uuid references public.companies (id) on delete set null,
  stage public.deal_stage not null default 'lead',
  value_cents bigint not null default 0 check (value_cents >= 0),
  currency text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  source text,
  position integer not null default 0,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);
create index deals_workspace_stage_idx on public.deals (workspace_id, stage, position);

create table public.activities (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete cascade,
  company_id uuid references public.companies (id) on delete cascade,
  deal_id uuid references public.deals (id) on delete cascade,
  kind text not null,
  title text not null,
  details jsonb not null default '{}',
  actor_id uuid references auth.users (id),
  created_at timestamptz not null default now()
);
create index activities_workspace_idx on public.activities (workspace_id, created_at desc);
create index activities_contact_idx on public.activities (contact_id, created_at desc);
create index activities_company_idx on public.activities (company_id, created_at desc);

-- Do-not-contact: an email address or a whole domain. Checked before any outreach.
create table public.suppressions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  value text not null check (value = lower(value) and (position('@' in value) > 1 or value ~ '^[a-z0-9.-]+\.[a-z]{2,}$')),
  reason text not null default 'requested',
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  unique (workspace_id, value)
);

alter table public.companies enable row level security;
alter table public.contacts enable row level security;
alter table public.deals enable row level security;
alter table public.activities enable row level security;
alter table public.suppressions enable row level security;

-- Same rule for every CRM table: members read, owners and editors write, rows stay in their workspace.
do $$
declare t text;
begin
  foreach t in array array['companies', 'contacts', 'deals', 'suppressions'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.is_workspace_member(workspace_id))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_edit_workspace(workspace_id))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_edit_workspace(workspace_id))', t || '_delete', t);
  end loop;
end $$;
create policy activities_select on public.activities for select to authenticated using (public.is_workspace_member(workspace_id));
create policy activities_insert on public.activities for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and actor_id = (select auth.uid()));

-- Linked rows must belong to the same workspace (stops cross-workspace links).
create function public.same_workspace_links()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := to_jsonb(new);
  ws uuid := new.workspace_id;
begin
  -- Read optional link columns through jsonb so one function serves every table.
  if (r ->> 'company_id') is not null
     and not exists (select 1 from public.companies c where c.id = (r ->> 'company_id')::uuid and c.workspace_id = ws) then
    raise exception 'That company belongs to another workspace.' using errcode = '23514';
  end if;
  if (r ->> 'contact_id') is not null
     and not exists (select 1 from public.contacts c where c.id = (r ->> 'contact_id')::uuid and c.workspace_id = ws) then
    raise exception 'That contact belongs to another workspace.' using errcode = '23514';
  end if;
  if (r ->> 'deal_id') is not null
     and not exists (select 1 from public.deals d where d.id = (r ->> 'deal_id')::uuid and d.workspace_id = ws) then
    raise exception 'That deal belongs to another workspace.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and new.workspace_id <> old.workspace_id then
    raise exception 'Rows can''t move between workspaces.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger contacts_links before insert or update on public.contacts for each row execute function public.same_workspace_links();
create trigger deals_links before insert or update on public.deals for each row execute function public.same_workspace_links();
create trigger activities_links before insert on public.activities for each row execute function public.same_workspace_links();

-- Moving a deal records when it closed and adds a timeline entry.
create function public.deal_stage_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.updated_at := now();
  if new.stage in ('won', 'lost') and old.stage not in ('won', 'lost') then new.closed_at := now(); end if;
  if new.stage not in ('won', 'lost') then new.closed_at := null; end if;
  if new.stage <> old.stage then
    insert into public.activities (workspace_id, deal_id, contact_id, company_id, kind, title, details, actor_id)
    values (new.workspace_id, new.id, new.contact_id, new.company_id, 'deal.stage',
      'Moved to ' || new.stage::text, jsonb_build_object('from', old.stage, 'to', new.stage), (select auth.uid()));
  end if;
  return new;
end;
$$;
create trigger deals_stage before update on public.deals for each row execute function public.deal_stage_changed();

-- Is this email (or its domain) on the do-not-contact list?
create function public.is_suppressed(ws uuid, address text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.is_workspace_member(ws) and exists (
    select 1 from public.suppressions s
    where s.workspace_id = ws and (s.value = lower(address) or s.value = lower(split_part(address, '@', 2)))
  )
$$;

revoke all on public.companies, public.contacts, public.deals, public.activities, public.suppressions from anon, authenticated;
revoke all on function public.is_suppressed(uuid, text), public.same_workspace_links(), public.deal_stage_changed() from public, anon;
grant all on public.companies, public.contacts, public.deals, public.activities, public.suppressions to service_role;
grant select, insert, update, delete on public.companies, public.contacts, public.deals, public.suppressions to authenticated;
grant select, insert on public.activities to authenticated;
grant execute on function public.is_suppressed(uuid, text) to authenticated, service_role;
