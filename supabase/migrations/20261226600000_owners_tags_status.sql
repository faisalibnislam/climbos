-- Owners, tags and a manual lead status (docs/audit-basics-2026-12.md items 8 and 9, owner-approved 2026-12-04).
--
-- 1. Owner: `assignee` on companies, contacts, deals and outreach_threads, like opportunities.assignee (a person on
--    the team, or nobody). Set through set_record_owner() (row menu, bulk bar with "all matching", record pages, the
--    Unibox). Assigning someone else sends them one bell notification ('assigned') per action, however many rows.
--    New records typed in by hand get their author as owner (the server actions); imports and automation leave it
--    empty.
-- 2. Lead status on companies and contacts: new, contacted, replied, meeting, customer, not_a_fit (one value).
--    set_lead_status() sets it by hand (lead_status_manual), and a hand-picked status is never changed by climbOS.
--    Suggested automatically, only forwards and only while nobody picked one: the first email that goes out moves
--    New to Contacted, a reply (not an auto-reply or bounce) moves New or Contacted to Replied, for the person and
--    their company (suggest_lead_status(), from the same outreach triggers that keep Last contacted).
-- 3. Tags: a workspace's own list (tags: name, colour from the app's green/orange/red/neutral), on companies and
--    people (company_tags, contact_tags), written only by create_tag(), update_tag(), tag_records() and the Trash
--    (trash_put(ws, 'tag', ids): deleting a tag takes it off everything, and Undo puts it back on).
-- 4. History: a change of owner or lead status is an activity on the record ('owner.changed', 'status.changed'),
--    so it shows on the person page, the company History tab and the deal.
-- 5. Filters: "owner" (me, none or a teammate's id), "status" (comma-separated statuses) and "tags" (comma-separated
--    tag ids, "tag_mode" any or all) in companies_matching(), contact_search() and contact_filter_counts() (patched
--    as they stand), so the pages, "select all matching", saved filters, exports and list counts agree. The
--    pipeline board and totals take an owner too, and return each deal's owner.
-- 6. Campaigns: people marked Not a fit (or at a company marked Not a fit) are never enrolled; add_outreach_people
--    says how many ('not_a_fit'). Someone marked Not a fit mid-campaign is held (outreach_items.held_reason =
--    'not_a_fit'; the engine's send step already skips held items) and carries on if the status changes back.
-- 7. Merges keep tags and an owner: the kept record gets the merged records' tags, and their owner when it has none.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------

alter table public.companies
  add column assignee uuid references auth.users (id) on delete set null,
  add column lead_status text not null default 'new' check (lead_status in ('new', 'contacted', 'replied', 'meeting', 'customer', 'not_a_fit')),
  -- Picked by a person: climbOS never changes it.
  add column lead_status_manual boolean not null default false,
  add column lead_status_at timestamptz;
alter table public.contacts
  add column assignee uuid references auth.users (id) on delete set null,
  add column lead_status text not null default 'new' check (lead_status in ('new', 'contacted', 'replied', 'meeting', 'customer', 'not_a_fit')),
  add column lead_status_manual boolean not null default false,
  add column lead_status_at timestamptz;
alter table public.deals add column assignee uuid references auth.users (id) on delete set null;
alter table public.outreach_threads add column assignee uuid references auth.users (id) on delete set null;

create index companies_assignee_idx on public.companies (workspace_id, assignee) where assignee is not null;
create index contacts_assignee_idx on public.contacts (workspace_id, assignee) where assignee is not null;
create index deals_assignee_idx on public.deals (workspace_id, assignee) where assignee is not null;
create index outreach_threads_assignee_idx on public.outreach_threads (workspace_id, assignee) where assignee is not null;
create index companies_lead_status_idx on public.companies (workspace_id, lead_status);
create index contacts_lead_status_idx on public.contacts (workspace_id, lead_status);

-- A teammate's name as the history and notifications say it.
create function public.member_name(u uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce((select coalesce(nullif(btrim(p.full_name), ''), p.email) from public.profiles p where p.id = u), 'Someone on the team')
$$;

create function public.lead_status_label(s text)
returns text
language sql immutable set search_path = ''
as $$
  select case s
    when 'new' then 'New' when 'contacted' then 'Contacted' when 'replied' then 'Replied'
    when 'meeting' then 'Meeting booked' when 'customer' then 'Customer' when 'not_a_fit' then 'Not a fit'
    else s end
$$;

-- Edits through row-level security: an owner must be on the team, and a status a person writes is theirs (manual).
create function public.lead_marks_guard()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  r jsonb := to_jsonb(new);
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if (r ->> 'assignee') is not null and (r ->> 'assignee') is distinct from (o ->> 'assignee')
     and not exists (select 1 from public.team_members t where t.user_id = (r ->> 'assignee')::uuid) then
    raise exception 'The owner must be someone on the team.' using errcode = '22023';
  end if;
  if tg_table_name in ('companies', 'contacts') then
    if tg_op = 'UPDATE' then
      if new.lead_status is distinct from old.lead_status then
        new.lead_status_manual := true;
        new.lead_status_at := now();
      else
        new.lead_status_manual := old.lead_status_manual;
        new.lead_status_at := old.lead_status_at;
      end if;
    elsif new.lead_status is distinct from 'new' then
      new.lead_status_manual := true;
      new.lead_status_at := now();
    end if;
  end if;
  return new;
end;
$$;
create trigger lead_marks_guard before insert or update on public.companies for each row execute function public.lead_marks_guard();
create trigger lead_marks_guard before insert or update on public.contacts for each row execute function public.lead_marks_guard();
create trigger lead_marks_guard before insert or update of assignee on public.deals for each row execute function public.lead_marks_guard();
create trigger lead_marks_guard before insert or update of assignee on public.outreach_threads for each row execute function public.lead_marks_guard();

-- ---------------------------------------------------------------------------
-- 2. Tags
-- ---------------------------------------------------------------------------

create table public.tags (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  -- The app's status colours only (DESIGN.md): no new hues.
  color text not null default 'neutral' check (color in ('neutral', 'green', 'orange', 'red')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index tags_name_idx on public.tags (workspace_id, lower(btrim(name)));

create table public.company_tags (
  company_id uuid not null references public.companies (id) on delete cascade,
  tag_id uuid not null references public.tags (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (company_id, tag_id)
);
create index company_tags_tag_idx on public.company_tags (tag_id, company_id);
create trigger company_tags_links before insert or update on public.company_tags for each row execute function public.same_workspace_links();

create table public.contact_tags (
  contact_id uuid not null references public.contacts (id) on delete cascade,
  tag_id uuid not null references public.tags (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (contact_id, tag_id)
);
create index contact_tags_tag_idx on public.contact_tags (tag_id, contact_id);
create trigger contact_tags_links before insert or update on public.contact_tags for each row execute function public.same_workspace_links();

-- Read by the team; written only by the functions below (and the Trash).
alter table public.tags enable row level security;
alter table public.company_tags enable row level security;
alter table public.contact_tags enable row level security;
create policy tags_select on public.tags for select to authenticated using (public.is_workspace_member(workspace_id));
create policy company_tags_select on public.company_tags for select to authenticated using (public.is_workspace_member(workspace_id));
create policy contact_tags_select on public.contact_tags for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.tags, public.company_tags, public.contact_tags from public, anon, authenticated;
grant select on public.tags, public.company_tags, public.contact_tags to authenticated;
grant all on public.tags, public.company_tags, public.contact_tags to service_role;

-- A tag by name (the existing one when the name is taken, whatever its case), for "create inline".
create function public.create_tag(ws uuid, name_in text, color_in text default 'neutral')
returns public.tags
language plpgsql security definer set search_path = ''
as $$
declare
  v_name text := regexp_replace(btrim(coalesce(name_in, '')), '\s+', ' ', 'g');
  t public.tags;
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can add tags.' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 40 then
    raise exception 'A tag is 1 to 40 characters.' using errcode = '22023';
  end if;
  if coalesce(color_in, 'neutral') not in ('neutral', 'green', 'orange', 'red') then
    raise exception 'Pick one of the tag colours.' using errcode = '22023';
  end if;
  select * into t from public.tags x where x.workspace_id = ws and lower(btrim(x.name)) = lower(v_name);
  if t.id is not null then
    return t;
  end if;
  if (select count(*) from public.tags x where x.workspace_id = ws) >= 500 then
    raise exception 'A workspace has at most 500 tags.' using errcode = '54000';
  end if;
  insert into public.tags (workspace_id, name, color, created_by) values (ws, v_name, coalesce(color_in, 'neutral'), (select auth.uid()))
  returning * into t;
  return t;
end;
$$;

-- Rename and recolour (pass only what changes).
create function public.update_tag(tag uuid, name_in text default null, color_in text default null)
returns public.tags
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tags;
  v_name text := regexp_replace(btrim(coalesce(name_in, '')), '\s+', ' ', 'g');
begin
  select * into t from public.tags x where x.id = tag;
  if t.id is null or not public.can_edit_workspace(t.workspace_id) then
    raise exception 'Tag not found.' using errcode = 'P0002';
  end if;
  if name_in is not null and char_length(v_name) not between 1 and 40 then
    raise exception 'A tag is 1 to 40 characters.' using errcode = '22023';
  end if;
  if color_in is not null and color_in not in ('neutral', 'green', 'orange', 'red') then
    raise exception 'Pick one of the tag colours.' using errcode = '22023';
  end if;
  begin
    update public.tags x set name = case when name_in is null then x.name else v_name end, color = coalesce(color_in, x.color)
    where x.id = tag returning * into t;
  exception when unique_violation then
    raise exception 'There''s already a tag called %.', v_name using errcode = '23505';
  end;
  return t;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Which records an action means
-- ---------------------------------------------------------------------------

-- A comma-separated list of ids, the valid ones, at most 20.
create function public.uuid_list(v text)
returns uuid[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(x::uuid), '{}') from (
    select distinct btrim(x) as x from unnest(string_to_array(coalesce(v, ''), ',')) x
    where btrim(x) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' limit 20) s
$$;

-- The owner, status and tag filters for one record (kind 'company' or 'person'; other kinds have no tags or status).
create function public.lead_marks_match(f jsonb, p_assignee uuid, p_status text, p_kind text, p_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select
    (coalesce(f ->> 'owner', '') = ''
      or (f ->> 'owner' = 'me' and p_assignee = (select auth.uid()))
      or (f ->> 'owner' = 'none' and p_assignee is null)
      or (f ->> 'owner' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and p_assignee = (f ->> 'owner')::uuid))
    and (coalesce(f ->> 'status', '') = '' or p_status = any (string_to_array(f ->> 'status', ',')))
    and (cardinality(public.uuid_list(f ->> 'tags')) = 0
      or (case p_kind
            when 'company' then (select count(*) from public.company_tags t where t.company_id = p_id and t.tag_id = any (public.uuid_list(f ->> 'tags')))
            when 'person' then (select count(*) from public.contact_tags t where t.contact_id = p_id and t.tag_id = any (public.uuid_list(f ->> 'tags')))
            else 0 end)
          >= case when f ->> 'tag_mode' = 'all' then cardinality(public.uuid_list(f ->> 'tags')) else 1 end)
$$;

-- The ids an action runs on: the ticked ones (at most 20,000), or for companies and people every record the page's
-- filters match ("Select all N matching": f, and q for People). Deals and conversations: ticked ones only (500).
create function public.lead_marks_targets(ws uuid, p_kind text, ids uuid[], f jsonb, q text, match_all boolean)
returns uuid[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  v uuid[];
begin
  if p_kind = 'company' then
    if coalesce(match_all, false) then
      v := array(select public.companies_matching(ws, coalesce(f, '{}'::jsonb)) limit 20000);
    else
      v := array(select c.id from public.companies c where c.workspace_id = ws and c.id = any (ids[1:20000]));
    end if;
  elsif p_kind = 'person' then
    if coalesce(match_all, false) then
      v := public.contact_ids_matching(ws, q, coalesce(f, '{}'::jsonb), 20000);
    else
      v := array(select c.id from public.contacts c where c.workspace_id = ws and c.id = any (ids[1:20000]));
    end if;
  elsif p_kind = 'deal' then
    v := array(select d.id from public.deals d where d.workspace_id = ws and d.id = any (ids[1:500]));
  elsif p_kind = 'thread' then
    v := array(select t.id from public.outreach_threads t where t.workspace_id = ws and t.id = any (ids[1:500]));
  else
    raise exception 'Unknown kind of record.' using errcode = '22023';
  end if;
  return coalesce(v, '{}');
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. History
-- ---------------------------------------------------------------------------

-- An owner or lead status change is an activity on the record. Restores and merges (climbos.merging) aren't changes.
create function public.lead_marks_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
  col text := case tg_table_name when 'companies' then 'company_id' when 'contacts' then 'contact_id' else 'deal_id' end;
  t text;
begin
  if coalesce(current_setting('climbos.merging', true), '') = '1' then
    return null;
  end if;
  if new.assignee is distinct from old.assignee then
    t := case when new.assignee is null then 'Owner removed (was ' || public.member_name(old.assignee) || ')'
              else 'Owner: ' || public.member_name(new.assignee) end;
    execute format('insert into public.activities (workspace_id, %I, kind, title, details, actor_id) values ($1, $2, ''owner.changed'', $3, $4, $5)', col)
      using new.workspace_id, new.id, left(t, 300), jsonb_build_object('from', old.assignee, 'to', new.assignee), who;
  end if;
  if tg_table_name in ('companies', 'contacts') then
    if to_jsonb(new) ->> 'lead_status' is distinct from to_jsonb(old) ->> 'lead_status' then
      t := 'Lead status: ' || public.lead_status_label(to_jsonb(new) ->> 'lead_status')
        || case when (to_jsonb(new) ->> 'lead_status_manual')::boolean then '' else ' (set by climbOS)' end;
      execute format('insert into public.activities (workspace_id, %I, kind, title, details, actor_id) values ($1, $2, ''status.changed'', $3, $4, $5)', col)
        using new.workspace_id, new.id, t,
          jsonb_build_object('from', to_jsonb(old) ->> 'lead_status', 'to', to_jsonb(new) ->> 'lead_status', 'auto', not (to_jsonb(new) ->> 'lead_status_manual')::boolean),
          case when (to_jsonb(new) ->> 'lead_status_manual')::boolean then who end;
    end if;
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Setting them
-- ---------------------------------------------------------------------------

-- Who an assignment notification goes to and where it links: one per action, to the new owner, unless that's you.
create function public.notify_assigned(ws uuid, p_kind text, ids uuid[], p_owner uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  v_slug text;
  n integer := coalesce(cardinality(ids), 0);
  v_name text;
  v_link text;
  v_noun text;
begin
  if p_owner is null or n = 0 or p_owner is not distinct from me then
    return;
  end if;
  select w.slug into v_slug from public.workspaces w where w.id = ws;
  v_noun := case p_kind
    when 'company' then case when n = 1 then 'company' else 'companies' end
    when 'person' then case when n = 1 then 'person' else 'people' end
    when 'deal' then case when n = 1 then 'deal' else 'deals' end
    else case when n = 1 then 'conversation' else 'conversations' end end;
  if n = 1 then
    v_name := case p_kind
      when 'company' then (select c.name from public.companies c where c.id = ids[1])
      when 'person' then (select coalesce(nullif(btrim(c.full_name), ''), c.email) from public.contacts c where c.id = ids[1])
      when 'deal' then (select d.title from public.deals d where d.id = ids[1])
      else (select coalesce(nullif(btrim(t.counterpart_name), ''), t.counterpart, t.subject) from public.outreach_threads t where t.id = ids[1]) end;
    v_link := '/app/' || v_slug || case p_kind
      when 'company' then '/leads/companies/' || ids[1]
      when 'person' then '/leads/contacts/' || ids[1]
      when 'deal' then '/leads/pipeline/' || ids[1]
      else '/outreach/unibox?thread=' || ids[1] end;
  else
    v_link := '/app/' || v_slug || case p_kind
      when 'company' then '/leads/companies?owner=me'
      when 'person' then '/leads/contacts?owner=me'
      when 'deal' then '/leads/pipeline?owner=me'
      else '/outreach/unibox?view=mine' end;
  end if;
  perform public.notify(ws, 'assigned',
    left(public.member_name(me) || ' assigned you ' || case when n = 1 then coalesce(nullif(btrim(v_name), ''), 'a ' || v_noun) else n::text || ' ' || v_noun end, 200),
    null, v_link, 'user', p_owner);
end;
$$;

-- Owner for companies, people, deals or conversations ('company', 'person', 'deal', 'thread'). owner_in null takes
-- the owner off. Returns { changed, total }.
create function public.set_record_owner(ws uuid, kind text, ids uuid[] default null, owner_in uuid default null,
  f jsonb default null, q text default null, match_all boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[];
  v_changed uuid[];
  tbl text;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can change owners.' using errcode = '42501';
  end if;
  if owner_in is not null and not exists (select 1 from public.team_members t where t.user_id = owner_in) then
    raise exception 'The owner must be someone on the team.' using errcode = '22023';
  end if;
  if ids is null and not coalesce(match_all, false) then
    raise exception 'Pick what to change.' using errcode = '22023';
  end if;
  v_ids := public.lead_marks_targets(ws, kind, ids, f, q, match_all);
  tbl := case kind when 'company' then 'companies' when 'person' then 'contacts' when 'deal' then 'deals' else 'outreach_threads' end;
  execute format('with u as (update public.%I x set assignee = $1 where x.workspace_id = $2 and x.id = any ($3) and x.assignee is distinct from $1 returning x.id)
                  select coalesce(array_agg(u.id), ''{}'') from u', tbl)
    using owner_in, ws, v_ids into v_changed;
  perform public.notify_assigned(ws, kind, v_changed, owner_in);
  return jsonb_build_object('changed', cardinality(v_changed), 'total', cardinality(v_ids));
end;
$$;

-- Lead status by hand, for companies or people. A hand-picked status stays until a person changes it.
create function public.set_lead_status(ws uuid, kind text, status_in text, ids uuid[] default null,
  f jsonb default null, q text default null, match_all boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[];
  n integer;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can change lead status.' using errcode = '42501';
  end if;
  if kind not in ('company', 'person') then
    raise exception 'Lead status is for companies and people.' using errcode = '22023';
  end if;
  if status_in is null or status_in not in ('new', 'contacted', 'replied', 'meeting', 'customer', 'not_a_fit') then
    raise exception 'Unknown lead status.' using errcode = '22023';
  end if;
  if ids is null and not coalesce(match_all, false) then
    raise exception 'Pick what to change.' using errcode = '22023';
  end if;
  v_ids := public.lead_marks_targets(ws, kind, ids, f, q, match_all);
  if kind = 'company' then
    update public.companies c set lead_status = status_in, lead_status_manual = true, lead_status_at = now()
    where c.workspace_id = ws and c.id = any (v_ids) and (c.lead_status is distinct from status_in or not c.lead_status_manual);
  else
    update public.contacts c set lead_status = status_in, lead_status_manual = true, lead_status_at = now()
    where c.workspace_id = ws and c.id = any (v_ids) and (c.lead_status is distinct from status_in or not c.lead_status_manual);
  end if;
  get diagnostics n = row_count;
  return jsonb_build_object('changed', n, 'total', cardinality(v_ids));
end;
$$;

-- Adds (or with add_in false, takes off) tags on companies or people. Returns { changed, total }.
create function public.tag_records(ws uuid, kind text, tag_ids uuid[], add_in boolean default true, ids uuid[] default null,
  f jsonb default null, q text default null, match_all boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[];
  v_tags uuid[];
  n integer;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can tag.' using errcode = '42501';
  end if;
  if kind not in ('company', 'person') then
    raise exception 'Tags are for companies and people.' using errcode = '22023';
  end if;
  v_tags := array(select t.id from public.tags t where t.workspace_id = ws and t.id = any (tag_ids[1:50]));
  if cardinality(v_tags) = 0 then
    raise exception 'Pick a tag.' using errcode = '22023';
  end if;
  if ids is null and not coalesce(match_all, false) then
    raise exception 'Pick what to tag.' using errcode = '22023';
  end if;
  v_ids := public.lead_marks_targets(ws, kind, ids, f, q, match_all);
  if kind = 'company' and coalesce(add_in, true) then
    insert into public.company_tags (company_id, tag_id, workspace_id, added_by)
    select c, t, ws, (select auth.uid()) from unnest(v_ids) c, unnest(v_tags) t
    on conflict do nothing;
  elsif kind = 'company' then
    delete from public.company_tags x where x.workspace_id = ws and x.company_id = any (v_ids) and x.tag_id = any (v_tags);
  elsif coalesce(add_in, true) then
    insert into public.contact_tags (contact_id, tag_id, workspace_id, added_by)
    select c, t, ws, (select auth.uid()) from unnest(v_ids) c, unnest(v_tags) t
    on conflict do nothing;
  else
    delete from public.contact_tags x where x.workspace_id = ws and x.contact_id = any (v_ids) and x.tag_id = any (v_tags);
  end if;
  get diagnostics n = row_count;
  return jsonb_build_object('changed', n, 'total', cardinality(v_ids));
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Suggested lead status
-- ---------------------------------------------------------------------------

-- Moves a person (and their company, or the company given) forward to Contacted or Replied, only from New (or
-- Contacted, for Replied), and never when a person picked the status.
create function public.suggest_lead_status(ws uuid, contact uuid, company uuid, status_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_from text[] := case status_in when 'contacted' then array['new'] when 'replied' then array['new', 'contacted'] end;
  v_company uuid := company;
begin
  if ws is null or v_from is null then
    return;
  end if;
  if contact is not null then
    update public.contacts p set lead_status = status_in, lead_status_at = now()
    where p.id = contact and p.workspace_id = ws and not p.lead_status_manual and p.lead_status = any (v_from);
    if v_company is null then
      select p.company_id into v_company from public.contacts p where p.id = contact and p.workspace_id = ws;
    end if;
  end if;
  if v_company is not null then
    update public.companies c set lead_status = status_in, lead_status_at = now()
    where c.id = v_company and c.workspace_id = ws and not c.lead_status_manual and c.lead_status = any (v_from);
  end if;
end;
$$;

-- The same emails that move Last contacted (outreach_message_contact_at, 20261226400000): ours once sent, a reply.
create function public.lead_status_from_messages()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.contact_id is null then
    return null;
  end if;
  if new.direction = 'out' and new.status = 'sent' and new.kind in ('campaign', 'subsequence', 'reply') then
    perform public.suggest_lead_status(new.workspace_id, new.contact_id, null, 'contacted');
  elsif new.direction = 'in' and new.kind = 'reply' then
    perform public.suggest_lead_status(new.workspace_id, new.contact_id, null, 'replied');
  end if;
  return null;
end;
$$;
create trigger lead_status_from_messages after insert or update of status, kind, contact_id on public.outreach_messages
  for each row execute function public.lead_status_from_messages();

create function public.lead_status_from_items()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.replied_at is not null then
    perform public.suggest_lead_status(new.workspace_id, new.contact_id, new.company_id, 'replied');
  elsif new.emailed_at is not null then
    perform public.suggest_lead_status(new.workspace_id, new.contact_id, new.company_id, 'contacted');
  end if;
  return null;
end;
$$;
create trigger lead_status_from_items after insert or update of emailed_at, replied_at on public.outreach_items
  for each row when (new.emailed_at is not null or new.replied_at is not null)
  execute function public.lead_status_from_items();

-- What already happened: people emailed are Contacted, people who replied Replied (and their companies).
update public.contacts p set lead_status = 'replied', lead_status_at = now()
where exists (select 1 from public.outreach_messages m where m.contact_id = p.id and m.direction = 'in' and m.kind = 'reply')
   or exists (select 1 from public.outreach_items i where i.contact_id = p.id and i.replied_at is not null);
update public.contacts p set lead_status = 'contacted', lead_status_at = now()
where p.lead_status = 'new'
  and (exists (select 1 from public.outreach_messages m where m.contact_id = p.id and m.direction = 'out' and m.status = 'sent' and m.kind in ('campaign', 'subsequence', 'reply'))
    or exists (select 1 from public.outreach_items i where i.contact_id = p.id and i.emailed_at is not null));
update public.companies c set lead_status = 'replied', lead_status_at = now()
where exists (select 1 from public.contacts p where p.company_id = c.id and p.lead_status = 'replied')
   or exists (select 1 from public.outreach_items i where i.company_id = c.id and i.replied_at is not null);
update public.companies c set lead_status = 'contacted', lead_status_at = now()
where c.lead_status = 'new'
  and (exists (select 1 from public.contacts p where p.company_id = c.id and p.lead_status = 'contacted')
    or exists (select 1 from public.outreach_items i where i.company_id = c.id and i.emailed_at is not null));

-- History from here on (not for the backfill above).
create trigger lead_marks_history after update of assignee, lead_status on public.companies for each row execute function public.lead_marks_history();
create trigger lead_marks_history after update of assignee, lead_status on public.contacts for each row execute function public.lead_marks_history();
create trigger lead_marks_history after update of assignee on public.deals for each row execute function public.lead_marks_history();

-- ---------------------------------------------------------------------------
-- 7. Filters (patched as they stand)
-- ---------------------------------------------------------------------------

do $$
declare
  p record;
  def text;
begin
  for p in
    select * from (values
      ('public.companies_matching(uuid, jsonb)',
        E'      and public.contacted_matches(c.last_contacted_at, v_f ->> ''contacted'')\n',
        E'      and public.contacted_matches(c.last_contacted_at, v_f ->> ''contacted'')\n      and public.lead_marks_match(v_f, c.assignee, c.lead_status, ''company'', c.id)\n'),
      ('public.contact_search(uuid, text, text, jsonb, integer, jsonb, integer, text)',
        E'        and public.contacted_matches(p.last_contacted_at, v_contacted)\n',
        E'        and public.contacted_matches(p.last_contacted_at, v_contacted)\n        and public.lead_marks_match(v_f, p.assignee, p.lead_status, ''person'', p.id)\n'),
      ('public.contact_filter_counts(uuid, text, jsonb)',
        E'      and public.contacted_matches(p.last_contacted_at, v_contacted)\n',
        E'      and public.contacted_matches(p.last_contacted_at, v_contacted)\n      and public.lead_marks_match(v_f, p.assignee, p.lead_status, ''person'', p.id)\n')
    ) as x(fn, from_text, to_text)
  loop
    def := pg_catalog.pg_get_functiondef(p.fn::regprocedure);
    if position('lead_marks_match' in def) > 0 then
      continue;
    end if;
    if position(p.from_text in def) = 0 then
      raise exception '% no longer reads as expected; update this migration.', p.fn;
    end if;
    execute replace(def, p.from_text, p.to_text);
  end loop;
end;
$$;

-- The pipeline: an owner filter (me, none or a teammate's id) and each deal's owner.
drop function public.pipeline_board(uuid, integer, integer, text);
create function public.pipeline_board(ws uuid, per_stage integer default 50, closed_days integer default 90, expand text default null, owner_f text default null)
returns table (id uuid, title text, stage text, value_cents bigint, currency text, company_id uuid, company_name text, next_step text, created_at timestamptz, updated_at timestamptz, assignee uuid)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_per integer := greatest(1, least(coalesce(per_stage, 50), 500));
  v_days integer := greatest(1, least(coalesce(closed_days, 90), 3650));
  v_f jsonb := jsonb_build_object('owner', coalesce(owner_f, ''));
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select d.id, d.title, d.stage::text, d.value_cents, d.currency, d.company_id, c.name, d.next_step, d.created_at, d.updated_at, d.assignee
    from (
      select x.*, row_number() over (partition by x.stage order by x.updated_at desc, x.id desc) as rn
      from public.deals x
      where x.workspace_id = ws
        and (x.stage::text not in ('won', 'lost') or coalesce(x.closed_at, x.updated_at) >= now() - make_interval(days => v_days))
        and public.lead_marks_match(v_f, x.assignee, null, 'deal', x.id)
    ) d
    left join public.companies c on c.id = d.company_id and c.workspace_id = ws
    where d.rn <= case when d.stage::text = expand then 2000 else v_per end
    order by d.stage, d.updated_at desc, d.id desc;
end;
$$;

drop function public.pipeline_totals(uuid, integer);
create function public.pipeline_totals(ws uuid, closed_days integer default 90, owner_f text default null)
returns table (stage text, currency text, deals bigint, value_cents numeric)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_days integer := greatest(1, least(coalesce(closed_days, 90), 3650));
  v_f jsonb := jsonb_build_object('owner', coalesce(owner_f, ''));
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select x.stage::text, x.currency, count(*), coalesce(sum(x.value_cents), 0)::numeric
    from public.deals x
    where x.workspace_id = ws
      and (x.stage::text not in ('won', 'lost') or coalesce(x.closed_at, x.updated_at) >= now() - make_interval(days => v_days))
      and public.lead_marks_match(v_f, x.assignee, null, 'deal', x.id)
    group by x.stage, x.currency;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Campaigns skip Not a fit
-- ---------------------------------------------------------------------------

alter table public.outreach_items drop constraint if exists outreach_items_held_reason_check;
alter table public.outreach_items add constraint outreach_items_held_reason_check check (held_reason is null or held_reason in ('company_removed', 'not_a_fit'));

-- Whether a person (or the company given) is marked Not a fit.
create function public.lead_not_a_fit(contact uuid, company uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.contacts p where p.id = contact and p.lead_status = 'not_a_fit')
      or exists (select 1 from public.companies c where c.lead_status = 'not_a_fit'
                 and (c.id = company or c.id = (select p.company_id from public.contacts p where p.id = contact)))
$$;

-- Holds (and lets go) everyone queued or mid-sequence when they or their company are marked Not a fit (or not).
create function public.outreach_items_follow_not_a_fit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.lead_status = 'not_a_fit' then
    update public.outreach_items i set held_reason = 'not_a_fit', updated_at = now()
    where i.workspace_id = new.workspace_id and i.status in ('queued', 'emailed') and i.held_reason is null
      and (case when tg_table_name = 'contacts' then i.contact_id = new.id
                else i.company_id = new.id or exists (select 1 from public.contacts c where c.id = i.contact_id and c.company_id = new.id) end);
  elsif old.lead_status = 'not_a_fit' then
    update public.outreach_items i set held_reason = null, updated_at = now()
    where i.workspace_id = new.workspace_id and i.held_reason = 'not_a_fit'
      and (case when tg_table_name = 'contacts' then i.contact_id = new.id
                else i.company_id = new.id or exists (select 1 from public.contacts c where c.id = i.contact_id and c.company_id = new.id) end)
      and not public.lead_not_a_fit(i.contact_id, i.company_id);
  end if;
  return null;
end;
$$;
create trigger outreach_items_follow_not_a_fit after update of lead_status on public.companies
  for each row when (new.lead_status is distinct from old.lead_status and 'not_a_fit' in (new.lead_status, old.lead_status))
  execute function public.outreach_items_follow_not_a_fit();
create trigger outreach_items_follow_not_a_fit after update of lead_status on public.contacts
  for each row when (new.lead_status is distinct from old.lead_status and 'not_a_fit' in (new.lead_status, old.lead_status))
  execute function public.outreach_items_follow_not_a_fit();

-- A restored company lets its people go on unless they're Not a fit (outreach_items_follow_company_removal, patched).
do $$
declare
  def text;
  from_text constant text := E'update public.outreach_items i set held_reason = null, updated_at = now()\n    where i.workspace_id = new.workspace_id and i.held_reason = ''company_removed''';
  to_text constant text := E'update public.outreach_items i set held_reason = case when public.lead_not_a_fit(i.contact_id, i.company_id) then ''not_a_fit'' end, updated_at = now()\n    where i.workspace_id = new.workspace_id and i.held_reason = ''company_removed''';
begin
  def := pg_catalog.pg_get_functiondef('public.outreach_items_follow_company_removal()'::regprocedure);
  if position('lead_not_a_fit' in def) > 0 then
    return;
  end if;
  if position(from_text in def) = 0 then
    raise exception 'outreach_items_follow_company_removal() no longer reads as expected; update this migration.';
  end if;
  execute replace(def, from_text, to_text);
end;
$$;

-- Enrolment leaves Not a fit out and says how many (add_outreach_people, patched as it stands: 20261226501300).
do $$
declare
  def text;
  p record;
begin
  def := pg_catalog.pg_get_functiondef('public.add_outreach_people(uuid, jsonb, boolean)'::regprocedure);
  if position('not_a_fit' in def) > 0 then
    return;
  end if;
  for p in
    select * from (values
      (E'  removed_n integer;\n', E'  removed_n integer;\n  unfit_n integer;\n'),
      ('select count(*), count(*) filter (where co.removed_at is not null) into want, removed_n',
       'select count(*), count(*) filter (where co.removed_at is not null),'
       || ' count(*) filter (where co.removed_at is null and (c.lead_status = ''not_a_fit'' or co.lead_status is not distinct from ''not_a_fit''))'
       || ' into want, removed_n, unfit_n'),
      (E'      and co.removed_at is null\n', E'      and co.removed_at is null\n      and c.lead_status <> ''not_a_fit''\n      and co.lead_status is distinct from ''not_a_fit''\n'),
      ('|| case when removed_n > 0 then jsonb_build_object(''company_removed'', removed_n) else ''{}''::jsonb end;',
       '|| case when removed_n > 0 then jsonb_build_object(''company_removed'', removed_n) else ''{}''::jsonb end'
       || E'\n    || case when unfit_n > 0 then jsonb_build_object(''not_a_fit'', unfit_n) else ''{}''::jsonb end;')
    ) as x(from_text, to_text)
  loop
    if position(p.from_text in def) = 0 then
      raise exception 'add_outreach_people() no longer reads as expected (%); update this migration.', p.from_text;
    end if;
    def := replace(def, p.from_text, p.to_text);
  end loop;
  execute def;
end;
$$;

-- The campaign's numbers say how many are held as Not a fit (outreach_campaign_analytics, patched as it stands).
do $$
declare
  def text;
  anchor text := '''company_removed'', (select count(*) from items where held_reason = ''company_removed''),';
begin
  def := pg_catalog.pg_get_functiondef('public.outreach_campaign_analytics(uuid)'::regprocedure);
  if position('''not_a_fit''' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'outreach_campaign_analytics() no longer reads as expected; update this migration.';
  end if;
  def := replace(def, anchor, anchor || E'\n      ''not_a_fit'', (select count(*) from items where held_reason = ''not_a_fit''),');
  execute def;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. The Trash: tags
-- ---------------------------------------------------------------------------

alter table public.trash_items drop constraint if exists trash_items_kind_check;
alter table public.trash_items add constraint trash_items_kind_check check (kind in ('company', 'person', 'deal', 'list', 'journey', 'journey_step', 'page', 'form_response', 'content', 'note', 'ad_draft', 'experiment', 'feedback', 'offer', 'task', 'interaction', 'tag'));

do $$
declare
  p record;
  def text;
begin
  for p in
    select * from (values
      ('public.trash_table(text)', E'    when ''interaction'' then ''public.activities''::regclass\n',
        E'    when ''interaction'' then ''public.activities''::regclass\n    when ''tag'' then ''public.tags''::regclass\n'),
      ('public.trash_noun(text, integer)', E'    else ''items''\n',
        E'    when ''tag'' then case when n = 1 then ''tag'' else ''tags'' end\n    else ''items''\n')
    ) as x(fn, from_text, to_text)
  loop
    def := pg_catalog.pg_get_functiondef(p.fn::regprocedure);
    if position('''tag''' in def) > 0 then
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
-- 10. Merges keep tags and an owner
-- ---------------------------------------------------------------------------

do $$
declare
  p record;
  def text;
begin
  for p in
    select * from (values
      ('public.merge_companies(uuid, uuid[])', '  -- The rest go with the deleted companies.' || E'\n',
        E'  insert into public.company_tags (company_id, tag_id, workspace_id, added_by, added_at)\n'
        || E'  select keep, t.tag_id, t.workspace_id, t.added_by, min(t.added_at) from public.company_tags t where t.company_id = any (ids)\n'
        || E'  group by t.tag_id, t.workspace_id, t.added_by on conflict do nothing;\n'
        || E'  update public.companies kc set assignee = (select mo.assignee from public.companies mo where mo.id = any (ids) and mo.assignee is not null order by mo.created_at limit 1)\n'
        || E'  where kc.id = keep and kc.assignee is null;\n'
        || '  -- The rest go with the deleted companies.' || E'\n'),
      ('public.merge_contacts(uuid, uuid[])', '  -- Conversations, signals and website visits follow the person too.' || E'\n',
        E'  insert into public.contact_tags (contact_id, tag_id, workspace_id, added_by, added_at)\n'
        || E'  select keep, t.tag_id, t.workspace_id, t.added_by, min(t.added_at) from public.contact_tags t where t.contact_id = any (ids)\n'
        || E'  group by t.tag_id, t.workspace_id, t.added_by on conflict do nothing;\n'
        || E'  update public.contacts kc set assignee = (select mo.assignee from public.contacts mo where mo.id = any (ids) and mo.assignee is not null order by mo.created_at limit 1)\n'
        || E'  where kc.id = keep and kc.assignee is null;\n'
        || '  -- Conversations, signals and website visits follow the person too.' || E'\n')
    ) as x(fn, from_text, to_text)
  loop
    def := pg_catalog.pg_get_functiondef(p.fn::regprocedure);
    if position('_tags' in def) > 0 then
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
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.member_name(uuid) from public, anon;
revoke all on function public.lead_status_label(text) from public, anon;
revoke all on function public.lead_marks_guard() from public, anon, authenticated;
revoke all on function public.lead_marks_history() from public, anon, authenticated;
revoke all on function public.create_tag(uuid, text, text) from public, anon;
revoke all on function public.update_tag(uuid, text, text) from public, anon;
revoke all on function public.uuid_list(text) from public, anon;
revoke all on function public.lead_marks_match(jsonb, uuid, text, text, uuid) from public, anon;
revoke all on function public.lead_marks_targets(uuid, text, uuid[], jsonb, text, boolean) from public, anon, authenticated;
revoke all on function public.notify_assigned(uuid, text, uuid[], uuid) from public, anon, authenticated;
revoke all on function public.set_record_owner(uuid, text, uuid[], uuid, jsonb, text, boolean) from public, anon;
revoke all on function public.set_lead_status(uuid, text, text, uuid[], jsonb, text, boolean) from public, anon;
revoke all on function public.tag_records(uuid, text, uuid[], boolean, uuid[], jsonb, text, boolean) from public, anon;
revoke all on function public.suggest_lead_status(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.lead_status_from_messages() from public, anon, authenticated;
revoke all on function public.lead_status_from_items() from public, anon, authenticated;
revoke all on function public.lead_not_a_fit(uuid, uuid) from public, anon, authenticated;
revoke all on function public.outreach_items_follow_not_a_fit() from public, anon, authenticated;
revoke all on function public.pipeline_board(uuid, integer, integer, text, text) from public, anon;
revoke all on function public.pipeline_totals(uuid, integer, text) from public, anon;
grant execute on function public.member_name(uuid), public.lead_status_label(text), public.create_tag(uuid, text, text),
  public.update_tag(uuid, text, text), public.uuid_list(text), public.lead_marks_match(jsonb, uuid, text, text, uuid),
  public.set_record_owner(uuid, text, uuid[], uuid, jsonb, text, boolean), public.set_lead_status(uuid, text, text, uuid[], jsonb, text, boolean),
  public.tag_records(uuid, text, uuid[], boolean, uuid[], jsonb, text, boolean),
  public.pipeline_board(uuid, integer, integer, text, text), public.pipeline_totals(uuid, integer, text) to authenticated, service_role;
grant execute on function public.lead_marks_targets(uuid, text, uuid[], jsonb, text, boolean), public.notify_assigned(uuid, text, uuid[], uuid),
  public.suggest_lead_status(uuid, uuid, uuid, text), public.lead_not_a_fit(uuid, uuid) to service_role;
