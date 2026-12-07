-- Booking link and calendar read (docs/gaps-2026-12.md G11, owner decision 2026-12-07).
--
-- 1. A booking link (Calendly, cal.com, a Google or Microsoft booking page) for the AI's reply drafts to Interested
--    leads: the team's on Settings › Business profile (business_profiles.booking_url) and anyone's own on Settings ›
--    Your profile (user_settings.booking_url), which wins for the campaigns they made. Autosaved; https only.
-- 2. Read-only calendar access on the mailbox sign-ins: Google's calendar.readonly and Microsoft's Calendars.Read are
--    asked for with Gmail and Outlook. A mailbox granted one has the 'calendar' capability; older mailboxes show
--    "Allow calendar" (one click, the same sign-in), never an error.
-- 3. calendar_meetings and record_calendar_meeting(): every 15 minutes the sending Mac reads each calendar mailbox's
--    events for the next 60 days (tasks/outreach/calendar.rs) and hands each event's other attendees here. People in
--    the workspace with one of those addresses get "Meeting booked": their outreach conversation is labelled Meeting
--    booked as a rule would (which moves or makes their deal and adds the timeline line, and never overrides a person's
--    own label); without a conversation, a timeline line and an open deal moved to Booked. Once per person and event.
--    Only the event's start, a hash of its id and the mailbox are kept: no titles, descriptions or attendee lists.

-- ---------------------------------------------------------------------------
-- 1. Booking links
-- ---------------------------------------------------------------------------

alter table public.business_profiles add column if not exists booking_url text
  check (booking_url is null or (booking_url ~* '^https://[^\s/]+\.[^\s]+$' and char_length(booking_url) <= 500));
alter table public.user_settings add column if not exists booking_url text
  check (booking_url is null or (booking_url ~* '^https://[^\s/]+\.[^\s]+$' and char_length(booking_url) <= 500));
grant insert (booking_url), update (booking_url) on public.user_settings to authenticated;

-- The link a reply draft offers for a campaign: its maker's own, else the team's.
create function public.outreach_booking_url(ws uuid, actor uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select nullif(btrim(s.booking_url), '') from public.user_settings s
      where s.user_id = actor and exists (select 1 from public.workspace_members m where m.workspace_id = ws and m.user_id = actor)),
    (select nullif(btrim(b.booking_url), '') from public.business_profiles b where b.workspace_id = ws))
$$;
revoke all on function public.outreach_booking_url(uuid, uuid) from public, anon, authenticated;
grant execute on function public.outreach_booking_url(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 2. The calendar capability
-- ---------------------------------------------------------------------------

create or replace function public.outreach_scope_capabilities(provider_in text, scopes_in text[])
returns text[]
language sql immutable set search_path = ''
as $$
  -- No scopes recorded (connections made before scopes were kept): they could send.
  select case when coalesce(cardinality(scopes_in), 0) = 0 then array['send'] else array_remove(array[
    case when provider_in = 'gmail' and scopes_in && array['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/']
           or provider_in = 'outlook' and exists (select 1 from unnest(scopes_in) s where lower(s) like '%mail.send') then 'send' end,
    case when provider_in = 'gmail' and scopes_in && array['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.readonly', 'https://mail.google.com/']
           or provider_in = 'outlook' and exists (select 1 from unnest(scopes_in) s where lower(s) like '%mail.readwrite' or lower(s) like '%mail.read') then 'read' end,
    case when provider_in = 'gmail' and scopes_in && array['https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/']
           or provider_in = 'outlook' and exists (select 1 from unnest(scopes_in) s where lower(s) like '%mail.readwrite') then 'modify' end,
    case when provider_in = 'gmail' and scopes_in && array['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/calendar']
           or provider_in = 'outlook' and exists (select 1 from unnest(scopes_in) s where lower(s) like '%calendars.read' or lower(s) like '%calendars.readwrite') then 'calendar' end
  ], null) end
$$;

alter table public.outreach_mailboxes add column if not exists calendar_synced_at timestamptz;

-- ---------------------------------------------------------------------------
-- 3. Meetings found in calendars
-- ---------------------------------------------------------------------------

create table public.calendar_meetings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  mailbox_id uuid references public.outreach_mailboxes (id) on delete set null,
  -- sha256 of provider:event id (never the id or the title).
  event_key text not null check (event_key ~ '^[a-f0-9]{64}$'),
  starts_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, contact_id, event_key)
);
create index calendar_meetings_contact_idx on public.calendar_meetings (contact_id, starts_at desc);

alter table public.calendar_meetings enable row level security;
create policy calendar_meetings_select on public.calendar_meetings for select to authenticated
  using (public.is_workspace_member(workspace_id));
revoke all on public.calendar_meetings from anon, authenticated;
grant select on public.calendar_meetings to authenticated;
grant all on public.calendar_meetings to service_role;

-- One event in one mailbox's calendar: marks Meeting booked for each person in the workspace among `attendees`
-- (lower-case addresses; the mailbox's own and the team's mailboxes are never people). Returns how many people it
-- newly marked.
create function public.record_calendar_meeting(mailbox uuid, event_key_in text, starts_at_in timestamptz, attendees text[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
  c record;
  t uuid;
  marked integer := 0;
  n integer;
  addrs text[];
  ours text[];
begin
  select * into m from public.outreach_mailboxes where id = mailbox;
  if m.id is null or event_key_in !~ '^[a-f0-9]{64}$' or starts_at_in is null then
    return 0;
  end if;
  select coalesce(array_agg(lower(x.address)), '{}') into ours from public.outreach_mailboxes x where x.workspace_id = m.workspace_id;
  select coalesce(array_agg(distinct lower(btrim(a))), '{}') into addrs from unnest(coalesce(attendees, '{}')) a
  where lower(btrim(a)) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and not (lower(btrim(a)) = any (ours));
  if cardinality(addrs) = 0 or cardinality(addrs) > 50 then
    return 0;
  end if;
  for c in
    select ct.id, ct.company_id, coalesce(nullif(btrim(ct.full_name), ''), ct.email) as who
    from public.contacts ct
    where ct.workspace_id = m.workspace_id
      and (lower(ct.email) = any (addrs) or ct.other_emails && addrs)
  loop
    insert into public.calendar_meetings (workspace_id, contact_id, mailbox_id, event_key, starts_at)
    values (m.workspace_id, c.id, m.id, event_key_in, starts_at_in)
    on conflict (workspace_id, contact_id, event_key) do nothing;
    get diagnostics n = row_count;
    if n = 0 then
      continue;
    end if;
    marked := marked + 1;
    select th.id into t from public.outreach_threads th
    where th.workspace_id = m.workspace_id and th.contact_id = c.id
    order by th.last_message_at desc nulls last, th.created_at desc limit 1;
    if t is not null and exists (select 1 from public.outreach_threads th where th.id = t and th.label is distinct from 'meeting_booked') then
      -- As a rule would: a person's own label on the conversation stays.
      perform public.apply_outreach_label(t, 'meeting_booked', 'rule', null);
    end if;
    insert into public.activities (workspace_id, contact_id, company_id, kind, title, details)
    values (m.workspace_id, c.id, c.company_id, 'meeting.booked', 'Meeting booked',
      jsonb_build_object('starts_at', starts_at_in, 'mailbox_id', m.id, 'source', 'calendar', 'thread_id', t));
    if t is null then
      update public.deals d set stage = 'booked', updated_at = now()
      where d.id = (select x.id from public.deals x where x.workspace_id = m.workspace_id and x.contact_id = c.id
                      and public.pipeline_stage_outcome(x.stage::text) = 'open' order by x.created_at desc limit 1)
        and d.stage::text in ('lead', 'qualified')
        and exists (select 1 from public.pipeline_stages s where s.workspace_id = m.workspace_id and s.key = 'booked');
      perform public.notify(m.workspace_id, 'outreach.interested', left(c.who || ' booked a meeting', 200),
        to_char(starts_at_in at time zone 'utc', 'DD Mon YYYY HH24:MI "UTC"'), public.workspace_path(m.workspace_id, 'leads/contacts/' || c.id::text), 'editors');
    end if;
  end loop;
  return marked;
end;
$$;

revoke all on function public.record_calendar_meeting(uuid, text, timestamptz, text[]) from public, anon, authenticated;
grant execute on function public.record_calendar_meeting(uuid, text, timestamptz, text[]) to service_role;
