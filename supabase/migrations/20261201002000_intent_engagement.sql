-- Buying intent, part 3: engagement, first-party signals per person (and so
-- per company, since each carries the person's company).
--
-- What climbOS already records becomes engagement signals, each once
-- (dedupe_key), dated when it happened:
--   replies       Unibox threads (outreach_threads), with their label: the
--                 outreach engine's AI or rule label, or one a person set, is
--                 the hook. Interested and Meeting booked are the strongest
--                 signals there are; Not interested and Unsubscribe are kept
--                 as evidence with strength 0 (they never raise a score).
--                 Replies to batches sent before the engine (outreach_items)
--                 count too.
--   clicks        a tracked link in an outreach email (outreach_messages)
--   visits        a tracked link that led to the workspace's pricing page,
--                 landing page or website (record_intent_visit(), called by
--                 the click route /t/c/<token>)
--   forms         landing-page form submissions (page_submissions)
--   surveys       Livoform answers (feedback, source livoform)
--   opens         journey and outreach email opens, weighted low (opens are
--                 unreliable: mail apps preload images)
--
-- Replies and labels are recorded at once (triggers); the rest by
-- intent_collect_engagement(), which the worker runs hourly per workspace
-- (one SQL call each, never per page view). Rescoring follows from the
-- signals' own trigger.

alter table public.intent_settings add column engagement_synced_at timestamptz;

-- ---------------------------------------------------------------------------
-- Reply labels
-- ---------------------------------------------------------------------------

-- Keep in step with REPLY_LABELS in packages/leads/src/intent/engagement.ts.
create function public.intent_reply_strength(label text)
returns real
language sql immutable set search_path = ''
as $$
  select case
    when label is null then 0.8
    when label in ('interested', 'meeting_booked') then 1
    when label = 'question' then 0.85
    when label = 'not_now' then 0.35
    when label = 'wrong_person' then 0.25
    when label = 'out_of_office' then 0.05
    when label in ('not_interested', 'unsubscribe') then 0
    else 0.8
  end::real
$$;

create function public.intent_reply_reason(label text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when label is null then 'Replied to your email'
    when label = 'interested' then 'Replied: interested'
    when label = 'meeting_booked' then 'Booked a meeting'
    when label = 'question' then 'Replied with a question'
    when label = 'not_now' then 'Replied: not now'
    when label = 'wrong_person' then 'Replied: wrong person'
    when label = 'out_of_office' then 'Auto-reply: out of office'
    when label = 'not_interested' then 'Replied: not interested'
    when label = 'unsubscribe' then 'Asked to unsubscribe'
    else left('Replied (' || replace(label, '_', ' ') || ')', 200)
  end
$$;

-- One signal per conversation, updated when its label changes. Threads without
-- a person, or without a reply yet, have none.
create function public.intent_thread_signal(thread uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  company uuid;
begin
  select * into t from public.outreach_threads where id = thread;
  if t.id is null or t.contact_id is null or t.last_inbound_at is null then
    return;
  end if;
  select c.company_id into company from public.contacts c where c.id = t.contact_id and c.workspace_id = t.workspace_id;
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, reason, dedupe_key)
  values (t.workspace_id, company, t.contact_id, 'engagement',
    left(public.intent_reply_reason(t.label) || coalesce(': ' || nullif(btrim(t.subject), ''), ''), 300),
    jsonb_build_object('event', 'reply', 'label', t.label, 'label_source', t.label_source, 'thread_id', t.id, 'batch_id', t.batch_id),
    public.intent_reply_strength(t.label), t.last_inbound_at, 'outreach', public.intent_reply_reason(t.label), 'reply:thread:' || t.id::text)
  on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null
  do update set title = excluded.title, detail = excluded.detail, strength = excluded.strength, event_at = excluded.event_at,
    reason = excluded.reason, company_id = excluded.company_id
  where company_signals.strength is distinct from excluded.strength or company_signals.event_at is distinct from excluded.event_at
    or company_signals.company_id is distinct from excluded.company_id or company_signals.title is distinct from excluded.title;
end;
$$;

create function public.outreach_threads_intent()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.last_inbound_at is not null and new.contact_id is not null
     and (tg_op = 'INSERT' or new.label is distinct from old.label or new.last_inbound_at is distinct from old.last_inbound_at) then
    perform public.intent_thread_signal(new.id);
  end if;
  return null;
end;
$$;
create trigger outreach_threads_intent after insert or update of label, last_inbound_at, contact_id on public.outreach_threads
  for each row execute function public.outreach_threads_intent();

-- ---------------------------------------------------------------------------
-- Visits through tracked links
-- ---------------------------------------------------------------------------

-- A tracked outreach link (/t/c/<token>) that led to the workspace's own
-- pricing page, landing page or website: a visit by a known person. Called by
-- the click route with the exact link from the signed token. Plain clicks
-- elsewhere are counted from outreach_messages.click_count. Returns whether a
-- visit was recorded (once per message and page).
create function public.record_intent_visit(rfc text, url text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_messages;
  company uuid;
  site text;
  host text := lower(substring(url from '^https?://([^/:?#]+)'));
  path text := coalesce(substring(url from '^https?://[^/?#]+(/[^?#]*)'), '/');
  what text;
  strength real;
  n integer;
begin
  if rfc is null or url is null or url !~ '^https?://' or char_length(url) > 2000 then
    return false;
  end if;
  select * into m from public.outreach_messages where rfc_message_id = rfc and direction = 'out' and contact_id is not null order by created_at desc limit 1;
  if m.id is null then
    return false;
  end if;
  select lower(regexp_replace(substring(b.website_url from '^(?:https?://)?([^/:?#]+)'), '^www\.', '')) into site
  from public.business_profiles b where b.workspace_id = m.workspace_id;
  if path ~* '/(pricing|plans|prices|price)(/|$)' then
    what := 'Opened your pricing page';
    strength := 0.7;
  elsif path ~ '^/p/[a-z0-9-]+/[a-z0-9-]+' then
    what := 'Visited your landing page';
    strength := 0.55;
  elsif site is not null and regexp_replace(host, '^www\.', '') = site then
    what := 'Visited your website';
    strength := 0.5;
  else
    return false;
  end if;
  select c.company_id into company from public.contacts c where c.id = m.contact_id and c.workspace_id = m.workspace_id;
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, source_url, reason, dedupe_key)
  values (m.workspace_id, company, m.contact_id, 'engagement', what, jsonb_build_object('event', 'visit', 'message_id', m.id, 'path', left(path, 300)),
    strength, now(), 'outreach', url, what, 'visit:' || m.id::text || ':' || left(md5(url), 12))
  on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- ---------------------------------------------------------------------------
-- The collector
-- ---------------------------------------------------------------------------

-- Records a workspace's engagement since `since` (default: since the last run,
-- or 180 days the first time). Idempotent. Returns how many signals were added.
create function public.intent_collect_engagement(ws uuid, since timestamptz default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  t0 timestamptz := now();
  from_at timestamptz;
  total integer := 0;
  n integer;
  th record;
begin
  select coalesce(since, s.engagement_synced_at - interval '1 hour', now() - interval '180 days') into from_at
  from (select 1) one left join public.intent_settings s on s.workspace_id = ws;

  -- Unibox replies (normally recorded at once by the trigger; this catches up).
  for th in
    select t.id from public.outreach_threads t
    where t.workspace_id = ws and t.contact_id is not null and t.last_inbound_at >= from_at
  loop
    perform public.intent_thread_signal(th.id);
  end loop;

  -- Replies to batches sent before the engine, with no Unibox thread.
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, reason, dedupe_key)
  select i.workspace_id, c.company_id, i.contact_id, 'engagement', 'Replied to your email',
    jsonb_build_object('event', 'reply', 'item_id', i.id, 'batch_id', i.batch_id), 0.85, i.replied_at, 'outreach', 'Replied to your email', 'reply:item:' || i.id::text
  from public.outreach_items i
  join public.contacts c on c.id = i.contact_id and c.workspace_id = i.workspace_id
  where i.workspace_id = ws and i.status = 'replied' and i.replied_at >= from_at
    and not exists (select 1 from public.outreach_threads t where t.item_id = i.id and t.last_inbound_at is not null)
  on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing;
  get diagnostics n = row_count;
  total := total + n;

  -- Clicks and opens on outreach emails.
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, reason, dedupe_key)
  select m.workspace_id, c.company_id, m.contact_id, 'engagement',
    case when m.clicked_at is not null then 'Clicked the link in your email' else 'Opened your email' end,
    jsonb_build_object('event', case when m.clicked_at is not null then 'click' else 'open' end, 'message_id', m.id, 'batch_id', m.batch_id,
      'clicks', m.click_count, 'opens', m.open_count),
    case when m.clicked_at is not null then 0.5 else 0.15 end,
    coalesce(m.clicked_at, m.opened_at), 'outreach',
    case when m.clicked_at is not null then 'Clicked the link in your email' else 'Opened your email' end,
    case when m.clicked_at is not null then 'click:msg:' else 'open:msg:' end || m.id::text
  from public.outreach_messages m
  join public.contacts c on c.id = m.contact_id and c.workspace_id = m.workspace_id
  where m.workspace_id = ws and m.direction = 'out' and coalesce(m.clicked_at, m.opened_at) >= from_at
  on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing;
  get diagnostics n = row_count;
  total := total + n;

  -- Journey email opens.
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, reason, dedupe_key)
  select r.workspace_id, c.company_id, r.contact_id, 'engagement', 'Opened your email',
    jsonb_build_object('event', 'open', 'receipt_id', r.id, 'journey_id', r.journey_id), 0.15, r.opened_at, 'journeys', 'Opened your email', 'open:receipt:' || r.id::text
  from public.message_receipts r
  join public.contacts c on c.id = r.contact_id and c.workspace_id = r.workspace_id
  where r.workspace_id = ws and r.opened_at >= from_at
  on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing;
  get diagnostics n = row_count;
  total := total + n;

  -- Landing-page forms.
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, reason, dedupe_key)
  select s.workspace_id, c.company_id, s.contact_id, 'engagement', left('Filled in your form: ' || p.title, 300),
    jsonb_build_object('event', 'form', 'submission_id', s.id, 'page_id', s.page_id), 0.85, s.created_at, 'landing_page', 'Filled in your form', 'form:' || s.id::text
  from public.page_submissions s
  join public.contacts c on c.id = s.contact_id and c.workspace_id = s.workspace_id
  join public.landing_pages p on p.id = s.page_id
  where s.workspace_id = ws and s.created_at >= from_at
  on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing;
  get diagnostics n = row_count;
  total := total + n;

  -- Livoform survey answers.
  insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, reason, dedupe_key)
  select f.workspace_id, c.company_id, f.contact_id, 'engagement', 'Answered your survey',
    jsonb_build_object('event', 'survey', 'feedback_id', f.id), 0.6, f.created_at, 'livoform', 'Answered your survey', 'survey:' || f.id::text
  from public.feedback f
  join public.contacts c on c.id = f.contact_id and c.workspace_id = f.workspace_id
  where f.workspace_id = ws and f.source = 'livoform' and f.created_at >= from_at
  on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing;
  get diagnostics n = row_count;
  total := total + n;

  insert into public.intent_settings (workspace_id, engagement_synced_at) values (ws, t0)
  on conflict (workspace_id) do update set engagement_synced_at = t0;
  return total;
end;
$$;

-- Workspaces with anything to collect since their last run (cheap existence checks).
create function public.intent_engagement_workspaces()
returns table (workspace_id uuid)
language sql stable security definer set search_path = ''
as $$
  select w.id from public.workspaces w
  left join public.intent_settings s on s.workspace_id = w.id
  where w.suspended_at is null
    and (exists (select 1 from public.outreach_messages m where m.workspace_id = w.id and coalesce(m.clicked_at, m.opened_at) >= coalesce(s.engagement_synced_at, '-infinity'))
      or exists (select 1 from public.outreach_items i where i.workspace_id = w.id and i.replied_at >= coalesce(s.engagement_synced_at, '-infinity'))
      or exists (select 1 from public.message_receipts r where r.workspace_id = w.id and r.opened_at >= coalesce(s.engagement_synced_at, '-infinity'))
      or exists (select 1 from public.page_submissions p where p.workspace_id = w.id and p.contact_id is not null and p.created_at >= coalesce(s.engagement_synced_at, '-infinity'))
      or exists (select 1 from public.feedback f where f.workspace_id = w.id and f.source = 'livoform' and f.contact_id is not null and f.created_at >= coalesce(s.engagement_synced_at, '-infinity')))
  order by w.id
$$;

-- When a person moves to another company, their engagement goes with them.
create function public.contacts_intent_company()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.company_id is distinct from old.company_id then
    update public.company_signals set company_id = new.company_id where contact_id = new.id and workspace_id = new.workspace_id;
  end if;
  return null;
end;
$$;
create trigger contacts_intent_company after update of company_id on public.contacts
  for each row execute function public.contacts_intent_company();

revoke all on function public.intent_reply_strength(text), public.intent_reply_reason(text), public.intent_thread_signal(uuid),
  public.outreach_threads_intent(), public.record_intent_visit(text, text), public.intent_collect_engagement(uuid, timestamptz),
  public.intent_engagement_workspaces(), public.contacts_intent_company()
  from public, anon, authenticated;
grant execute on function public.intent_reply_strength(text), public.intent_reply_reason(text), public.intent_thread_signal(uuid),
  public.record_intent_visit(text, text), public.intent_collect_engagement(uuid, timestamptz), public.intent_engagement_workspaces()
  to service_role;
