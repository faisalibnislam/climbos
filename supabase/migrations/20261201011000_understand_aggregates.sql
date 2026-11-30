-- Understand pages (Experiments, Customer insights): read totals in SQL
-- instead of downloading rows the API caps at 1,000.
--
--  1. experiment_totals(exp): one row per version of an experiment, summed
--     over every recorded day. The verdict reads this, so it can't lose the
--     oldest days the way a row download past 1,000 rows did.
--  2. experiment_unit_totals(ws): units per experiment and version for a
--     workspace (the list page's progress bars).
--  3. feedback_snapshots: the Customer insights analysis (themes, sentiment,
--     rising topics) saved as one row per workspace, so the page reads one
--     row instead of re-analysing up to 5,000 pieces of feedback on every
--     view. It is rebuilt after every feedback write; a trigger marks it
--     stale when feedback changes some other way (a Livoform import in the
--     worker, a playbook), and the page rebuilds a stale or day-old one.
--
-- Both functions are SECURITY INVOKER: row-level security on
-- experiment_results decides what each caller sees. No policy changes on
-- existing tables.

-- ---------------------------------------------------------------------------
-- 1 and 2. Experiment totals
-- ---------------------------------------------------------------------------

create function public.experiment_totals(exp uuid)
returns table (variation_key text, units bigint, conversions numeric, sum numeric, sum_squares numeric, days integer)
language sql stable security invoker set search_path = ''
as $$
  select r.variation_key, sum(r.units)::bigint, sum(r.conversions), sum(r.sum), sum(r.sum_squares), count(distinct r.day)::integer
  from public.experiment_results r
  where r.experiment_id = exp
  group by r.variation_key
  order by r.variation_key
$$;

create function public.experiment_unit_totals(ws uuid)
returns table (experiment_id uuid, variation_key text, units bigint)
language sql stable security invoker set search_path = ''
as $$
  select r.experiment_id, r.variation_key, sum(r.units)::bigint
  from public.experiment_results r
  where r.workspace_id = ws
  group by r.experiment_id, r.variation_key
  order by r.experiment_id, r.variation_key
$$;

revoke all on function public.experiment_totals(uuid), public.experiment_unit_totals(uuid) from public, anon;
grant execute on function public.experiment_totals(uuid), public.experiment_unit_totals(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Feedback analysis snapshot
-- ---------------------------------------------------------------------------

create table public.feedback_snapshots (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  computed_at timestamptz not null default now(),
  -- Feedback changed after computed_at and the snapshot hasn't been rebuilt yet.
  stale boolean not null default false,
  stale_since timestamptz,
  -- How many pieces of feedback the analysis read (at most 5,000, newest first).
  rows integer not null check (rows >= 0),
  -- sha256 of the analysed feedback ids, so an AI summary is shown only for the same feedback.
  fingerprint text check (fingerprint is null or char_length(fingerprint) <= 64),
  -- { from, to, sentiment, bySentiment, themes, trend, rising }; see apps/web/src/lib/feedback-snapshot.ts.
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 2000000),
  computed_by uuid references auth.users (id)
);

alter table public.feedback_snapshots enable row level security;

create policy feedback_snapshots_select on public.feedback_snapshots for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy feedback_snapshots_insert on public.feedback_snapshots for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy feedback_snapshots_update on public.feedback_snapshots for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

-- Stamps who rebuilt it; a rebuild clears the stale flag.
create function public.feedback_snapshots_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.workspace_id <> old.workspace_id then
    raise exception 'A snapshot can''t move between workspaces.' using errcode = '23514';
  end if;
  new.computed_by := auth.uid();
  if not new.stale then
    new.stale_since := null;
  end if;
  return new;
end;
$$;
create trigger feedback_snapshots_guard before insert or update on public.feedback_snapshots
  for each row execute function public.feedback_snapshots_guard();

-- Marks the workspace's snapshot stale when feedback that the analysis reads
-- changes. Writing sentiment and themes back (set_feedback_analysis) doesn't.
create function public.feedback_mark_snapshot_stale()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.feedback_snapshots s
     set stale = true, stale_since = now()
   where s.workspace_id = coalesce(new.workspace_id, old.workspace_id) and not s.stale;
  return null;
end;
$$;
create trigger feedback_mark_snapshot_stale after insert or delete or update of source, rating, text, created_at on public.feedback
  for each row execute function public.feedback_mark_snapshot_stale();

revoke all on public.feedback_snapshots from anon, authenticated;
revoke all on function public.feedback_snapshots_guard(), public.feedback_mark_snapshot_stale() from public, anon, authenticated;
grant all on public.feedback_snapshots to service_role;
grant execute on function public.feedback_snapshots_guard(), public.feedback_mark_snapshot_stale() to service_role;

grant select on public.feedback_snapshots to authenticated;
grant insert (workspace_id, computed_at, stale, rows, fingerprint, data) on public.feedback_snapshots to authenticated;
-- workspace_id too, because an upsert sets every column it sends (the guard stops a move).
grant update (workspace_id, computed_at, stale, rows, fingerprint, data) on public.feedback_snapshots to authenticated;
