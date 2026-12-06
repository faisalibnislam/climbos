-- Task steps in a campaign's sequence (docs/gaps-2026-12.md G24).
--
-- A follow-up step can be a task instead of an email: visit their LinkedIn profile, message them on LinkedIn, call
-- them, or something else. climbOS does none of these itself (no automated LinkedIn). When the step is due, the
-- engine calls outreach_task_step: a task for the person's owner (else whoever made the campaign), due now, shows in
-- My tasks, and the person waits (outreach_items.task_id). Marking the task done (or deleting it) moves them on to
-- the next step after its wait. A reply still stops the sequence as before; the task stays.
--
-- Step shape: { "type": "task", "task": "linkedin_visit" | "linkedin_message" | "call" | "other", "body": "what to
-- do", "delay_days": n, "business_days": bool }. The first step is always an email. Task steps have no versions.
-- Keep in sync with stepsProblem in packages/leads/src/outreach.ts.

alter table public.outreach_items add column task_id uuid references public.tasks (id) on delete set null;

do $$
declare
  def text := pg_get_functiondef('public.outreach_steps_problem(jsonb)'::regprocedure);
  anchor text := $a$    if jsonb_typeof(s) <> 'object' then return 'A step is not valid.'; end if;
$a$;
begin
  if position(anchor in def) = 0 then raise exception 'outreach_steps_problem changed: anchor not found'; end if;
  def := replace(def, anchor, anchor || $b$    if s ? 'type' and jsonb_typeof(s -> 'type') <> 'null' and s ->> 'type' not in ('email', 'task') then
      return 'A step is not valid.';
    end if;
    if s ->> 'type' = 'task' then
      if i = 0 then return 'The first step is always an email.'; end if;
      if coalesce(s ->> 'task', '') not in ('linkedin_visit', 'linkedin_message', 'call', 'other') then
        return 'Choose what the task is: LinkedIn visit, LinkedIn message, call or other.';
      end if;
      if coalesce(trim(s ->> 'body'), '') = '' then return 'Say what to do in each task.'; end if;
      if char_length(s ->> 'body') > 1000 then return 'Keep each task under 1,000 characters.'; end if;
      if s ? 'variants' and jsonb_typeof(s -> 'variants') = 'array' and jsonb_array_length(s -> 'variants') > 0 then
        return 'A task has no versions.';
      end if;
      if coalesce(jsonb_typeof(s -> 'delay_days'), '') <> 'number'
         or (s ->> 'delay_days')::numeric not between 1 and 30
         or (s ->> 'delay_days')::numeric <> trunc((s ->> 'delay_days')::numeric) then
        return 'Follow-ups wait 1 to 30 days.';
      end if;
      continue;
    end if;
$b$);
  execute def;
end;
$$;

-- What a task step asks for, in the task's title.
create function public.outreach_task_title(kind text, who text)
returns text
language sql immutable set search_path = ''
as $$
  select left(case kind
    when 'linkedin_visit' then 'Visit ' || who || '''s LinkedIn profile'
    when 'linkedin_message' then 'Message ' || who || ' on LinkedIn'
    when 'call' then 'Call ' || who
    else 'Follow up with ' || who
  end, 200)
$$;

-- The engine reached a task step for this person: make the task and hold them until it's done. Returns the task, or
-- null when there's nothing to do (the person moved on, or already has the task).
create function public.outreach_task_step(item uuid, step integer)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  it public.outreach_items;
  ob public.outreach_batches;
  c public.contacts;
  s jsonb;
  who text;
  notes text;
  id_out uuid;
begin
  select * into it from public.outreach_items where id = item for update;
  if it.id is null or it.status <> 'emailed' or it.steps_sent <> step or it.task_id is not null or it.send_token is not null then
    return null;
  end if;
  select * into ob from public.outreach_batches where id = it.batch_id;
  s := ob.steps -> step;
  if s ->> 'type' is distinct from 'task' then return null; end if;
  select * into c from public.contacts where id = it.contact_id;
  who := coalesce(nullif(trim(c.full_name), ''), it.email, 'them');
  notes := concat_ws(E'\n',
    trim(s ->> 'body'),
    '',
    case when c.linkedin_url is not null then 'LinkedIn: ' || c.linkedin_url end,
    case when c.phone is not null then 'Phone: ' || c.phone end,
    'Email: ' || it.email,
    'From the campaign "' || ob.name || '", step ' || (step + 1) || '. Mark it done to move them on to the next step.');
  insert into public.tasks (workspace_id, title, notes, due_at, assignee, contact_id, company_id, source, details, created_by)
  values (it.workspace_id, public.outreach_task_title(s ->> 'task', who), left(notes, 4000), now(),
    coalesce(c.assignee, ob.created_by), it.contact_id, it.company_id, 'outreach',
    jsonb_build_object('kind', 'sequence_step', 'task', s ->> 'task', 'batch_id', ob.id, 'item_id', it.id, 'step', step), null)
  returning id into id_out;
  update public.outreach_items set task_id = id_out, next_send_at = null, updated_at = now() where id = it.id;
  return id_out;
end;
$$;

-- A task step done (or deleted): the person moves on to the next step after its wait.
create function public.outreach_task_step_done()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tasks := case when tg_op = 'DELETE' then old else new end;
begin
  if t.source <> 'outreach' or t.details ->> 'kind' is distinct from 'sequence_step' then return null; end if;
  if tg_op = 'UPDATE' and not (new.status = 'done' and old.status is distinct from 'done') then return null; end if;
  update public.outreach_items i
  set task_id = null,
      steps_sent = case when i.status = 'emailed' then i.steps_sent + 1 else i.steps_sent end,
      next_send_at = case when i.status = 'emailed'
        then public.outreach_next_send_at(now(), (select b.steps from public.outreach_batches b where b.id = i.batch_id), i.steps_sent + 1)
        else i.next_send_at end,
      updated_at = now()
  where i.id = (t.details ->> 'item_id')::uuid and i.task_id is not distinct from (case when tg_op = 'DELETE' then null else t.id end)
    and i.steps_sent = (t.details ->> 'step')::integer;
  return null;
end;
$$;
create trigger tasks_sequence_step_done after update of status on public.tasks
  for each row execute function public.outreach_task_step_done();
-- On delete the item's task_id is already null (on delete set null), so the update above matches on null.
create trigger tasks_sequence_step_deleted after delete on public.tasks
  for each row execute function public.outreach_task_step_done();

revoke all on function public.outreach_task_title(text, text), public.outreach_task_step(uuid, integer), public.outreach_task_step_done()
  from public, anon, authenticated;
grant execute on function public.outreach_task_step(uuid, integer) to service_role;
