-- Intelligence engine, step 2: workspace-level opportunities that aren't tied
-- to a company yet (docs/intelligence-plan.md).
--
-- 1. tenders: open tenders and RFPs from SAM.gov, TED, Find a Tender and
--    Contracts Finder, as published (title, buyer, CPV/NAICS codes, budget if
--    published, deadline, place, procedure, link, publication date, status).
--    A notice is stored only when it matches some workspace's offer or its
--    buyer is a company a workspace tracks, so the table stays small. Contact
--    people in a notice are never stored. Shared by the team (public data);
--    members see the ones matched to their workspaces.
-- 2. tender_matches: per workspace, why a tender fits (the offer terms it
--    mentions, a 0..1 score), the tracked company when the buyer is one, and
--    the team's status (new, saved, dismissed). The Leads screens list these:
--    open tenders by score and deadline.
-- 3. market_mentions: public Reddit and LinkedIn posts (search-result title,
--    snippet, link and date only) where people ask for a provider in the
--    team's category or talk about switching from a competitor.
-- 4. set_tender_status() and set_market_mention_status(): Owners, Admins and
--    Members save or dismiss (editors of the workspace).
-- Old rows are pruned by the tender watch itself: tenders whose deadline is
-- more than 60 days past and that no workspace saved; mentions older than 180
-- days that weren't saved.

create table public.tenders (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('sam_gov', 'ted', 'find_a_tender', 'contracts_finder')),
  notice_id text not null check (char_length(notice_id) between 1 and 200),
  title text not null check (char_length(title) between 1 and 500),
  description text check (description is null or char_length(description) <= 4000),
  buyer text check (buyer is null or char_length(buyer) <= 300),
  buyer_id text check (buyer_id is null or char_length(buyer_id) <= 200),
  country text check (country is null or country ~ '^[A-Z]{2}$'),
  location text check (location is null or char_length(location) <= 300),
  cpv text[] not null default '{}' check (cardinality(cpv) <= 50),
  naics text[] not null default '{}' check (cardinality(naics) <= 20),
  categories text[] not null default '{}' check (cardinality(categories) <= 20),
  procedure text check (procedure is null or char_length(procedure) <= 200),
  notice_type text check (notice_type is null or char_length(notice_type) <= 100),
  requirements text check (requirements is null or char_length(requirements) <= 1000),
  -- As published; null when the buyer didn't publish one. Never estimated.
  budget_amount numeric check (budget_amount is null or budget_amount >= 0),
  budget_max numeric check (budget_max is null or budget_max >= 0),
  budget_currency text check (budget_currency is null or budget_currency ~ '^[A-Z]{3}$'),
  published_at timestamptz,
  deadline_at timestamptz,
  status text not null check (status in ('planned', 'open', 'closed', 'awarded', 'cancelled')),
  url text not null check (char_length(url) <= 2000 and url ~ '^https?://'),
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, notice_id)
);
create index tenders_deadline_idx on public.tenders (deadline_at);

create table public.tender_matches (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  tender_id uuid not null references public.tenders (id) on delete cascade,
  score real not null check (score >= 0 and score <= 1),
  terms text[] not null default '{}' check (cardinality(terms) <= 20),
  reason text not null check (char_length(reason) between 1 and 300),
  -- The tracked company that published it, when the buyer is one.
  company_id uuid references public.companies (id) on delete set null,
  status text not null default 'new' check (status in ('new', 'saved', 'dismissed')),
  matched_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, tender_id)
);
create index tender_matches_list_idx on public.tender_matches (workspace_id, status, score desc, matched_at desc);
create index tender_matches_tender_idx on public.tender_matches (tender_id);
create index tender_matches_company_idx on public.tender_matches (company_id) where company_id is not null;

create trigger tender_matches_links before insert or update on public.tender_matches
  for each row execute function public.same_workspace_links();

create table public.market_mentions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  platform text not null check (platform in ('reddit', 'linkedin')),
  -- switching: talking about leaving a competitor; looking: asking for a provider.
  kind text not null check (kind in ('switching', 'looking')),
  -- The competitor or offer term that was searched.
  topic text not null check (char_length(topic) between 1 and 120),
  title text not null check (char_length(title) between 1 and 300),
  snippet text not null default '' check (char_length(snippet) <= 500),
  url text not null check (char_length(url) <= 2000 and url ~ '^https?://'),
  url_key text not null check (char_length(url_key) between 1 and 500),
  -- The date the search engine shows for the post (approximate), when it shows one.
  posted_at timestamptz,
  query text not null check (char_length(query) <= 500),
  status text not null default 'new' check (status in ('new', 'saved', 'dismissed')),
  found_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  unique (workspace_id, url_key)
);
create index market_mentions_list_idx on public.market_mentions (workspace_id, status, found_at desc);

alter table public.tenders enable row level security;
alter table public.tender_matches enable row level security;
alter table public.market_mentions enable row level security;

create policy tenders_select on public.tenders for select to authenticated
  using (exists (select 1 from public.tender_matches m where m.tender_id = tenders.id and public.is_workspace_member(m.workspace_id)));
create policy tender_matches_select on public.tender_matches for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy market_mentions_select on public.market_mentions for select to authenticated
  using (public.is_workspace_member(workspace_id));

create function public.set_tender_status(ws uuid, tender uuid, new_status text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people who can edit this workspace can change a tender.' using errcode = '42501';
  end if;
  if new_status not in ('new', 'saved', 'dismissed') then
    raise exception 'Unknown status.' using errcode = '22023';
  end if;
  update public.tender_matches set status = new_status, updated_by = (select auth.uid()), updated_at = now()
  where workspace_id = ws and tender_id = tender;
  if not found then
    raise exception 'That tender isn''t in this workspace.' using errcode = 'P0002';
  end if;
end;
$$;

create function public.set_market_mention_status(mention uuid, new_status text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select m.workspace_id into ws from public.market_mentions m where m.id = mention;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only people who can edit this workspace can change a mention.' using errcode = '42501';
  end if;
  if new_status not in ('new', 'saved', 'dismissed') then
    raise exception 'Unknown status.' using errcode = '22023';
  end if;
  update public.market_mentions set status = new_status, updated_by = (select auth.uid()) where id = mention;
end;
$$;

revoke all on public.tenders, public.tender_matches, public.market_mentions from anon, authenticated;
grant select on public.tenders, public.tender_matches, public.market_mentions to authenticated;
grant all on public.tenders, public.tender_matches, public.market_mentions to service_role;
revoke all on function public.set_tender_status(uuid, uuid, text), public.set_market_mention_status(uuid, text) from public, anon, authenticated;
grant execute on function public.set_tender_status(uuid, uuid, text), public.set_market_mention_status(uuid, text) to authenticated, service_role;
