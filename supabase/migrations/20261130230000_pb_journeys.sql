-- Make it happen: Journeys playbooks (welcome, win back, reviews, enquiry
-- follow-up, rebooking reminders, trial onboarding).
--
--  1. Audiences in the database. journey_audience_count() says who a journey
--     could reach (and why the rest can't get emails); enroll_journey_audience()
--     enrolls them in one statement, with the same eligibility rules as
--     @climbos/messaging eligibility() and the web's audience(): unsubscribed,
--     suppressed, no valid email, no marketing consent. No row limit, so the
--     1,000-row cap of the old enrollContacts (docs/code-audit.md P0 #3) is gone.
--  2. Enrollments remember the playbook run that added them, and may start
--     later (a rebooking reminder waits until the client is due).
--  3. Journeys can stop for someone as soon as their deal moves to Booked,
--     Won or Lost (stop_when_booked).
--  4. Undo: run items of kind 'journey' and 'journey_enrollments'. A trigger on
--     playbook_run_items does the work when undo_playbook_run() marks them, so
--     undo_playbook_run() itself is unchanged.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------

alter table public.journey_enrollments
  add column if not exists playbook_run_id uuid references public.playbook_runs (id) on delete set null;
create index if not exists journey_enrollments_playbook_run_idx
  on public.journey_enrollments (playbook_run_id) where playbook_run_id is not null;

alter table public.journeys add column if not exists stop_when_booked boolean not null default false;
grant insert (stop_when_booked) on public.journeys to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Audiences
-- ---------------------------------------------------------------------------
-- spec (jsonb), every key optional:
--   sources            text[]: customers (consent 'customer' or a won deal),
--                      enquiries (from Livoform or a landing page form, or on
--                      an open deal at Lead or Qualified), lapsed (the store
--                      segments' lapsed customers), all (everyone).
--   within_days        int: only people added (or whose deal was won or made)
--                      in the last N days. Applies to sources, not to emails.
--   emails             text[]: these addresses too (an uploaded list).
--   exclude_complaints bool: leave out people with a low rating or negative
--                      feedback in the last year.
--   exclude_booked     bool: leave out people with a deal at Booked.
--   q, consent, kind   filters of the journey page's "Add people" form.

-- One row per matched contact, with why they can't get emails (null: they can).
create function public.journey_audience_rows(ws uuid, spec jsonb)
returns table (contact_id uuid, email text, blocked text, excluded text)
language sql stable security definer set search_path = ''
as $$
  with s as (
    select
      coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(spec -> 'sources') = 'array' then spec -> 'sources' else '[]' end)), '{}') as sources,
      case when (spec ->> 'within_days') ~ '^\d{1,4}$' then now() - make_interval(days => (spec ->> 'within_days')::integer) end as since,
      coalesce(array(select lower(btrim(e)) from jsonb_array_elements_text(case when jsonb_typeof(spec -> 'emails') = 'array' then spec -> 'emails' else '[]' end) e), '{}') as emails,
      coalesce((spec ->> 'exclude_complaints')::boolean, false) as no_complaints,
      coalesce((spec ->> 'exclude_booked')::boolean, false) as no_booked,
      nullif(lower(btrim(left(coalesce(spec ->> 'q', ''), 100))), '') as q,
      nullif(spec ->> 'consent', '') as consent,
      nullif(spec ->> 'kind', '') as kind
  ),
  lapsed as (
    select distinct lower(btrim(t ->> 'key')) as email
    from public.customer_snapshots cs,
      lateral jsonb_array_elements(
        coalesce(cs.data -> 'top' -> 'about_to_sleep', '[]') || coalesce(cs.data -> 'top' -> 'at_risk', '[]')
        || coalesce(cs.data -> 'top' -> 'cant_lose', '[]') || coalesce(cs.data -> 'top' -> 'hibernating', '[]')) t
    where cs.workspace_id = ws and position('@' in coalesce(t ->> 'key', '')) > 1
  ),
  matched as (
    select c.*, co.country
    from public.contacts c
    cross join s
    left join public.companies co on co.id = c.company_id and co.workspace_id = c.workspace_id
    where c.workspace_id = ws
      and (s.consent is null or c.consent::text = s.consent)
      and (s.kind is null or c.kind = s.kind)
      and (s.q is null or position(s.q in lower(coalesce(c.full_name, '') || ' ' || coalesce(c.email, ''))) > 0)
      and (
        (c.email is not null and lower(btrim(c.email)) = any (s.emails))
        or ('all' = any (s.sources) and (s.since is null or c.created_at >= s.since))
        or ('customers' = any (s.sources) and (
          (c.consent = 'customer' and (s.since is null or c.created_at >= s.since))
          or exists (select 1 from public.deals d where d.contact_id = c.id and d.workspace_id = ws and d.stage = 'won'
                     and (s.since is null or coalesce(d.closed_at, d.updated_at) >= s.since))))
        or ('enquiries' = any (s.sources) and (
          (c.source ->> 'kind' in ('livoform', 'landing_page') and (s.since is null or c.created_at >= s.since))
          or exists (select 1 from public.deals d where d.contact_id = c.id and d.workspace_id = ws and d.stage in ('lead', 'qualified')
                     and (s.since is null or d.created_at >= s.since))))
        or ('lapsed' = any (s.sources) and c.email is not null and lower(btrim(c.email)) in (select l.email from lapsed l))
      )
  )
  select m.id, lower(btrim(m.email)),
    -- The order and wording of @climbos/messaging eligibility() for email.
    case
      when m.unsubscribed_at is not null then 'This contact has unsubscribed.'
      when public.address_suppressed(ws, m.email) then 'This address is on the suppression list (an earlier bounce or complaint).'
      when m.consent = 'none' and not coalesce(case when m.marketing_channels is not null then 'email' = any (m.marketing_channels) else false end, false)
        then 'This contact hasn''t agreed to hear from you.'
      when m.email is null or btrim(m.email) !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then 'This contact has no valid email address.'
      when (m.marketing_channels is not null and 'email' = any (m.marketing_channels))
        or (m.marketing_channels is null and m.consent = 'opted_in') or m.consent = 'customer' then null
      when m.consent in ('opted_in', 'none') then 'This contact hasn''t agreed to marketing emails.'
      when m.kind <> 'business' then 'Consumers need to opt in or be customers before you can email them.'
      when upper(btrim(coalesce(m.country, ''))) in ('CA', 'AU') then 'Contacts in ' || upper(btrim(m.country)) || ' need to opt in first: legitimate interest isn''t enough there.'
      else 'Business contacts without opt-in can''t be emailed from the shared sending domain. Verify your own domain, or send from your own mailbox.'
    end,
    case
      when s.no_complaints and exists (
        select 1 from public.feedback f
        where f.contact_id = m.id and f.workspace_id = ws and f.created_at >= now() - interval '365 days'
          and (f.rating <= 2 or f.sentiment <= -0.3)) then 'complaint'
      when s.no_booked and exists (select 1 from public.deals d where d.contact_id = m.id and d.workspace_id = ws and d.stage = 'booked') then 'booked'
    end
  from matched m cross join s
$$;

-- Who a journey (or a planned one) can reach. Members only.
create function public.journey_audience_count(ws uuid, spec jsonb, j uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  out jsonb;
  snap jsonb;
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  with a as (
    select r.*, (j is not null and exists (select 1 from public.journey_enrollments e where e.journey_id = j and e.contact_id = r.contact_id)) as already
    from public.journey_audience_rows(ws, coalesce(spec, '{}')) r
  ),
  b as (
    select blocked as reason, count(*)::integer as n from a where not already and excluded is null and blocked is not null group by blocked
  )
  select jsonb_build_object(
    'matched', (select count(*) from a)::integer,
    'eligible', (select count(*) from a where not already and excluded is null and blocked is null)::integer,
    'already', (select count(*) from a where already)::integer,
    'complaints', (select count(*) from a where not already and excluded = 'complaint')::integer,
    'booked', (select count(*) from a where not already and excluded = 'booked')::integer,
    'blocked', coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'count', n) order by n desc, reason) from b), '[]'::jsonb)
  ) into out;
  -- The store's lapsed customers (the segments keep at most 10 per group by name).
  select jsonb_build_object(
      'at', max(cs.computed_at),
      'lapsed', coalesce(sum((select coalesce(sum((x ->> 'customers')::integer), 0) from jsonb_array_elements(case when jsonb_typeof(cs.data -> 'segments') = 'array' then cs.data -> 'segments' else '[]' end) x
                              where x ->> 'segment' in ('about_to_sleep', 'at_risk', 'cant_lose', 'hibernating'))), 0)::integer)
    into snap
  from public.customer_snapshots cs where cs.workspace_id = ws;
  return out || jsonb_build_object('store', case when snap ->> 'at' is null then null else snap end);
end;
$$;

-- Enrolls everyone the spec reaches who can get emails and isn't in the
-- journey yet, in the database. starts: { email: 'YYYY-MM-DD' } holds a
-- person until that day (never earlier than now). run: the playbook run doing
-- it (for undo). Owners and editors only, email journeys only.
create function public.enroll_journey_audience(j uuid, spec jsonb, run uuid default null, starts jsonb default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  jr public.journeys;
  v_added integer;
  v_total integer;
  v_already integer;
  v_excluded integer;
  v_blocked integer;
  v_reasons jsonb;
begin
  select * into jr from public.journeys where id = j;
  if jr.id is null or not public.is_workspace_member(jr.workspace_id) then
    raise exception 'Journey not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(jr.workspace_id) then
    raise exception 'Only owners and editors can add people to journeys.' using errcode = '42501';
  end if;
  if jr.channel <> 'email' then
    raise exception 'Only email journeys can take a whole audience.' using errcode = 'P0001';
  end if;
  if run is not null and not exists (select 1 from public.playbook_runs r where r.id = run and r.workspace_id = jr.workspace_id) then
    raise exception 'That run belongs to another workspace.' using errcode = '42501';
  end if;
  if starts is not null and jsonb_typeof(starts) <> 'object' then starts := null; end if;

  with a as (
    select r.contact_id, r.email, r.blocked, r.excluded,
      exists (select 1 from public.journey_enrollments e where e.journey_id = j and e.contact_id = r.contact_id) as already
    from public.journey_audience_rows(jr.workspace_id, coalesce(spec, '{}')) r
  ),
  ins as (
    insert into public.journey_enrollments (workspace_id, journey_id, contact_id, started_at, next_send_at, created_by, playbook_run_id)
    select jr.workspace_id, j, a.contact_id, x.at, x.at, (select auth.uid()), run
    from a
    cross join lateral (
      select greatest(now(), case when (starts ->> a.email) ~ '^\d{4}-\d{2}-\d{2}$'
        then ((starts ->> a.email) || ' 09:00')::timestamp at time zone jr.timezone end) as at
    ) x
    where not a.already and a.excluded is null and a.blocked is null
    on conflict (journey_id, contact_id) do nothing
    returning 1
  )
  select (select count(*) from ins)::integer, (select count(*) from a)::integer,
    (select count(*) from a where already)::integer,
    (select count(*) from a where not already and excluded is not null)::integer,
    (select count(*) from a where not already and excluded is null and blocked is not null)::integer,
    coalesce((select jsonb_agg(jsonb_build_object('reason', b.blocked, 'count', b.n) order by b.n desc, b.blocked)
              from (select a.blocked, count(*)::integer as n from a where not a.already and a.excluded is null and a.blocked is not null group by a.blocked) b), '[]'::jsonb)
    into v_added, v_total, v_already, v_excluded, v_blocked, v_reasons;

  if v_added > 0 then
    perform public.write_audit(jr.workspace_id, 'journey.enrolled', 'journey', j::text,
      jsonb_build_object('added', v_added, 'playbook_run_id', run));
  end if;
  -- Skipped by the enrollment guard (unsubscribed or suppressed in the meantime) count as blocked.
  return jsonb_build_object('matched', v_total, 'added', v_added, 'already', v_already, 'excluded', v_excluded,
    'blocked', v_blocked + greatest(0, (v_total - v_already - v_excluded - v_blocked) - v_added), 'reasons', v_reasons);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Stop when booked
-- ---------------------------------------------------------------------------

create function public.deals_stop_journeys()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.contact_id is not null and new.stage in ('booked', 'won', 'lost')
     and (tg_op = 'INSERT' or new.stage is distinct from old.stage or new.contact_id is distinct from old.contact_id) then
    update public.journey_enrollments e
    set state = 'stopped', next_send_at = null,
        state_reason = case new.stage when 'lost' then 'Their deal was closed.' else 'They booked.' end
    from public.journeys jr
    where jr.id = e.journey_id and jr.stop_when_booked and jr.workspace_id = new.workspace_id
      and e.contact_id = new.contact_id and e.workspace_id = new.workspace_id and e.state = 'active';
  end if;
  return new;
end;
$$;
create trigger deals_stop_journeys after insert or update of stage, contact_id on public.deals
  for each row execute function public.deals_stop_journeys();

-- ---------------------------------------------------------------------------
-- 4. Undo
-- ---------------------------------------------------------------------------
-- The item kinds are extended in place (the constraint is read, so kinds other
-- migrations added are kept).

do $$
declare
  extra text[] := array['journey', 'journey_enrollments'];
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
  if cardinality(kinds) < 14 then
    raise exception 'playbook_run_items_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.playbook_run_items drop constraint playbook_run_items_kind_check;
  execute format('alter table public.playbook_run_items add constraint playbook_run_items_kind_check check (kind = any (%L::text[]))', kinds);
end $$;

-- When undo_playbook_run() marks a journey item undone: a journey that hasn't
-- sent anything is deleted (its waiting approval expires); one that has, or is
-- on, is paused and kept. People a run added are removed, or stopped when they
-- already got an email.
create function public.undo_playbook_journey_item()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  jr public.journeys;
  removed integer;
  stopped integer;
begin
  if old.state <> 'made' or new.state <> 'undone' or old.kind not in ('journey', 'journey_enrollments')
     or old.ref !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  select * into jr from public.journeys where id = old.ref::uuid and workspace_id = old.workspace_id for update;
  if jr.id is null then return new; end if;

  if old.kind = 'journey_enrollments' then
    delete from public.journey_enrollments e
    where e.journey_id = jr.id and e.playbook_run_id = old.run_id
      and not exists (select 1 from public.message_receipts m where m.enrollment_id = e.id);
    get diagnostics removed = row_count;
    update public.journey_enrollments set state = 'stopped', state_reason = 'The run that added them was undone.', next_send_at = null
    where journey_id = jr.id and playbook_run_id = old.run_id and state = 'active';
    get diagnostics stopped = row_count;
    if exists (select 1 from public.journey_enrollments e where e.journey_id = jr.id and e.playbook_run_id = old.run_id) then
      new.state := 'kept';
      new.note := 'Stopped the emails. People who already got one stay in the journey''s history.';
    end if;
    return new;
  end if;

  if jr.status = 'active' or exists (select 1 from public.message_receipts m where m.journey_id = jr.id and m.status in ('queued', 'sent', 'bounced', 'complained')) then
    if jr.status = 'active' then
      update public.journeys set status = 'paused', paused_reason = 'The run that made it was undone.', activation_approval_id = null where id = jr.id;
      perform public.write_audit(jr.workspace_id, 'journey.paused', 'journey', jr.id::text, jsonb_build_object('reason', 'playbook run undone', 'run_id', old.run_id));
    end if;
    update public.journey_enrollments set state = 'stopped', state_reason = 'The run that made the journey was undone.', next_send_at = null
    where journey_id = jr.id and state = 'active';
    new.state := 'kept';
    new.note := 'Paused it and stopped everyone in it. Emails already sent can''t be unsent.';
    return new;
  end if;
  perform public.expire_journey_activation(jr.id);
  delete from public.journeys where id = jr.id;
  return new;
end;
$$;
create trigger playbook_run_items_undo_journey before update of state on public.playbook_run_items
  for each row execute function public.undo_playbook_journey_item();

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.journey_audience_rows(uuid, jsonb), public.journey_audience_count(uuid, jsonb, uuid),
  public.enroll_journey_audience(uuid, jsonb, uuid, jsonb), public.deals_stop_journeys(),
  public.undo_playbook_journey_item()
  from public, anon, authenticated;
grant execute on function public.journey_audience_count(uuid, jsonb, uuid), public.enroll_journey_audience(uuid, jsonb, uuid, jsonb)
  to authenticated, service_role;
-- Trigger functions and journey_audience_rows run as their owner; no one calls them directly.
