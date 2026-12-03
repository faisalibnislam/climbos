-- "Make it happen" on growth plan items (docs/ux-audit-1.5.md finding 3).
--
-- Runs hang off a recommendation (playbook_runs.recommendation_id), and until now only Ask climbOS made those. A
-- growth plan item (plan_items, from the website check) now gets its own recommendation row when someone presses
-- Make it happen on it, so the whole run flow (plan, Start, Approvals, Undo, weekly repeats) works unchanged:
--
--  1. advisor_recommendations.plan_item_id: the plan item the row stands for (one row per item). Such a row has no
--     question (question_id may now be empty, but a row has one or the other).
--  2. plan_item_recommendation(item, key): the row for the item, made or updated with the playbook the app's mapping
--     chose (packages/runs/src/plan-items.ts). Anyone on the team may call it, like create_playbook_run. The item goes
--     "On the list" (accepted) when it was only suggested.
--  3. One plan item per playbook (plan_advisor_recommendation) stays an Ask climbOS rule: plan items never replace
--     each other or an Ask climbOS recommendation, since several items can share the fix-brief playbook.

-- ---------------------------------------------------------------------------
-- 1. The plan item behind a recommendation
-- ---------------------------------------------------------------------------

alter table public.advisor_recommendations alter column question_id drop not null;
alter table public.advisor_recommendations add column plan_item_id uuid references public.plan_items (id) on delete cascade;
create unique index advisor_recommendations_plan_item_idx on public.advisor_recommendations (plan_item_id) where plan_item_id is not null;
alter table public.advisor_recommendations add constraint advisor_recommendations_source_check
  check (question_id is not null or plan_item_id is not null);

-- ---------------------------------------------------------------------------
-- 2. The recommendation row for a plan item
-- ---------------------------------------------------------------------------

create function public.plan_item_recommendation(item uuid, key_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p public.plan_items;
  r uuid;
  t text;
  st jsonb;
  ev jsonb;
begin
  select * into p from public.plan_items where id = item;
  if p.id is null or not public.is_workspace_member(p.workspace_id) then
    raise exception 'Plan item not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(p.workspace_id) then
    raise exception 'Only people on the team can run playbooks.' using errcode = '42501';
  end if;
  if key_in is null or key_in !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(key_in) > 80 then
    raise exception 'That playbook doesn''t look right.' using errcode = '22023';
  end if;

  t := left(btrim(p.title), 120);
  if char_length(t) < 3 then t := 'Growth plan item'; end if;
  -- Steps: the item's own (one to six), or one that says where it comes from.
  select coalesce(jsonb_agg(left(x.v, 300) order by x.n), '[]'::jsonb) into st
  from (
    select e.value #>> '{}' as v, e.ordinality as n
    from jsonb_array_elements(case when jsonb_typeof(p.steps) = 'array' then p.steps else '[]'::jsonb end) with ordinality e
    where jsonb_typeof(e.value) = 'string' and btrim(e.value #>> '{}') <> ''
    order by e.ordinality limit 6
  ) x;
  if jsonb_array_length(st) = 0 then st := '["Follow the steps in your growth plan."]'::jsonb; end if;
  -- Evidence: what the website check found, as label and detail (at most eight).
  select coalesce(jsonb_agg(jsonb_build_object('label', 'Website check', 'detail', left(coalesce(x.e ->> 'detail', ''), 300)) order by x.n), '[]'::jsonb) into ev
  from (
    select e.value as e, e.ordinality as n
    from jsonb_array_elements(case when jsonb_typeof(p.evidence) = 'array' then p.evidence else '[]'::jsonb end) with ordinality e
    where jsonb_typeof(e.value) = 'object'
    order by e.ordinality limit 8
  ) x;

  select id into r from public.advisor_recommendations where plan_item_id = item for update;
  if r is not null then
    -- Keep the row in step with the item and the current mapping.
    update public.advisor_recommendations
    set playbook_key = key_in, title = t, steps = st, evidence = ev,
      why = case when char_length(btrim(p.why)) >= 3 then left(btrim(p.why), 600) else 'From your growth plan.' end
    where id = r and (playbook_key is distinct from key_in or title <> t or steps <> st);
  else
    insert into public.advisor_recommendations (workspace_id, question_id, plan_item_id, position, title, why, steps, impact, effort, module, playbook_key, evidence, needs_approval, status)
    values (
      p.workspace_id, null, item, 1, t,
      case when char_length(btrim(p.why)) >= 3 then left(btrim(p.why), 600) else 'From your growth plan.' end,
      st,
      case p.confidence when 'high' then 'high' when 'low' then 'low' else 'medium' end,
      case p.effort when 'low' then 'small' when 'high' then 'large' else 'medium' end,
      'plan', key_in, ev, p.needs_approval, 'new'
    )
    returning id into r;
  end if;
  update public.plan_items set status = 'accepted', updated_at = now() where id = item and status = 'suggested';
  return r;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. One plan item per playbook stays an Ask climbOS rule
-- ---------------------------------------------------------------------------

-- Same as in 20261130180000_make_it_happen.sql, but a growth plan item's row neither replaces nor is replaced.
create or replace function public.plan_advisor_recommendation(rec uuid, actor uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.advisor_recommendations;
begin
  select * into r from public.advisor_recommendations where id = rec for update;
  if r.id is null then return; end if;
  update public.advisor_recommendations
  set status = 'planned', status_changed_at = now(), status_changed_by = actor, replaced_by = null
  where id = rec;
  if r.playbook_key is null or r.plan_item_id is not null then return; end if;
  with older as (
    update public.advisor_recommendations o
    set status = 'new', replaced_by = rec, status_changed_at = now(), status_changed_by = actor
    where o.workspace_id = r.workspace_id and o.playbook_key = r.playbook_key and o.id <> rec and o.status = 'planned'
      and o.plan_item_id is null
    returning o.id
  ), runs as (
    update public.playbook_runs p set recommendation_id = rec, updated_at = now()
    from older where p.recommendation_id = older.id
    returning 1
  )
  update public.playbook_schedules s set recommendation_id = rec, updated_at = now()
  from older where s.recommendation_id = older.id;
end;
$$;

revoke all on function public.plan_item_recommendation(uuid, text) from public, anon, authenticated;
grant execute on function public.plan_item_recommendation(uuid, text) to authenticated, service_role;
revoke all on function public.plan_advisor_recommendation(uuid, uuid) from public, anon, authenticated;
grant execute on function public.plan_advisor_recommendation(uuid, uuid) to service_role;
