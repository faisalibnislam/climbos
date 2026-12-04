-- People lists and table basics (docs/audit-basics-2026-12.md items 5 and 13).
--
--  1. A list holds companies or people (lead_lists.entity), never both: each list opens in one table with that
--     table's columns, filters and actions, and a campaign reads a people list as it is. People lists are
--     hand-picked only (saved filters stay company lists). lead_list_people holds their members.
--  2. add_people_to_list(ws, list_name, ids) adds the people themselves (with or without a company), making
--     the list when the name is new. remove_people_from_list(ws, list, ids) takes them out as one batch, and
--     undo_people_list_removal(ws, batch) puts that batch back. lead_list_people_counts(ws) for the Lists page.
--  3. Last contacted: contacts.last_contacted_at and companies.last_contacted_at, kept by triggers from
--     outreach sends and replies (outreach_messages, the older engine's outreach_items) and logged activities
--     whose kind counts as contact (activity_counts_as_contact: calls, meetings, emails, LinkedIn messages).
--     Only those triggers write them. contacted_matches(at, v) is the filter (never, 7d, 30d, 90d, over30d,
--     over90d), patched into companies_matching() as it stands now.
--  4. company_search() and contact_search() sort by name (and People by company) and last contacted, in
--     either direction (dir), and page by offset (off) as well as by the old keyset cursor; both return
--     last_contacted_at. contact_search() and contact_filter_counts() read a people list (saved_list) and the
--     contacted filter.
--  5. add_outreach_people() reads a people list's members (patched as it stands now), so "Email this list"
--     works for both kinds; add_companies_to_list() refuses a people list's name.
--  6. user_settings.table_columns: the columns each person hid, per table, set with set_my_table_columns().

-- ---------------------------------------------------------------------------
-- 1. Lists of people
-- ---------------------------------------------------------------------------

alter table public.lead_lists
  add column entity text not null default 'companies' check (entity in ('companies', 'people')),
  add constraint lead_lists_people_hand_picked check (entity = 'companies' or kind = 'static');

-- A list keeps what it holds: its members can't change kind under it.
create function public.lead_lists_entity_guard()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.entity is distinct from old.entity then
    raise exception 'A list can''t change from companies to people or back.' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger lead_lists_entity_guard before update on public.lead_lists
  for each row execute function public.lead_lists_entity_guard();

create table public.lead_list_people (
  list_id uuid not null references public.lead_lists (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (list_id, contact_id)
);
create index lead_list_people_contact_idx on public.lead_list_people (contact_id);

alter table public.lead_list_people enable row level security;
create policy lead_list_people_select on public.lead_list_people for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy lead_list_people_insert on public.lead_list_people for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy lead_list_people_delete on public.lead_list_people for delete to authenticated
  using (public.can_edit_workspace(workspace_id));
revoke all on public.lead_list_people from anon, authenticated;
grant select, insert, delete on public.lead_list_people to authenticated;
grant all on public.lead_list_people to service_role;

create trigger lead_list_people_links before insert on public.lead_list_people
  for each row execute function public.same_workspace_links();

-- Members go to a list of their own kind: people to a hand-picked people list, companies to a companies list.
create function public.lead_list_entity_check()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  want text := case when tg_table_name = 'lead_list_people' then 'people' else 'companies' end;
  r jsonb := to_jsonb(new);
begin
  -- (Companies lists: the workspace and hand-picked checks stay leads_depth_parent_check's.)
  if (want = 'people' and not exists (
    select 1 from public.lead_lists l
    where l.id = (r ->> 'list_id')::uuid and l.workspace_id = new.workspace_id and l.kind = 'static' and l.entity = want
  )) or (want = 'companies' and exists (
    select 1 from public.lead_lists l where l.id = (r ->> 'list_id')::uuid and l.entity <> want
  )) then
    raise exception '%', case when want = 'people' then 'People can only be added to a hand-picked list of people.'
      else 'Companies can only be added to a list of companies.' end using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger lead_list_people_entity before insert on public.lead_list_people
  for each row execute function public.lead_list_entity_check();
create trigger lead_list_members_entity before insert on public.lead_list_members
  for each row execute function public.lead_list_entity_check();

-- Removal batches, for Undo (read and written only by the functions below).
create table public.lead_list_people_removals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  list_id uuid not null references public.lead_lists (id) on delete cascade,
  -- [{ "id": contact, "at": when it was added }], so Undo keeps each person's place.
  members jsonb not null check (jsonb_typeof(members) = 'array'),
  removed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index lead_list_people_removals_workspace_idx on public.lead_list_people_removals (workspace_id, created_at desc);
alter table public.lead_list_people_removals enable row level security;
revoke all on public.lead_list_people_removals from public, anon, authenticated;
grant all on public.lead_list_people_removals to service_role;

-- ---------------------------------------------------------------------------
-- 2. Add, remove, undo, counts
-- ---------------------------------------------------------------------------

create function public.add_people_to_list(ws uuid, list_name text, ids uuid[])
returns table (list_id uuid, added bigint, total bigint)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_name text := left(btrim(coalesce(list_name, '')), 80);
  v_list public.lead_lists;
  v_added bigint;
  v_total bigint;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change lists.' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'Name the list.' using errcode = '22023';
  end if;
  if coalesce(cardinality(ids), 0) = 0 then
    raise exception 'Pick the people to add.' using errcode = '22023';
  end if;
  if cardinality(ids) > 5000 then
    raise exception 'Add at most 5,000 at a time.' using errcode = '22023';
  end if;
  select * into v_list from public.lead_lists l where l.workspace_id = ws and l.name = v_name for update;
  if v_list.id is not null and v_list.entity <> 'people' then
    raise exception 'That name belongs to a list of companies. Pick another name.' using errcode = '23505';
  end if;
  if v_list.id is null then
    insert into public.lead_lists (workspace_id, name, kind, entity) values (ws, v_name, 'static', 'people') returning * into v_list;
  end if;
  with picked as (
    select p.id from public.contacts p where p.workspace_id = ws and p.id = any (ids)
  ),
  ins as (
    insert into public.lead_list_people (list_id, contact_id, workspace_id)
    select v_list.id, p.id, ws from picked p
    on conflict (list_id, contact_id) do nothing
    returning 1
  )
  select (select count(*) from ins), (select count(*) from picked) into v_added, v_total;
  return query select v_list.id, v_added, v_total;
end;
$$;

create function public.remove_people_from_list(ws uuid, list uuid, ids uuid[])
returns table (removed bigint, batch uuid, list_name text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_list public.lead_lists;
  v_members jsonb;
  v_batch uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change lists.' using errcode = '42501';
  end if;
  select * into v_list from public.lead_lists l where l.id = list and l.workspace_id = ws and l.entity = 'people';
  if v_list.id is null then
    raise exception 'List not found.' using errcode = 'P0002';
  end if;
  if coalesce(cardinality(ids), 0) = 0 then
    raise exception 'Pick the people to take out.' using errcode = '22023';
  end if;
  with d as (
    delete from public.lead_list_people m
    where m.list_id = v_list.id and m.workspace_id = ws and m.contact_id = any (ids)
    returning m.contact_id, m.added_at
  )
  select jsonb_agg(jsonb_build_object('id', d.contact_id, 'at', d.added_at)) into v_members from d;
  delete from public.lead_list_people_removals x where x.workspace_id = ws and x.created_at < now() - interval '7 days';
  if v_members is not null then
    insert into public.lead_list_people_removals (workspace_id, list_id, members, removed_by)
    values (ws, v_list.id, v_members, (select auth.uid())) returning id into v_batch;
  end if;
  return query select coalesce(jsonb_array_length(v_members), 0)::bigint, v_batch, v_list.name;
end;
$$;

-- Puts back what one removal took out, with each person's original "added" time. Once.
create function public.undo_people_list_removal(ws uuid, batch uuid)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  b public.lead_list_people_removals;
  v_n bigint;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change lists.' using errcode = '42501';
  end if;
  delete from public.lead_list_people_removals x where x.id = batch and x.workspace_id = ws returning * into b;
  if b.id is null then
    raise exception 'That can''t be undone any more.' using errcode = 'P0002';
  end if;
  insert into public.lead_list_people (list_id, contact_id, workspace_id, added_at)
  select b.list_id, p.id, ws, coalesce((m ->> 'at')::timestamptz, now())
  from jsonb_array_elements(b.members) m
  join public.contacts p on p.id = (m ->> 'id')::uuid and p.workspace_id = ws
  on conflict (list_id, contact_id) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create function public.lead_list_people_counts(ws uuid)
returns table (list_id uuid, people bigint)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select l.id, (select count(*) from public.lead_list_people m where m.list_id = l.id)
    from public.lead_lists l
    where l.workspace_id = ws and l.entity = 'people';
end;
$$;

revoke all on function
  public.add_people_to_list(uuid, text, uuid[]),
  public.remove_people_from_list(uuid, uuid, uuid[]),
  public.undo_people_list_removal(uuid, uuid),
  public.lead_list_people_counts(uuid)
  from public, anon, authenticated;
grant execute on function
  public.add_people_to_list(uuid, text, uuid[]),
  public.remove_people_from_list(uuid, uuid, uuid[]),
  public.undo_people_list_removal(uuid, uuid),
  public.lead_list_people_counts(uuid)
  to authenticated, service_role;

-- A people list's name can't take companies.
do $$
declare
  def text;
  anchor constant text := E'  if v_list.id is not null and v_list.kind <> ''static'' then\n';
  clause constant text := E'  if v_list.id is not null and v_list.entity = ''people'' then\n'
    || E'    raise exception ''That name belongs to a list of people. Pick another name.'' using errcode = ''23505'';\n'
    || E'  end if;\n';
begin
  def := pg_catalog.pg_get_functiondef('public.add_companies_to_list(uuid, text, uuid[], jsonb)'::regprocedure);
  if position('v_list.entity' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'add_companies_to_list() no longer reads as expected; update this migration.';
  end if;
  execute overlay(def placing clause || anchor from position(anchor in def) for char_length(anchor));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Last contacted
-- ---------------------------------------------------------------------------

alter table public.contacts add column last_contacted_at timestamptz;
alter table public.companies add column last_contacted_at timestamptz;

-- The sorts and the filter (both directions; never-contacted rows are the nulls).
create index contacts_last_contacted_idx on public.contacts (workspace_id, last_contacted_at desc nulls last);
create index companies_last_contacted_idx on public.companies (workspace_id, last_contacted_at desc nulls last);
-- Sort by name.
create index contacts_name_sort_idx on public.contacts (workspace_id, lower(coalesce(nullif(btrim(full_name), ''), email)));
create index companies_name_sort_idx on public.companies (workspace_id, lower(name));

-- Logged activities that count as contacting someone. Notes, enrichment and status changes don't. Logging calls
-- and meetings (audit item 15) uses these kinds; add a kind here when another way of reaching people is logged.
create function public.activity_counts_as_contact(kind text)
returns boolean
language sql immutable set search_path = ''
as $$
  select kind in ('call', 'meeting', 'email', 'linkedin_message')
$$;

-- Moves a person's (and their company's) last contact forward to `at`; never back, never into the future.
create function public.touch_last_contacted(ws uuid, contact uuid, company uuid, at timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_at timestamptz := least(at, now());
  v_company uuid := company;
begin
  if ws is null or at is null then
    return;
  end if;
  if contact is not null then
    update public.contacts p set last_contacted_at = v_at
    where p.id = contact and p.workspace_id = ws and (p.last_contacted_at is null or p.last_contacted_at < v_at)
    returning p.company_id into v_company;
    if v_company is null then
      select p.company_id into v_company from public.contacts p where p.id = contact and p.workspace_id = ws;
    end if;
  end if;
  if v_company is not null then
    update public.companies c set last_contacted_at = v_at
    where c.id = v_company and c.workspace_id = ws and (c.last_contacted_at is null or c.last_contacted_at < v_at);
  end if;
end;
$$;
revoke all on function public.touch_last_contacted(uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.activity_counts_as_contact(text) from public, anon, authenticated;
grant execute on function public.touch_last_contacted(uuid, uuid, uuid, timestamptz) to service_role;
grant execute on function public.activity_counts_as_contact(text) to service_role;

-- When an outreach email counts: ours once it has left, theirs (a reply, not an auto-reply or a bounce) once it arrived.
create function public.outreach_message_contact_at(m public.outreach_messages)
returns timestamptz
language sql immutable set search_path = ''
as $$
  select case
    when m.direction = 'out' and m.status = 'sent' and m.kind in ('campaign', 'subsequence', 'reply') then coalesce(m.sent_at, m.created_at)
    when m.direction = 'in' and m.kind = 'reply' then coalesce(m.received_at, m.created_at)
  end
$$;
revoke all on function public.outreach_message_contact_at(public.outreach_messages) from public, anon, authenticated;
grant execute on function public.outreach_message_contact_at(public.outreach_messages) to service_role;

create function public.last_contacted_from_messages()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.contact_id is not null then
    perform public.touch_last_contacted(new.workspace_id, new.contact_id, null, public.outreach_message_contact_at(new));
  end if;
  return null;
end;
$$;
create trigger last_contacted_from_messages after insert or update of status, sent_at, received_at, contact_id on public.outreach_messages
  for each row execute function public.last_contacted_from_messages();

create function public.last_contacted_from_items()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.touch_last_contacted(new.workspace_id, new.contact_id, new.company_id, greatest(new.emailed_at, new.replied_at));
  return null;
end;
$$;
create trigger last_contacted_from_items after insert or update of emailed_at, replied_at, contact_id on public.outreach_items
  for each row when (new.emailed_at is not null or new.replied_at is not null)
  execute function public.last_contacted_from_items();

create function public.last_contacted_from_activities()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- (Checked here, not in the trigger's WHEN: that would run as the person, who can't call it.)
  if public.activity_counts_as_contact(new.kind) then
    perform public.touch_last_contacted(new.workspace_id, new.contact_id, new.company_id, new.created_at);
  end if;
  return null;
end;
$$;
create trigger last_contacted_from_activities after insert on public.activities
  for each row execute function public.last_contacted_from_activities();

-- People edit contacts and companies, but last_contacted_at comes only from what happened (the triggers above).
create function public.last_contacted_guard()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.last_contacted_at := null;
  else
    new.last_contacted_at := old.last_contacted_at;
  end if;
  return new;
end;
$$;
create trigger contacts_last_contacted_guard before insert or update on public.contacts
  for each row execute function public.last_contacted_guard();
create trigger companies_last_contacted_guard before insert or update on public.companies
  for each row execute function public.last_contacted_guard();

-- What's there already.
with t as (
  select m.workspace_id, m.contact_id, max(public.outreach_message_contact_at(m)) as at
  from public.outreach_messages m where m.contact_id is not null group by 1, 2
  union all
  select i.workspace_id, i.contact_id, max(greatest(i.emailed_at, i.replied_at)) from public.outreach_items i
  where i.emailed_at is not null or i.replied_at is not null group by 1, 2
  union all
  select a.workspace_id, a.contact_id, max(a.created_at) from public.activities a
  where a.contact_id is not null and public.activity_counts_as_contact(a.kind) group by 1, 2
),
best as (select t.contact_id, max(t.at) as at from t where t.at is not null group by 1)
update public.contacts p set last_contacted_at = least(b.at, now()) from best b where p.id = b.contact_id;

with t as (
  select p.company_id, max(p.last_contacted_at) as at from public.contacts p
  where p.company_id is not null and p.last_contacted_at is not null group by 1
  union all
  select a.company_id, max(a.created_at) from public.activities a
  where a.company_id is not null and public.activity_counts_as_contact(a.kind) group by 1
),
best as (select t.company_id, max(t.at) as at from t group by 1)
update public.companies c set last_contacted_at = least(b.at, now()) from best b where c.id = b.company_id;

-- The filter: null or '' is any time.
create function public.contacted_matches(at timestamptz, v text)
returns boolean
language sql stable set search_path = ''
as $$
  select case coalesce(v, '')
    when 'never' then at is null
    when '7d' then at >= now() - interval '7 days'
    when '30d' then at >= now() - interval '30 days'
    when '90d' then at >= now() - interval '90 days'
    when 'over30d' then at is null or at < now() - interval '30 days'
    when 'over90d' then at is null or at < now() - interval '90 days'
    else true
  end
$$;
revoke all on function public.contacted_matches(timestamptz, text) from public, anon, authenticated;
grant execute on function public.contacted_matches(timestamptz, text) to service_role;

-- The Companies filter (the page, "select all matching", list views, lead_list_counts), as it stands now.
do $$
declare
  def text;
  anchor constant text := E'where c.workspace_id = ws\n';
  clause constant text := E'where c.workspace_id = ws\n'
    || E'      and public.contacted_matches(c.last_contacted_at, v_f ->> ''contacted'')\n';
begin
  def := pg_catalog.pg_get_functiondef('public.companies_matching(uuid, jsonb)'::regprocedure);
  if position('contacted_matches' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 or position('v_f' in def) = 0 then
    raise exception 'companies_matching() no longer reads as expected; update this migration.';
  end if;
  execute overlay(def placing clause from position(anchor in def) for char_length(anchor));
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Sorting and paging
-- ---------------------------------------------------------------------------

drop function public.company_search(uuid, jsonb, text, jsonb, integer);

-- sort: score, intent, priority, new, name, contacted. dir: asc or desc (default: name ascending, the rest
-- descending). off: rows to skip (pages); after: the old keyset cursor, for the default descending sorts.
create function public.company_search(ws uuid, f jsonb, sort text default 'score', after jsonb default null, lim integer default 100,
  off integer default 0, dir text default null)
returns table (
  id uuid, name text, domain text, website text, city text, category text, email text, phone text,
  tools text[], enriched_at timestamptz, fit_score integer, intent_score smallint, intent_reasons jsonb, hiring jsonb,
  people bigint, created_at timestamptz, k1 numeric, k2 numeric, total bigint, last_contacted_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_sort text := case when sort in ('score', 'intent', 'priority', 'new', 'name', 'contacted') then sort else 'score' end;
  v_desc boolean;
  v_ids uuid[];
  v_total bigint;
  a1 numeric;
  a2 numeric;
  a_at timestamptz;
  a_id uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  v_desc := case when dir in ('asc', 'desc') then dir = 'desc' else v_sort <> 'name' end;
  if after is not null and v_desc and v_sort in ('score', 'intent', 'priority', 'new') then
    begin
      a1 := (after ->> 'k1')::numeric;
      a2 := (after ->> 'k2')::numeric;
      a_at := (after ->> 'at')::timestamptz;
      a_id := (after ->> 'id')::uuid;
    exception when others then
      a1 := null;
    end;
  end if;
  v_ids := array(select public.companies_matching(ws, f));
  v_total := cardinality(v_ids);
  return query
    with m as (
      select c.*,
        (case v_sort
          when 'score' then coalesce(c.fit_score, -1)
          when 'intent' then coalesce(c.intent_score, -1)
          when 'priority' then coalesce(c.intent_priority, -1)
          else 0 end)::numeric as sk1,
        (case v_sort when 'intent' then coalesce(c.fit_score, -1) else 0 end)::numeric as sk2
      from public.companies c
      where c.workspace_id = ws and c.id = any (v_ids)
    )
    select m.id, m.name, m.domain, m.website, m.city, m.category, m.email, m.phone,
      array(
        select t ->> 'name' from jsonb_array_elements(case when jsonb_typeof(m.tech) = 'array' then m.tech else '[]'::jsonb end) t
        where t ->> 'name' is not null limit 3
      ),
      m.enriched_at, m.fit_score, m.intent_score, m.intent_reasons, m.hiring,
      (select count(*) from public.contacts p where p.company_id = m.id and p.workspace_id = ws),
      m.created_at, m.sk1, m.sk2, v_total, m.last_contacted_at
    from m
    where a1 is null or (m.sk1, m.sk2, m.created_at, m.id) < (a1, a2, a_at, a_id)
    order by
      (case when v_sort = 'name' and not v_desc then lower(m.name) end) asc,
      (case when v_sort = 'name' and v_desc then lower(m.name) end) desc,
      (case when v_sort = 'contacted' and v_desc then m.last_contacted_at end) desc nulls last,
      (case when v_sort = 'contacted' and not v_desc then m.last_contacted_at end) asc nulls first,
      (case when not v_desc and v_sort in ('score', 'intent', 'priority') then nullif(m.sk1, -1) end) asc nulls last,
      (case when not v_desc and v_sort = 'intent' then nullif(m.sk2, -1) end) asc nulls last,
      (case when not v_desc and v_sort = 'new' then m.created_at end) asc,
      m.sk1 desc, m.sk2 desc, m.created_at desc, m.id desc
    limit greatest(1, least(coalesce(lim, 100), 500))
    offset greatest(0, least(coalesce(off, 0), 10000000));
end;
$$;
revoke all on function public.company_search(uuid, jsonb, text, jsonb, integer, integer, text) from public, anon, authenticated;
grant execute on function public.company_search(uuid, jsonb, text, jsonb, integer, integer, text) to authenticated, service_role;

drop function public.contact_search(uuid, text, text, jsonb, integer, jsonb);

-- sort: new, intent, name, company, contacted. f adds saved_list (a people list) and contacted to smart search's
-- filters. dir and off as for company_search.
create function public.contact_search(ws uuid, q text default null, sort text default 'new', after jsonb default null, lim integer default 100,
  f jsonb default '{}', off integer default 0, dir text default null)
returns table (
  id uuid, full_name text, role text, email text, email_status text, email_check jsonb, consent text,
  company_id uuid, company_name text, company_intent_score smallint, company_intent_reasons jsonb,
  intent_score smallint, intent_reasons jsonb, created_at timestamptz, job_start_date text, k1 numeric, total bigint,
  last_contacted_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_q text := nullif(lower(btrim(coalesce(q, ''))), '');
  v_sort text := case when sort in ('new', 'intent', 'name', 'company', 'contacted') then sort else 'new' end;
  v_desc boolean;
  v_f jsonb := case when jsonb_typeof(f) = 'object' then f else '{}'::jsonb end;
  v_roles text[];
  v_role_any text[];
  v_seniority text[];
  v_email text := v_f ->> 'has_email';
  v_contacted text := v_f ->> 'contacted';
  v_tir boolean := coalesce(jsonb_typeof(v_f -> 'time_in_role') = 'object', false);
  v_from date;
  v_to date;
  v_near jsonb := case when jsonb_typeof(v_f -> 'near') = 'object' then v_f -> 'near' end;
  v_list uuid;
  a1 numeric;
  a_at timestamptz;
  a_id uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  v_desc := case when dir in ('asc', 'desc') then dir = 'desc' else v_sort not in ('name', 'company') end;
  if coalesce(v_f ->> 'saved_list', '') ~* uuid_re then
    select l.id into v_list from public.lead_lists l
    where l.id = (v_f ->> 'saved_list')::uuid and l.workspace_id = ws and l.entity = 'people';
    -- A list that isn't there (deleted, another workspace's, or a list of companies) holds nobody.
    if v_list is null then
      return;
    end if;
  end if;
  -- Lists of strings only, trimmed and lowercased, capped.
  select coalesce(array_agg(lower(btrim(x)) order by o), '{}') into v_roles
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'roles') = 'array' then v_f -> 'roles' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 100 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(lower(btrim(x)) order by o), '{}') into v_role_any
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'role_any') = 'array' then v_f -> 'role_any' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 20 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(x), '{}') into v_seniority
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'seniority') = 'array' then v_f -> 'seniority' else '[]'::jsonb end) as t(x)
    where x in ('owner', 'director', 'manager', 'staff');
  if v_tir then
    select r.from_day, r.to_day into v_from, v_to from public.time_in_role_range(v_f -> 'time_in_role') r;
    -- Not a filter it can read: no rows rather than every row.
    if v_from is null and v_to is null then
      v_from := 'infinity'::date;
    end if;
  end if;
  if after is not null and v_desc and v_sort in ('new', 'intent') then
    begin
      a1 := (after ->> 'k1')::numeric;
      a_at := (after ->> 'at')::timestamptz;
      a_id := (after ->> 'id')::uuid;
    exception when others then
      a1 := null;
    end;
  end if;
  return query
    with m as (
      select p.id, p.full_name, p.role, p.email, p.email_status::text as email_status, p.email_check, p.consent::text as consent,
        p.company_id, c.name as company_name, c.intent_score as company_intent_score, c.intent_reasons as company_intent_reasons,
        p.intent_score, p.intent_reasons, p.created_at, p.job_start_date, p.last_contacted_at,
        lower(coalesce(nullif(btrim(p.full_name), ''), p.email)) as name_key,
        (case when v_sort = 'intent' then coalesce(p.intent_score, -1) else 0 end)::numeric as sk1,
        count(*) over () as n
      from public.contacts p
      left join public.companies c on c.id = p.company_id and c.workspace_id = ws
      where p.workspace_id = ws
        and (v_list is null or exists (select 1 from public.lead_list_people lp where lp.list_id = v_list and lp.contact_id = p.id))
        and (v_q is null
          or strpos(lower(coalesce(p.full_name, '')), v_q) > 0
          or strpos(lower(coalesce(p.email, '')), v_q) > 0
          or strpos(lower(coalesce(p.role, '')), v_q) > 0
          or strpos(lower(coalesce(c.name, '')), v_q) > 0)
        and (cardinality(v_roles) = 0 or lower(btrim(coalesce(p.role, ''))) = any(v_roles))
        and (cardinality(v_role_any) = 0 or exists (select 1 from unnest(v_role_any) w where strpos(lower(coalesce(p.role, '')), w) > 0))
        and (cardinality(v_seniority) = 0 or p.seniority = any(v_seniority))
        and (v_email is distinct from 'any' or p.email is not null)
        and (v_email is distinct from 'verified' or p.email_status = 'valid')
        and public.contacted_matches(p.last_contacted_at, v_contacted)
        and (not v_tir or (p.job_start_date is not null
          and (v_from is null or public.job_start_day(p.job_start_date) >= v_from)
          and (v_to is null or public.job_start_day(p.job_start_date) <= v_to)))
        and (v_near is null or public.geo_within(p.geo_lat, p.geo_lng, v_near))
    )
    select m.id, m.full_name, m.role, m.email, m.email_status, m.email_check, m.consent,
      m.company_id, m.company_name, m.company_intent_score, m.company_intent_reasons,
      m.intent_score, m.intent_reasons, m.created_at, m.job_start_date, m.sk1, m.n, m.last_contacted_at
    from m
    where a1 is null or (m.sk1, m.created_at, m.id) < (a1, a_at, a_id)
    order by
      (case when v_sort = 'name' and not v_desc then m.name_key end) asc nulls last,
      (case when v_sort = 'name' and v_desc then m.name_key end) desc nulls last,
      (case when v_sort = 'company' and not v_desc then lower(m.company_name) end) asc nulls last,
      (case when v_sort = 'company' and v_desc then lower(m.company_name) end) desc nulls last,
      (case when v_sort = 'company' then m.name_key end) asc nulls last,
      (case when v_sort = 'contacted' and v_desc then m.last_contacted_at end) desc nulls last,
      (case when v_sort = 'contacted' and not v_desc then m.last_contacted_at end) asc nulls first,
      (case when not v_desc and v_sort = 'intent' then nullif(m.sk1, -1) end) asc nulls last,
      (case when not v_desc and v_sort = 'new' then m.created_at end) asc,
      m.sk1 desc, m.created_at desc, m.id desc
    limit greatest(1, least(coalesce(lim, 100), 500))
    offset greatest(0, least(coalesce(off, 0), 10000000));
end;
$$;
revoke all on function public.contact_search(uuid, text, text, jsonb, integer, jsonb, integer, text) from public, anon, authenticated;
grant execute on function public.contact_search(uuid, text, text, jsonb, integer, jsonb, integer, text) to authenticated, service_role;

-- How many people each Time in role choice would show, with the other filters applied (contact_search's,
-- without its page limit), now with the people list and Last contacted too.
create or replace function public.contact_filter_counts(ws uuid, q text default null, f jsonb default '{}')
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_q text := nullif(lower(btrim(coalesce(q, ''))), '');
  v_f jsonb := case when jsonb_typeof(f) = 'object' then f else '{}'::jsonb end;
  v_roles text[];
  v_role_any text[];
  v_seniority text[];
  v_email text := v_f ->> 'has_email';
  v_contacted text := v_f ->> 'contacted';
  v_near jsonb := case when jsonb_typeof(v_f -> 'near') = 'object' then v_f -> 'near' end;
  v_list uuid;
  out jsonb;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if coalesce(v_f ->> 'saved_list', '') ~* uuid_re then
    select l.id into v_list from public.lead_lists l
    where l.id = (v_f ->> 'saved_list')::uuid and l.workspace_id = ws and l.entity = 'people';
    if v_list is null then
      return jsonb_build_object('time_in_role', '{}'::jsonb);
    end if;
  end if;
  select coalesce(array_agg(lower(btrim(x))), '{}') into v_roles
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'roles') = 'array' then v_f -> 'roles' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 100 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(lower(btrim(x))), '{}') into v_role_any
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'role_any') = 'array' then v_f -> 'role_any' else '[]'::jsonb end) with ordinality as t(x, o)
    where o <= 20 and char_length(btrim(x)) between 1 and 120;
  select coalesce(array_agg(x), '{}') into v_seniority
    from jsonb_array_elements_text(case when jsonb_typeof(v_f -> 'seniority') = 'array' then v_f -> 'seniority' else '[]'::jsonb end) as t(x)
    where x in ('owner', 'director', 'manager', 'staff');
  with m as (
    select public.job_start_day(p.job_start_date) as d
    from public.contacts p
    left join public.companies c on c.id = p.company_id and c.workspace_id = ws
    where p.workspace_id = ws and p.job_start_date is not null
      and (v_list is null or exists (select 1 from public.lead_list_people lp where lp.list_id = v_list and lp.contact_id = p.id))
      and (v_q is null
        or strpos(lower(coalesce(p.full_name, '')), v_q) > 0
        or strpos(lower(coalesce(p.email, '')), v_q) > 0
        or strpos(lower(coalesce(p.role, '')), v_q) > 0
        or strpos(lower(coalesce(c.name, '')), v_q) > 0)
      and (cardinality(v_roles) = 0 or lower(btrim(coalesce(p.role, ''))) = any(v_roles))
      and (cardinality(v_role_any) = 0 or exists (select 1 from unnest(v_role_any) w where strpos(lower(coalesce(p.role, '')), w) > 0))
      and (cardinality(v_seniority) = 0 or p.seniority = any(v_seniority))
      and (v_email is distinct from 'any' or p.email is not null)
      and (v_email is distinct from 'verified' or p.email_status = 'valid')
      and public.contacted_matches(p.last_contacted_at, v_contacted)
      and (v_near is null or public.geo_within(p.geo_lat, p.geo_lng, v_near))
  ),
  r as (select k, (select from_day from public.time_in_role_range(jsonb_build_object('preset', k))) as lo,
           (select to_day from public.time_in_role_range(jsonb_build_object('preset', k))) as hi
        from unnest(array['3m', '6m', '12m', '1-3y', '3y+']) k)
  select jsonb_build_object('time_in_role', coalesce(jsonb_object_agg(x.k, x.n) filter (where x.n > 0), '{}'::jsonb)) into out
  from (select r.k, (select count(*) from m where (r.lo is null or m.d >= r.lo) and (r.hi is null or m.d <= r.hi)) as n from r) x;
  return out;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. "Email this list": a campaign reads a people list's members
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  old_text constant text := '(l.id is null or (l.kind = ''static'' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))';
  new_text constant text := '(l.id is null or (l.kind = ''static'' and l.entity = ''people'' and exists (select 1 from public.lead_list_people lp where lp.list_id = l.id and lp.contact_id = c.id))'
    || ' or (l.kind = ''static'' and l.entity is distinct from ''people'' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))';
begin
  def := pg_catalog.pg_get_functiondef('public.add_outreach_people(uuid, jsonb, boolean)'::regprocedure);
  if position('lead_list_people' in def) > 0 then
    return;
  end if;
  if position(old_text in def) = 0 then
    raise exception 'add_outreach_people() no longer reads as expected; update this migration.';
  end if;
  execute replace(def, old_text, new_text);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Columns each person hid, per table
-- ---------------------------------------------------------------------------

alter table public.user_settings
  add column table_columns jsonb not null default '{}'
    check (jsonb_typeof(table_columns) = 'object' and octet_length(table_columns::text) <= 2000);

-- tbl: companies or people. hidden: the column keys to hide (the page ignores keys it doesn't know).
create function public.set_my_table_columns(tbl text, hidden text[])
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_hidden jsonb;
  out jsonb;
begin
  if v_user is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if tbl not in ('companies', 'people') then
    raise exception 'Unknown table.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(distinct x), '[]'::jsonb) into v_hidden
  from unnest(coalesce(hidden, '{}')) x where x ~ '^[a-z_]{1,30}$';
  if jsonb_array_length(v_hidden) > 20 then
    raise exception 'Too many columns.' using errcode = '22023';
  end if;
  insert into public.user_settings (user_id, table_columns) values (v_user, jsonb_build_object(tbl, v_hidden))
  on conflict (user_id) do update set table_columns = public.user_settings.table_columns || jsonb_build_object(tbl, v_hidden), updated_at = now()
  returning table_columns into out;
  return out;
end;
$$;
revoke all on function public.set_my_table_columns(text, text[]) from public, anon, authenticated;
grant execute on function public.set_my_table_columns(text, text[]) to authenticated, service_role;
