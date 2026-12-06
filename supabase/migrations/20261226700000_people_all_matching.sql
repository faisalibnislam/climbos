-- Leads › People's "Select all N matching" for Add to list, Remove from list and Enrich / Check buying intent
-- (follow-up to docs/audit-basics-2026-12.md items 5 and 13). Companies passes the page's filters to the server;
-- People now does the same: the server works out everyone the People search q and filters f match
-- (contact_ids_matching, contact_search's own rules, the list in f.saved_list included), capped like the others.
--
--  1. add_matching_people_to_list(ws, list_name, q, f): add_people_to_list for everyone matching (up to 20,000),
--     in chunks of 5,000 (add_people_to_list's own limit), as one call.
--  2. remove_matching_people_from_list(ws, list, q, f): remove_people_from_list for everyone matching (up to
--     20,000), as one batch, so Undo puts them all back.
--  3. start_manual_run takes people_filter { q, f }: everyone matching (up to 5,000, the run's limit; more is
--     refused with the same words the engine uses) becomes contact_ids before the run is queued. The engine
--     already takes up to 5,000 contact_ids, so nothing changes there.

-- ---------------------------------------------------------------------------
-- 1-2. Lists
-- ---------------------------------------------------------------------------

create function public.add_matching_people_to_list(ws uuid, list_name text, q text default null, f jsonb default '{}')
returns table (list_id uuid, added bigint, total bigint)
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[];
  v_list uuid;
  v_added bigint := 0;
  v_total bigint := 0;
  r record;
  i integer := 1;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change lists.' using errcode = '42501';
  end if;
  v_ids := public.contact_ids_matching(ws, left(q, 200), coalesce(f, '{}'), 20000);
  if coalesce(cardinality(v_ids), 0) = 0 then
    raise exception 'Nobody matches these filters.' using errcode = '22023';
  end if;
  while i <= cardinality(v_ids) loop
    select * into r from public.add_people_to_list(ws, list_name, v_ids[i:i + 4999]);
    v_list := r.list_id;
    v_added := v_added + r.added;
    v_total := v_total + r.total;
    i := i + 5000;
  end loop;
  return query select v_list, v_added, v_total;
end;
$$;

create function public.remove_matching_people_from_list(ws uuid, list uuid, q text default null, f jsonb default '{}')
returns table (removed bigint, batch uuid, list_name text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change lists.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.lead_lists l where l.id = list and l.workspace_id = ws and l.entity = 'people') then
    raise exception 'List not found.' using errcode = 'P0002';
  end if;
  -- Only people on this list can come out of it, whatever the filters say.
  v_ids := public.contact_ids_matching(ws, left(q, 200), coalesce(f, '{}') || jsonb_build_object('saved_list', list), 20000);
  if coalesce(cardinality(v_ids), 0) = 0 then
    raise exception 'Nobody matches these filters.' using errcode = '22023';
  end if;
  return query select * from public.remove_people_from_list(ws, list, v_ids);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Runs on everyone matching
-- ---------------------------------------------------------------------------

-- kind: 'enrich_now' or 'intent_check_now'. payload: the targets (company_ids or contact_ids, at most 150 ids; or
-- filter, the Companies page's filters; or opportunity_filter, the Opportunities page's; or list_id; or
-- people_filter { q, f }, the People page's search and filters, turned into contact_ids here), include_paid, force,
-- dry_run (an estimate only: nothing is read from the web or paid for).
create or replace function public.start_manual_run(ws uuid, kind text, payload jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ids integer;
  pf jsonb;
  v_people uuid[];
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if kind is null or kind not in ('enrich_now', 'intent_check_now') then
    raise exception 'Unknown kind of run.' using errcode = '22023';
  end if;
  payload := coalesce(payload, '{}');
  if jsonb_typeof(payload) <> 'object' then
    raise exception 'The run details are not valid.' using errcode = '22023';
  end if;
  if coalesce((payload ->> 'include_paid')::boolean, false) and not public.is_team_admin() then
    raise exception 'Only an Owner or Admin can include paid lookups. Run it with free sources, or ask one of them.' using errcode = '42501';
  end if;
  ids := coalesce(jsonb_array_length(case when jsonb_typeof(payload -> 'company_ids') = 'array' then payload -> 'company_ids' end), 0)
       + coalesce(jsonb_array_length(case when jsonb_typeof(payload -> 'contact_ids') = 'array' then payload -> 'contact_ids' end), 0);
  if ids > 150 then
    raise exception 'Pick at most 150 at a time, or use "all matching".' using errcode = '22023';
  end if;
  if ids = 0 and jsonb_typeof(payload -> 'people_filter') = 'object' then
    pf := payload -> 'people_filter';
    v_people := public.contact_ids_matching(ws, left(pf ->> 'q', 200), case when jsonb_typeof(pf -> 'f') = 'object' then pf -> 'f' else '{}' end, 5001);
    if coalesce(cardinality(v_people), 0) = 0 then
      raise exception 'Nobody matches these filters.' using errcode = '22023';
    end if;
    if cardinality(v_people) > 5000 then
      raise exception 'Run this on up to 5,000 at a time. Add a filter to narrow them down.' using errcode = '22023';
    end if;
    payload := (payload - 'people_filter') || jsonb_build_object('contact_ids', to_jsonb(v_people));
    ids := cardinality(v_people);
  end if;
  if ids = 0 and not (payload ? 'filter' or payload ? 'list_id' or payload ? 'opportunity_filter') then
    raise exception 'Pick at least one company or person.' using errcode = '22023';
  end if;
  return public.enqueue_job(ws, kind, payload);
end;
$$;

revoke all on function
  public.add_matching_people_to_list(uuid, text, text, jsonb),
  public.remove_matching_people_from_list(uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.add_matching_people_to_list(uuid, text, text, jsonb),
  public.remove_matching_people_from_list(uuid, uuid, text, jsonb)
  to authenticated, service_role;
