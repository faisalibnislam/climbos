-- Undo for merges (docs/ux-audit.md, decision 7): a merge log with Undo for 30 days.
--
-- * merge_log: one row per merge of companies or people in a workspace (who, when,
--   what into what, how many links moved), with a snapshot for undoing it: the kept
--   record before and after the merge, every merged-away record, and every row that
--   pointed at them (any foreign key, plus rows that cascade from those). Members of the
--   workspace read it. It syncs to the team's Macs like any table, so any Mac can undo.
-- * merge_companies() and merge_contacts() write the log. They also move what used to
--   be lost: a company's signals and alerts, and a person's conversations (threads and
--   messages), signals and website visits now follow the kept record. Website visits
--   matched only by email are no longer deleted with a merged-away person.
-- * undo_merge(log) puts the merged-away records back exactly (same ids), moves their
--   links back and restores rows the merge deleted. Changes made since the merge are
--   kept: a field of the kept record changed since keeps its newer value (and the
--   result says so), a link moved elsewhere since stays where it is. Consent is never
--   raised: a kept person unsubscribed by the merge stays unsubscribed. Undo is for 30
--   days; after that the log entry stays and purge_merge_snapshots() (Admin › Data's
--   hourly housekeeping on the Mac) drops the snapshot.

-- ---------------------------------------------------------------------------
-- 1. The log
-- ---------------------------------------------------------------------------

create table public.merge_log (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('companies', 'people')),
  keep_id uuid not null,
  keep_name text,
  merged_ids uuid[] not null,
  merged_names text[] not null default '{}',
  -- Links moved to the kept record, per table: {"contacts": 3, "activities": 12}.
  moved jsonb not null default '{}',
  merged_by uuid,
  merged_at timestamptz not null default now(),
  undo_until timestamptz not null default now() + interval '30 days',
  -- What undo needs (null after the 30 days).
  snapshot jsonb,
  undone_at timestamptz,
  undone_by uuid,
  -- What the undo did: restored, links moved back, newer values kept, anything that couldn't come back.
  undo_result jsonb
);
create index merge_log_workspace_idx on public.merge_log (workspace_id, merged_at desc);
create index merge_log_snapshot_idx on public.merge_log (undo_until) where snapshot is not null;
alter table public.merge_log enable row level security;
create policy merge_log_read on public.merge_log for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.merge_log from anon, authenticated;
grant select on public.merge_log to authenticated;
grant all on public.merge_log to service_role;

-- ---------------------------------------------------------------------------
-- 2. Snapshot helpers
-- ---------------------------------------------------------------------------

-- The primary key columns of a table, in order.
create function public.merge_pk_columns(tbl regclass)
returns text[]
language sql stable set search_path = ''
as $$
  select coalesce(array(
    select a.attname::text
    from pg_catalog.pg_constraint p
    cross join lateral unnest(p.conkey) with ordinality k(n, i)
    join pg_catalog.pg_attribute a on a.attrelid = p.conrelid and a.attnum = k.n
    where p.conrelid = tbl and p.contype = 'p'
    order by k.i
  ), '{}')
$$;

-- A column's type, as SQL.
create function public.merge_column_type(tbl regclass, col text)
returns text
language sql stable set search_path = ''
as $$
  select pg_catalog.format_type(a.atttypid, a.atttypmod) from pg_catalog.pg_attribute a where a.attrelid = tbl and a.attname = col
$$;

-- "t.a = ($1 ->> 'a')::uuid and t.b = ..." for a table's primary key, read from a row as jsonb.
create function public.merge_pk_where(tbl regclass, pk text[])
returns text
language sql stable set search_path = ''
as $$
  select string_agg(format('t.%I = ($1 ->> %L)::%s', a.attname, a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod)), ' and ' order by k.i)
  from unnest(pk) with ordinality k(col, i)
  join pg_catalog.pg_attribute a on a.attrelid = tbl and a.attname = k.col
$$;

-- The row with this primary key (taken from `r`), or null.
create function public.merge_row_by_pk(tbl regclass, pk text[], r jsonb)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  found jsonb;
begin
  execute format('select to_jsonb(t) from %s t where %s', tbl, public.merge_pk_where(tbl, pk)) using r into found;
  return found;
end;
$$;

-- Inserts a row as it was (its own ids and dates). Generated columns are left to the table.
-- Returns whether a row went in (a trigger may skip it).
create function public.merge_insert_row(tbl regclass, r jsonb)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  cols text;
  n integer;
begin
  select string_agg(format('%I', a.attname), ', ' order by a.attnum) into cols
  from pg_catalog.pg_attribute a
  where a.attrelid = tbl and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and r ? a.attname;
  execute format('insert into %s (%s) overriding system value select %s from jsonb_populate_record(null::%s, $1)', tbl, cols, cols, tbl) using r;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- Every row pointing at these records through a single-column foreign key (depth 1), and rows that
-- cascade from depth-1 rows the merge may delete (depth 2: tables in `p_moved` move to the kept
-- record, so nothing cascades from them). Each as {t, c, pk, row, d}; for a table whose key
-- includes the pointing column, `taken` says the kept record already has that row (the merge
-- keeps the kept record's and drops this one).
create function public.merge_collect_refs(p_table regclass, p_ids uuid[], p_keep uuid, p_moved text[])
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  fk record;
  r jsonb;
  pk text[];
  part jsonb;
  out jsonb := '[]';
  seen jsonb := '{}';
  vals text[];
  key text;
begin
  for fk in
    select c.conrelid::regclass as tbl, a.attname::text as col
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = p_table and cardinality(c.conkey) = 1
    order by 1, 2
  loop
    pk := public.merge_pk_columns(fk.tbl);
    if cardinality(pk) = 0 then continue; end if;
    if fk.col = any (pk) then
      for r in execute format('select to_jsonb(t) from %s t where t.%I = any ($1)', fk.tbl, fk.col) using p_ids loop
        out := out || jsonb_build_array(jsonb_build_object('t', fk.tbl::text, 'c', fk.col, 'pk', to_jsonb(pk), 'row', r, 'd', 1,
          'taken', public.merge_row_by_pk(fk.tbl, pk, r || jsonb_build_object(fk.col, p_keep)) is not null));
      end loop;
    else
      execute format('select coalesce(jsonb_agg(jsonb_build_object(''t'', %L, ''c'', %L, ''pk'', $2, ''row'', to_jsonb(t), ''d'', 1)), ''[]'') from %s t where t.%I = any ($1)',
        fk.tbl::text, fk.col, fk.tbl, fk.col) using p_ids, to_jsonb(pk) into part;
      out := out || part;
    end if;
  end loop;
  for r in select e from jsonb_array_elements(out) e loop
    seen := seen || jsonb_build_object((r ->> 't') || ':' || (select string_agg(r -> 'row' ->> c, '|') from jsonb_array_elements_text(r -> 'pk') c), true);
  end loop;
  -- Depth 2: rows that cascade from depth-1 rows deleted with the record.
  for fk in
    select c.conrelid::regclass as tbl, a.attname::text as col, c.confrelid::regclass as parent, pa.attname::text as pcol,
      pg_catalog.format_type(pa.atttypid, pa.atttypmod) as ptype
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_catalog.pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
    where c.contype = 'f' and c.confdeltype = 'c' and cardinality(c.conkey) = 1
      and c.confrelid <> p_table and not (c.confrelid::text = any (p_moved))
      -- The parent goes with the record (it cascades from it).
      and exists (select 1 from pg_catalog.pg_constraint pc where pc.conrelid = c.confrelid and pc.contype = 'f' and pc.confrelid = p_table and pc.confdeltype = 'c')
    order by 1, 2
  loop
    pk := public.merge_pk_columns(fk.tbl);
    if cardinality(pk) = 0 then continue; end if;
    select array_agg(distinct x -> 'row' ->> fk.pcol) into vals from jsonb_array_elements(out) x where x ->> 't' = fk.parent::text and (x ->> 'd')::int = 1;
    if vals is null then continue; end if;
    for r in execute format('select to_jsonb(t) from %s t where t.%I = any ($1::%s[])', fk.tbl, fk.col, fk.ptype) using vals loop
      key := fk.tbl::text || ':' || (select string_agg(r ->> c, '|') from unnest(pk) c);
      -- A row already listed (it points at the record too) isn't listed twice.
      if seen ? key then continue; end if;
      seen := seen || jsonb_build_object(key, true);
      out := out || jsonb_build_array(jsonb_build_object('t', fk.tbl::text, 'c', fk.col, 'pk', to_jsonb(pk), 'row', r, 'd', 2));
    end loop;
  end loop;
  return out;
end;
$$;

-- After the merge: what became of each row listed by merge_collect_refs(). `s` is moved (it now
-- points at the kept record, or at nothing), deleted (it went with the merged-away record), or
-- kept (a depth-2 row still there); `post` is the pointing column's value after the merge.
create function public.merge_ref_states(refs jsonb, p_keep uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  g record;
  x jsonb;
  cur jsonb;
  pk text[];
  now_vals jsonb;
  claimed jsonb;
  decided jsonb := '{}';
  target jsonb;
  tkey text;
  rkey text;
  out jsonb := '[]';
begin
  for g in select e ->> 't' as t, e ->> 'c' as c, (e ->> 'd')::int as d, e -> 'pk' as pkj from jsonb_array_elements(refs) e group by 1, 2, 3, 4 loop
    pk := array(select jsonb_array_elements_text(g.pkj));
    if pk = array['id'] then
      -- One query for the group: id -> the pointing column now.
      execute format('select coalesce(jsonb_object_agg(t.id::text, coalesce(to_jsonb(t) -> %L, ''null''::jsonb)), ''{}'') from %s t where t.id = any ($1::%s[])', g.c, g.t::regclass,
          public.merge_column_type(g.t::regclass, 'id'))
        using array(select e -> 'row' ->> 'id' from jsonb_array_elements(refs) e where e ->> 't' = g.t and e ->> 'c' = g.c and (e ->> 'd')::int = g.d)
        into now_vals;
      for x in select e from jsonb_array_elements(refs) e where e ->> 't' = g.t and e ->> 'c' = g.c and (e ->> 'd')::int = g.d loop
        out := out || jsonb_build_array(x || case
          when not (now_vals ? (x -> 'row' ->> 'id')) then jsonb_build_object('s', 'deleted')
          when g.d = 2 then jsonb_build_object('s', 'kept')
          else jsonb_build_object('s', 'moved', 'post', now_vals -> (x -> 'row' ->> 'id')) end);
      end loop;
      continue;
    end if;
    -- A key that includes the pointing column: several merged-away records' rows can map to one row of the kept
    -- record, and the merge moved only one of them. The one that matches the row now (apart from that column)
    -- claims it; the others were deleted.
    if g.c = any (pk) then
      claimed := '{}';
      for pass in 1..2 loop
        for x in select e from jsonb_array_elements(refs) e where e ->> 't' = g.t and e ->> 'c' = g.c and (e ->> 'd')::int = g.d loop
          continue when coalesce((x ->> 'taken')::boolean, false) and pass = 1;
          target := (x -> 'row') || jsonb_build_object(g.c, p_keep);
          tkey := (select string_agg(target ->> c, '|') from unnest(pk) c);
          rkey := (select string_agg(x -> 'row' ->> c, '|') from unnest(pk) c);
          continue when decided ? (g.t || ':' || rkey);
          cur := case when coalesce((x ->> 'taken')::boolean, false) or claimed ? tkey then null else public.merge_row_by_pk(g.t::regclass, pk, target) end;
          if pass = 1 and cur is not null and (cur - g.c) is distinct from ((x -> 'row') - g.c) then continue; end if;
          if cur is not null then claimed := claimed || jsonb_build_object(tkey, true); end if;
          decided := decided || jsonb_build_object(g.t || ':' || rkey, true);
          out := out || jsonb_build_array(x || case when cur is null then jsonb_build_object('s', 'deleted') else jsonb_build_object('s', 'moved', 'post', cur -> g.c) end);
        end loop;
      end loop;
      continue;
    end if;
    for x in select e from jsonb_array_elements(refs) e where e ->> 't' = g.t and e ->> 'c' = g.c and (e ->> 'd')::int = g.d loop
      cur := public.merge_row_by_pk(g.t::regclass, pk, x -> 'row');
      out := out || jsonb_build_array(x || case
        when cur is null then jsonb_build_object('s', 'deleted')
        when g.d = 2 then jsonb_build_object('s', 'kept')
        else jsonb_build_object('s', 'moved', 'post', cur -> g.c) end);
    end loop;
  end loop;
  return out;
end;
$$;

-- Links moved, per table, for the log.
create function public.merge_moved_counts(refs jsonb)
returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_object_agg(t, n), '{}')
  from (select x ->> 't' as t, count(*) as n from jsonb_array_elements(refs) x where x ->> 's' = 'moved' group by 1) y
$$;

-- ---------------------------------------------------------------------------
-- 3. Merging writes the log
-- ---------------------------------------------------------------------------
-- The same functions as 20261130120000_duplicates.sql, plus the snapshot and the log, and the
-- links that used to be lost now move too.

create or replace function public.merge_companies(keep uuid, others uuid[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
  k public.companies;
  v_before jsonb;
  ids uuid[];
  v_rows public.companies[];
  o public.companies;
  v_enrichment jsonb;
  v_socials jsonb;
  v_tech jsonb;
  v_notes text;
  v_merged jsonb := '[]';
  v_refs jsonb;
  v_log uuid;
begin
  if keep is null or others is null or cardinality(others) = 0 then
    raise exception 'Choose the company to keep and the ones to merge into it.' using errcode = '22023';
  end if;
  if cardinality(others) > 50 then
    raise exception 'Merge at most 50 companies at a time.' using errcode = '22023';
  end if;
  select c.workspace_id into ws from public.companies c where c.id = keep;
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can merge companies.' using errcode = '42501';
  end if;
  if exists (select 1 from public.companies c where c.id = any (others) and c.workspace_id <> ws) then
    raise exception 'Those companies aren''t all in this workspace.' using errcode = '42501';
  end if;
  -- Lock every row in one order, so two merges of the same companies queue up.
  perform 1 from public.companies c where c.id = keep or c.id = any (others) order by c.id for update;
  select * into k from public.companies where id = keep;
  if k.id is null then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  v_before := to_jsonb(k);
  -- Oldest first: earlier records fill empty fields first.
  select coalesce(array_agg(c.id order by c.created_at, c.id), '{}'), coalesce(array_agg(c order by c.created_at, c.id), '{}')
  into ids, v_rows
  from public.companies c
  where c.id = any (others) and c.id <> keep and c.workspace_id = ws;
  if cardinality(ids) = 0 then
    return 0;
  end if;
  -- For undo: everything that points at the others, before anything moves.
  v_refs := public.merge_collect_refs('public.companies', ids, keep,
    array['public.contacts', 'public.deals', 'public.activities', 'public.enrichment_runs', 'public.enrichment_log', 'public.outreach_items', 'public.company_signals', 'public.intel_alerts']);

  -- What the keeper will look like: its own values, gaps filled from the others.
  v_enrichment := coalesce(k.enrichment, '{}');
  v_socials := k.socials;
  v_tech := k.tech;
  v_notes := nullif(btrim(k.notes), '');
  foreach o in array v_rows loop
    k.domain := coalesce(k.domain, o.domain);
    k.website := coalesce(k.website, o.website);
    k.phone := coalesce(k.phone, o.phone);
    k.email := coalesce(k.email, o.email);
    k.address := coalesce(k.address, o.address);
    k.city := coalesce(k.city, o.city);
    k.postcode := coalesce(k.postcode, o.postcode);
    k.country := coalesce(k.country, o.country);
    k.category := coalesce(k.category, o.category);
    if (k.lat is null or k.lon is null) and o.lat is not null and o.lon is not null then
      k.lat := o.lat;
      k.lon := o.lon;
    end if;
    if k.fit_score is null and o.fit_score is not null then
      k.fit_score := o.fit_score;
      k.score_reasons := o.score_reasons;
      k.scored_at := o.scored_at;
    end if;
    k.email_pattern := coalesce(k.email_pattern, o.email_pattern);
    k.enriched_at := greatest(k.enriched_at, o.enriched_at);
    -- Provenance: the keeper's says where its values came from; a filled gap brings the other's.
    v_enrichment := (case when jsonb_typeof(o.enrichment) = 'object' then o.enrichment else '{}' end) || v_enrichment;
    v_socials := public.jsonb_array_union(v_socials, o.socials);
    v_tech := public.jsonb_array_union(v_tech, o.tech);
    if nullif(btrim(o.notes), '') is not null and v_notes is distinct from btrim(o.notes)
       and position(btrim(o.notes) in coalesce(v_notes, '')) = 0 then
      v_notes := concat_ws(E'\n\n', v_notes, btrim(o.notes));
    end if;
    v_merged := v_merged || jsonb_build_object('id', o.id, 'name', o.name, 'domain', o.domain, 'source', o.source, 'created_at', o.created_at);
  end loop;

  -- Everything that points at the others now points at the keeper.
  update public.contacts set company_id = keep, updated_at = now() where company_id = any (ids);
  update public.deals set company_id = keep where company_id = any (ids);
  update public.activities set company_id = keep where company_id = any (ids);
  update public.enrichment_runs set company_id = keep where company_id = any (ids);
  update public.enrichment_log set company_id = keep where company_id = any (ids);
  update public.outreach_items set company_id = keep where company_id = any (ids);
  -- Signals and their alerts follow the company (their history stays with the merge log).
  update public.company_signals set company_id = keep where company_id = any (ids);
  update public.intel_alerts set company_id = keep where company_id = any (ids);
  -- A list that holds both keeps one entry: the keeper's, else the first other's.
  -- The rest go with the deleted companies.
  update public.lead_list_members m set company_id = keep
  where m.company_id = any (ids)
    and not exists (
      select 1 from public.lead_list_members x
      where x.list_id = m.list_id and (x.company_id = keep or (x.company_id = any (ids) and x.company_id < m.company_id))
    );
  delete from public.duplicate_dismissals d
  where d.workspace_id = ws and d.kind = 'companies' and (d.a = any (ids) or d.b = any (ids));

  delete from public.companies where id = any (ids);

  update public.companies set
    domain = k.domain, website = k.website, phone = k.phone, email = k.email, address = k.address,
    city = k.city, postcode = k.postcode, country = k.country, category = k.category, lat = k.lat, lon = k.lon,
    fit_score = k.fit_score, score_reasons = k.score_reasons, scored_at = k.scored_at,
    email_pattern = k.email_pattern, enriched_at = k.enriched_at,
    enrichment = v_enrichment, socials = v_socials, tech = v_tech, notes = v_notes,
    source = k.source || jsonb_build_object('merged', coalesce(case when jsonb_typeof(k.source -> 'merged') = 'array' then k.source -> 'merged' end, '[]') || v_merged),
    updated_at = now()
  where id = keep;

  v_refs := public.merge_ref_states(v_refs, keep);
  insert into public.merge_log (workspace_id, kind, keep_id, keep_name, merged_ids, merged_names, moved, merged_by, snapshot)
  select ws, 'companies', keep, k.name, ids, array(select x ->> 'name' from jsonb_array_elements(v_merged) x), public.merge_moved_counts(v_refs), (select auth.uid()),
    jsonb_build_object('before', v_before, 'after', (select to_jsonb(c) from public.companies c where c.id = keep),
      'records', (select jsonb_agg(to_jsonb(r)) from unnest(v_rows) r), 'refs', v_refs)
  returning id into v_log;

  insert into public.activities (workspace_id, company_id, kind, title, details, actor_id)
  values (ws, keep, 'merged',
    'Merged ' || cardinality(ids) || case when cardinality(ids) = 1 then ' duplicate' else ' duplicates' end || ' into this company',
    jsonb_build_object('merged', v_merged, 'merge_log', v_log), (select auth.uid()));
  perform public.write_audit(ws, 'company.merged', 'company', keep::text, jsonb_build_object('merged', to_jsonb(ids), 'merge_log', v_log));
  return cardinality(ids);
end;
$$;

create or replace function public.merge_contacts(keep uuid, others uuid[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
  k public.contacts;
  v_before jsonb;
  ids uuid[];
  v_rows public.contacts[];
  o public.contacts;
  best public.contacts;
  was_unsubscribed boolean;
  v_unsub timestamptz;
  v_enrichment jsonb;
  v_merged jsonb := '[]';
  v_refs jsonb;
  v_log uuid;
begin
  if keep is null or others is null or cardinality(others) = 0 then
    raise exception 'Choose the person to keep and the ones to merge into them.' using errcode = '22023';
  end if;
  if cardinality(others) > 50 then
    raise exception 'Merge at most 50 people at a time.' using errcode = '22023';
  end if;
  select c.workspace_id into ws from public.contacts c where c.id = keep;
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Person not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can merge people.' using errcode = '42501';
  end if;
  if exists (select 1 from public.contacts c where c.id = any (others) and c.workspace_id <> ws) then
    raise exception 'Those people aren''t all in this workspace.' using errcode = '42501';
  end if;
  perform 1 from public.contacts c where c.id = keep or c.id = any (others) order by c.id for update;
  select * into k from public.contacts where id = keep;
  if k.id is null then
    raise exception 'Person not found.' using errcode = 'P0002';
  end if;
  v_before := to_jsonb(k);
  select coalesce(array_agg(c.id order by c.created_at, c.id), '{}'), coalesce(array_agg(c order by c.created_at, c.id), '{}')
  into ids, v_rows
  from public.contacts c
  where c.id = any (others) and c.id <> keep and c.workspace_id = ws;
  if cardinality(ids) = 0 then
    return 0;
  end if;
  v_refs := public.merge_collect_refs('public.contacts', ids, keep,
    array['public.activities', 'public.contact_consents', 'public.deals', 'public.enrichment_runs', 'public.enrichment_log', 'public.feedback', 'public.message_receipts',
      'public.page_submissions', 'public.outreach_threads', 'public.outreach_messages', 'public.company_signals', 'public.site_visitors', 'public.site_page_views', 'public.site_actions']);

  was_unsubscribed := k.unsubscribed_at is not null;
  v_unsub := k.unsubscribed_at;
  v_enrichment := coalesce(k.enrichment, '{}');
  foreach o in array v_rows loop
    k.company_id := coalesce(k.company_id, o.company_id);
    k.full_name := coalesce(nullif(btrim(k.full_name), ''), o.full_name);
    k.first_name := coalesce(k.first_name, o.first_name);
    k.last_name := coalesce(k.last_name, o.last_name);
    k.email := coalesce(k.email, o.email);
    k.phone := coalesce(k.phone, o.phone);
    k.role := coalesce(k.role, o.role);
    k.seniority := coalesce(k.seniority, o.seniority);
    k.linkedin_url := coalesce(k.linkedin_url, o.linkedin_url);
    if k.lead_score is null and o.lead_score is not null then
      k.lead_score := o.lead_score;
      k.score_reasons := o.score_reasons;
    end if;
    if k.outreach_status is null and o.outreach_status is not null then
      k.outreach_status := o.outreach_status;
      k.outreach_at := o.outreach_at;
    end if;
    if not was_unsubscribed and o.unsubscribed_at is not null then
      v_unsub := least(coalesce(v_unsub, o.unsubscribed_at), o.unsubscribed_at);
    end if;
    v_enrichment := (case when jsonb_typeof(o.enrichment) = 'object' then o.enrichment else '{}' end) || v_enrichment;
    v_merged := v_merged || jsonb_build_object('id', o.id, 'name', o.full_name, 'email', o.email, 'source', o.source,
      'consent', o.consent, 'created_at', o.created_at);
  end loop;

  -- The most conclusive check of the address the keeper ends up with.
  if k.email is not null then
    select x.* into best
    from unnest(array[k] || v_rows) x
    where lower(btrim(x.email)) = lower(btrim(k.email))
    order by case x.email_status when 'valid' then 3 when 'invalid' then 3 when 'risky' then 2 when 'unverified' then 1 else 0 end desc,
      x.email_checked_at desc nulls last, (x.id = k.id) desc
    limit 1;
    k.email_status := best.email_status;
    k.email_check := best.email_check;
    k.email_checked_at := best.email_checked_at;
  end if;

  -- Everything that points at the others now points at the keeper.
  update public.activities set contact_id = keep where contact_id = any (ids);
  update public.contact_consents set contact_id = keep where contact_id = any (ids);
  update public.deals set contact_id = keep where contact_id = any (ids);
  update public.enrichment_runs set contact_id = keep where contact_id = any (ids);
  update public.enrichment_log set contact_id = keep where contact_id = any (ids);
  update public.feedback set contact_id = keep where contact_id = any (ids);
  update public.message_receipts set contact_id = keep where contact_id = any (ids);
  update public.page_submissions set contact_id = keep where contact_id = any (ids);
  -- Conversations, signals and website visits follow the person too.
  update public.outreach_threads set contact_id = keep where contact_id = any (ids);
  update public.outreach_messages set contact_id = keep where contact_id = any (ids);
  update public.company_signals set contact_id = keep where contact_id = any (ids);
  update public.site_visitors set contact_id = keep where contact_id = any (ids);
  update public.site_page_views set contact_id = keep where contact_id = any (ids);
  update public.site_actions set contact_id = keep where contact_id = any (ids);
  -- One enrollment per journey and one item per outreach batch: the keeper's, else the
  -- first other's. The rest go with the deleted people.
  update public.journey_enrollments j set contact_id = keep
  where j.contact_id = any (ids)
    and not exists (
      select 1 from public.journey_enrollments x
      where x.journey_id = j.journey_id and (x.contact_id = keep or (x.contact_id = any (ids) and x.contact_id < j.contact_id))
    );
  update public.outreach_items i set contact_id = keep
  where i.contact_id = any (ids)
    and not exists (
      select 1 from public.outreach_items x
      where x.batch_id = i.batch_id and (x.contact_id = keep or (x.contact_id = any (ids) and x.contact_id < i.contact_id))
    );
  delete from public.duplicate_dismissals d
  where d.workspace_id = ws and d.kind = 'people' and (d.a = any (ids) or d.b = any (ids));

  -- (Website visits matched only by the address stay: they are the kept person's too.)
  perform set_config('climbos.merging', '1', true);
  delete from public.contacts where id = any (ids);
  perform set_config('climbos.merging', '', true);

  update public.contacts set
    company_id = k.company_id, full_name = k.full_name, first_name = k.first_name, last_name = k.last_name,
    email = k.email, email_status = k.email_status, email_check = k.email_check, email_checked_at = k.email_checked_at,
    phone = k.phone, role = k.role, seniority = k.seniority, linkedin_url = k.linkedin_url,
    lead_score = k.lead_score, score_reasons = k.score_reasons,
    outreach_status = k.outreach_status, outreach_at = k.outreach_at,
    unsubscribed_at = v_unsub,
    enrichment = v_enrichment,
    source = k.source || jsonb_build_object('merged', coalesce(case when jsonb_typeof(k.source -> 'merged') = 'array' then k.source -> 'merged' end, '[]') || v_merged),
    updated_at = now()
  where id = keep;

  if not was_unsubscribed and v_unsub is not null then
    update public.journey_enrollments set state = 'unsubscribed', state_reason = 'Unsubscribed.', next_send_at = null
    where contact_id = keep and state = 'active';
  end if;

  v_refs := public.merge_ref_states(v_refs, keep);
  insert into public.merge_log (workspace_id, kind, keep_id, keep_name, merged_ids, merged_names, moved, merged_by, snapshot)
  select ws, 'people', keep, coalesce(nullif(btrim(k.full_name), ''), k.email), ids,
    array(select coalesce(nullif(btrim(x ->> 'name'), ''), x ->> 'email') from jsonb_array_elements(v_merged) x),
    public.merge_moved_counts(v_refs), (select auth.uid()),
    jsonb_build_object('before', v_before, 'after', (select to_jsonb(c) from public.contacts c where c.id = keep),
      'records', (select jsonb_agg(to_jsonb(r)) from unnest(v_rows) r), 'refs', v_refs)
  returning id into v_log;

  insert into public.activities (workspace_id, contact_id, company_id, kind, title, details, actor_id)
  values (ws, keep, k.company_id, 'merged',
    'Merged ' || cardinality(ids) || case when cardinality(ids) = 1 then ' duplicate' else ' duplicates' end || ' into this person',
    jsonb_build_object('merged', v_merged, 'merge_log', v_log), (select auth.uid()));
  perform public.write_audit(ws, 'contact.merged', 'contact', keep::text, jsonb_build_object('merged', to_jsonb(ids), 'merge_log', v_log));
  return cardinality(ids);
end;
$$;

-- While a merge deletes the merged-away people, visits matched by their address belong to the kept person.
create or replace function public.contacts_delete_site_data()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  em text := nullif(lower(btrim(coalesce(old.email, ''))), '');
begin
  if coalesce(current_setting('climbos.merging', true), '') = '1' then
    return old;
  end if;
  with gone as (
    delete from public.site_visitors v
    where v.workspace_id = old.workspace_id and (v.contact_id = old.id or (em is not null and v.email = em))
    returning v.site_id, v.visitor_id
  ), pv as (
    delete from public.site_page_views p using gone g where p.site_id = g.site_id and p.visitor_id = g.visitor_id returning 1
  )
  delete from public.site_actions a using gone g where a.site_id = g.site_id and a.visitor_id = g.visitor_id;
  return old;
end;
$$;

-- An undone merge brings people back; that isn't a new contact for webhooks.
create or replace function public.webhook_contact_created()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('climbos.restoring', true), '') = '1' then
    return null;
  end if;
  perform public.emit_webhook_event(new.workspace_id, 'contact.created', jsonb_build_object(
    'id', new.id, 'company_id', new.company_id, 'full_name', new.full_name, 'email', new.email,
    'phone', new.phone, 'role', new.role, 'kind', new.kind, 'consent', new.consent,
    'consent_source', new.consent_source, 'source', new.source ->> 'kind', 'created_at', new.created_at));
  return null;
end;
$$;

-- A restored opportunity brings its own history back; it isn't newly created.
create or replace function public.opportunities_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    if coalesce(current_setting('climbos.restoring', true), '') = '1' then
      return null;
    end if;
    insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor)
    values (new.id, new.workspace_id, 'created', left(new.problem, 300), who);
    return null;
  end if;
  if new.status is distinct from old.status then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor) values (new.id, new.workspace_id, 'status', old.status, new.status, who);
  end if;
  if new.assignee is distinct from old.assignee then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor) values (new.id, new.workspace_id, 'assignee', old.assignee::text, new.assignee::text, who);
  end if;
  if new.notes is distinct from old.notes then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor) values (new.id, new.workspace_id, 'notes', left(new.notes, 300), who);
  end if;
  if new.evidence_ids is distinct from old.evidence_ids then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor)
    values (new.id, new.workspace_id, 'evidence', cardinality(old.evidence_ids)::text, cardinality(new.evidence_ids)::text, who);
  end if;
  if new.explained_at is distinct from old.explained_at and new.explained_at is not null then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor) values (new.id, new.workspace_id, 'explained', new.generated_by, who);
  end if;
  if new.score is distinct from old.score and abs(coalesce(new.score, 0) - coalesce(old.score, 0)) >= 5 then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor) values (new.id, new.workspace_id, 'score', old.score::text, new.score::text, who);
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Undo
-- ---------------------------------------------------------------------------

-- Puts the merged-away records of one merge back. Returns what happened:
-- {restored, links_back: {table: n}, rows_back: {table: n}, kept_newer: [field],
--  not_back: {table: n}, notes: [text]}.
create function public.undo_merge(log uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  m public.merge_log;
  tbl regclass;
  noun text;
  cur jsonb;
  v_before jsonb;
  v_after jsonb;
  col text;
  patch jsonb := '{}';
  kept_newer text[] := '{}';
  notes text[] := '{}';
  rec jsonb;
  later public.merge_log;
  x jsonb;
  pk text[];
  links jsonb := '{}';
  rows_back jsonb := '{}';
  not_back jsonb := '{}';
  pending jsonb := '[]';
  next_round jsonb;
  restored integer := 0;
  n integer;
  ok boolean;
  retry boolean;
  g record;
  v_merged jsonb;
  result jsonb;
  skip constant text[] := array['id', 'workspace_id', 'created_at', 'updated_at', 'source', 'created_by'];
begin
  select * into m from public.merge_log where id = log for update;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then
    raise exception 'That merge isn''t in the merge log.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(m.workspace_id) then
    raise exception 'Only people who can merge can undo a merge.' using errcode = '42501';
  end if;
  if m.undone_at is not null then
    raise exception 'That merge was already undone.' using errcode = '22023';
  end if;
  if m.snapshot is null or m.undo_until < now() then
    raise exception 'Merges can be undone for 30 days. This one is older.' using errcode = '22023';
  end if;
  tbl := case m.kind when 'companies' then 'public.companies'::regclass else 'public.contacts'::regclass end;
  noun := case m.kind when 'companies' then 'company' else 'person' end;

  -- The kept record must still be there. If it was merged into another since, that merge comes first.
  execute format('select to_jsonb(t) from %s t where t.id = $1 for update', tbl) using m.keep_id into cur;
  if cur is null then
    select * into later from public.merge_log l
    where l.workspace_id = m.workspace_id and l.kind = m.kind and m.keep_id = any (l.merged_ids) and l.undone_at is null
    order by l.merged_at desc limit 1;
    if later.id is not null then
      raise exception '% was merged into % on %. Undo that merge first.', coalesce(m.keep_name, 'The kept ' || noun), coalesce(later.keep_name, 'another ' || noun),
        to_char(later.merged_at, 'DD Mon YYYY') using errcode = '55000';
    end if;
    raise exception '% was deleted after the merge, so the merge can''t be undone.', coalesce(m.keep_name, 'The kept ' || noun) using errcode = '55000';
  end if;

  perform set_config('climbos.restoring', '1', true);

  -- 1. The kept record: what the merge filled in goes back, unless it was changed since.
  v_before := m.snapshot -> 'before';
  v_after := m.snapshot -> 'after';
  for col in select jsonb_object_keys(v_before) loop
    if col = any (skip) or not (v_after ? col) or not (cur ? col) then continue; end if;
    if (v_before -> col) is not distinct from (v_after -> col) then continue; end if;
    if exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = tbl and a.attname = col and a.attgenerated <> '') then continue; end if;
    -- Consent is never raised: an unsubscribe the merge brought stays.
    if m.kind = 'people' and col = 'unsubscribed_at' then
      if (cur -> col) <> 'null'::jsonb then
        notes := notes || format('%s stays unsubscribed: a merged record had unsubscribed. Change it on their page if that was wrong.', coalesce(cur ->> 'full_name', cur ->> 'email', 'The kept person'));
      end if;
      continue;
    end if;
    if (cur -> col) is not distinct from (v_after -> col) then
      patch := patch || jsonb_build_object(col, v_before -> col);
    else
      kept_newer := kept_newer || col;
    end if;
  end loop;
  -- The merged entries leave the kept record's source.
  patch := patch || jsonb_build_object('source', coalesce(cur -> 'source', '{}') - 'merged' || coalesce((
    select jsonb_build_object('merged', jsonb_agg(e))
    from jsonb_array_elements(case when jsonb_typeof(cur -> 'source' -> 'merged') = 'array' then cur -> 'source' -> 'merged' else '[]' end) e
    where not ((e ->> 'id') = any (m.merged_ids::text[]))
    having count(*) > 0), '{}'));
  execute format('update %s t set %s, updated_at = now() from jsonb_populate_record(null::%s, $2) p where t.id = $1', tbl,
    (select string_agg(format('%I = p.%I', k, k), ', ') from jsonb_object_keys(patch) k), tbl) using m.keep_id, patch;

  -- 2. The merged-away records, as they were. A website or address another record has taken since stays there.
  for rec in select e from jsonb_array_elements(m.snapshot -> 'records') e loop
    execute format('select exists (select 1 from %s t where t.id = $1)', tbl) using (rec ->> 'id')::uuid into ok;
    if ok then
      notes := notes || format('%s was already back.', coalesce(rec ->> 'name', rec ->> 'full_name', rec ->> 'email', 'A record'));
      continue;
    end if;
    if m.kind = 'companies' and rec ->> 'domain' is not null
       and exists (select 1 from public.companies c where c.workspace_id = m.workspace_id and c.domain = public.normalize_domain(rec ->> 'domain')) then
      notes := notes || format('%s comes back without its website %s: %s has it now.', rec ->> 'name', rec ->> 'domain',
        (select c.name from public.companies c where c.workspace_id = m.workspace_id and c.domain = public.normalize_domain(rec ->> 'domain') limit 1));
      rec := rec || jsonb_build_object('domain', null);
    elsif m.kind = 'people' and rec ->> 'email' is not null
       and exists (select 1 from public.contacts c where c.workspace_id = m.workspace_id and lower(c.email) = lower(rec ->> 'email')) then
      notes := notes || format('%s comes back without the address %s: %s has it now.', coalesce(rec ->> 'full_name', 'A person'), rec ->> 'email',
        (select coalesce(c.full_name, c.email) from public.contacts c where c.workspace_id = m.workspace_id and lower(c.email) = lower(rec ->> 'email') limit 1));
      rec := rec || jsonb_build_object('email', null);
    end if;
    -- Their consent records come back with them: the insert doesn't add another.
    perform set_config('climbos.consent_recorded', rec ->> 'id', true);
    if public.merge_insert_row(tbl, rec) then restored := restored + 1; end if;
  end loop;
  perform set_config('climbos.consent_recorded', '', true);

  -- 3. Links the merge moved: back to their record, unless they moved again since. One statement per
  -- table where it can; row by row when a table's rules refuse one of them (that one stays).
  for g in select e ->> 't' as t, e ->> 'c' as c, e -> 'pk' as pkj, jsonb_agg(e) as list
           from jsonb_array_elements(m.snapshot -> 'refs') e where e ->> 's' = 'moved' group by 1, 2, 3 loop
    pk := array(select jsonb_array_elements_text(g.pkj));
    n := null;
    if pk = array['id'] then
      begin
        execute format('update %s t set %I = v.orig from (select (e -> ''row'' ->> ''id'')::%s as id, (e -> ''row'' ->> %L)::uuid as orig, (e ->> ''post'')::uuid as post
            from jsonb_array_elements($1) e) v where t.id = v.id and t.%I is not distinct from v.post', g.t::regclass, g.c, public.merge_column_type(g.t::regclass, 'id'), g.c, g.c) using g.list;
        get diagnostics n = row_count;
        links := links || jsonb_build_object(g.t, n);
        if n < jsonb_array_length(g.list) then
          not_back := not_back || jsonb_build_object(g.t, jsonb_array_length(g.list) - n);
        end if;
        continue;
      exception when others then
        n := null;
      end;
    end if;
    for x in select e from jsonb_array_elements(g.list) e loop
      begin
        if g.c = any (pk) then
          execute format('update %s t set %I = ($2 ->> %L)::uuid where %s', g.t::regclass, g.c, g.c, public.merge_pk_where(g.t::regclass, pk))
            using (x -> 'row') || jsonb_build_object(g.c, m.keep_id), x -> 'row';
        else
          execute format('update %s t set %I = ($1 ->> %L)::uuid where %s and t.%I is not distinct from ($2 ->> ''post'')::uuid', g.t::regclass, g.c, g.c,
            public.merge_pk_where(g.t::regclass, pk), g.c)
            using x -> 'row', x;
        end if;
        get diagnostics n = row_count;
      exception when others then
        n := 0;
      end;
      if n > 0 then
        links := links || jsonb_build_object(g.t, coalesce((links ->> g.t)::int, 0) + 1);
      else
        not_back := not_back || jsonb_build_object(g.t, coalesce((not_back ->> g.t)::int, 0) + 1);
      end if;
    end loop;
  end loop;

  -- 4. Rows the merge deleted: back as they were (rows that depend on others go in a later round).
  select coalesce(jsonb_agg(e order by (e ->> 'd')::int), '[]') into pending from jsonb_array_elements(m.snapshot -> 'refs') e where e ->> 's' = 'deleted';
  next_round := '[]';
  for round in 1..4 loop
    exit when jsonb_array_length(pending) = 0;
    next_round := '[]';
    for x in select e from jsonb_array_elements(pending) e loop
      pk := array(select jsonb_array_elements_text(x -> 'pk'));
      if public.merge_row_by_pk((x ->> 't')::regclass, pk, x -> 'row') is not null then continue; end if;
      retry := false;
      begin
        ok := public.merge_insert_row((x ->> 't')::regclass, x -> 'row');
      exception when foreign_key_violation then
        retry := true;
      when others then
        ok := false;
      end;
      if retry then
        next_round := next_round || jsonb_build_array(x);
      elsif ok then
        rows_back := rows_back || jsonb_build_object(x ->> 't', coalesce((rows_back ->> (x ->> 't'))::int, 0) + 1);
      else
        not_back := not_back || jsonb_build_object(x ->> 't', coalesce((not_back ->> (x ->> 't'))::int, 0) + 1);
      end if;
    end loop;
    exit when jsonb_array_length(next_round) = jsonb_array_length(pending);
    pending := next_round;
  end loop;
  -- Rows whose own links are gone (deleted since the merge) can't come back.
  for x in select e from jsonb_array_elements(next_round) e loop
    not_back := not_back || jsonb_build_object(x ->> 't', coalesce((not_back ->> (x ->> 't'))::int, 0) + 1);
  end loop;

  perform set_config('climbos.restoring', '', true);

  result := jsonb_build_object('restored', restored, 'links_back', links, 'rows_back', rows_back, 'kept_newer', to_jsonb(kept_newer),
    'not_back', not_back, 'notes', to_jsonb(notes));
  update public.merge_log set undone_at = now(), undone_by = (select auth.uid()), undo_result = result, snapshot = null where id = m.id;

  select coalesce(jsonb_agg(jsonb_build_object('id', i, 'name', n2)), '[]') into v_merged from unnest(m.merged_ids, m.merged_names) as u(i, n2);
  if m.kind = 'companies' then
    insert into public.activities (workspace_id, company_id, kind, title, details, actor_id)
    values (m.workspace_id, m.keep_id, 'merge_undone',
      'Undid the merge of ' || cardinality(m.merged_ids) || case when cardinality(m.merged_ids) = 1 then ' company' else ' companies' end,
      jsonb_build_object('merge_log', m.id, 'restored', v_merged), (select auth.uid()));
  else
    insert into public.activities (workspace_id, contact_id, kind, title, details, actor_id)
    values (m.workspace_id, m.keep_id, 'merge_undone',
      'Undid the merge of ' || cardinality(m.merged_ids) || case when cardinality(m.merged_ids) = 1 then ' person' else ' people' end,
      jsonb_build_object('merge_log', m.id, 'restored', v_merged), (select auth.uid()));
  end if;
  perform public.write_audit(m.workspace_id, case m.kind when 'companies' then 'company.merge_undone' else 'contact.merge_undone' end,
    case m.kind when 'companies' then 'company' else 'contact' end, m.keep_id::text,
    jsonb_build_object('merge_log', m.id, 'restored', to_jsonb(m.merged_ids)) || result);
  return result;
end;
$$;

-- After the 30 days: the log entry stays, what undo needed goes. Admin › Data's hourly housekeeping.
create function public.purge_merge_snapshots()
returns integer
language sql security definer set search_path = ''
as $$
  with gone as (
    update public.merge_log set snapshot = null where snapshot is not null and undo_until < now() returning 1
  )
  select count(*)::integer from gone
$$;

-- ---------------------------------------------------------------------------
-- 5. Access
-- ---------------------------------------------------------------------------

revoke all on function
  public.merge_pk_columns(regclass), public.merge_column_type(regclass, text), public.merge_pk_where(regclass, text[]), public.merge_row_by_pk(regclass, text[], jsonb),
  public.merge_insert_row(regclass, jsonb), public.merge_collect_refs(regclass, uuid[], uuid, text[]), public.merge_ref_states(jsonb, uuid),
  public.merge_moved_counts(jsonb), public.undo_merge(uuid), public.purge_merge_snapshots()
from public, anon, authenticated;
grant execute on function public.undo_merge(uuid) to authenticated, service_role;
grant execute on function public.purge_merge_snapshots() to service_role;
