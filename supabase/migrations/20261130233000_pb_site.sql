-- Make it happen: the growth plan's website playbooks and Measure's
-- find-pages-losing-search-clicks (packages/runs/src/recipes/site.ts and
-- measure.ts).
--
--  1. Run item kind page_edit: a climbOS landing page a run changed (broken
--     links fixed, a new title). Before the change the worker keeps the page's
--     draft in playbook_page_backups; "Undo this run" puts it back while the
--     page is unchanged since, and keeps it when the change was already
--     approved and published. This is a trigger on playbook_run_items, so
--     undo_playbook_run() itself is not replaced.
--  2. AI feature playbook_titles: one new page title and description, 1
--     credit, paid from the run's reservation (apps/worker/src/ai.ts).
--
-- The kind and feature checks are extended from what's there, so other
-- migrations' additions are kept whichever runs first.

-- ---------------------------------------------------------------------------
-- 1. page_edit
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  kinds text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
  where c.conname = 'playbook_run_items_kind_check' and c.conrelid = 'public.playbook_run_items'::regclass;
  -- The check reads as a quoted list or as an array literal ('{a,b}'), depending on which migration wrote it last.
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select 'page_edit'
  ) x
  where k <> '';
  if coalesce(cardinality(kinds), 0) < 13 then
    raise exception 'playbook_run_items_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.playbook_run_items drop constraint playbook_run_items_kind_check;
  execute format('alter table public.playbook_run_items add constraint playbook_run_items_kind_check check (kind = any (%L::text[]))', kinds);
end $$;

-- The draft of a landing page before a run changed it. Written and read by the
-- service role only (the worker and the undo trigger).
create table public.playbook_page_backups (
  run_id uuid not null references public.playbook_runs (id) on delete cascade,
  page_id uuid not null references public.landing_pages (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  data jsonb not null,
  seo_title text,
  seo_description text,
  -- landing_page_hash() right after the run's change: undo only while it still matches.
  after_hash text,
  -- The publish request the run made, if any.
  approval_id uuid references public.approvals (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (run_id, page_id)
);
create index playbook_page_backups_page_idx on public.playbook_page_backups (page_id);
alter table public.playbook_page_backups enable row level security;
revoke all on public.playbook_page_backups from public, anon, authenticated;
grant all on public.playbook_page_backups to service_role;

-- "Undo this run" marks each item undone; for a page edit this puts the old
-- draft back first, or marks the item kept with why.
create function public.playbook_page_edit_undo()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  b public.playbook_page_backups;
  p public.landing_pages;
begin
  if new.kind <> 'page_edit' or old.state <> 'made' or new.state <> 'undone' or new.ref !~ '^[0-9a-f-]{36}$' then
    return new;
  end if;
  select * into b from public.playbook_page_backups where run_id = new.run_id and page_id = new.ref::uuid;
  if b.run_id is null then
    return new;
  end if;
  select * into p from public.landing_pages where id = b.page_id and workspace_id = new.workspace_id for update;
  if p.id is null then
    return new;
  end if;
  if b.approval_id is not null and exists (select 1 from public.approvals a where a.id = b.approval_id and a.status = 'approved') then
    new.state := 'kept';
    new.note := 'Already published. Change it back in the page editor if you need to.';
    return new;
  end if;
  if b.after_hash is null or public.landing_page_hash(p) is distinct from b.after_hash then
    new.state := 'kept';
    new.note := 'The page was edited since, so it was left as it is.';
    return new;
  end if;
  -- Changing the content expires a publish request that is still waiting (landing_pages_guard).
  update public.landing_pages set data = b.data, seo_title = b.seo_title, seo_description = b.seo_description where id = p.id;
  delete from public.playbook_page_backups where run_id = b.run_id and page_id = b.page_id;
  return new;
end;
$$;
create trigger playbook_page_edit_undo before update of state on public.playbook_run_items
  for each row execute function public.playbook_page_edit_undo();

-- ---------------------------------------------------------------------------
-- 2. playbook_titles
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  features text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
  where c.conname = 'ai_runs_feature_check' and c.conrelid = 'public.ai_runs'::regclass;
  select array_agg(distinct f order by f) into features
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as f
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select 'playbook_titles'
  ) x
  where f <> '';
  if coalesce(cardinality(features), 0) < 9 then
    raise exception 'ai_runs_feature_check lists fewer features than expected (%); update this migration.', def;
  end if;
  alter table public.ai_runs drop constraint ai_runs_feature_check;
  execute format('alter table public.ai_runs add constraint ai_runs_feature_check check (feature = any (%L::text[]))', features);
end $$;

-- ai_feature_cost() plus playbook_titles (1), keeping every feature already listed.
do $$
declare
  def text := pg_get_functiondef('public.ai_feature_cost(text)'::regprocedure);
  patched text;
begin
  if def ~ 'playbook_titles' then
    return;
  end if;
  patched := replace(def, $q$when 'playbook_draft' then 1$q$, $q$when 'playbook_draft' then 1
    when 'playbook_titles' then 1$q$);
  if patched = def then
    raise exception 'ai_feature_cost() no longer lists playbook_draft as expected; update this migration.';
  end if;
  execute patched;
end $$;

revoke all on function public.playbook_page_edit_undo() from public, anon, authenticated;
grant execute on function public.playbook_page_edit_undo() to service_role;
