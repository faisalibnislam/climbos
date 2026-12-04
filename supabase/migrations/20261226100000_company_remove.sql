-- Remove companies from Companies, or from a list, without deleting anything (owner, 2026-12-04: "a way to
-- remove companies from the list, no delete, just remove from the list").
--
--  1. companies.removed_at / removed_by: a removed company is hidden from Companies, every list's view and
--     count, "select all matching", search and the suggestions (intent, opportunities, signals), but the
--     company, its people, enrichment, signals and activity all stay. Only the functions below write them.
--  2. company_removals: each removal as a batch, so Undo puts back exactly what that click took out.
--  3. remove_companies(ws, ids, f) / restore_companies(ws, ids, f): ticked companies, or (ids null) every
--     company the Companies filter f matches. f with removed = 'only' is the "Removed" view.
--  4. remove_from_list(ws, list, ids, f): takes companies out of a hand-picked list (membership only).
--  5. undo_company_removal(ws, batch): the Undo for 3 and 4.
--  6. companies_matching() skips removed companies (or keeps only them for removed = 'only'), patched as it
--     stands now, like 20261208100000_tech_filters.sql. search_workspace, signal_search, intent_search,
--     opportunity_search and intel_overview skip them too.
--  7. Adding the same company again restores it, when a person does it (auth.uid() set): a company insert
--     with the same domain (Find businesses, Add company, import) and a person added to it (import,
--     Directory). Background work (the engine without a signed-in person) never restores one.
--
-- Editing roles only (can_edit_workspace: Owner, Admin, Member), as for adding to lists.

-- ---------------------------------------------------------------------------
-- 1. The columns
-- ---------------------------------------------------------------------------

alter table public.companies
  add column removed_at timestamptz,
  add column removed_by uuid references auth.users (id) on delete set null;

-- The "Removed" view, newest first; the main views read the other side (removed_at is null).
create index companies_removed_idx on public.companies (workspace_id, removed_at desc) where removed_at is not null;

-- People edit companies, but removal goes through the functions below (so removed_by is always who did it).
create function public.companies_removed_guard()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.removed_at := null;
    new.removed_by := null;
  else
    new.removed_at := old.removed_at;
    new.removed_by := old.removed_by;
  end if;
  return new;
end;
$$;
create trigger companies_removed_guard before insert or update on public.companies
  for each row execute function public.companies_removed_guard();

-- ---------------------------------------------------------------------------
-- 2. Removal batches, for Undo
-- ---------------------------------------------------------------------------

create table public.company_removals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Null: removed from Companies. Set: taken out of this hand-picked list.
  list_id uuid references public.lead_lists (id) on delete cascade,
  company_ids uuid[] not null,
  removed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index company_removals_workspace_idx on public.company_removals (workspace_id, created_at desc);

-- Read and written only by the functions below.
alter table public.company_removals enable row level security;
revoke all on public.company_removals from public, anon, authenticated;
grant all on public.company_removals to service_role;

-- ---------------------------------------------------------------------------
-- 3. Remove and restore
-- ---------------------------------------------------------------------------

create function public.remove_companies(ws uuid, ids uuid[] default null, f jsonb default null)
returns table (removed bigint, batch uuid)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_ids uuid[];
  v_batch uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t remove companies.' using errcode = '42501';
  end if;
  if ids is null and f is null then
    raise exception 'Pick the companies to remove.' using errcode = '22023';
  end if;
  with r as (
    update public.companies c set removed_at = now(), removed_by = (select auth.uid())
    where c.workspace_id = ws and c.removed_at is null
      and (case when ids is null then c.id in (select public.companies_matching(ws, f - 'removed')) else c.id = any (ids) end)
    returning c.id
  )
  select array_agg(r.id) into v_ids from r;
  -- Batches are for Undo: a week is plenty.
  delete from public.company_removals x where x.workspace_id = ws and x.created_at < now() - interval '7 days';
  if coalesce(cardinality(v_ids), 0) > 0 then
    insert into public.company_removals (workspace_id, company_ids, removed_by) values (ws, v_ids, (select auth.uid())) returning id into v_batch;
  end if;
  return query select coalesce(cardinality(v_ids), 0)::bigint, v_batch;
end;
$$;

-- ids: the ticked companies; null means every removed company f matches (f gets removed = 'only').
create function public.restore_companies(ws uuid, ids uuid[] default null, f jsonb default null)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_n bigint;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t restore companies.' using errcode = '42501';
  end if;
  if ids is null and f is null then
    raise exception 'Pick the companies to restore.' using errcode = '22023';
  end if;
  update public.companies c set removed_at = null, removed_by = null
  where c.workspace_id = ws and c.removed_at is not null
    and (case when ids is null then c.id in (select public.companies_matching(ws, coalesce(f, '{}') || '{"removed": "only"}')) else c.id = any (ids) end);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Out of a hand-picked list
-- ---------------------------------------------------------------------------

-- f: the page's filter (with saved_list = list), for "all matching".
create function public.remove_from_list(ws uuid, list uuid, ids uuid[] default null, f jsonb default null)
returns table (removed bigint, batch uuid, list_name text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_list public.lead_lists;
  v_ids uuid[];
  v_batch uuid;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change lists.' using errcode = '42501';
  end if;
  select * into v_list from public.lead_lists l where l.id = list and l.workspace_id = ws;
  if v_list.id is null then
    raise exception 'List not found.' using errcode = 'P0002';
  end if;
  if v_list.kind <> 'static' then
    raise exception 'This list updates itself from its filters, so companies can''t be taken out of it.' using errcode = '22023';
  end if;
  if ids is null and f is null then
    raise exception 'Pick the companies to take out.' using errcode = '22023';
  end if;
  with d as (
    delete from public.lead_list_members m
    where m.list_id = v_list.id and m.workspace_id = ws
      and (case when ids is null
        then m.company_id in (select public.companies_matching(ws, (coalesce(f, '{}') - 'removed') || jsonb_build_object('saved_list', v_list.id)))
        else m.company_id = any (ids) end)
    returning m.company_id
  )
  select array_agg(d.company_id) into v_ids from d;
  delete from public.company_removals x where x.workspace_id = ws and x.created_at < now() - interval '7 days';
  if coalesce(cardinality(v_ids), 0) > 0 then
    insert into public.company_removals (workspace_id, list_id, company_ids, removed_by) values (ws, v_list.id, v_ids, (select auth.uid())) returning id into v_batch;
  end if;
  return query select coalesce(cardinality(v_ids), 0)::bigint, v_batch, v_list.name;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Undo
-- ---------------------------------------------------------------------------

-- Puts back what one removal took out: the companies into Companies, or into their list. Once.
create function public.undo_company_removal(ws uuid, batch uuid)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  b public.company_removals;
  v_n bigint;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change companies.' using errcode = '42501';
  end if;
  delete from public.company_removals x where x.id = batch and x.workspace_id = ws returning * into b;
  if b.id is null then
    raise exception 'That can''t be undone any more.' using errcode = 'P0002';
  end if;
  if b.list_id is null then
    update public.companies c set removed_at = null, removed_by = null
    where c.workspace_id = ws and c.id = any (b.company_ids) and c.removed_at is not null;
    get diagnostics v_n = row_count;
  else
    insert into public.lead_list_members (list_id, company_id, workspace_id)
    select b.list_id, c.id, ws from public.companies c where c.workspace_id = ws and c.id = any (b.company_ids)
    on conflict (list_id, company_id) do nothing;
    get diagnostics v_n = row_count;
  end if;
  return v_n;
end;
$$;

revoke all on function
  public.remove_companies(uuid, uuid[], jsonb),
  public.restore_companies(uuid, uuid[], jsonb),
  public.remove_from_list(uuid, uuid, uuid[], jsonb),
  public.undo_company_removal(uuid, uuid)
  from public, anon, authenticated;
grant execute on function
  public.remove_companies(uuid, uuid[], jsonb),
  public.restore_companies(uuid, uuid[], jsonb),
  public.remove_from_list(uuid, uuid, uuid[], jsonb),
  public.undo_company_removal(uuid, uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Hidden from the views, counts, search and suggestions
-- ---------------------------------------------------------------------------

-- The Companies filter (and through it the page, "select all matching", list views and lead_list_counts):
-- removed = 'only' is the Removed view; anything else leaves removed companies out.
do $$
declare
  def text;
  anchor constant text := E'where c.workspace_id = ws\n';
  clause constant text := E'where c.workspace_id = ws\n'
    || E'      and (case when v_f ->> ''removed'' = ''only'' then c.removed_at is not null else c.removed_at is null end)\n';
begin
  def := pg_catalog.pg_get_functiondef('public.companies_matching(uuid, jsonb)'::regprocedure);
  -- (company_tools has a removed_at too: look for the companies' own.)
  if position('c.removed_at' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 or position('v_f' in def) = 0 then
    raise exception 'companies_matching() no longer reads as expected; update this migration.';
  end if;
  execute overlay(def placing clause from position(anchor in def) for char_length(anchor));
end;
$$;

-- The palette search and the intelligence lists, each patched as it stands now.
do $$
declare
  p record;
  def text;
begin
  for p in
    select * from (values
      ('public.search_workspace(uuid, text, integer)',
        'where c.workspace_id = ws and (c.name ilike pat',
        'where c.workspace_id = ws and c.removed_at is null and (c.name ilike pat'),
      ('public.search_workspace(uuid, text, integer)',
        'where s.workspace_id = ws and (s.title ilike pat',
        'where s.workspace_id = ws and c.removed_at is null and (s.title ilike pat'),
      ('public.search_workspace(uuid, text, integer)',
        'join public.companies c on c.id = o.company_id' || E'\n',
        'join public.companies c on c.id = o.company_id and c.removed_at is null' || E'\n'),
      ('public.signal_search(uuid, jsonb, text, integer, integer)',
        'where s.workspace_id = ws and public.is_workspace_member(ws)',
        'where s.workspace_id = ws and public.is_workspace_member(ws) and c.removed_at is null'),
      ('public.intent_search(uuid, jsonb, text, integer, integer)',
        'join public.companies c on c.id = cs.company_id',
        'join public.companies c on c.id = cs.company_id and c.removed_at is null'),
      ('public.opportunity_search(uuid, jsonb, text, integer, integer)',
        'join public.companies c on c.id = o.company_id',
        'join public.companies c on c.id = o.company_id and c.removed_at is null'),
      ('public.intel_overview(uuid)',
        'from public.opportunities o join public.companies c on c.id = o.company_id',
        'from public.opportunities o join public.companies c on c.id = o.company_id and c.removed_at is null')
    ) as x(fn, from_text, to_text)
  loop
    def := pg_catalog.pg_get_functiondef(p.fn::regprocedure);
    if position(p.to_text in def) > 0 then
      continue;
    end if;
    if position(p.from_text in def) = 0 then
      raise exception '% no longer reads as expected; update this migration.', p.fn;
    end if;
    execute replace(def, p.from_text, p.to_text);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Adding it again restores it
-- ---------------------------------------------------------------------------

-- A company added with the domain of a removed one: the removed one comes back (the insert itself then
-- meets the domain's unique index, as for any company already there). After a_companies_normalize_domain
-- (triggers fire by name), so the domain is already normalised.
create function public.companies_readd_restores()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.domain is not null and (select auth.uid()) is not null then
    update public.companies c set removed_at = null, removed_by = null
    where c.workspace_id = new.workspace_id and c.domain = new.domain and c.removed_at is not null;
  end if;
  return new;
end;
$$;
create trigger z_companies_readd_restores before insert on public.companies
  for each row execute function public.companies_readd_restores();

-- A person added at a removed company (import, Directory, typed in): the company comes back.
create function public.contacts_readd_restores()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.company_id is not null and (select auth.uid()) is not null then
    update public.companies c set removed_at = null, removed_by = null
    where c.id = new.company_id and c.workspace_id = new.workspace_id and c.removed_at is not null;
  end if;
  return null;
end;
$$;
create trigger contacts_readd_restores after insert on public.contacts
  for each row execute function public.contacts_readd_restores();

-- add_companies() skips a business without a website that's already saved (same name and listing or
-- address). When that one was removed, a person adding it again brings it back, and it counts as added.
-- add_companies() runs as the caller, so the restore is its own function (removal columns are guarded).
create function public.companies_restore_listed(ws uuid, rows jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_n integer;
begin
  if (select auth.uid()) is null or ws is null or not public.can_edit_workspace(ws) or jsonb_typeof(rows) is distinct from 'array' then
    return 0;
  end if;
  update public.companies c set removed_at = null, removed_by = null
  where c.workspace_id = ws and c.removed_at is not null and c.domain is null
    and exists (
      select 1 from jsonb_array_elements(rows) e(v)
      where not coalesce(lower(e.v ->> 'domain') ~ '^[a-z0-9.-]+\.[a-z]{2,}$', false)
        and lower(c.name) = lower(left(btrim(e.v ->> 'name'), 200))
        and ((e.v -> 'source' ->> 'id' is not null and c.source ->> 'id' = e.v -> 'source' ->> 'id')
          or lower(coalesce(c.address, '')) = lower(coalesce(e.v ->> 'address', ''))));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.companies_restore_listed(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.companies_restore_listed(uuid, jsonb) to authenticated, service_role;

do $$
declare
  def text;
  anchor constant text := E'  select count(*)::integer into n from ins;\n';
  clause constant text := E'  select count(*)::integer into n from ins;\n'
    || E'  n := n + public.companies_restore_listed(ws, rows);\n';
begin
  def := pg_catalog.pg_get_functiondef('public.add_companies(uuid, jsonb)'::regprocedure);
  if position('companies_restore_listed' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'add_companies() no longer reads as expected; update this migration.';
  end if;
  execute overlay(def placing clause from position(anchor in def) for char_length(anchor));
end;
$$;
