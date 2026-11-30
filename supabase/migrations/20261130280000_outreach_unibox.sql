-- climbOS outreach engine, part 3: the Unibox.
--
-- Every reply from every mailbox lands in outreach_threads/outreach_messages
-- (the worker's reply sync: Gmail history and Graph delta queries, matched by
-- Message-ID, In-Reply-To and References; warm-up mail never shows here).
-- Owners and editors label conversations, snooze them, set reminders, keep a
-- draft and send a reply from the same mailbox in the same thread. A reply
-- drafted by climbOS (AI) is only ever sent when a person clicks Send.
--
-- Labels have consequences, the same whether climbOS or a person set them:
-- - Interested / Meeting booked: the person goes on the pipeline (a deal at
--   Qualified or Booked, never moved backwards) and the team is notified.
-- - Unsubscribe: honoured at once: the address is suppressed in this
--   workspace, the contact is marked unsubscribed, and every campaign stops
--   for them (the existing triggers of 20261130130000_outreach_sequences.sql).
-- - A campaign's follow-on sequence for that label starts (if it has one).
-- AI features outreach_label, outreach_draft and outreach_first_line cost one
-- credit each (free on the workspace's own AI key).

-- ---------------------------------------------------------------------------
-- 1. AI features
-- ---------------------------------------------------------------------------

do $$
declare
  extra text[] := array['outreach_label', 'outreach_draft', 'outreach_first_line'];
  def text;
  features text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c
  where c.conname = 'ai_runs_feature_check' and c.conrelid = 'public.ai_runs'::regclass;
  select array_agg(distinct x.k order by x.k) into features
  -- Both forms: "feature in ('a', 'b')" / ARRAY['a'::text] and '{a,b}'::text[].
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union select unnest(extra)
  ) x where x.k <> '';
  if cardinality(features) < 10 or not (features @> array['playbook_draft', 'advisor_ask']) then
    raise exception 'ai_runs_feature_check lists fewer features than expected (%); update this migration.', def;
  end if;
  alter table public.ai_runs drop constraint ai_runs_feature_check;
  execute format('alter table public.ai_runs add constraint ai_runs_feature_check check (feature = any (%L::text[]))', features);
end;
$$;

-- ai_feature_cost() plus the three outreach features (1 each), keeping every
-- feature already listed (patched in place, as in 20261130233000_pb_site.sql).
do $$
declare
  def text := pg_get_functiondef('public.ai_feature_cost(text)'::regprocedure);
  patched text;
begin
  if def ~ 'outreach_label' then
    return;
  end if;
  patched := replace(def, $q$when 'playbook_draft' then 1$q$, $q$when 'playbook_draft' then 1
    when 'outreach_label' then 1
    when 'outreach_draft' then 1
    when 'outreach_first_line' then 1$q$);
  if patched = def then
    raise exception 'ai_feature_cost() no longer lists playbook_draft as expected; update this migration.';
  end if;
  execute patched;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Labels
-- ---------------------------------------------------------------------------

create function public.outreach_label_valid(ws uuid, label_in text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select label_in in ('interested', 'meeting_booked', 'question', 'not_now', 'out_of_office', 'wrong_person', 'not_interested', 'unsubscribe')
    or exists (select 1 from public.outreach_labels l where l.workspace_id = ws and l.key = label_in)
$$;

-- Internal (worker and the functions below): sets a thread's label and does what it means.
create function public.apply_outreach_label(thread uuid, label_in text, source_in text, actor uuid default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  it public.outreach_items;
  ob public.outreach_batches;
  c public.contacts;
  sub jsonb;
  deal uuid;
  want public.deal_stage;
  who text;
begin
  select * into t from public.outreach_threads where id = thread for update;
  if t.id is null then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if label_in is not null and not public.outreach_label_valid(t.workspace_id, label_in) then
    raise exception 'Pick one of the labels.' using errcode = '22023';
  end if;
  if source_in not in ('ai', 'rule', 'person') then raise exception 'Unknown label source.' using errcode = '22023'; end if;
  -- A person's label is never overwritten by climbOS.
  if source_in <> 'person' and t.label_source = 'person' then return; end if;
  update public.outreach_threads set label = label_in, label_source = case when label_in is null then null else source_in end, label_at = now(), updated_at = now()
  where id = t.id;
  if label_in is null or label_in is not distinct from t.label then return; end if;

  select * into c from public.contacts where id = t.contact_id;
  select * into it from public.outreach_items where id = t.item_id;
  select * into ob from public.outreach_batches where id = coalesce(t.batch_id, it.batch_id);
  who := coalesce(nullif(btrim(c.full_name), ''), t.counterpart_name, t.counterpart, 'Someone');

  if label_in = 'unsubscribe' and t.counterpart is not null then
    insert into public.suppressions (workspace_id, value, reason)
    values (t.workspace_id, lower(t.counterpart), 'asked to stop (outreach reply)')
    on conflict (workspace_id, value) do nothing;
    if c.id is not null then
      update public.contacts set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = c.id;
    end if;
    if it.id is not null then
      update public.outreach_items set status = 'opted_out', outcome = 'asked_to_stop', next_send_at = null, sub_next_at = null,
        finished_at = coalesce(finished_at, now()), updated_at = now()
      where id = it.id and status in ('queued', 'emailed', 'replied');
    end if;
  elsif label_in in ('interested', 'meeting_booked') and c.id is not null then
    want := case when label_in = 'meeting_booked' then 'booked' else 'qualified' end;
    select d.id into deal from public.deals d
    where d.workspace_id = t.workspace_id and d.contact_id = c.id and d.stage not in ('won', 'lost')
    order by d.created_at desc limit 1;
    if deal is null then
      insert into public.deals (workspace_id, title, contact_id, company_id, stage, source, created_by)
      values (t.workspace_id, left(coalesce((select co.name from public.companies co where co.id = c.company_id), who), 200), c.id, c.company_id, want, 'outreach', actor)
      returning id into deal;
    else
      update public.deals set stage = want, updated_at = now()
      where id = deal and (stage = 'lead' or (stage = 'qualified' and want = 'booked'));
    end if;
    insert into public.activities (workspace_id, contact_id, company_id, kind, title, details, actor_id)
    values (t.workspace_id, c.id, c.company_id, 'outreach.' || label_in,
      case when label_in = 'interested' then 'Interested in your outreach' else 'Meeting booked from outreach' end,
      jsonb_build_object('thread_id', t.id, 'batch_id', ob.id, 'deal_id', deal, 'labelled_by', source_in), actor);
    perform public.notify(t.workspace_id, 'outreach.interested',
      left(who || case when label_in = 'interested' then ' is interested' else ' booked a meeting' end, 200),
      left(coalesce(t.snippet, ''), 300), public.workspace_path(t.workspace_id, 'outreach/unibox?thread=' || t.id::text), 'editors');
  end if;

  -- A follow-on sequence for this label, if the campaign has one and the person may still be emailed.
  if it.id is not null and ob.engine = 'v2' and label_in <> 'unsubscribe' and it.sub_label is null
     and it.status in ('emailed', 'replied') and public.outreach_item_stop_reason(it) is null then
    select s.value into sub from jsonb_array_elements(coalesce(ob.settings -> 'subsequences', '[]'::jsonb)) s where s.value ->> 'label' = label_in limit 1;
    if sub is not null then
      update public.outreach_items set sub_label = label_in, sub_sent = 0,
        sub_next_at = now() + make_interval(days => greatest(1, least(30, coalesce((sub -> 'steps' -> 0 ->> 'delay_days')::numeric::integer, 2))))
      where id = it.id;
    end if;
  end if;
  perform public.write_audit(t.workspace_id, 'outreach.labelled', 'outreach_thread', t.id::text,
    jsonb_build_object('label', label_in, 'source', source_in));
end;
$$;

-- Owners and editors label a conversation (null clears it).
create function public.set_outreach_thread_label(thread uuid, label_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.outreach_threads where id = thread;
  if ws is null or not public.is_workspace_member(ws) then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(ws) then raise exception 'Only owners and editors can label conversations.' using errcode = '42501'; end if;
  perform public.apply_outreach_label(thread, nullif(btrim(coalesce(label_in, '')), ''), 'person', (select auth.uid()));
end;
$$;

-- unread, archived, snoozed_until, remind_at (owners and editors).
create function public.update_outreach_thread(thread uuid, patch jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  k text;
  at timestamptz;
begin
  select * into t from public.outreach_threads where id = thread for update;
  if t.id is null or not public.is_workspace_member(t.workspace_id) then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(t.workspace_id) then raise exception 'Only owners and editors can change conversations.' using errcode = '42501'; end if;
  if patch is null or jsonb_typeof(patch) <> 'object' then raise exception 'Nothing to change.' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(patch) loop
    if k not in ('unread', 'archived', 'snoozed_until', 'remind_at') then raise exception 'Unknown change: %.', k using errcode = '22023'; end if;
    if k in ('unread', 'archived') and jsonb_typeof(patch -> k) <> 'boolean' then raise exception 'A change is not valid.' using errcode = '22023'; end if;
    if k in ('snoozed_until', 'remind_at') and jsonb_typeof(patch -> k) not in ('string', 'null') then raise exception 'A date is not valid.' using errcode = '22023'; end if;
  end loop;
  if patch ? 'unread' then t.unread := (patch ->> 'unread')::boolean; end if;
  if patch ? 'archived' then t.archived_at := case when (patch ->> 'archived')::boolean then coalesce(t.archived_at, now()) end; end if;
  foreach k in array array['snoozed_until', 'remind_at'] loop
    if patch ? k then
      at := (patch ->> k)::timestamptz;
      if at is not null and (at < now() - interval '1 minute' or at > now() + interval '400 days') then
        raise exception 'Pick a time in the next year.' using errcode = '22023';
      end if;
      if k = 'snoozed_until' then t.snoozed_until := at; else t.remind_at := at; end if;
    end if;
  end loop;
  update public.outreach_threads set unread = t.unread, archived_at = t.archived_at, snoozed_until = t.snoozed_until, remind_at = t.remind_at, updated_at = now()
  where id = t.id;
end;
$$;

-- A draft being written (null clears it). Owners and editors.
create function public.save_outreach_draft(thread uuid, body_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  b text := nullif(btrim(replace(coalesce(body_in, ''), E'\r\n', E'\n')), '');
begin
  select * into t from public.outreach_threads where id = thread for update;
  if t.id is null or not public.is_workspace_member(t.workspace_id) then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(t.workspace_id) then raise exception 'Only owners and editors can write replies.' using errcode = '42501'; end if;
  if char_length(b) > 10000 then raise exception 'Keep the reply under 10,000 characters.' using errcode = '22023'; end if;
  update public.outreach_threads set draft_body = b, draft_source = case when b is null then null else 'person' end, draft_at = now(), updated_at = now()
  where id = t.id;
end;
$$;

-- Sends a reply from the thread's mailbox, in the thread (the worker sends it
-- within a minute). request_key makes a double click send one email.
-- Returns the message id.
create function public.send_outreach_reply(thread uuid, body_in text, request_key uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  m public.outreach_mailboxes;
  b text := btrim(replace(coalesce(body_in, ''), E'\r\n', E'\n'));
  last public.outreach_messages;
  refs text[];
  subj text;
  mid uuid;
  sig text;
begin
  select * into t from public.outreach_threads where id = thread for update;
  if t.id is null or not public.is_workspace_member(t.workspace_id) then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(t.workspace_id) then raise exception 'Only owners and editors can send replies.' using errcode = '42501'; end if;
  if request_key is null then raise exception 'Missing request key.' using errcode = '22023'; end if;
  select id into mid from public.outreach_messages where idempotency_key = 'reply:' || request_key::text and workspace_id = t.workspace_id;
  if mid is not null then return mid; end if;
  if char_length(b) not between 1 and 10000 then raise exception 'Write the reply (under 10,000 characters).' using errcode = '22023'; end if;
  select * into m from public.outreach_mailboxes where id = t.mailbox_id;
  if m.id is null or m.status = 'error' then
    raise exception '% needs you to sign in again before you can reply from it.', coalesce(m.address, 'This mailbox') using errcode = 'P0001';
  end if;
  if t.counterpart is null then raise exception 'This conversation has no one to reply to.' using errcode = 'P0001'; end if;
  if public.address_suppressed(t.workspace_id, t.counterpart) or public.outreach_platform_suppressed(t.counterpart) then
    raise exception 'This person asked not to be emailed.' using errcode = 'P0001';
  end if;
  select * into last from public.outreach_messages x where x.thread_id = t.id and x.direction = 'in' and x.kind = 'reply' order by x.received_at desc nulls last, x.created_at desc limit 1;
  if last.id is null then
    select * into last from public.outreach_messages x where x.thread_id = t.id order by x.created_at desc limit 1;
  end if;
  select coalesce(array_agg(r order by n), '{}') into refs
  from (select distinct on (r) r, n from unnest(coalesce(last.references_ids, '{}') || array_remove(array[last.rfc_message_id], null)) with ordinality u(r, n)) z;
  subj := coalesce(nullif(t.subject, ''), last.subject, '');
  subj := case when subj ~* '^re:' then subj else 'Re: ' || subj end;
  sig := m.signature;
  insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, idempotency_key,
    rfc_message_id, in_reply_to, references_ids, provider_thread_id, from_address, from_name, to_address, subject, body_text, snippet, queued_by)
  values (t.workspace_id, m.id, t.id, t.batch_id, t.item_id, t.contact_id, 'out', 'reply', 'queued', 'reply:' || request_key::text,
    '<climbos.r' || replace(gen_random_uuid()::text, '-', '') || '@' || split_part(m.address, '@', 2) || '>',
    last.rfc_message_id, refs[greatest(1, cardinality(refs) - 19):], coalesce(t.provider_thread_id, last.provider_thread_id),
    m.address, coalesce(m.sender_name, (select s.sender_name from public.outreach_sender(t.workspace_id) s)), t.counterpart,
    left(subj, 400), left(b || case when sig is not null then E'\n\n' || sig else '' end, 20000), left(b, 300), (select auth.uid()))
  returning id into mid;
  update public.outreach_threads set draft_body = null, draft_source = null, draft_at = null, unread = false, updated_at = now() where id = t.id;
  perform public.write_audit(t.workspace_id, 'outreach.reply_queued', 'outreach_thread', t.id::text, jsonb_build_object('message_id', mid));
  return mid;
end;
$$;

-- A workspace's own labels (owners and editors).
create function public.save_outreach_label(ws uuid, name_in text, tone_in text default 'neutral')
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  nm text := btrim(regexp_replace(coalesce(name_in, ''), '\s+', ' ', 'g'));
  k text;
begin
  if not public.can_edit_workspace(ws) then raise exception 'Only owners and editors can add labels.' using errcode = '42501'; end if;
  if char_length(nm) not between 1 and 40 then raise exception 'Name the label (under 40 characters).' using errcode = '22023'; end if;
  if coalesce(tone_in, 'neutral') not in ('good', 'info', 'neutral', 'warn', 'bad') then raise exception 'Pick a colour.' using errcode = '22023'; end if;
  k := left(trim(both '_' from regexp_replace(lower(nm), '[^a-z0-9]+', '_', 'g')), 40);
  if k = '' or public.outreach_label_valid(ws, k) and not exists (select 1 from public.outreach_labels l where l.workspace_id = ws and l.key = k) then
    raise exception 'That label already exists.' using errcode = '23505';
  end if;
  if (select count(*) from public.outreach_labels where workspace_id = ws) >= 20 then raise exception 'At most 20 labels of your own.' using errcode = 'P0001'; end if;
  insert into public.outreach_labels (workspace_id, key, name, tone) values (ws, k, nm, coalesce(tone_in, 'neutral'))
  on conflict (workspace_id, key) do update set name = excluded.name, tone = excluded.tone;
  return k;
end;
$$;

create function public.delete_outreach_label(ws uuid, key_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.can_edit_workspace(ws) then raise exception 'Only owners and editors can remove labels.' using errcode = '42501'; end if;
  update public.outreach_threads set label = null, label_source = null where workspace_id = ws and label = key_in;
  delete from public.outreach_labels where workspace_id = ws and key = key_in;
end;
$$;

-- Counts for the Unibox's filter rail. Security invoker: row-level security keeps it to members.
create function public.outreach_unibox_counts(ws uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'all', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.last_inbound_at is not null and t.archived_at is null and (t.snoozed_until is null or t.snoozed_until <= now())),
    'unread', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.last_inbound_at is not null and t.archived_at is null and t.unread and (t.snoozed_until is null or t.snoozed_until <= now())),
    'snoozed', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.snoozed_until > now()),
    'labels', coalesce((select jsonb_object_agg(x.label, x.n) from (select t.label, count(*) as n from public.outreach_threads t where t.workspace_id = ws and t.label is not null and t.last_inbound_at is not null and t.archived_at is null group by t.label) x), '{}'::jsonb),
    'campaigns', coalesce((select jsonb_object_agg(x.batch_id, x.n) from (select t.batch_id, count(*) as n from public.outreach_threads t where t.workspace_id = ws and t.batch_id is not null and t.last_inbound_at is not null and t.archived_at is null group by t.batch_id) x), '{}'::jsonb),
    'mailboxes', coalesce((select jsonb_object_agg(x.mailbox_id, x.n) from (select t.mailbox_id, count(*) as n from public.outreach_threads t where t.workspace_id = ws and t.last_inbound_at is not null and t.archived_at is null group by t.mailbox_id) x), '{}'::jsonb))
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.outreach_label_valid(uuid, text), public.apply_outreach_label(uuid, text, text, uuid),
  public.set_outreach_thread_label(uuid, text), public.update_outreach_thread(uuid, jsonb), public.save_outreach_draft(uuid, text),
  public.send_outreach_reply(uuid, text, uuid), public.save_outreach_label(uuid, text, text), public.delete_outreach_label(uuid, text),
  public.outreach_unibox_counts(uuid)
from public, anon, authenticated;
grant execute on function
  public.set_outreach_thread_label(uuid, text), public.update_outreach_thread(uuid, jsonb), public.save_outreach_draft(uuid, text),
  public.send_outreach_reply(uuid, text, uuid), public.save_outreach_label(uuid, text, text), public.delete_outreach_label(uuid, text),
  public.outreach_unibox_counts(uuid)
to authenticated;
grant execute on function
  public.outreach_label_valid(uuid, text), public.apply_outreach_label(uuid, text, text, uuid),
  public.set_outreach_thread_label(uuid, text), public.update_outreach_thread(uuid, jsonb), public.save_outreach_draft(uuid, text),
  public.send_outreach_reply(uuid, text, uuid), public.save_outreach_label(uuid, text, text), public.delete_outreach_label(uuid, text),
  public.outreach_unibox_counts(uuid)
to service_role;
