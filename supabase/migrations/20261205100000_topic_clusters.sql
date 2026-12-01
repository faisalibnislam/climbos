-- Companies grouped by topic, similar companies and look-alikes from the
-- local e5 model (docs/mac-architecture-plan.md stage 2c item 12).
--
-- The Mac that runs the background jobs embeds each company's own words
-- (apps/worker/src/tasks/topics.ts), keeps the vector here as int8 (384
-- bytes), groups the workspace's companies (average linkage on the nearest-
-- neighbour graph) and names each group. Everything syncs to teammates like
-- other rows, so every Mac shows the same groups. Nothing here is written by
-- people except the look-alike settings.

-- ---------------------------------------------------------------------------
-- 1. Vectors, groups, each company's group and the workspace's state
-- ---------------------------------------------------------------------------

create table public.company_embeddings (
  company_id uuid primary key references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- topicTextHash of the text and recipe: unchanged text isn't embedded again.
  text_hash text not null check (char_length(text_hash) between 1 and 40),
  -- The text's language (textLanguage): vectors are centred per language before comparing.
  lang text not null default 'en' check (char_length(lang) between 1 and 8),
  -- e5's unit vector as int8 (x * 127): 384 bytes.
  vector bytea not null check (octet_length(vector) between 64 and 4096),
  embedded_at timestamptz not null default now()
);
create index company_embeddings_workspace_idx on public.company_embeddings (workspace_id, embedded_at desc);
create index company_embeddings_workspace_company_idx on public.company_embeddings (workspace_id, company_id);
-- The jobs page through a workspace's companies in id order (50 pages at 50,000 companies): without this
-- each page sorted the whole workspace.
create index if not exists companies_workspace_id_idx on public.companies (workspace_id, id);

create table public.topic_clusters (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- From the group's terms ("Dental, implants, hygiene"), or Qwen's checked name.
  label text not null check (char_length(label) between 1 and 80),
  label_source text not null default 'terms' check (label_source in ('terms', 'qwen')),
  terms text[] not null default '{}' check (cardinality(terms) <= 12),
  size integer not null default 0 check (size >= 0),
  -- The most typical members: [{ "id": uuid, "name": text }], at most 5.
  examples jsonb not null default '[]' check (jsonb_typeof(examples) = 'array' and jsonb_array_length(examples) <= 5),
  -- Centred int8 centroid and the similarity 90% of members reach (new companies join within it).
  centroid bytea check (centroid is null or octet_length(centroid) between 64 and 4096),
  radius real,
  intent_topic_id uuid references public.intent_topics (id) on delete set null,
  topic_link text check (topic_link is null or topic_link in ('rules', 'e5')),
  built_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index topic_clusters_workspace_idx on public.topic_clusters (workspace_id, size desc);

create table public.company_topics (
  company_id uuid primary key references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  cluster_id uuid references public.topic_clusters (id) on delete set null,
  -- Similarity to the group's centroid (centred vectors).
  fit real,
  -- 'rebuild': placed by the last full grouping; 'nearest': joined the nearest group since.
  assigned text not null default 'rebuild' check (assigned in ('rebuild', 'nearest')),
  -- Highest similarity to the workspace's example customers, and which one (look-alikes).
  lookalike real,
  lookalike_nearest uuid references public.companies (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index company_topics_cluster_idx on public.company_topics (cluster_id);
create index company_topics_workspace_idx on public.company_topics (workspace_id);

create table public.topic_state (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  built_at timestamptz,
  -- Companies with vectors at the last full grouping (a rebuild follows 20% growth or a week).
  built_companies integer not null default 0,
  grouped integer not null default 0,
  clusters integer not null default 0,
  -- Centring means: { "all": [384 numbers], "by": { "de": [...] } } (centreMeans).
  means jsonb not null default '{}' check (jsonb_typeof(means) = 'object'),
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object'),
  -- Why the last run stopped short, in plain words (model not installed, paused on battery…).
  note text check (note is null or char_length(note) <= 300),
  lookalike_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.company_embeddings enable row level security;
alter table public.topic_clusters enable row level security;
alter table public.company_topics enable row level security;
alter table public.topic_state enable row level security;

-- Read by the workspace's members; written only by the jobs (service role).
create policy company_embeddings_select on public.company_embeddings for select to authenticated using (public.is_workspace_member(workspace_id));
create policy topic_clusters_select on public.topic_clusters for select to authenticated using (public.is_workspace_member(workspace_id));
create policy company_topics_select on public.company_topics for select to authenticated using (public.is_workspace_member(workspace_id));
create policy topic_state_select on public.topic_state for select to authenticated using (public.is_workspace_member(workspace_id));

revoke all on public.company_embeddings, public.topic_clusters, public.company_topics, public.topic_state from anon, authenticated;
grant select on public.company_embeddings, public.topic_clusters, public.company_topics, public.topic_state to authenticated;
grant all on public.company_embeddings, public.topic_clusters, public.company_topics, public.topic_state to service_role;

-- ---------------------------------------------------------------------------
-- 2. Look-alike settings: "similar to your customers" in the fit score
-- ---------------------------------------------------------------------------

alter table public.lead_settings
  add column lookalike_on boolean not null default false,
  -- Companies chosen as examples of good customers (won deals count too, see lookalike_seeds()).
  add column lookalike_seeds uuid[] not null default '{}' check (cardinality(lookalike_seeds) <= 200);

-- The workspace's example customers: the chosen ones and the companies of won deals.
create function public.lookalike_seeds(ws uuid)
returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(distinct x.id), '{}') from (
    select unnest(s.lookalike_seeds) as id from public.lead_settings s where s.workspace_id = ws
    union
    select d.company_id from public.deals d where d.workspace_id = ws and d.stage = 'won' and d.company_id is not null
  ) x
  join public.companies c on c.id = x.id and c.workspace_id = ws
  where public.is_workspace_member(ws) or (select auth.uid()) is null;
$$;

-- Switch the factor on or off (editors, like the other score targets).
create function public.save_lookalike_settings(ws uuid, enabled boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can change scoring.' using errcode = '42501';
  end if;
  insert into public.lead_settings (workspace_id, lookalike_on, updated_by)
  values (ws, coalesce(enabled, false), (select auth.uid()))
  on conflict (workspace_id) do update set lookalike_on = excluded.lookalike_on, updated_by = excluded.updated_by;
end;
$$;

-- Mark a company as an example customer, or not.
create function public.set_lookalike_seed(ws uuid, company uuid, chosen boolean)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can change scoring.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.companies c where c.id = company and c.workspace_id = ws) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  insert into public.lead_settings (workspace_id, updated_by) values (ws, (select auth.uid()))
  on conflict (workspace_id) do nothing;
  update public.lead_settings s set
    lookalike_seeds = case
      when coalesce(chosen, false) then (select array_agg(distinct x) from unnest(array_append(s.lookalike_seeds, company)) x)
      else array_remove(s.lookalike_seeds, company) end,
    updated_by = (select auth.uid())
  where s.workspace_id = ws
  returning cardinality(s.lookalike_seeds) into n;
  if n > 200 then
    raise exception 'At most 200 example customers.' using errcode = '22023';
  end if;
  return n;
end;
$$;

revoke all on function public.lookalike_seeds(uuid), public.save_lookalike_settings(uuid, boolean), public.set_lookalike_seed(uuid, uuid, boolean) from public, anon;
grant execute on function public.lookalike_seeds(uuid), public.save_lookalike_settings(uuid, boolean), public.set_lookalike_seed(uuid, uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The Companies filter "topic": a group's id, or "none" for ungrouped
--    companies. Added to companies_matching() as it stands now, not to a copy.
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  patched text;
  anchor constant text := E'where c.workspace_id = ws\n';
  clause constant text := E'where c.workspace_id = ws\n'
    || E'      and (coalesce(v_f ->> ''topic'', '''') = '''' or (v_f ->> ''topic'' = ''none'' and not exists (\n'
    || E'        select 1 from public.company_topics t where t.company_id = c.id and t.cluster_id is not null))\n'
    || E'        or (v_f ->> ''topic'' ~* uuid_re and exists (\n'
    || E'        select 1 from public.company_topics t where t.company_id = c.id and t.cluster_id = (v_f ->> ''topic'')::uuid)))\n';
begin
  def := pg_catalog.pg_get_functiondef('public.companies_matching(uuid, jsonb)'::regprocedure);
  if position('company_topics' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 or position('uuid_re' in def) = 0 or position('v_f' in def) = 0 then
    raise exception 'companies_matching() no longer reads as expected; update this migration.';
  end if;
  -- Only the first "where c.workspace_id = ws" (the function's one query).
  patched := overlay(def placing clause from position(anchor in def) for char_length(anchor));
  execute patched;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Job kind "topic_rebuild" (Regroup now), added to the kinds as they stand
--    (as in 20261130260000_outreach_engine.sql)
-- ---------------------------------------------------------------------------

do $$
declare
  extra text[] := array['topic_rebuild'];
  kinds text[];
  def text;
  patched text;
  k text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c
  where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct x.k order by x.k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(extra)
  ) x
  where x.k <> '';
  if cardinality(kinds) < 16 or not (kinds @> array['funding_search', 'playbook_run', 'rescore_companies']) then
    raise exception 'job_requests_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.job_requests drop constraint job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);

  def := pg_catalog.pg_get_functiondef('public.enqueue_job(uuid, text, jsonb)'::regprocedure);
  foreach k in array extra loop
    if position(quote_literal(k) in def) = 0 then
      patched := regexp_replace(def, '(kind not in \()([^)]*)(\))', '\1\2, ' || quote_literal(k) || '\3');
      if patched = def then
        raise exception 'enqueue_job() no longer lists its kinds as "kind not in (...)"; update this migration.';
      end if;
      def := patched;
    end if;
  end loop;
  execute def;
end;
$$;
