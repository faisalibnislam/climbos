-- Unibox basics (docs/audit-basics-2026-12.md item 10): search, bulk actions, a new email from a connected mailbox,
-- forward, attachments, and every conversation recorded against its person.
--
-- 1. Two kinds of outgoing message started in the Unibox: 'new' (a new email) and 'forward'. Threads started here are
--    marked (started_here) so the Unibox can list them under Sent until someone answers.
-- 2. outreach_attachments: files on an email, kept in the database (bytea) so the Mac engine, team sync and backups
--    see them with the message. A file waits unattached (uploaded_by, no message) or on a thread's draft (thread_id,
--    no message) until the email is queued; then it belongs to the message. Received files over 10 MB, or past 25 MB
--    for one email, keep their name and size only (data null).
-- 3. Conversations and their messages point at the person (contact_id) whenever one has the counterpart's address:
--    a trigger fills it on insert (and when a thread finds its person later, its messages follow). The person page
--    reads them with contact_email_history(contact).
-- 4. Sending follows the reply rule (20261201060000_team_roles.sql): only an Owner or Admin queues email; Members
--    write drafts for them. send_outreach_email, forward_outreach_message and send_outreach_reply all check it.
-- 5. outreach_thread_search(ws, q): conversations whose sender, subject or any message's text matches.
-- 6. bulk_update_outreach_threads / bulk_label_outreach_threads: read, unread, archive and labels for many at once,
--    through the single-thread functions (same checks).
-- 7. outreach_unibox_counts adds drafts and sent.

-- The kinds as they stand, plus two (as 20261206100000_outreach_managed_on.sql did, with its helper since dropped).
do $$
declare
  def text;
  vals text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c where c.conname = 'outreach_messages_kind_check' and c.conrelid = 'public.outreach_messages'::regclass;
  if def is null then raise exception 'Check outreach_messages_kind_check not found; update this migration.'; end if;
  select array_agg(distinct x.v order by x.v) into vals
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as v
    union select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union select unnest(array['new', 'forward'])
  ) x
  where x.v <> '';
  if cardinality(vals) < 8 then raise exception 'Check outreach_messages_kind_check lists too few values (%); update this migration.', def; end if;
  alter table public.outreach_messages drop constraint outreach_messages_kind_check;
  execute format('alter table public.outreach_messages add constraint outreach_messages_kind_check check (kind = any (%L::text[]))', vals);
end;
$$;

alter table public.outreach_threads add column started_here boolean not null default false;
create index outreach_threads_started_idx on public.outreach_threads (workspace_id, last_message_at desc) where started_here;
create index outreach_threads_draft_idx on public.outreach_threads (workspace_id, draft_at desc) where draft_body is not null;
create index if not exists outreach_messages_contact_idx on public.outreach_messages (contact_id, created_at desc) where contact_id is not null;

-- ---------------------------------------------------------------------------
-- Attachments
-- ---------------------------------------------------------------------------

create table public.outreach_attachments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  message_id uuid references public.outreach_messages (id) on delete cascade,
  -- A draft's file: on the thread, not yet on a message.
  thread_id uuid references public.outreach_threads (id) on delete cascade,
  uploaded_by uuid references auth.users (id) on delete set null,
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime text not null default 'application/octet-stream' check (char_length(mime) <= 200),
  bytes integer not null check (bytes >= 0),
  -- Null when a received file was too large to keep.
  data bytea check (data is null or octet_length(data) <= 10000000),
  created_at timestamptz not null default now()
);
create index outreach_attachments_message_idx on public.outreach_attachments (message_id) where message_id is not null;
create index outreach_attachments_thread_idx on public.outreach_attachments (thread_id) where thread_id is not null and message_id is null;
create index outreach_attachments_pending_idx on public.outreach_attachments (uploaded_by, created_at) where message_id is null and thread_id is null;
alter table public.outreach_attachments enable row level security;
-- Read the list (never select data in lists: outreach_attachment_file returns one file). Writes go through the RPCs.
create policy outreach_attachments_select on public.outreach_attachments for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.outreach_attachments from anon, authenticated;
-- The list's columns only: a file's bytes come from outreach_attachment_file.
grant select (id, workspace_id, message_id, thread_id, uploaded_by, file_name, mime, bytes, created_at) on public.outreach_attachments to authenticated;
grant all on public.outreach_attachments to service_role;

-- A file name without folders or control characters.
create function public.outreach_file_name(name_in text)
returns text
language sql immutable set search_path = ''
as $$
  select nullif(left(btrim(regexp_replace(regexp_replace(coalesce(name_in, ''), '^.*[/\\]', ''), '[[:cntrl:]"]', '', 'g')), 200), '')
$$;

-- Adds a file to an email being written. With a thread: the thread's draft (everyone on the team sees it); without:
-- waiting for the new email or forward this person is writing. Returns the attachment's id.
create function public.add_outreach_attachment(ws uuid, thread uuid, name_in text, mime_in text, data_b64 text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  bin bytea;
  nm text := public.outreach_file_name(name_in);
  ty text := lower(coalesce(mime_in, ''));
  a uuid;
begin
  if not public.can_edit_workspace(ws) then raise exception 'Only people on the team can attach files.' using errcode = '42501'; end if;
  if thread is not null and not exists (select 1 from public.outreach_threads t where t.id = thread and t.workspace_id = ws) then
    raise exception 'Conversation not found.' using errcode = 'P0002';
  end if;
  if nm is null then raise exception 'Give the file a name.' using errcode = '22023'; end if;
  begin
    bin := decode(coalesce(data_b64, ''), 'base64');
  exception when others then
    raise exception 'Couldn''t read that file. Try again.' using errcode = '22023';
  end;
  if octet_length(bin) = 0 then raise exception '% is empty.', nm using errcode = '22023'; end if;
  if octet_length(bin) > 10000000 then raise exception 'Attach files up to 10 MB. % is larger.', nm using errcode = '22023'; end if;
  if ty !~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$' then ty := 'application/octet-stream'; end if;
  -- Files someone attached and never sent go after a day.
  delete from public.outreach_attachments x where x.uploaded_by = (select auth.uid()) and x.message_id is null and x.thread_id is null and x.created_at < now() - interval '1 day';
  if thread is not null and (select count(*) from public.outreach_attachments x where x.thread_id = thread and x.message_id is null) >= 10 then
    raise exception 'Attach up to 10 files to one email.' using errcode = '22023';
  end if;
  insert into public.outreach_attachments (workspace_id, thread_id, uploaded_by, file_name, mime, bytes, data)
  values (ws, thread, (select auth.uid()), nm, ty, octet_length(bin), bin)
  returning id into a;
  return a;
end;
$$;

-- Takes a file off an email that hasn't gone yet.
create function public.remove_outreach_attachment(att uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  x public.outreach_attachments;
begin
  select * into x from public.outreach_attachments where id = att for update;
  if x.id is null or not public.is_workspace_member(x.workspace_id) then raise exception 'File not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(x.workspace_id) then raise exception 'Only people on the team can change emails.' using errcode = '42501'; end if;
  if x.message_id is not null then raise exception 'This file went with an email, so it stays.' using errcode = '42501'; end if;
  if x.thread_id is null and x.uploaded_by is distinct from (select auth.uid()) then raise exception 'File not found.' using errcode = 'P0002'; end if;
  delete from public.outreach_attachments where id = att;
end;
$$;

-- One file's bytes (base64) for viewing or saving.
create function public.outreach_attachment_file(att uuid)
returns table (file_name text, mime text, data_b64 text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  x public.outreach_attachments;
begin
  select * into x from public.outreach_attachments where id = att;
  if x.id is null or not public.is_workspace_member(x.workspace_id) then raise exception 'File not found.' using errcode = 'P0002'; end if;
  if x.data is null then raise exception '% was too large to keep. Open it in your mailbox.', x.file_name using errcode = 'P0001'; end if;
  return query select x.file_name, x.mime, encode(x.data, 'base64');
end;
$$;

-- Puts the listed files on a queued message: each one waiting for this person, or on this thread's draft. Up to 10
-- files and 20 MB in all (mailboxes refuse emails much over 25 MB once encoded).
create function public.outreach_bind_attachments(ws uuid, ids uuid[], message uuid, thread uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  want integer := coalesce(cardinality(ids), 0);
  got integer;
  total bigint;
begin
  if want = 0 then return; end if;
  if want > 10 then raise exception 'Attach up to 10 files to one email.' using errcode = '22023'; end if;
  select count(*), coalesce(sum(x.bytes), 0) into got, total
  from public.outreach_attachments x
  where x.id = any (ids) and x.workspace_id = ws and x.message_id is null
    and (x.thread_id = thread or (x.thread_id is null and x.uploaded_by = (select auth.uid())));
  if got <> (select count(distinct i) from unnest(ids) i) then raise exception 'A file is missing. Attach it again.' using errcode = 'P0002'; end if;
  if total > 20000000 then raise exception 'Keep the files under 20 MB in all.' using errcode = '22023'; end if;
  update public.outreach_attachments x set message_id = message, thread_id = thread where x.id = any (ids);
end;
$$;

-- ---------------------------------------------------------------------------
-- Conversations on the person
-- ---------------------------------------------------------------------------

-- The workspace's person with this email address, if any.
create function public.outreach_contact_for(ws uuid, address text)
returns uuid
language sql stable set search_path = ''
as $$
  select c.id from public.contacts c where c.workspace_id = ws and lower(c.email) = lower(btrim(address)) limit 1
$$;

create function public.outreach_threads_link_contact()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.contact_id is null and new.counterpart is not null then
    new.contact_id := public.outreach_contact_for(new.workspace_id, new.counterpart);
  end if;
  return new;
end;
$$;
create trigger outreach_threads_link_contact before insert or update of counterpart, contact_id on public.outreach_threads
  for each row execute function public.outreach_threads_link_contact();

create function public.outreach_threads_contact_follow()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.outreach_messages set contact_id = new.contact_id where thread_id = new.id and contact_id is null;
  return null;
end;
$$;
create trigger outreach_threads_contact_follow after update of contact_id on public.outreach_threads
  for each row when (old.contact_id is null and new.contact_id is not null) execute function public.outreach_threads_contact_follow();

create function public.outreach_messages_link_contact()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.contact_id is null then
    if new.thread_id is not null then
      select t.contact_id into new.contact_id from public.outreach_threads t where t.id = new.thread_id;
    end if;
    if new.contact_id is null and new.kind not in ('placement', 'bounce', 'complaint') then
      new.contact_id := public.outreach_contact_for(new.workspace_id, case when new.direction = 'in' then new.from_address else new.to_address end);
    end if;
  end if;
  return new;
end;
$$;
create trigger outreach_messages_link_contact before insert on public.outreach_messages
  for each row execute function public.outreach_messages_link_contact();

-- Every email to and from one person, newest first: campaign emails, replies, new emails and forwards (the person
-- page's history). Placement copies and delivery reports are left out.
create function public.contact_email_history(contact uuid, max_rows integer default 100)
returns table (
  message_id uuid, thread_id uuid, direction text, kind text, status text, subject text, snippet text,
  from_address text, from_name text, to_address text, at timestamptz,
  campaign_id uuid, campaign_name text, mailbox_address text, label text, attachments integer
)
language sql stable security definer set search_path = ''
as $$
  select m.id, m.thread_id, m.direction, m.kind, m.status, m.subject, coalesce(m.snippet, left(m.body_text, 300)),
         m.from_address, m.from_name, m.to_address, coalesce(m.received_at, m.sent_at, m.created_at),
         m.batch_id, b.name, mb.address, t.label,
         (select count(*)::integer from public.outreach_attachments a where a.message_id = m.id)
  from public.outreach_messages m
  join public.contacts c on c.id = m.contact_id
  left join public.outreach_batches b on b.id = m.batch_id
  left join public.outreach_mailboxes mb on mb.id = m.mailbox_id
  left join public.outreach_threads t on t.id = m.thread_id
  where m.contact_id = contact and public.is_workspace_member(c.workspace_id) and m.kind not in ('placement', 'bounce', 'complaint')
  order by coalesce(m.received_at, m.sent_at, m.created_at) desc
  limit least(greatest(coalesce(max_rows, 100), 1), 500)
$$;

-- Existing conversations and messages find their people once.
update public.outreach_threads t set contact_id = public.outreach_contact_for(t.workspace_id, t.counterpart)
where t.contact_id is null and t.counterpart is not null;
update public.outreach_messages m set contact_id = t.contact_id
from public.outreach_threads t where t.id = m.thread_id and m.contact_id is null and t.contact_id is not null;

-- ---------------------------------------------------------------------------
-- Search and bulk actions
-- ---------------------------------------------------------------------------

-- Conversations (newest first, up to 150) whose sender, subject, snippet, draft or any message matches what was typed.
create function public.outreach_thread_search(ws uuid, q text)
returns setof uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  term text := btrim(coalesce(q, ''));
  pat text;
begin
  if not public.is_workspace_member(ws) or char_length(term) not between 1 and 100 then return; end if;
  term := replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_');
  pat := '%' || term || '%';
  return query
  select t.id from public.outreach_threads t
  where t.workspace_id = ws
    and (t.counterpart ilike pat or t.counterpart_name ilike pat or t.subject ilike pat or t.snippet ilike pat or t.draft_body ilike pat
         or exists (select 1 from public.outreach_messages m where m.thread_id = t.id and m.kind not in ('placement')
                      and (m.body_text ilike pat or m.subject ilike pat or m.from_name ilike pat or m.from_address ilike pat or m.to_address ilike pat)))
  order by coalesce(t.last_inbound_at, t.last_message_at, t.draft_at, t.created_at) desc
  limit 150;
end;
$$;

-- The same change on many conversations (update_outreach_thread for each: same checks). Returns how many changed.
create function public.bulk_update_outreach_threads(ids uuid[], patch jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  i uuid;
  n integer := 0;
begin
  if coalesce(cardinality(ids), 0) > 500 then raise exception 'Pick up to 500 conversations at a time.' using errcode = '22023'; end if;
  foreach i in array coalesce(ids, '{}') loop
    perform public.update_outreach_thread(i, patch);
    n := n + 1;
  end loop;
  return n;
end;
$$;

create function public.bulk_label_outreach_threads(ids uuid[], label_in text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  i uuid;
  n integer := 0;
begin
  if coalesce(cardinality(ids), 0) > 500 then raise exception 'Pick up to 500 conversations at a time.' using errcode = '22023'; end if;
  foreach i in array coalesce(ids, '{}') loop
    perform public.set_outreach_thread_label(i, label_in);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- New emails and forwards
-- ---------------------------------------------------------------------------

-- A workspace mailbox that can send now, or an error in plain words.
create function public.outreach_sending_mailbox(ws uuid, mailbox uuid)
returns public.outreach_mailboxes
language plpgsql stable security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
begin
  select * into m from public.outreach_mailboxes x where x.id = mailbox and x.workspace_id = ws;
  if m.id is null then raise exception 'Pick a mailbox to send from.' using errcode = 'P0002'; end if;
  if m.status = 'error' then raise exception '% needs you to sign in again before you can send from it.', m.address using errcode = 'P0001'; end if;
  if not ('send' = any (m.capabilities)) then raise exception '% can''t send email. Connect it again with sending allowed.', m.address using errcode = 'P0001'; end if;
  return m;
end;
$$;

-- A recipient's address, lower case, or an error.
create function public.outreach_recipient(ws uuid, to_in text)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  a text := lower(btrim(coalesce(to_in, '')));
begin
  if a !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' or char_length(a) > 320 then raise exception 'Enter one email address to send to.' using errcode = '22023'; end if;
  if public.address_suppressed(ws, a) or public.outreach_platform_suppressed(a) then raise exception '% asked not to be emailed.', a using errcode = 'P0001'; end if;
  return a;
end;
$$;

-- Saves a new email being written as a draft conversation (Members write them; an Owner or Admin sends). With
-- thread: updates that draft. Returns the thread id.
create function public.save_outreach_new_draft(ws uuid, thread uuid, mailbox uuid, to_in text, subject_in text, body_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  m public.outreach_mailboxes;
  a text := nullif(lower(btrim(coalesce(to_in, ''))), '');
  s text := nullif(btrim(regexp_replace(coalesce(subject_in, ''), '\s+', ' ', 'g')), '');
  b text := nullif(btrim(replace(coalesce(body_in, ''), E'\r\n', E'\n')), '');
begin
  if not public.can_edit_workspace(ws) then raise exception 'Only people on the team can write emails.' using errcode = '42501'; end if;
  select * into m from public.outreach_mailboxes x where x.id = mailbox and x.workspace_id = ws;
  if m.id is null then raise exception 'Pick a mailbox to send from.' using errcode = 'P0002'; end if;
  if char_length(a) > 320 then raise exception 'Enter one email address to send to.' using errcode = '22023'; end if;
  if char_length(s) > 400 then raise exception 'Keep the subject under 400 characters.' using errcode = '22023'; end if;
  if char_length(b) > 10000 then raise exception 'Keep the email under 10,000 characters.' using errcode = '22023'; end if;
  if thread is null then
    insert into public.outreach_threads (workspace_id, mailbox_id, subject, counterpart, started_here, draft_body, draft_source, draft_at)
    values (ws, m.id, s, a, true, coalesce(b, ''), 'person', now())
    returning * into t;
  else
    select * into t from public.outreach_threads x where x.id = thread and x.workspace_id = ws for update;
    if t.id is null then raise exception 'Draft not found.' using errcode = 'P0002'; end if;
    if not t.started_here or exists (select 1 from public.outreach_messages x where x.thread_id = t.id) then
      raise exception 'This email already went. Reply in the conversation instead.' using errcode = 'P0001';
    end if;
    update public.outreach_threads set mailbox_id = m.id, subject = s, counterpart = a, contact_id = case when counterpart is distinct from a then null else contact_id end,
      draft_body = coalesce(b, ''), draft_source = 'person', draft_at = now(), updated_at = now()
    where id = t.id;
  end if;
  return t.id;
end;
$$;

-- Throws away a new email's draft that never went (and its files).
create function public.discard_outreach_new_draft(thread uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
begin
  select * into t from public.outreach_threads x where x.id = thread for update;
  if t.id is null or not public.is_workspace_member(t.workspace_id) then raise exception 'Draft not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(t.workspace_id) then raise exception 'Only people on the team can change emails.' using errcode = '42501'; end if;
  if not t.started_here or exists (select 1 from public.outreach_messages x where x.thread_id = t.id) then
    raise exception 'This email already went, so it stays.' using errcode = 'P0001';
  end if;
  delete from public.outreach_threads where id = t.id;
end;
$$;

-- Queues a new email from a connected mailbox (the engine sends it within a minute). Owners and Admins only: their
-- click is the approval. With thread: sends that draft. request_key makes a double click send one email.
-- Returns { thread, message }.
create function public.send_outreach_email(ws uuid, mailbox uuid, to_in text, subject_in text, body_in text, request_key uuid,
  attachment_ids uuid[] default '{}', thread uuid default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
  t public.outreach_threads;
  a text;
  s text := btrim(regexp_replace(coalesce(subject_in, ''), '\s+', ' ', 'g'));
  b text := btrim(replace(coalesce(body_in, ''), E'\r\n', E'\n'));
  mid uuid;
  tid uuid;
begin
  if not public.is_workspace_member(ws) then raise exception 'Workspace not found.' using errcode = 'P0002'; end if;
  if not (public.can_edit_workspace(ws) and public.is_team_admin()) then
    raise exception 'Only an Owner or Admin can send email. Save a draft and ask one of them to send it.' using errcode = '42501';
  end if;
  if request_key is null then raise exception 'Missing request key.' using errcode = '22023'; end if;
  select x.id, x.thread_id into mid, tid from public.outreach_messages x where x.idempotency_key = 'new:' || request_key::text and x.workspace_id = ws;
  if mid is not null then return jsonb_build_object('thread', tid, 'message', mid); end if;
  m := public.outreach_sending_mailbox(ws, mailbox);
  a := public.outreach_recipient(ws, to_in);
  if char_length(s) not between 1 and 400 then raise exception 'Add a subject (under 400 characters).' using errcode = '22023'; end if;
  if char_length(b) not between 1 and 10000 then raise exception 'Write the email (under 10,000 characters).' using errcode = '22023'; end if;
  if thread is not null then
    select * into t from public.outreach_threads x where x.id = thread and x.workspace_id = ws for update;
    if t.id is null then raise exception 'Draft not found.' using errcode = 'P0002'; end if;
    if not t.started_here or exists (select 1 from public.outreach_messages x where x.thread_id = t.id) then
      raise exception 'This email already went. Reply in the conversation instead.' using errcode = 'P0001';
    end if;
    update public.outreach_threads set mailbox_id = m.id, subject = s, counterpart = a, contact_id = case when counterpart is distinct from a then null else contact_id end,
      snippet = left(b, 300), draft_body = null, draft_source = null, draft_at = null, last_message_at = now(), updated_at = now()
    where id = t.id
    returning * into t;
  else
    insert into public.outreach_threads (workspace_id, mailbox_id, subject, counterpart, snippet, started_here, last_message_at)
    values (ws, m.id, s, a, left(b, 300), true, now())
    returning * into t;
  end if;
  insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, contact_id, direction, kind, status, idempotency_key, rfc_message_id,
    from_address, from_name, to_address, subject, body_text, snippet, queued_by)
  values (ws, m.id, t.id, t.contact_id, 'out', 'new', 'queued', 'new:' || request_key::text,
    '<climbos.n' || replace(gen_random_uuid()::text, '-', '') || '@' || split_part(m.address, '@', 2) || '>',
    m.address, coalesce(m.sender_name, (select x.sender_name from public.outreach_sender(ws) x)), a,
    s, left(b || case when m.signature is not null then E'\n\n' || m.signature else '' end, 20000), left(b, 300), (select auth.uid()))
  returning id into mid;
  perform public.outreach_bind_attachments(ws, attachment_ids, mid, t.id);
  perform public.write_audit(ws, 'outreach.email_queued', 'outreach_thread', t.id::text, jsonb_build_object('message_id', mid));
  return jsonb_build_object('thread', t.id, 'message', mid);
end;
$$;

-- Forwards one message to someone, from the conversation's mailbox, with an optional note on top and the message's
-- files (keep_files). Owners and Admins only. A new conversation with the recipient. Returns { thread, message }.
create function public.forward_outreach_message(message uuid, to_in text, note_in text, request_key uuid,
  keep_files boolean default true, attachment_ids uuid[] default '{}')
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.outreach_messages;
  m public.outreach_mailboxes;
  t public.outreach_threads;
  a text;
  note text := btrim(replace(coalesce(note_in, ''), E'\r\n', E'\n'));
  subj text;
  body text;
  mid uuid;
  tid uuid;
  copied bigint;
begin
  select * into o from public.outreach_messages where id = message;
  if o.id is null or not public.is_workspace_member(o.workspace_id) then raise exception 'Message not found.' using errcode = 'P0002'; end if;
  if not (public.can_edit_workspace(o.workspace_id) and public.is_team_admin()) then
    raise exception 'Only an Owner or Admin can forward email.' using errcode = '42501';
  end if;
  if request_key is null then raise exception 'Missing request key.' using errcode = '22023'; end if;
  select x.id, x.thread_id into mid, tid from public.outreach_messages x where x.idempotency_key = 'fwd:' || request_key::text and x.workspace_id = o.workspace_id;
  if mid is not null then return jsonb_build_object('thread', tid, 'message', mid); end if;
  if o.kind in ('placement', 'complaint') then raise exception 'This message can''t be forwarded.' using errcode = 'P0001'; end if;
  m := public.outreach_sending_mailbox(o.workspace_id, o.mailbox_id);
  a := public.outreach_recipient(o.workspace_id, to_in);
  if char_length(note) > 5000 then raise exception 'Keep the note under 5,000 characters.' using errcode = '22023'; end if;
  subj := coalesce(nullif(o.subject, ''), (select x.subject from public.outreach_threads x where x.id = o.thread_id), '');
  subj := left(case when subj ~* '^fwd?:' then subj else 'Fwd: ' || subj end, 400);
  body := case when note <> '' then note || E'\n\n' else '' end
    || E'---------- Forwarded message ---------\n'
    || 'From: ' || coalesce(nullif(o.from_name, '') || ' <' || o.from_address || '>', o.from_address, '') || E'\n'
    || 'Date: ' || to_char(coalesce(o.received_at, o.sent_at, o.created_at) at time zone 'UTC', 'Dy, DD Mon YYYY HH24:MI') || E' UTC\n'
    || 'Subject: ' || coalesce(o.subject, '') || E'\n'
    || 'To: ' || coalesce(o.to_address, '') || E'\n\n'
    || coalesce(o.body_text, o.snippet, '');
  insert into public.outreach_threads (workspace_id, mailbox_id, subject, counterpart, snippet, started_here, last_message_at)
  values (o.workspace_id, m.id, subj, a, left(coalesce(nullif(note, ''), o.snippet, ''), 300), true, now())
  returning * into t;
  insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, contact_id, direction, kind, status, idempotency_key, rfc_message_id,
    from_address, from_name, to_address, subject, body_text, snippet, queued_by)
  values (o.workspace_id, m.id, t.id, t.contact_id, 'out', 'forward', 'queued', 'fwd:' || request_key::text,
    '<climbos.f' || replace(gen_random_uuid()::text, '-', '') || '@' || split_part(m.address, '@', 2) || '>',
    m.address, coalesce(m.sender_name, (select x.sender_name from public.outreach_sender(o.workspace_id) x)), a,
    subj, left(body || case when m.signature is not null then E'\n\n' || m.signature else '' end, 20000), left(coalesce(nullif(note, ''), o.snippet, ''), 300), (select auth.uid()))
  returning id into mid;
  perform public.outreach_bind_attachments(o.workspace_id, attachment_ids, mid, t.id);
  if keep_files then
    insert into public.outreach_attachments (workspace_id, message_id, thread_id, uploaded_by, file_name, mime, bytes, data)
    select o.workspace_id, mid, t.id, (select auth.uid()), x.file_name, x.mime, x.bytes, x.data
    from public.outreach_attachments x where x.message_id = o.id and x.data is not null order by x.created_at limit 10;
    select coalesce(sum(x.bytes), 0) into copied from public.outreach_attachments x where x.message_id = mid;
    if copied > 20000000 then raise exception 'The files come to more than 20 MB. Forward without them.' using errcode = '22023'; end if;
  end if;
  perform public.write_audit(o.workspace_id, 'outreach.forward_queued', 'outreach_thread', t.id::text, jsonb_build_object('message_id', mid, 'from_message', o.id));
  return jsonb_build_object('thread', t.id, 'message', mid);
end;
$$;

-- Replies (replaces 20261201060000_team_roles.sql): files from the composer, and a draft new email (a conversation
-- started here with nothing sent yet) goes as a new email, not "Re:".
drop function public.send_outreach_reply(uuid, text, uuid);
create function public.send_outreach_reply(thread uuid, body_in text, request_key uuid, attachment_ids uuid[] default '{}')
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
  fresh boolean;
begin
  select * into t from public.outreach_threads where id = thread for update;
  if t.id is null or not public.is_workspace_member(t.workspace_id) then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if not (public.can_edit_workspace(t.workspace_id) and public.is_team_admin()) then raise exception 'Only an Owner or Admin can send replies. Save a draft and ask one of them to send it.' using errcode = '42501'; end if;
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
  fresh := last.id is null and t.started_here;
  if fresh and coalesce(btrim(t.subject), '') = '' then raise exception 'Add a subject before sending.' using errcode = '22023'; end if;
  select coalesce(array_agg(r order by n), '{}') into refs
  from (select distinct on (r) r, n from unnest(coalesce(last.references_ids, '{}') || array_remove(array[last.rfc_message_id], null)) with ordinality u(r, n)) z;
  subj := coalesce(nullif(t.subject, ''), last.subject, '');
  if not fresh then subj := case when subj ~* '^re:' then subj else 'Re: ' || subj end; end if;
  sig := m.signature;
  insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, idempotency_key,
    rfc_message_id, in_reply_to, references_ids, provider_thread_id, from_address, from_name, to_address, subject, body_text, snippet, queued_by)
  values (t.workspace_id, m.id, t.id, t.batch_id, t.item_id, t.contact_id, 'out', case when fresh then 'new' else 'reply' end, 'queued', 'reply:' || request_key::text,
    '<climbos.r' || replace(gen_random_uuid()::text, '-', '') || '@' || split_part(m.address, '@', 2) || '>',
    last.rfc_message_id, refs[greatest(1, cardinality(refs) - 19):], coalesce(t.provider_thread_id, last.provider_thread_id),
    m.address, coalesce(m.sender_name, (select s.sender_name from public.outreach_sender(t.workspace_id) s)), t.counterpart,
    left(subj, 400), left(b || case when sig is not null then E'\n\n' || sig else '' end, 20000), left(b, 300), (select auth.uid()))
  returning id into mid;
  perform public.outreach_bind_attachments(t.workspace_id, attachment_ids, mid, t.id);
  update public.outreach_threads set draft_body = null, draft_source = null, draft_at = null, unread = false,
    last_message_at = case when fresh then now() else last_message_at end, snippet = case when fresh then left(b, 300) else snippet end, updated_at = now()
  where id = t.id;
  perform public.write_audit(t.workspace_id, 'outreach.reply_queued', 'outreach_thread', t.id::text, jsonb_build_object('message_id', mid));
  return mid;
end;
$$;

-- Counts (replaces 20261130280000_outreach_unibox.sql): adds drafts and sent.
create or replace function public.outreach_unibox_counts(ws uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'all', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.last_inbound_at is not null and t.archived_at is null and (t.snoozed_until is null or t.snoozed_until <= now())),
    'unread', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.last_inbound_at is not null and t.archived_at is null and t.unread and (t.snoozed_until is null or t.snoozed_until <= now())),
    'snoozed', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.snoozed_until > now()),
    'drafts', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.draft_body is not null and t.archived_at is null),
    'sent', (select count(*) from public.outreach_threads t where t.workspace_id = ws and t.started_here and t.last_inbound_at is null and t.last_message_at is not null and t.archived_at is null),
    'labels', coalesce((select jsonb_object_agg(x.label, x.n) from (select t.label, count(*) as n from public.outreach_threads t where t.workspace_id = ws and t.label is not null and t.last_inbound_at is not null and t.archived_at is null group by t.label) x), '{}'::jsonb),
    'campaigns', coalesce((select jsonb_object_agg(x.batch_id, x.n) from (select t.batch_id, count(*) as n from public.outreach_threads t where t.workspace_id = ws and t.batch_id is not null and t.last_inbound_at is not null and t.archived_at is null group by t.batch_id) x), '{}'::jsonb),
    'mailboxes', coalesce((select jsonb_object_agg(x.mailbox_id, x.n) from (select t.mailbox_id, count(*) as n from public.outreach_threads t where t.workspace_id = ws and t.last_inbound_at is not null and t.archived_at is null group by t.mailbox_id) x), '{}'::jsonb))
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function
  public.outreach_file_name(text), public.add_outreach_attachment(uuid, uuid, text, text, text), public.remove_outreach_attachment(uuid),
  public.outreach_attachment_file(uuid), public.outreach_bind_attachments(uuid, uuid[], uuid, uuid), public.outreach_contact_for(uuid, text),
  public.outreach_threads_link_contact(), public.outreach_threads_contact_follow(), public.outreach_messages_link_contact(),
  public.contact_email_history(uuid, integer), public.outreach_thread_search(uuid, text), public.bulk_update_outreach_threads(uuid[], jsonb),
  public.bulk_label_outreach_threads(uuid[], text), public.outreach_sending_mailbox(uuid, uuid), public.outreach_recipient(uuid, text),
  public.save_outreach_new_draft(uuid, uuid, uuid, text, text, text), public.discard_outreach_new_draft(uuid),
  public.send_outreach_email(uuid, uuid, text, text, text, uuid, uuid[], uuid), public.forward_outreach_message(uuid, text, text, uuid, boolean, uuid[]),
  public.send_outreach_reply(uuid, text, uuid, uuid[])
from public, anon, authenticated;
grant execute on function
  public.add_outreach_attachment(uuid, uuid, text, text, text), public.remove_outreach_attachment(uuid), public.outreach_attachment_file(uuid),
  public.contact_email_history(uuid, integer), public.outreach_thread_search(uuid, text), public.bulk_update_outreach_threads(uuid[], jsonb),
  public.bulk_label_outreach_threads(uuid[], text), public.save_outreach_new_draft(uuid, uuid, uuid, text, text, text), public.discard_outreach_new_draft(uuid),
  public.send_outreach_email(uuid, uuid, text, text, text, uuid, uuid[], uuid), public.forward_outreach_message(uuid, text, text, uuid, boolean, uuid[]),
  public.send_outreach_reply(uuid, text, uuid, uuid[])
to authenticated;
grant execute on function
  public.outreach_file_name(text), public.add_outreach_attachment(uuid, uuid, text, text, text), public.remove_outreach_attachment(uuid),
  public.outreach_attachment_file(uuid), public.outreach_bind_attachments(uuid, uuid[], uuid, uuid), public.outreach_contact_for(uuid, text),
  public.contact_email_history(uuid, integer), public.outreach_thread_search(uuid, text), public.bulk_update_outreach_threads(uuid[], jsonb),
  public.bulk_label_outreach_threads(uuid[], text), public.outreach_sending_mailbox(uuid, uuid), public.outreach_recipient(uuid, text),
  public.save_outreach_new_draft(uuid, uuid, uuid, text, text, text), public.discard_outreach_new_draft(uuid),
  public.send_outreach_email(uuid, uuid, text, text, text, uuid, uuid[], uuid), public.forward_outreach_message(uuid, text, text, uuid, boolean, uuid[]),
  public.send_outreach_reply(uuid, text, uuid, uuid[])
to service_role;
