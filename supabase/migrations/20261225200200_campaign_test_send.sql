-- A test send to yourself before launch (docs/ux-audit-1.5.md section 4, idea 6): the campaign's first email,
-- written for its first person, sent once to the address of the person who asks, from the campaign's mailbox. The
-- Mac engine sends it (outreach_test_send in apps/mac/src-tauri/src/tasks/outreach/send.rs) with the same rules as a
-- real send: postal address and unsubscribe footer, an active mailbox under today's limits, outreach not paused. It
-- never goes to a lead, needs no approval, and isn't an outreach message (results and threads never count it).
--
-- 1. Job kind outreach_test_send, added to the kinds as they stand (as in 20261218100000_business_profile_v2.sql).
-- 2. request_outreach_test_send(b): owners, admins and members who can edit; five a day per campaign and person.
--    The job request is the record: the campaign's checklist reads the latest one.
-- 3. outreach_test_recipient(uid): the address a person signs in with, for the engine only (the service role can't
--    read auth.users), so a test can only ever go to the person who asked.

do $$
declare
  extra text[] := array['outreach_test_send'];
  kinds text[];
  def text;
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
  if cardinality(kinds) < 22 or not (kinds @> array['funding_search', 'outreach_placement_test', 'enrich_now', 'company_profile']) then
    raise exception 'job_requests_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.job_requests drop constraint job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);
end;
$$;

create function public.request_outreach_test_send(b uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  problem text;
  r uuid;
begin
  select * into ob from public.outreach_batches where id = b;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only people who can edit this campaign can send a test.' using errcode = '42501';
  end if;
  if ob.engine <> 'v2' or ob.status in ('done', 'cancelled') then
    raise exception 'This campaign can''t send a test any more.' using errcode = 'P0001';
  end if;
  problem := public.outreach_steps_problem(ob.steps);
  if problem is not null then
    raise exception '%', problem using errcode = 'P0001';
  end if;
  if (select s.postal_address from public.outreach_sender(ob.workspace_id) s) is null then
    raise exception 'Add your business''s postal address in Business profile first. Every email shows it, the test too.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.outreach_items i where i.batch_id = b) then
    raise exception 'Add people first: the test is written for the first person in the campaign.' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.outreach_mailboxes m
    where m.workspace_id = ob.workspace_id and 'send' = any (m.capabilities) and m.status = 'active'
      and (ob.mailbox_ids is null or m.id = any (ob.mailbox_ids))
  ) then
    raise exception 'Connect a mailbox to send from first (Outreach › Mailboxes), or resume a paused one.' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.job_requests j
    where j.kind = 'outreach_test_send' and j.workspace_id = ob.workspace_id and j.payload ->> 'batch_id' = b::text
      and j.status in ('queued', 'running')
  ) then
    raise exception 'A test is already on its way.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.job_requests j
      where j.kind = 'outreach_test_send' and j.workspace_id = ob.workspace_id and j.payload ->> 'batch_id' = b::text
        and j.requested_by = (select auth.uid()) and j.created_at > now() - interval '1 day') >= 5 then
    raise exception 'You can send five tests a day for each campaign. Try again tomorrow.' using errcode = 'P0001';
  end if;

  insert into public.job_requests (workspace_id, kind, payload, requested_by)
  values (ob.workspace_id, 'outreach_test_send', jsonb_build_object('batch_id', b), (select auth.uid()))
  returning id into r;
  perform public.dispatch_job_request(r);
  return r;
end;
$$;

create function public.outreach_test_recipient(uid uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select lower(u.email) from auth.users u where u.id = uid;
$$;

revoke all on function public.request_outreach_test_send(uuid), public.outreach_test_recipient(uuid) from public, anon, authenticated;
grant execute on function public.request_outreach_test_send(uuid) to authenticated, service_role;
grant execute on function public.outreach_test_recipient(uuid) to service_role;
