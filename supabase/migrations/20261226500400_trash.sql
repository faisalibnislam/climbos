-- Trash and Undo for deletes (docs/audit-basics-2026-12.md, item 4).
--
-- Deleting a company, person, deal, list, journey (or a step), landing page, form response, post, note, ad
-- campaign draft, draft experiment, feedback or offer moves it to the workspace's Trash for 30 days instead of
-- deleting it for good. The result toast has Undo, and Settings › Trash restores it or deletes it forever.
--
-- How: the rows really are deleted (so they are gone from every query, count, search, export and send without
-- touching any of them), and a copy of everything the delete took away goes into trash_items first: the rows
-- themselves, every row that cascades from them (any foreign key with on delete cascade, at any depth), the
-- rows the delete triggers remove (a company's or person's own activity, a person's website visits matched by
-- email), and the rows left in place whose link was cleared (on delete set null: a deleted company's people
-- stay, company-less, and go back to it on restore). Restore inserts the rows again with their own ids, parents
-- first, then puts the cleared links back where nothing else has been set since.
--
--  1. trash_items: one row per delete (the ticked items of one click), synced to the team like any table.
--  2. trash_capture() / trash_restore_rows(): the copy and the restore, for any table.
--  3. trash_put(ws, kind, ids): the delete for every kind, with the same rules as each table's delete policy.
--     trash_companies() (ticked or every company a filter matches, people kept unless erasing is asked for)
--     and trash_people() (ticked or every person the People filters match). delete_company() goes through it.
--  4. trash_list / trash_restore / trash_delete_forever / trash_empty, and purge_trash() (30 days, from the
--     Mac's hourly housekeeping).
--  5. Privacy: erase_contact() also takes the person (by id, email or phone) out of every Trash copy, and
--     suppression stays as it is: neither can be undone through the Trash.
--
-- Who: Owner, Admin and Member move things to the Trash (as each table's delete policy allows) and can restore
-- what they deleted themselves (Undo); Owner and Admin restore anything and delete forever.

-- ---------------------------------------------------------------------------
-- 1. The Trash
-- ---------------------------------------------------------------------------

create table public.trash_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('company', 'person', 'deal', 'list', 'journey', 'journey_step', 'page', 'form_response', 'content', 'note', 'ad_draft', 'experiment', 'feedback', 'offer', 'task', 'interaction')),
  -- What the Trash shows: the item's name, or "240 companies".
  label text not null,
  item_ids text[] not null,
  item_count integer not null,
  -- Every row the delete took away, as [{t: table, k: primary key, r: row, d: depth}] (depth 0: the items).
  snapshot jsonb not null default '[]',
  -- Rows left in place whose link to an item was cleared, as [{t, k, v: {column: value}}].
  links jsonb not null default '[]',
  -- What else happened (people kept or erased with a company).
  detail jsonb not null default '{}',
  deleted_by uuid references auth.users (id) on delete set null,
  deleted_at timestamptz not null default now()
);
create index trash_items_workspace_idx on public.trash_items (workspace_id, deleted_at desc);

-- Read and written only by the functions below.
alter table public.trash_items enable row level security;
revoke all on public.trash_items from public, anon, authenticated;
grant all on public.trash_items to service_role;

-- How long the Trash keeps things.
create function public.trash_days()
returns integer
language sql immutable set search_path = ''
as $$ select 30 $$;

-- ---------------------------------------------------------------------------
-- 2. Copy and restore, for any table
-- ---------------------------------------------------------------------------

-- "jsonb_build_object('id', t.id)": a row's primary key as jsonb (the whole row when it has none).
create function public.trash_key_expr(tbl regclass, alias text default 't')
returns text
language sql stable set search_path = ''
as $$
  select coalesce(
    'jsonb_build_object(' || (select string_agg(format('%L, %I.%I', c, alias, c), ', ') from unnest(public.merge_pk_columns(tbl)) c) || ')',
    format('to_jsonb(%I)', alias))
$$;

-- A foreign key's columns as "(t.a, t.b)" on the child, and as "((p.r ->> 'x')::uuid, ...)" read from the
-- copied parent rows.
create function public.trash_fk_cols(rel regclass, cols smallint[], alias text)
returns text
language sql stable set search_path = ''
as $$
  select '(' || string_agg(format('%I.%I', alias, a.attname), ', ' order by k.i) || ')'
  from unnest(cols) with ordinality k(n, i)
  join pg_catalog.pg_attribute a on a.attrelid = rel and a.attnum = k.n
$$;

create function public.trash_fk_from_copy(rel regclass, cols smallint[])
returns text
language sql stable set search_path = ''
as $$
  select '(' || string_agg(format('(p.r ->> %L)::%s', a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod)), ', ' order by k.i) || ')'
  from unnest(cols) with ordinality k(n, i)
  join pg_catalog.pg_attribute a on a.attrelid = rel and a.attnum = k.n
$$;

-- Copies the rows of `tbl` with these ids and everything their delete would take with them. Returns
-- {"rows": [...], "links": [...]} as trash_items keeps them. Run just before the delete, in the same transaction.
create function public.trash_capture(tbl regclass, ids text[])
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  lvl integer := 0;
  added bigint;
  m bigint;
  fk record;
  v_rows jsonb;
  v_links jsonb;
begin
  create temp table if not exists trash_copy (t regclass not null, k jsonb not null, r jsonb not null, d integer not null, primary key (t, k)) on commit drop;
  create temp table if not exists trash_copy_links (t regclass not null, k jsonb not null, v jsonb not null) on commit drop;
  truncate pg_temp.trash_copy, pg_temp.trash_copy_links;

  execute format('insert into pg_temp.trash_copy select %L::regclass, %s, to_jsonb(t), 0 from %s t where t.id::text = any ($1) on conflict do nothing',
    tbl, public.trash_key_expr(tbl), tbl) using ids;

  -- Rows the delete triggers remove (not foreign keys): a company's or person's own activity (activity on a deal
  -- stays with the deal), and a person's website visits matched by email (contacts_delete_site_data).
  if tbl = 'public.companies'::regclass or tbl = 'public.contacts'::regclass then
    execute format(
      'insert into pg_temp.trash_copy select ''public.activities''::regclass, jsonb_build_object(''id'', a.id), to_jsonb(a), 1
       from public.activities a where a.deal_id is null and a.%I in (select (p.r ->> ''id'')::uuid from pg_temp.trash_copy p where p.d = 0)
       on conflict do nothing',
      case when tbl = 'public.companies'::regclass then 'company_id' else 'contact_id' end);
  end if;
  if tbl = 'public.contacts'::regclass then
    insert into pg_temp.trash_copy
    select 'public.site_visitors'::regclass, jsonb_build_object('site_id', v.site_id, 'visitor_id', v.visitor_id), to_jsonb(v), 1
    from public.site_visitors v
    join pg_temp.trash_copy p on p.d = 0 and v.workspace_id = (p.r ->> 'workspace_id')::uuid
      and (v.contact_id = (p.r ->> 'id')::uuid or (nullif(lower(btrim(p.r ->> 'email')), '') is not null and v.email = lower(btrim(p.r ->> 'email'))))
    on conflict do nothing;
    insert into pg_temp.trash_copy
    select 'public.site_page_views'::regclass, public.trash_pv_key(x), to_jsonb(x), 2
    from public.site_page_views x
    where (x.site_id, x.visitor_id) in (select (p.r ->> 'site_id')::uuid, p.r ->> 'visitor_id' from pg_temp.trash_copy p where p.t = 'public.site_visitors'::regclass)
    on conflict do nothing;
    insert into pg_temp.trash_copy
    select 'public.site_actions'::regclass, jsonb_build_object('id', x.id), to_jsonb(x), 2
    from public.site_actions x
    where (x.site_id, x.visitor_id) in (select (p.r ->> 'site_id')::uuid, p.r ->> 'visitor_id' from pg_temp.trash_copy p where p.t = 'public.site_visitors'::regclass)
    on conflict do nothing;
  end if;

  -- Everything that cascades, level by level (a row already copied isn't copied again, so cycles end).
  loop
    added := 0;
    for fk in
      select c.conrelid::regclass as child, c.confrelid::regclass as parent, c.conkey, c.confkey
      from pg_catalog.pg_constraint c
      join pg_catalog.pg_class k on k.oid = c.conrelid
      join pg_catalog.pg_namespace s on s.oid = k.relnamespace and s.nspname = 'public'
      where c.contype = 'f' and c.confdeltype = 'c'
        and c.confrelid in (select distinct x.t from pg_temp.trash_copy x where x.d = lvl)
    loop
      execute format(
        'insert into pg_temp.trash_copy select %L::regclass, %s, to_jsonb(t), %s from %s t
         where %s in (select %s from pg_temp.trash_copy p where p.t = %L::regclass and p.d = %s)
         on conflict do nothing',
        fk.child, public.trash_key_expr(fk.child), lvl + 1, fk.child,
        public.trash_fk_cols(fk.child, fk.conkey, 't'), public.trash_fk_from_copy(fk.parent, fk.confkey), fk.parent, lvl);
      get diagnostics m = row_count;
      added := added + m;
    end loop;
    lvl := lvl + 1;
    exit when added = 0 or lvl > 25;
  end loop;

  -- Rows that stay but lose their link (on delete set null / set default): put back on restore.
  for fk in
    select c.conrelid::regclass as child, c.confrelid::regclass as parent, c.conkey, c.confkey
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_class k on k.oid = c.conrelid
    join pg_catalog.pg_namespace s on s.oid = k.relnamespace and s.nspname = 'public'
    where c.contype = 'f' and c.confdeltype in ('n', 'd')
      and c.confrelid in (select distinct x.t from pg_temp.trash_copy x)
      and cardinality(public.merge_pk_columns(c.conrelid::regclass)) > 0
  loop
    execute format(
      'insert into pg_temp.trash_copy_links select %L::regclass, %s, jsonb_build_object(%s) from %s t
       where %s in (select %s from pg_temp.trash_copy p where p.t = %L::regclass)
         and not exists (select 1 from pg_temp.trash_copy x where x.t = %L::regclass and x.k = %s)',
      fk.child, public.trash_key_expr(fk.child),
      (select string_agg(format('%L, t.%I', a.attname, a.attname), ', ') from unnest(fk.conkey) n join pg_catalog.pg_attribute a on a.attrelid = fk.child and a.attnum = n),
      fk.child, public.trash_fk_cols(fk.child, fk.conkey, 't'), public.trash_fk_from_copy(fk.parent, fk.confkey), fk.parent,
      fk.child, public.trash_key_expr(fk.child));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('t', x.t::text, 'k', x.k, 'r', x.r, 'd', x.d) order by x.d), '[]') into v_rows from pg_temp.trash_copy x;
  select coalesce(jsonb_agg(jsonb_build_object('t', x.t::text, 'k', x.k, 'v', x.v)), '[]') into v_links from pg_temp.trash_copy_links x;
  truncate pg_temp.trash_copy, pg_temp.trash_copy_links;
  return jsonb_build_object('rows', v_rows, 'links', v_links);
end;
$$;

-- site_page_views' primary key, as trash_key_expr would build it (used above before the table is known to it).
create function public.trash_pv_key(x public.site_page_views)
returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('site_id', x.site_id, 'visitor_id', x.visitor_id, 'day', x.day, 'path', x.path)
$$;

-- Puts copied rows back (their own ids), parents first; a row whose parent isn't back yet is tried again after
-- the others. A row that can't come back (its key or a unique value is taken again, or its parent is gone for
-- good) is skipped. Then the cleared links go back where they are still empty. Returns how many of the items
-- (depth 0) came back and how many didn't.
create function public.trash_restore_rows(snapshot jsonb, links jsonb)
returns table (restored integer, skipped integer)
language plpgsql security definer set search_path = ''
as $$
declare
  pending jsonb := coalesce(snapshot, '[]');
  later jsonb;
  e jsonb;
  progress integer;
  v_restored integer := 0;
  v_skipped integer := 0;
  l jsonb;
  pk text[];
  sets text;
  empty text;
begin
  -- Putting something back isn't a new record: no "created" webhooks or history (as undo_merge).
  perform set_config('climbos.merging', '1', true);
  loop
    later := '[]';
    progress := 0;
    for e in select x.value from jsonb_array_elements(pending) x order by (x.value ->> 'd')::integer loop
      begin
        if public.merge_insert_row((e ->> 't')::regclass, e -> 'r') then
          progress := progress + 1;
          if (e ->> 'd')::integer = 0 then
            v_restored := v_restored + 1;
          end if;
        end if;
      exception
        when foreign_key_violation then
          later := later || jsonb_build_array(e);
        when others then
          if (e ->> 'd')::integer = 0 then
            v_skipped := v_skipped + 1;
          end if;
      end;
    end loop;
    exit when jsonb_array_length(later) = 0;
    if progress = 0 then
      select v_skipped + count(*)::integer into v_skipped from jsonb_array_elements(later) x where (x.value ->> 'd')::integer = 0;
      exit;
    end if;
    pending := later;
  end loop;

  for l in select x.value from jsonb_array_elements(coalesce(links, '[]')) x loop
    begin
      pk := array(select jsonb_object_keys(l -> 'k'));
      select string_agg(format('%I = ($2 ->> %L)::%s', c, c, public.merge_column_type((l ->> 't')::regclass, c)), ', '),
             string_agg(format('t.%I is null', c), ' and ')
        into sets, empty
        from jsonb_object_keys(l -> 'v') c;
      execute format('update %s t set %s where %s and %s', (l ->> 't')::regclass, sets, public.merge_pk_where((l ->> 't')::regclass, pk), empty)
        using l -> 'k', l -> 'v';
    exception when others then
      null;
    end;
  end loop;
  perform set_config('climbos.merging', '', true);
  return query select v_restored, v_skipped;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Moving things to the Trash
-- ---------------------------------------------------------------------------

-- The table behind each kind, and what one and many are called.
create function public.trash_table(kind text)
returns regclass
language sql stable set search_path = ''
as $$
  select case kind
    when 'company' then 'public.companies'::regclass
    when 'person' then 'public.contacts'::regclass
    when 'deal' then 'public.deals'::regclass
    when 'list' then 'public.lead_lists'::regclass
    when 'journey' then 'public.journeys'::regclass
    when 'journey_step' then 'public.journey_steps'::regclass
    when 'page' then 'public.landing_pages'::regclass
    when 'form_response' then 'public.page_submissions'::regclass
    when 'content' then 'public.content_items'::regclass
    when 'note' then 'public.activities'::regclass
    when 'ad_draft' then 'public.ad_campaign_drafts'::regclass
    when 'experiment' then 'public.experiments'::regclass
    when 'feedback' then 'public.feedback'::regclass
    when 'offer' then 'public.workspace_offers'::regclass
    when 'task' then 'public.tasks'::regclass
    when 'interaction' then 'public.activities'::regclass
  end
$$;

create function public.trash_noun(kind text, n integer)
returns text
language sql immutable set search_path = ''
as $$
  select n::text || ' ' || case kind
    when 'company' then case when n = 1 then 'company' else 'companies' end
    when 'person' then case when n = 1 then 'person' else 'people' end
    when 'deal' then case when n = 1 then 'deal' else 'deals' end
    when 'list' then case when n = 1 then 'list' else 'lists' end
    when 'journey' then case when n = 1 then 'journey' else 'journeys' end
    when 'journey_step' then case when n = 1 then 'journey step' else 'journey steps' end
    when 'page' then case when n = 1 then 'page' else 'pages' end
    when 'form_response' then case when n = 1 then 'form response' else 'form responses' end
    when 'content' then case when n = 1 then 'post' else 'posts' end
    when 'note' then case when n = 1 then 'note' else 'notes' end
    when 'ad_draft' then case when n = 1 then 'ad campaign' else 'ad campaigns' end
    when 'experiment' then case when n = 1 then 'experiment' else 'experiments' end
    when 'feedback' then 'feedback'
    when 'offer' then case when n = 1 then 'offer' else 'offers' end
    when 'task' then case when n = 1 then 'task' else 'tasks' end
    when 'interaction' then case when n = 1 then 'call or meeting' else 'calls and meetings' end
    else 'items'
  end
$$;

-- An item's name for the Trash, from its copied row.
create function public.trash_row_label(kind text, r jsonb)
returns text
language sql immutable set search_path = ''
as $$
  select left(coalesce(
    nullif(btrim(case kind
      when 'person' then coalesce(nullif(btrim(r ->> 'full_name'), ''), r ->> 'email')
      when 'form_response' then coalesce(nullif(btrim(r -> 'fields' ->> 'name'), ''), r -> 'fields' ->> 'email')
      when 'journey_step' then r ->> 'subject'
      when 'feedback' then r ->> 'text'
      else coalesce(nullif(btrim(r ->> 'name'), ''), r ->> 'title')
    end), ''),
    public.trash_noun(kind, 1)), 120)
$$;

-- Works "Last contacted" out again for everyone a set of copied rows touches: the people and companies of the
-- calls, meetings and other contact activities in it, and the companies of the people in it
-- (refresh_last_contacted, 20261226500300). Run after the rows go and after they come back.
create function public.trash_refresh_contacted(ws uuid, rows jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_people uuid[];
  v_firms uuid[];
begin
  select coalesce(array_agg(distinct x) filter (where x is not null), '{}') into v_people from (
    select (e -> 'r' ->> 'contact_id')::uuid as x from jsonb_array_elements(coalesce(rows, '[]')) e
    where e ->> 't' in ('activities', 'public.activities') and public.activity_counts_as_contact(e -> 'r' ->> 'kind')
    union all
    select a::uuid from jsonb_array_elements(coalesce(rows, '[]')) e, jsonb_array_elements_text(coalesce(e -> 'r' -> 'details' -> 'attendees', '[]')) a
    where e ->> 't' in ('activities', 'public.activities') and public.activity_counts_as_contact(e -> 'r' ->> 'kind') and jsonb_typeof(e -> 'r' -> 'details' -> 'attendees') = 'array'
  ) p;
  select coalesce(array_agg(distinct x) filter (where x is not null), '{}') into v_firms from (
    select (e -> 'r' ->> 'company_id')::uuid as x from jsonb_array_elements(coalesce(rows, '[]')) e
    where (e ->> 't' in ('activities', 'public.activities') and public.activity_counts_as_contact(e -> 'r' ->> 'kind')) or e ->> 't' in ('contacts', 'public.contacts')
  ) f;
  if cardinality(v_people) > 0 or cardinality(v_firms) > 0 then
    perform public.refresh_last_contacted(ws, v_people, v_firms);
  end if;
end;
$$;

-- Moves items of one kind to the Trash, in the caller's name, with the rules each table's delete policy has:
-- people on the team in this workspace; a note only by its author or an Owner/Admin; a journey that isn't
-- running; an experiment still in draft; an ad campaign that hasn't launched. Items it may not delete are left
-- alone. Returns how many went and the Trash item (null when none did).
create function public.trash_put_internal(ws uuid, p_kind text, ids text[], detail jsonb default '{}')
returns table (trashed integer, item uuid, label text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  tbl regclass := public.trash_table(p_kind);
  extra text;
  v_ids text[];
  cap jsonb;
  v_label text;
  v_item uuid;
begin
  if tbl is null then
    raise exception 'That can''t go to the Trash.' using errcode = '22023';
  end if;
  extra := case p_kind
    when 'note' then format(' and t.kind = ''note'' and (t.actor_id = %L::uuid or public.is_workspace_owner(t.workspace_id))', (select auth.uid()))
    when 'journey' then ' and t.status <> ''active'''
    when 'experiment' then ' and t.status = ''draft'''
    when 'ad_draft' then ' and t.status not in (''approved'', ''live'', ''paused'')'
    when 'task' then format(' and (t.created_by = %1$L::uuid or t.assignee = %1$L::uuid or public.is_workspace_owner(t.workspace_id))', (select auth.uid()))
    when 'interaction' then format(' and t.kind in (''call'', ''meeting'') and (t.actor_id = %L::uuid or public.is_workspace_owner(t.workspace_id))', (select auth.uid()))
    else ''
  end;
  execute format('select coalesce(array_agg(t.id::text), ''{}'') from %s t where t.workspace_id = $1 and t.id::text = any ($2)%s', tbl, extra)
    using ws, ids into v_ids;
  if cardinality(v_ids) = 0 then
    return query select 0, null::uuid, null::text;
    return;
  end if;
  cap := public.trash_capture(tbl, v_ids);
  if cardinality(v_ids) = 1 then
    select public.trash_row_label(p_kind, x.value -> 'r') into v_label from jsonb_array_elements(cap -> 'rows') x where (x.value ->> 'd')::integer = 0 limit 1;
  else
    v_label := public.trash_noun(p_kind, cardinality(v_ids));
  end if;
  execute format('delete from %s t where t.workspace_id = $1 and t.id::text = any ($2)', tbl) using ws, v_ids;
  -- Calls and meetings that went (on their own or with a person) move "Last contacted" back.
  perform public.trash_refresh_contacted(ws, cap -> 'rows');
  insert into public.trash_items (workspace_id, kind, label, item_ids, item_count, snapshot, links, detail, deleted_by)
  values (ws, p_kind, coalesce(v_label, public.trash_noun(p_kind, cardinality(v_ids))), v_ids, cardinality(v_ids), cap -> 'rows', cap -> 'links', coalesce(detail, '{}'), (select auth.uid()))
  returning id into v_item;
  perform public.write_audit(ws, 'trash.put', p_kind, v_item::text, jsonb_build_object('count', cardinality(v_ids)));
  return query select cardinality(v_ids), v_item, v_label;
end;
$$;

create function public.trash_put(ws uuid, kind text, ids text[])
returns table (trashed integer, item uuid, label text)
language plpgsql security definer set search_path = ''
as $$
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can delete things.' using errcode = '42501';
  end if;
  if kind in ('company', 'person') then
    raise exception 'Use trash_companies or trash_people.' using errcode = '22023';
  end if;
  if ids is null or cardinality(ids) = 0 then
    raise exception 'Pick what to delete.' using errcode = '22023';
  end if;
  return query select * from public.trash_put_internal(ws, kind, ids[1:5000]);
end;
$$;

-- Companies to the Trash: the ticked ones (ids), or every company the Companies filter f matches. Their people
-- stay, without a company, and go back to it on restore. erase_people erases them instead (privacy erasure:
-- immediate, not in the Trash); suppress puts the companies' domains (and erased addresses) on the
-- do-not-contact list, which stays when the companies are restored.
create function public.trash_companies(ws uuid, ids uuid[] default null, f jsonb default null, erase_people boolean default false, suppress boolean default false)
returns table (trashed integer, item uuid, label text, people_erased integer, people_kept integer)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_ids uuid[];
  p record;
  n_erased integer := 0;
  n_kept integer := 0;
  r record;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can delete companies.' using errcode = '42501';
  end if;
  if ids is null and f is null then
    raise exception 'Pick the companies to delete.' using errcode = '22023';
  end if;
  select coalesce(array_agg(c.id), '{}') into v_ids from public.companies c
  where c.workspace_id = ws
    and (case when ids is null then c.id in (select public.companies_matching(ws, f)) else c.id = any (ids[1:20000]) end);
  if cardinality(v_ids) = 0 then
    return query select 0, null::uuid, null::text, 0, 0;
    return;
  end if;
  if coalesce(suppress, false) then
    insert into public.suppressions (workspace_id, value, reason, created_by)
    select ws, c.domain, 'deleted', (select auth.uid()) from public.companies c where c.id = any (v_ids) and c.domain is not null
    on conflict (workspace_id, value) do nothing;
  end if;
  if coalesce(erase_people, false) then
    for p in select x.id from public.contacts x where x.workspace_id = ws and x.company_id = any (v_ids) order by x.id loop
      perform public.erase_contact(p.id, coalesce(suppress, false));
      n_erased := n_erased + 1;
    end loop;
  else
    select count(*)::integer into n_kept from public.contacts x where x.workspace_id = ws and x.company_id = any (v_ids);
  end if;
  select * into r from public.trash_put_internal(ws, 'company', v_ids::text[], jsonb_build_object('people_kept', n_kept, 'people_erased', n_erased));
  perform public.write_audit(ws, 'company.deleted', 'company', case when cardinality(v_ids) = 1 then v_ids[1]::text end,
    jsonb_build_object('count', cardinality(v_ids), 'people_erased', n_erased, 'people_kept', n_kept, 'trash', r.item));
  return query select r.trashed, r.item, r.label, n_erased, n_kept;
end;
$$;

-- The people Leads › People shows for a search (q) and filters (f), every page of them (contact_search's own
-- rules, read page by page), at most `lim`.
create function public.contact_ids_matching(ws uuid, q text default null, f jsonb default '{}', lim integer default 50000)
returns uuid[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  out uuid[] := '{}';
  got integer;
  cur jsonb := null;
  s record;
  cap integer := greatest(1, least(coalesce(lim, 50000), 100000));
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  loop
    got := 0;
    -- contact_search returns a page in order; the last row is the next page's cursor.
    for s in select x.id, x.k1, x.created_at from public.contact_search(ws, q, 'new', cur, 500, coalesce(f, '{}')) x loop
      out := out || s.id;
      got := got + 1;
      cur := jsonb_build_object('k1', s.k1, 'at', s.created_at, 'id', s.id);
    end loop;
    exit when got < 500 or cardinality(out) >= cap;
  end loop;
  return out[1:cap];
end;
$$;

-- People to the Trash: the ticked ones (ids), or everyone the People search and filters match (all = true).
create function public.trash_people(ws uuid, ids uuid[] default null, q text default null, f jsonb default null, match_all boolean default false)
returns table (trashed integer, item uuid, label text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can delete people.' using errcode = '42501';
  end if;
  if coalesce(match_all, false) then
    v_ids := public.contact_ids_matching(ws, q, coalesce(f, '{}'), 20000);
  else
    v_ids := ids[1:20000];
  end if;
  if v_ids is null or cardinality(v_ids) = 0 then
    raise exception 'Pick the people to delete.' using errcode = '22023';
  end if;
  return query select * from public.trash_put_internal(ws, 'person', v_ids::text[]);
end;
$$;

-- The company page's Delete (kept for the API): now through the Trash. Returns the people erased.
create or replace function public.delete_company(company uuid, erase_people boolean default true, suppress boolean default false)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
  r record;
begin
  select x.workspace_id into ws from public.companies x where x.id = company;
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  select * into r from public.trash_companies(ws, array[company], null, erase_people, suppress);
  return r.people_erased;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. The Trash page, restore, delete forever and the 30 days
-- ---------------------------------------------------------------------------

create function public.trash_list(ws uuid)
returns table (id uuid, kind text, label text, item_count integer, detail jsonb, deleted_by uuid, deleted_by_name text, deleted_at timestamptz, purge_at timestamptz, can_restore boolean)
language sql stable security definer set search_path = ''
as $$
  select t.id, t.kind, t.label, t.item_count, t.detail, t.deleted_by,
    coalesce(nullif(btrim(pr.full_name), ''), pr.email),
    t.deleted_at, t.deleted_at + make_interval(days => public.trash_days()),
    public.is_workspace_owner(ws) or t.deleted_by = (select auth.uid())
  from public.trash_items t
  left join public.profiles pr on pr.id = t.deleted_by
  where t.workspace_id = ws and public.is_workspace_member(ws)
  order by t.deleted_at desc
  limit 1000
$$;

-- Puts a Trash item back: Owner/Admin, or whoever deleted it (the toast's Undo). Once.
create function public.trash_restore(ws uuid, trash uuid)
returns table (restored integer, skipped integer, kind text, label text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t public.trash_items;
  r record;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can restore things.' using errcode = '42501';
  end if;
  select * into t from public.trash_items x where x.id = trash and x.workspace_id = ws for update;
  if t.id is null then
    raise exception 'That isn''t in the Trash any more.' using errcode = 'P0002';
  end if;
  if not public.is_workspace_owner(ws) and t.deleted_by is distinct from (select auth.uid()) then
    raise exception 'Only an Owner or Admin can restore what someone else deleted.' using errcode = '42501';
  end if;
  select * into r from public.trash_restore_rows(t.snapshot, t.links);
  perform public.trash_refresh_contacted(ws, t.snapshot);
  delete from public.trash_items x where x.id = t.id;
  perform public.write_audit(ws, 'trash.restored', t.kind, t.id::text, jsonb_build_object('restored', r.restored, 'skipped', r.skipped));
  return query select r.restored, r.skipped, t.kind, t.label;
end;
$$;

-- Deletes Trash items for good (Owner/Admin). ids null: the whole Trash.
create function public.trash_delete_forever(ws uuid, ids uuid[] default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.is_workspace_owner(ws) then
    raise exception 'Only an Owner or Admin can delete forever.' using errcode = '42501';
  end if;
  delete from public.trash_items x where x.workspace_id = ws and (ids is null or x.id = any (ids));
  get diagnostics n = row_count;
  perform public.write_audit(ws, 'trash.deleted_forever', 'trash', null, jsonb_build_object('count', n, 'all', ids is null));
  return n;
end;
$$;

-- What's been in the Trash for 30 days goes for good (the Mac's hourly housekeeping, data/housekeeping.rs).
create function public.purge_trash()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  delete from public.trash_items x where x.deleted_at < now() - make_interval(days => public.trash_days());
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Privacy: an erased person leaves the Trash too
-- ---------------------------------------------------------------------------

-- Takes every copied row that names the person (id), or one of their emails or phones, out of the workspace's
-- Trash; an item left with none of its own rows goes.
create function public.trash_forget(ws uuid, contact uuid, emails text[], phones text[])
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  needles text[];
begin
  needles := array_remove(array_cat(array[lower(contact::text)],
    array(select lower(x) from unnest(coalesce(emails, '{}') || coalesce(phones, '{}')) x where char_length(btrim(x)) >= 5)), null);
  update public.trash_items t set
    snapshot = coalesce((select jsonb_agg(x.value) from jsonb_array_elements(t.snapshot) x
      where not exists (select 1 from unnest(needles) nd where strpos(lower(x.value::text), nd) > 0)), '[]'),
    links = coalesce((select jsonb_agg(x.value) from jsonb_array_elements(t.links) x
      where not exists (select 1 from unnest(needles) nd where strpos(lower(x.value::text), nd) > 0)), '[]')
  where t.workspace_id = ws
    and exists (select 1 from unnest(needles) nd where strpos(lower(t.snapshot::text), nd) > 0 or strpos(lower(t.links::text), nd) > 0);
  delete from public.trash_items t
  where t.workspace_id = ws and not exists (select 1 from jsonb_array_elements(t.snapshot) x where (x.value ->> 'd')::integer = 0);
end;
$$;

-- erase_contact() as it stands now, with the Trash forgetting the person just before the person goes.
do $$
declare
  def text;
  anchor constant text := E'  delete from public.contacts where id = c.id;\n';
  clause constant text := E'  perform public.trash_forget(c.workspace_id, c.id, ems, phs);\n  delete from public.contacts where id = c.id;\n';
begin
  def := pg_catalog.pg_get_functiondef('public.erase_contact(uuid, boolean)'::regprocedure);
  if position('trash_forget' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 or position('phs' in def) = 0 then
    raise exception 'erase_contact() no longer reads as expected; update this migration.';
  end if;
  execute overlay(def placing clause from position(anchor in def) for char_length(anchor));
end;
$$;

revoke all on function
  public.trash_days(),
  public.trash_key_expr(regclass, text),
  public.trash_fk_cols(regclass, smallint[], text),
  public.trash_fk_from_copy(regclass, smallint[]),
  public.trash_capture(regclass, text[]),
  public.trash_pv_key(public.site_page_views),
  public.trash_restore_rows(jsonb, jsonb),
  public.trash_refresh_contacted(uuid, jsonb),
  public.trash_table(text),
  public.trash_noun(text, integer),
  public.trash_row_label(text, jsonb),
  public.trash_put_internal(uuid, text, text[], jsonb),
  public.trash_put(uuid, text, text[]),
  public.trash_companies(uuid, uuid[], jsonb, boolean, boolean),
  public.contact_ids_matching(uuid, text, jsonb, integer),
  public.trash_people(uuid, uuid[], text, jsonb, boolean),
  public.trash_list(uuid),
  public.trash_restore(uuid, uuid),
  public.trash_delete_forever(uuid, uuid[]),
  public.purge_trash(),
  public.trash_forget(uuid, uuid, text[], text[])
  from public, anon, authenticated;
grant execute on function
  public.trash_put(uuid, text, text[]),
  public.trash_companies(uuid, uuid[], jsonb, boolean, boolean),
  public.trash_people(uuid, uuid[], text, jsonb, boolean),
  public.contact_ids_matching(uuid, text, jsonb, integer),
  public.trash_list(uuid),
  public.trash_restore(uuid, uuid),
  public.trash_delete_forever(uuid, uuid[])
  to authenticated, service_role;
grant execute on function public.purge_trash() to service_role;

-- Tasks and logged calls and meetings (20261226500300): their deletes go to the Trash too, with the same rules
-- (a task by whoever made it, whoever it's for, or an Owner or Admin; a call or meeting by whoever logged it or
-- an Owner or Admin). The app calls trash_put for the Undo; these keep the old names working.
create or replace function public.delete_task(task uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tasks;
  me uuid := (select auth.uid());
begin
  select * into t from public.tasks x where x.id = task;
  if t.id is null or not public.can_edit_workspace(t.workspace_id) then
    raise exception 'Task not found.' using errcode = '42501';
  end if;
  if not (t.created_by = me or t.assignee = me or public.is_workspace_owner(t.workspace_id)) then
    raise exception 'Only whoever made it, whoever it''s for, or an Owner or Admin can delete a task.' using errcode = '42501';
  end if;
  perform public.trash_put_internal(t.workspace_id, 'task', array[t.id::text]);
end;
$$;

create or replace function public.delete_interaction(activity bigint)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a public.activities;
begin
  select * into a from public.activities x where x.id = activity;
  if a.id is null or a.kind not in ('call', 'meeting') or not public.can_edit_workspace(a.workspace_id) then
    raise exception 'Not found.' using errcode = '42501';
  end if;
  if not (a.actor_id = (select auth.uid()) or public.is_workspace_owner(a.workspace_id)) then
    raise exception 'Only whoever logged it or an Owner or Admin can delete it.' using errcode = '42501';
  end if;
  -- trash_put_internal works Last contacted out again.
  perform public.trash_put_internal(a.workspace_id, 'interaction', array[a.id::text]);
end;
$$;
