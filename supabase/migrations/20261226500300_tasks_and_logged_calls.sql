-- Tasks and reminders, and logged calls and meetings (docs/audit-basics-2026-12.md items 6 and 15).
--
--  1. public.tasks: a title, an optional due date and time, notes, an assignee (someone on the team; the person
--     who made it by default), open or done, linked to any of a person, a company, a deal and an opportunity.
--     Everyone on the team reads them (row-level security); only the functions below write them.
--  2. The untimed opportunity tasks (public.opportunity_tasks, 20261202100000_intelligence) move in as they are:
--     same ids, titles, status, assignee, author and dates, with no due date. create_opportunity_task() and
--     set_opportunity_task_done() keep their names and arguments and now write public.tasks; then the old table
--     goes. (Team sync skips changes for a table it no longer has.)
--  3. create_task, update_task (title, notes, due_at, assignee, links; a new due time is a snooze and reminds
--     again), set_task_done, delete_task (its author, its assignee, or an Owner or Admin).
--  4. send_task_reminders(): for the job runner's task_reminders kind (each minute, on the Mac holding the sending
--     lease). Each open task that has come due gets one notification, to its assignee (or its author), in the bell;
--     each Mac then shows its own person's as a macOS notification (alert_notifier.rs).
--  5. Logged calls and meetings are activities (kind 'call' or 'meeting', created_at = when it happened) so they
--     join the person and company timelines and move "Last contacted" through last_contacted_from_activities
--     (activity_counts_as_contact already counts both kinds). details holds the duration, the outcome, the notes
--     and the attendees (people at the company); each attendee's last contact moves too. log_interaction() can
--     add a follow-up task. update_interaction() and delete_interaction() are for the author or an Owner or
--     Admin, and work last contacted out again from what's left (refresh_last_contacted).
--     (The content "Calendar" is something else: these are never called calendar events.)

-- ---------------------------------------------------------------------------
-- 1. Tasks
-- ---------------------------------------------------------------------------

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  notes text check (notes is null or char_length(notes) <= 4000),
  due_at timestamptz,
  status text not null default 'open' check (status in ('open', 'done')),
  assignee uuid references auth.users (id) on delete set null,
  contact_id uuid references public.contacts (id) on delete cascade,
  company_id uuid references public.companies (id) on delete cascade,
  deal_id uuid references public.deals (id) on delete cascade,
  opportunity_id uuid references public.opportunities (id) on delete cascade,
  -- Where it was made: manual, opportunity (the old outreach tasks), call, meeting, unibox.
  source text not null default 'manual' check (source in ('manual', 'opportunity', 'call', 'meeting', 'unibox')),
  -- What it came from, e.g. { "activity_id": 12 } for a follow-up, { "thread_id": "…" } from the Unibox.
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 2000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz,
  done_by uuid references auth.users (id) on delete set null,
  -- When its due reminder went out (null: not yet). A new due time clears it.
  reminded_at timestamptz
);
create index tasks_assignee_idx on public.tasks (workspace_id, assignee, status, due_at);
create index tasks_open_due_idx on public.tasks (due_at) where status = 'open' and reminded_at is null and due_at is not null;
create index tasks_contact_idx on public.tasks (contact_id, created_at desc) where contact_id is not null;
create index tasks_company_idx on public.tasks (company_id, created_at desc) where company_id is not null;
create index tasks_deal_idx on public.tasks (deal_id, created_at desc) where deal_id is not null;
create index tasks_opportunity_idx on public.tasks (opportunity_id, created_at desc) where opportunity_id is not null;
create trigger tasks_links before insert or update on public.tasks
  for each row execute function public.same_workspace_links();

alter table public.tasks enable row level security;
create policy tasks_select on public.tasks for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.tasks from public, anon, authenticated;
grant select on public.tasks to authenticated;
grant all on public.tasks to service_role;

-- ---------------------------------------------------------------------------
-- 2. The opportunity tasks move in
-- ---------------------------------------------------------------------------

insert into public.tasks (id, workspace_id, title, status, assignee, contact_id, company_id, opportunity_id, source, created_by, created_at, updated_at, done_at)
select t.id, t.workspace_id, t.title, t.status, t.assignee, t.contact_id, t.company_id, t.opportunity_id, 'opportunity', t.created_by, t.created_at, coalesce(t.done_at, t.created_at), t.done_at
from public.opportunity_tasks t
on conflict (id) do nothing;

drop function public.set_opportunity_task_done(uuid, boolean);
drop table public.opportunity_tasks;

-- ---------------------------------------------------------------------------
-- 3. Writing tasks
-- ---------------------------------------------------------------------------

-- The task's links checked and filled in: a person's company, and a deal's or an opportunity's company and person,
-- so a task shows on every page it belongs to. Raises when a link is in another workspace.
create function public.task_links(ws uuid, contact uuid, company uuid, deal uuid, opportunity uuid,
  out o_contact uuid, out o_company uuid, out o_deal uuid, out o_opportunity uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  d public.deals;
  op public.opportunities;
begin
  o_contact := contact;
  o_company := company;
  o_deal := deal;
  o_opportunity := opportunity;
  if o_opportunity is not null then
    select * into op from public.opportunities x where x.id = o_opportunity and x.workspace_id = ws;
    if op.id is null then
      raise exception 'That opportunity belongs to another workspace.' using errcode = '23514';
    end if;
    o_company := coalesce(o_company, op.company_id);
    o_contact := coalesce(o_contact, op.contact_id);
  end if;
  if o_deal is not null then
    select * into d from public.deals x where x.id = o_deal and x.workspace_id = ws;
    if d.id is null then
      raise exception 'That deal belongs to another workspace.' using errcode = '23514';
    end if;
    o_company := coalesce(o_company, d.company_id);
    o_contact := coalesce(o_contact, d.contact_id);
  end if;
  if o_contact is not null and o_company is null then
    select p.company_id into o_company from public.contacts p where p.id = o_contact and p.workspace_id = ws;
  end if;
end;
$$;
revoke all on function public.task_links(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.task_links(uuid, uuid, uuid, uuid, uuid) to service_role;

create function public.task_clean_title(t text)
returns text
language sql immutable set search_path = ''
as $$
  select left(btrim(regexp_replace(coalesce(t, ''), '\s+', ' ', 'g')), 200)
$$;
revoke all on function public.task_clean_title(text) from public, anon, authenticated;
grant execute on function public.task_clean_title(text) to service_role;

create function public.create_task(
  ws uuid,
  title_in text,
  due_in timestamptz default null,
  notes_in text default null,
  assignee_in uuid default null,
  contact_in uuid default null,
  company_in uuid default null,
  deal_in uuid default null,
  opportunity_in uuid default null,
  source_in text default 'manual',
  details_in jsonb default '{}'
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  t text := public.task_clean_title(title_in);
  n text := nullif(btrim(coalesce(notes_in, '')), '');
  l record;
  out_id uuid;
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can add tasks.' using errcode = '42501';
  end if;
  if char_length(t) < 2 then
    raise exception 'Say what the task is.' using errcode = '22023';
  end if;
  if n is not null and char_length(n) > 4000 then
    raise exception 'Notes are at most 4,000 characters.' using errcode = '22023';
  end if;
  if assignee_in is not null and not exists (select 1 from public.workspace_members m where m.workspace_id = ws and m.user_id = assignee_in) then
    raise exception 'Assign it to someone on the team.' using errcode = '22023';
  end if;
  if coalesce(source_in, 'manual') not in ('manual', 'opportunity', 'call', 'meeting', 'unibox') then
    raise exception 'Unknown task source.' using errcode = '22023';
  end if;
  select * into l from public.task_links(ws, contact_in, company_in, deal_in, opportunity_in);
  insert into public.tasks (workspace_id, title, notes, due_at, assignee, contact_id, company_id, deal_id, opportunity_id, source, details, created_by)
  values (ws, t, n, due_in, coalesce(assignee_in, me), l.o_contact, l.o_company, l.o_deal, l.o_opportunity, coalesce(source_in, 'manual'), coalesce(details_in, '{}'), me)
  returning id into out_id;
  return out_id;
end;
$$;

-- Changes the keys given: title, notes, due_at (null: no due date), assignee, contact_id, company_id, deal_id.
create function public.update_task(task uuid, patch jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tasks;
  k text;
  l record;
  v_title text;
  v_notes text;
begin
  select * into t from public.tasks x where x.id = task;
  if t.id is null or not public.can_edit_workspace(t.workspace_id) then
    raise exception 'Task not found.' using errcode = '42501';
  end if;
  if patch is null or jsonb_typeof(patch) <> 'object' then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(patch) loop
    if k not in ('title', 'notes', 'due_at', 'assignee', 'contact_id', 'company_id', 'deal_id') then
      raise exception 'Unknown change: %.', k using errcode = '22023';
    end if;
  end loop;
  if patch ? 'title' then
    v_title := public.task_clean_title(patch ->> 'title');
    if char_length(v_title) < 2 then
      raise exception 'Say what the task is.' using errcode = '22023';
    end if;
    t.title := v_title;
  end if;
  if patch ? 'notes' then
    v_notes := nullif(btrim(coalesce(patch ->> 'notes', '')), '');
    if v_notes is not null and char_length(v_notes) > 4000 then
      raise exception 'Notes are at most 4,000 characters.' using errcode = '22023';
    end if;
    t.notes := v_notes;
  end if;
  if patch ? 'due_at' then
    if jsonb_typeof(patch -> 'due_at') not in ('string', 'null') then
      raise exception 'That date isn''t valid.' using errcode = '22023';
    end if;
    begin
      if (patch ->> 'due_at')::timestamptz is distinct from t.due_at then
        t.due_at := (patch ->> 'due_at')::timestamptz;
        -- A new due time reminds again (snooze).
        t.reminded_at := null;
      end if;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception 'That date isn''t valid.' using errcode = '22023';
    end;
  end if;
  if patch ? 'assignee' then
    if patch ->> 'assignee' is not null and not exists (select 1 from public.workspace_members m where m.workspace_id = t.workspace_id and m.user_id = (patch ->> 'assignee')::uuid) then
      raise exception 'Assign it to someone on the team.' using errcode = '22023';
    end if;
    t.assignee := (patch ->> 'assignee')::uuid;
  end if;
  if patch ? 'contact_id' or patch ? 'company_id' or patch ? 'deal_id' then
    select * into l from public.task_links(
      t.workspace_id,
      case when patch ? 'contact_id' then (patch ->> 'contact_id')::uuid else t.contact_id end,
      case when patch ? 'company_id' then (patch ->> 'company_id')::uuid else t.company_id end,
      case when patch ? 'deal_id' then (patch ->> 'deal_id')::uuid else t.deal_id end,
      null);
    t.contact_id := l.o_contact;
    t.company_id := l.o_company;
    t.deal_id := l.o_deal;
  end if;
  update public.tasks x set title = t.title, notes = t.notes, due_at = t.due_at, reminded_at = t.reminded_at, assignee = t.assignee,
    contact_id = t.contact_id, company_id = t.company_id, deal_id = t.deal_id, updated_at = now()
  where x.id = t.id;
end;
$$;

create function public.set_task_done(task uuid, done boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select t.workspace_id into ws from public.tasks t where t.id = task;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Task not found.' using errcode = '42501';
  end if;
  update public.tasks set
    status = case when done then 'done' else 'open' end,
    done_at = case when done then coalesce(done_at, now()) end,
    done_by = case when done then coalesce(done_by, (select auth.uid())) end,
    updated_at = now()
  where id = task and status is distinct from case when done then 'done' else 'open' end;
end;
$$;

-- Its author, its assignee, or an Owner or Admin.
create function public.delete_task(task uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.tasks;
  me uuid := (select auth.uid());
begin
  select * into t from public.tasks x where x.id = task;
  if t.id is null or not public.can_edit_workspace(t.workspace_id) then
    raise exception 'Task not found.' using errcode = '42501';
  end if;
  if not (t.created_by = me or t.assignee = me or public.is_workspace_owner(t.workspace_id)) then
    raise exception 'Only whoever made it, whoever it''s for, or an Owner or Admin can delete a task.' using errcode = '42501';
  end if;
  delete from public.tasks x where x.id = task;
end;
$$;

-- The opportunity page's "Create outreach task", now a task like any other (same name and arguments).
create or replace function public.create_opportunity_task(opp uuid, title_in text, contact_in uuid default null, assignee_in uuid default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  o public.opportunities;
  t text := public.task_clean_title(title_in);
  out_id uuid;
begin
  select * into o from public.opportunities where id = opp;
  if o.id is null or not public.can_edit_workspace(o.workspace_id) then
    raise exception 'Opportunity not found.' using errcode = '42501';
  end if;
  if char_length(t) < 2 then
    raise exception 'Say what the task is.' using errcode = '22023';
  end if;
  if assignee_in is not null and not exists (select 1 from public.team_members m where m.user_id = assignee_in) then
    raise exception 'Assign it to someone on the team.' using errcode = '22023';
  end if;
  insert into public.tasks (workspace_id, opportunity_id, company_id, contact_id, title, assignee, source, created_by)
  values (o.workspace_id, o.id, o.company_id, coalesce(contact_in, o.contact_id), t, coalesce(assignee_in, o.assignee, (select auth.uid())), 'opportunity', (select auth.uid()))
  returning id into out_id;
  insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor) values (o.id, o.workspace_id, 'task', t, (select auth.uid()));
  update public.opportunities set last_updated_at = now() where id = opp;
  return out_id;
end;
$$;

create function public.set_opportunity_task_done(task uuid, done boolean default true)
returns void
language sql security definer set search_path = ''
as $$
  select public.set_task_done(task, done)
$$;

revoke all on function public.create_task(uuid, text, timestamptz, text, uuid, uuid, uuid, uuid, uuid, text, jsonb) from public, anon;
revoke all on function public.update_task(uuid, jsonb) from public, anon;
revoke all on function public.set_task_done(uuid, boolean) from public, anon;
revoke all on function public.delete_task(uuid) from public, anon;
revoke all on function public.set_opportunity_task_done(uuid, boolean) from public, anon;
grant execute on function public.create_task(uuid, text, timestamptz, text, uuid, uuid, uuid, uuid, uuid, text, jsonb) to authenticated, service_role;
grant execute on function public.update_task(uuid, jsonb) to authenticated, service_role;
grant execute on function public.set_task_done(uuid, boolean) to authenticated, service_role;
grant execute on function public.delete_task(uuid) to authenticated, service_role;
grant execute on function public.set_opportunity_task_done(uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Reminders
-- ---------------------------------------------------------------------------

-- Every open task that has come due and hasn't been reminded: one notification to its assignee (or its author when
-- nobody is assigned), with what it's about. Returns how many tasks were reminded. Service role only.
create function public.send_task_reminders(max_count integer default 200)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  n integer := 0;
  about text;
begin
  for r in
    update public.tasks t set reminded_at = now()
    where t.id in (
      select x.id from public.tasks x
      where x.status = 'open' and x.due_at is not null and x.due_at <= now() and x.reminded_at is null
      order by x.due_at
      limit greatest(1, least(coalesce(max_count, 200), 1000))
      for update skip locked
    )
    returning t.id, t.workspace_id, t.title, t.assignee, t.created_by, t.contact_id, t.company_id, t.deal_id
  loop
    select nullif(concat_ws(', ',
        (select coalesce(nullif(btrim(p.full_name), ''), p.email) from public.contacts p where p.id = r.contact_id),
        (select c.name from public.companies c where c.id = r.company_id),
        (select d.title from public.deals d where d.id = r.deal_id)), '')
      into about;
    if coalesce(r.assignee, r.created_by) is not null then
      perform public.notify(r.workspace_id, 'task.due', left('Task due: ' || r.title, 200), about,
        public.workspace_path(r.workspace_id, 'tasks?task=' || r.id::text), 'user', coalesce(r.assignee, r.created_by));
    end if;
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.send_task_reminders(integer) from public, anon, authenticated;
grant execute on function public.send_task_reminders(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Logged calls and meetings
-- ---------------------------------------------------------------------------

create function public.interaction_outcome_ok(kind text, outcome text)
returns boolean
language sql immutable set search_path = ''
as $$
  select outcome is null
    or (kind = 'call' and outcome in ('connected', 'no_answer', 'left_voicemail', 'wrong_number'))
    or (kind = 'meeting' and outcome in ('held', 'no_show', 'rescheduled'))
$$;
revoke all on function public.interaction_outcome_ok(text, text) from public, anon, authenticated;
grant execute on function public.interaction_outcome_ok(text, text) to service_role;

-- "Call with Ana Lee: no answer", "Meeting with Ana Lee and 2 others: held", "Call: connected".
create function public.interaction_title(kind text, outcome text, attendees uuid[])
returns text
language sql stable security definer set search_path = ''
as $$
  with names as (
    select coalesce(nullif(btrim(p.full_name), ''), p.email, 'someone') as n, a.i
    from unnest(coalesce(attendees, '{}')) with ordinality a(id, i)
    join public.contacts p on p.id = a.id
  ),
  who as (select (select n from names order by i limit 1) as first, (select count(*) from names) as total)
  select left(
    case kind when 'call' then 'Call' else 'Meeting' end
    || case
         when w.total = 0 then ''
         when w.total = 1 then ' with ' || w.first
         when w.total = 2 then ' with ' || w.first || ' and 1 other'
         else ' with ' || w.first || ' and ' || (w.total - 1) || ' others'
       end
    || coalesce(': ' || case outcome
         when 'connected' then 'connected'
         when 'no_answer' then 'no answer'
         when 'left_voicemail' then 'left a voicemail'
         when 'wrong_number' then 'wrong number'
         when 'held' then 'held'
         when 'no_show' then 'no-show'
         when 'rescheduled' then 'rescheduled'
       end, ''), 200)
  from who w
$$;
revoke all on function public.interaction_title(text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.interaction_title(text, text, uuid[]) to service_role;

-- Works last contacted out again from what's there (after a logged call or meeting is moved or deleted): the
-- people's from their messages, campaign steps and activities (as the attendee too), then their companies'.
create function public.refresh_last_contacted(ws uuid, people uuid[], firms uuid[])
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_firms uuid[];
begin
  people := array(select distinct x from unnest(coalesce(people, '{}')) x where x is not null);
  update public.contacts p set last_contacted_at = (
    select case when max(t.at) > now() then now() else max(t.at) end from (
      select public.outreach_message_contact_at(m) as at from public.outreach_messages m where m.contact_id = p.id
      union all
      select greatest(i.emailed_at, i.replied_at) from public.outreach_items i where i.contact_id = p.id
      union all
      select a.created_at from public.activities a
      where a.workspace_id = ws and public.activity_counts_as_contact(a.kind)
        and (a.contact_id = p.id or a.details -> 'attendees' ? p.id::text)
    ) t
  )
  where p.workspace_id = ws and p.id = any(people);
  v_firms := array(
    select distinct x from (
      select unnest(coalesce(firms, '{}')) as x
      union all
      select p.company_id from public.contacts p where p.workspace_id = ws and p.id = any(people)
    ) f where x is not null);
  update public.companies c set last_contacted_at = (
    select case when max(t.at) > now() then now() else max(t.at) end from (
      select p.last_contacted_at as at from public.contacts p where p.workspace_id = ws and p.company_id = c.id
      union all
      select a.created_at from public.activities a where a.workspace_id = ws and a.company_id = c.id and public.activity_counts_as_contact(a.kind)
    ) t
  )
  where c.workspace_id = ws and c.id = any(v_firms);
end;
$$;
revoke all on function public.refresh_last_contacted(uuid, uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.refresh_last_contacted(uuid, uuid[], uuid[]) to service_role;

-- Checks a logged call's or meeting's fields; returns the attendees, in order, without repeats.
create function public.interaction_check(ws uuid, kind text, at_in timestamptz, duration_in integer, outcome_in text, notes_in text, attendees_in uuid[])
returns uuid[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  people uuid[] := array(select a.id from unnest(coalesce(attendees_in, '{}')) with ordinality a(id, i) where a.id is not null group by a.id order by min(a.i));
begin
  if kind not in ('call', 'meeting') then
    raise exception 'Log a call or a meeting.' using errcode = '22023';
  end if;
  if at_in is null then
    raise exception 'Say when it happened.' using errcode = '22023';
  end if;
  if at_in > now() + interval '5 minutes' then
    raise exception 'Pick a time that has already happened.' using errcode = '22023';
  end if;
  if duration_in is not null and (duration_in < 0 or duration_in > 1440) then
    raise exception 'The duration is between 0 and 1,440 minutes.' using errcode = '22023';
  end if;
  if not public.interaction_outcome_ok(kind, outcome_in) then
    raise exception 'Pick one of the outcomes offered.' using errcode = '22023';
  end if;
  if notes_in is not null and char_length(notes_in) > 4000 then
    raise exception 'Notes are at most 4,000 characters.' using errcode = '22023';
  end if;
  if cardinality(people) > 50 then
    raise exception 'At most 50 people.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(people) x where not exists (select 1 from public.contacts p where p.id = x and p.workspace_id = ws)) then
    raise exception 'That person belongs to another workspace.' using errcode = '23514';
  end if;
  return people;
end;
$$;
revoke all on function public.interaction_check(uuid, text, timestamptz, integer, text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.interaction_check(uuid, text, timestamptz, integer, text, text, uuid[]) to service_role;

-- Logs a call or a meeting. follow_up: { "title": …, "due_at": …, "assignee": … } adds a task with the same links.
-- Returns { "id": activity, "task_id": follow-up or null }.
create function public.log_interaction(
  ws uuid,
  kind_in text,
  at_in timestamptz,
  duration_in integer default null,
  outcome_in text default null,
  notes_in text default null,
  attendees_in uuid[] default null,
  company_in uuid default null,
  deal_in uuid default null,
  follow_up jsonb default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  people uuid[];
  n text := nullif(btrim(coalesce(notes_in, '')), '');
  v_company uuid := company_in;
  v_contact uuid;
  v_id bigint;
  v_task uuid;
  d public.deals;
  x uuid;
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only people on the team can log calls and meetings.' using errcode = '42501';
  end if;
  people := public.interaction_check(ws, kind_in, at_in, duration_in, outcome_in, n, attendees_in);
  v_contact := people[1];
  if deal_in is not null then
    select * into d from public.deals y where y.id = deal_in and y.workspace_id = ws;
    if d.id is null then
      raise exception 'That deal belongs to another workspace.' using errcode = '23514';
    end if;
    v_company := coalesce(v_company, d.company_id);
    v_contact := coalesce(v_contact, d.contact_id);
    if v_contact is not null and not v_contact = any(people) then
      people := array_append(people, v_contact);
    end if;
  end if;
  if v_company is null and v_contact is not null then
    select p.company_id into v_company from public.contacts p where p.id = v_contact;
  end if;
  if v_company is not null and not exists (select 1 from public.companies c where c.id = v_company and c.workspace_id = ws) then
    raise exception 'That company belongs to another workspace.' using errcode = '23514';
  end if;
  if v_contact is null and v_company is null and deal_in is null then
    raise exception 'Log it on a person, a company or a deal.' using errcode = '22023';
  end if;
  insert into public.activities (workspace_id, contact_id, company_id, deal_id, kind, title, details, actor_id, created_at)
  values (ws, v_contact, v_company, deal_in, kind_in, public.interaction_title(kind_in, outcome_in, people),
    jsonb_strip_nulls(jsonb_build_object('outcome', outcome_in, 'duration_min', duration_in, 'notes', n, 'attendees', to_jsonb(people))),
    me, least(at_in, now()))
  returning id into v_id;
  -- The first attendee's last contact moved with the insert; the others' too.
  foreach x in array people loop
    perform public.touch_last_contacted(ws, x, null, least(at_in, now()));
  end loop;
  if follow_up is not null and jsonb_typeof(follow_up) = 'object' and coalesce(btrim(follow_up ->> 'title'), '') <> '' then
    v_task := public.create_task(ws, follow_up ->> 'title', nullif(follow_up ->> 'due_at', '')::timestamptz, null,
      nullif(follow_up ->> 'assignee', '')::uuid, v_contact, v_company, deal_in, null, kind_in, jsonb_build_object('activity_id', v_id));
    update public.activities set details = details || jsonb_build_object('follow_up_task_id', v_task) where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'task_id', v_task);
end;
$$;

-- The author or an Owner or Admin. patch: at, duration_min, outcome, notes, attendees (keys left out stay).
create function public.update_interaction(activity bigint, patch jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a public.activities;
  k text;
  v_at timestamptz;
  v_duration integer;
  v_outcome text;
  v_notes text;
  v_people uuid[];
  old_people uuid[];
begin
  select * into a from public.activities x where x.id = activity;
  if a.id is null or a.kind not in ('call', 'meeting') or not public.can_edit_workspace(a.workspace_id) then
    raise exception 'Not found.' using errcode = '42501';
  end if;
  if not (a.actor_id = (select auth.uid()) or public.is_workspace_owner(a.workspace_id)) then
    raise exception 'Only whoever logged it or an Owner or Admin can change it.' using errcode = '42501';
  end if;
  if patch is null or jsonb_typeof(patch) <> 'object' then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(patch) loop
    if k not in ('at', 'duration_min', 'outcome', 'notes', 'attendees') then
      raise exception 'Unknown change: %.', k using errcode = '22023';
    end if;
  end loop;
  old_people := array(select jsonb_array_elements_text(coalesce(a.details -> 'attendees', '[]'))::uuid);
  begin
    v_at := case when patch ? 'at' then (patch ->> 'at')::timestamptz else a.created_at end;
    v_duration := case when patch ? 'duration_min' then (patch ->> 'duration_min')::integer else (a.details ->> 'duration_min')::integer end;
  exception when others then
    raise exception 'That value isn''t valid.' using errcode = '22023';
  end;
  v_outcome := case when patch ? 'outcome' then nullif(patch ->> 'outcome', '') else a.details ->> 'outcome' end;
  v_notes := case when patch ? 'notes' then nullif(btrim(coalesce(patch ->> 'notes', '')), '') else a.details ->> 'notes' end;
  v_people := case when patch ? 'attendees' then array(select jsonb_array_elements_text(coalesce(patch -> 'attendees', '[]'))::uuid) else old_people end;
  v_people := public.interaction_check(a.workspace_id, a.kind, v_at, v_duration, v_outcome, v_notes, v_people);
  update public.activities x set
    created_at = least(v_at, now()),
    contact_id = coalesce(v_people[1], x.contact_id),
    title = public.interaction_title(a.kind, v_outcome, v_people),
    details = (x.details - 'outcome' - 'duration_min' - 'notes' - 'attendees')
      || jsonb_strip_nulls(jsonb_build_object('outcome', v_outcome, 'duration_min', v_duration, 'notes', v_notes, 'attendees', to_jsonb(v_people))),
    edited_at = now()
  where x.id = a.id;
  perform public.refresh_last_contacted(a.workspace_id, old_people || v_people || array[a.contact_id], array[a.company_id]);
end;
$$;

create function public.delete_interaction(activity bigint)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a public.activities;
begin
  select * into a from public.activities x where x.id = activity;
  if a.id is null or a.kind not in ('call', 'meeting') or not public.can_edit_workspace(a.workspace_id) then
    raise exception 'Not found.' using errcode = '42501';
  end if;
  if not (a.actor_id = (select auth.uid()) or public.is_workspace_owner(a.workspace_id)) then
    raise exception 'Only whoever logged it or an Owner or Admin can delete it.' using errcode = '42501';
  end if;
  delete from public.activities x where x.id = a.id;
  perform public.refresh_last_contacted(a.workspace_id,
    array(select jsonb_array_elements_text(coalesce(a.details -> 'attendees', '[]'))::uuid) || array[a.contact_id], array[a.company_id]);
end;
$$;

revoke all on function public.log_interaction(uuid, text, timestamptz, integer, text, text, uuid[], uuid, uuid, jsonb) from public, anon;
revoke all on function public.update_interaction(bigint, jsonb) from public, anon;
revoke all on function public.delete_interaction(bigint) from public, anon;
grant execute on function public.log_interaction(uuid, text, timestamptz, integer, text, text, uuid[], uuid, uuid, jsonb) to authenticated, service_role;
grant execute on function public.update_interaction(bigint, jsonb) to authenticated, service_role;
grant execute on function public.delete_interaction(bigint) to authenticated, service_role;

-- Attendees are found by the person page's timeline.
create index activities_attendees_idx on public.activities using gin ((details -> 'attendees')) where kind in ('call', 'meeting');
