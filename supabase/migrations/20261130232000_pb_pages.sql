-- Make it happen: the landing page playbooks (packages/runs/src/recipes/pages.ts).
--
-- A run never edits a live page. It saves a new draft (landing_pages.data)
-- through save_playbook_page_draft(), which keeps the draft it replaced in
-- playbook_page_drafts, and then asks to publish through request_page_publish()
-- as before. The run records a 'page_draft' item; "Undo this run" puts the old
-- draft back, unless the page was edited since or the new version went live.
--
-- Undo for page drafts is a trigger on playbook_run_items, so undo_playbook_run()
-- itself doesn't change: its loop marks the item undone and the trigger does
-- the work (or marks it kept, with a note). The money playbooks need nothing
-- here: store access is read-only and their output is a fix brief.

-- ---------------------------------------------------------------------------
-- 1. The new item kind
-- ---------------------------------------------------------------------------

-- Extended in place, like 20261130230000_pb_journeys.sql: the constraint is
-- read, so kinds other migrations added are kept.
do $$
declare
  extra text[] := array['page_draft'];
  kinds text[];
  def text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c
  where c.conname = 'playbook_run_items_kind_check' and c.conrelid = 'public.playbook_run_items'::regclass;
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(extra)
  ) x
  where k <> '';
  if cardinality(kinds) < 13 then
    raise exception 'playbook_run_items_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.playbook_run_items drop constraint playbook_run_items_kind_check;
  execute format('alter table public.playbook_run_items add constraint playbook_run_items_kind_check check (kind = any (%L::text[]))', kinds);
end $$;

-- ---------------------------------------------------------------------------
-- 2. The drafts a run replaced
-- ---------------------------------------------------------------------------

create table public.playbook_page_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  run_id uuid not null references public.playbook_runs (id) on delete cascade,
  page_id uuid not null references public.landing_pages (id) on delete cascade,
  previous_data jsonb not null check (jsonb_typeof(previous_data) = 'object' and octet_length(previous_data::text) <= 500000),
  -- SHA-256 of the draft the run saved: undo only restores when the page still has it.
  new_data_hash text not null check (new_data_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index playbook_page_drafts_run_idx on public.playbook_page_drafts (run_id);
create index playbook_page_drafts_page_idx on public.playbook_page_drafts (page_id);

alter table public.playbook_page_drafts enable row level security;
create policy playbook_page_drafts_read on public.playbook_page_drafts for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on table public.playbook_page_drafts from anon, authenticated;
grant select on table public.playbook_page_drafts to authenticated;
grant all on table public.playbook_page_drafts to service_role;

create function public.page_data_hash(d jsonb)
returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(d::text, 'UTF8')), 'hex')
$$;

-- ---------------------------------------------------------------------------
-- 3. Saving a new draft (the worker calls this as the person who started the run)
-- ---------------------------------------------------------------------------

create function public.save_playbook_page_draft(run uuid, page uuid, new_data jsonb)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r public.playbook_runs;
  p public.landing_pages;
  d uuid;
begin
  select * into r from public.playbook_runs where id = run;
  if r.id is null or not public.is_workspace_member(r.workspace_id) then
    raise exception 'Run not found.' using errcode = 'P0002';
  end if;
  if r.status <> 'running' or r.started_by is distinct from (select auth.uid()) then
    raise exception 'Only the running playbook can save this draft.' using errcode = '42501';
  end if;
  if not public.can_edit_workspace(r.workspace_id) then
    raise exception 'Only owners and editors can change pages.' using errcode = '42501';
  end if;
  select * into p from public.landing_pages where id = page and workspace_id = r.workspace_id for update;
  if p.id is null then
    raise exception 'Page not found.' using errcode = 'P0002';
  end if;
  if new_data is null or jsonb_typeof(new_data) <> 'object' or jsonb_typeof(new_data -> 'content') <> 'array'
     or jsonb_typeof(new_data -> 'root') <> 'object' or octet_length(new_data::text) > 500000 then
    raise exception 'That page couldn''t be read.' using errcode = '22023';
  end if;
  insert into public.playbook_page_drafts (workspace_id, run_id, page_id, previous_data, new_data_hash)
  values (r.workspace_id, r.id, p.id, p.data, public.page_data_hash(new_data))
  returning id into d;
  -- The guard (landing_pages_guard) expires a publish request that was waiting for the old content.
  update public.landing_pages set data = new_data where id = p.id;
  perform public.write_audit(r.workspace_id, 'page.playbook_draft', 'landing_page', p.id::text, jsonb_build_object('run_id', r.id, 'draft_id', d));
  return d;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Undo: put the old draft back
-- ---------------------------------------------------------------------------

create function public.undo_playbook_page_draft()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  d public.playbook_page_drafts;
  p public.landing_pages;
begin
  select * into d from public.playbook_page_drafts where id::text = new.ref and workspace_id = new.workspace_id;
  if d.id is null then return new; end if;
  select * into p from public.landing_pages where id = d.page_id and workspace_id = d.workspace_id for update;
  if p.id is null then return new; end if; -- the page was deleted: nothing to put back
  if public.page_data_hash(p.data) is distinct from d.new_data_hash then
    new.state := 'kept';
    new.note := 'Kept: the page was edited after the run. Open it to change it back.';
  elsif p.status = 'published' and p.published_data is not distinct from p.data then
    new.state := 'kept';
    new.note := 'Kept: this version is live. Edit the page to change it back.';
  else
    update public.landing_pages set data = d.previous_data where id = p.id;
  end if;
  return new;
end;
$$;

create trigger playbook_run_items_undo_page_draft before update of state on public.playbook_run_items
  for each row when (new.kind = 'page_draft' and old.state = 'made' and new.state = 'undone')
  execute function public.undo_playbook_page_draft();

-- ---------------------------------------------------------------------------
-- 5. Grants
-- ---------------------------------------------------------------------------

revoke all on function public.save_playbook_page_draft(uuid, uuid, jsonb), public.undo_playbook_page_draft(), public.page_data_hash(jsonb) from public, anon, authenticated;
grant execute on function public.save_playbook_page_draft(uuid, uuid, jsonb) to authenticated, service_role;
grant execute on function public.page_data_hash(jsonb), public.undo_playbook_page_draft() to service_role;
