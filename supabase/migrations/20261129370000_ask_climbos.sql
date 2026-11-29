-- Ask climbOS: a member describes a business problem and climbOS answers with
-- recommendations built from the workspace's own numbers and the playbook
-- library (packages/plan/src/advisor).
--
-- Two AI features: advisor_ask (a new question, 5 credits) and advisor_refine
-- (answering climbOS's follow-up questions, 1 credit). The answer is checked in
-- code, recorded on its ai_runs row by the server, then saved here with
-- save_advisor_answer, which only accepts a finished, successful advisor run of
-- the same workspace, once.
--
-- Recommendations have a status the member sets: new, planned ("Add to my
-- plan"), done or dismissed. Planned ones show on the Growth plan page.

-- ---------------------------------------------------------------------------
-- AI features
-- ---------------------------------------------------------------------------

alter table public.ai_runs drop constraint ai_runs_feature_check;
alter table public.ai_runs add constraint ai_runs_feature_check
  check (feature in ('plan_explain', 'plan_howto', 'insights_themes', 'strategist_brief', 'advisor_ask', 'advisor_refine'));

create or replace function public.ai_feature_cost(feature text)
returns integer
language sql immutable set search_path = ''
as $$
  select case feature
    when 'plan_explain' then 2
    when 'plan_howto' then 2
    when 'insights_themes' then 1
    when 'strategist_brief' then 3
    when 'advisor_ask' then 5
    when 'advisor_refine' then 1
  end
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.advisor_questions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  asked_by uuid references auth.users (id) on delete set null,
  -- The earlier question this one refines (answers to climbOS's follow-up questions).
  parent_id uuid references public.advisor_questions (id) on delete cascade,
  question text not null check (char_length(question) between 3 and 1000),
  stage text check (stage is null or stage in ('traffic', 'conversion', 'retention', 'pricing', 'pipeline', 'reputation')),
  -- Up to two short questions climbOS asks back when the data can't answer them.
  follow_ups jsonb not null default '[]' check (jsonb_typeof(follow_ups) = 'array' and jsonb_array_length(follow_ups) <= 2),
  -- The member's answers to the parent's follow-ups, when refining.
  answers jsonb not null default '[]' check (jsonb_typeof(answers) = 'array' and jsonb_array_length(answers) <= 2),
  ai_run_id uuid unique references public.ai_runs (id) on delete set null,
  created_at timestamptz not null default now()
);
create index advisor_questions_workspace_idx on public.advisor_questions (workspace_id, created_at desc);
create index advisor_questions_parent_idx on public.advisor_questions (parent_id);

create table public.advisor_recommendations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  question_id uuid not null references public.advisor_questions (id) on delete cascade,
  position integer not null check (position between 1 and 5),
  title text not null check (char_length(title) between 3 and 120),
  why text not null check (char_length(why) between 3 and 600),
  steps jsonb not null check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) between 1 and 6),
  impact text not null check (impact in ('high', 'medium', 'low')),
  effort text not null check (effort in ('small', 'medium', 'large')),
  module text not null check (module ~ '^[a-z]{2,20}$'),
  playbook_key text check (playbook_key is null or playbook_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  -- What the recommendation rests on: [{ "label": …, "detail": … }], copied from code-built facts.
  evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) <= 8),
  needs_approval boolean not null default false,
  status text not null default 'new' check (status in ('new', 'planned', 'done', 'dismissed')),
  status_changed_at timestamptz,
  status_changed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (question_id, position)
);
create index advisor_recommendations_workspace_idx on public.advisor_recommendations (workspace_id, status, created_at desc);

alter table public.advisor_questions enable row level security;
alter table public.advisor_recommendations enable row level security;
revoke all on table public.advisor_questions, public.advisor_recommendations from anon, authenticated;
grant select on table public.advisor_questions, public.advisor_recommendations to authenticated;

create policy advisor_questions_read on public.advisor_questions
  for select to authenticated using (public.is_workspace_member(workspace_id));
create policy advisor_recommendations_read on public.advisor_recommendations
  for select to authenticated using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- Writes
-- ---------------------------------------------------------------------------

-- Saves a checked answer. `recs` is an array of
--   { title, why, steps: [text], impact, effort, module, playbook_key?, evidence: [{label, detail}], needs_approval }
create function public.save_advisor_answer(
  ws uuid, run uuid, question_in text, stage_in text, follow_ups_in jsonb, recs jsonb,
  parent uuid default null, answers_in jsonb default '[]'
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  q uuid;
  r jsonb;
  pos integer := 0;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can ask climbOS.' using errcode = '42501';
  end if;
  perform 1 from public.ai_runs a
  where a.id = run and a.workspace_id = ws and a.feature in ('advisor_ask', 'advisor_refine') and a.status = 'succeeded'
    and a.created_by = (select auth.uid());
  if not found then
    raise exception 'That answer isn''t from a finished climbOS run.' using errcode = '22023';
  end if;
  if exists (select 1 from public.advisor_questions where ai_run_id = run) then
    raise exception 'That answer was already saved.' using errcode = '23505';
  end if;
  if parent is not null and not exists (select 1 from public.advisor_questions p where p.id = parent and p.workspace_id = ws) then
    raise exception 'Question not found.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(recs) <> 'array' or jsonb_array_length(recs) not between 1 and 5 then
    raise exception 'An answer has one to five recommendations.' using errcode = '22023';
  end if;

  insert into public.advisor_questions (workspace_id, asked_by, parent_id, question, stage, follow_ups, answers, ai_run_id)
  values (ws, (select auth.uid()), parent, btrim(question_in), stage_in, coalesce(follow_ups_in, '[]'), coalesce(answers_in, '[]'), run)
  returning id into q;

  for r in select value from jsonb_array_elements(recs) loop
    pos := pos + 1;
    insert into public.advisor_recommendations
      (workspace_id, question_id, position, title, why, steps, impact, effort, module, playbook_key, evidence, needs_approval)
    values (
      ws, q, pos, r ->> 'title', r ->> 'why', r -> 'steps', r ->> 'impact', r ->> 'effort', r ->> 'module',
      nullif(r ->> 'playbook_key', ''), coalesce(r -> 'evidence', '[]'), coalesce((r ->> 'needs_approval')::boolean, false)
    );
  end loop;
  return q;
end;
$$;

create function public.set_advisor_status(rec uuid, new_status text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  if new_status not in ('new', 'planned', 'done', 'dismissed') then
    raise exception 'Choose new, planned, done or dismissed.' using errcode = '22023';
  end if;
  select workspace_id into ws from public.advisor_recommendations where id = rec;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Recommendation not found.' using errcode = 'P0002';
  end if;
  update public.advisor_recommendations
  set status = new_status, status_changed_at = now(), status_changed_by = (select auth.uid())
  where id = rec;
end;
$$;

revoke all on function public.save_advisor_answer(uuid, uuid, text, text, jsonb, jsonb, uuid, jsonb) from public, anon;
revoke all on function public.set_advisor_status(uuid, text) from public, anon;
grant execute on function public.save_advisor_answer(uuid, uuid, text, text, jsonb, jsonb, uuid, jsonb) to authenticated;
grant execute on function public.set_advisor_status(uuid, text) to authenticated;
