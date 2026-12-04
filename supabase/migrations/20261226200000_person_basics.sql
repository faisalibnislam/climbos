-- People basics (docs/audit-basics-2026-12.md, items 1, 2 and 14): edit a person, their history and notes, a
-- "Never contact" switch, and Add person with a duplicate check.
--
-- 1. contacts gets other emails and phones (the best one stays in email / phone), a location and free-text notes.
-- 2. update_person(): one field (or a few) of a person, changed by hand. Each changed field is marked as the
--    workspace's own in contacts.enrichment.<field> ({ source: 'workspace', manual: true, by, at }), replacing what
--    enrichment or the Directory had written there, so the Directory's propagate() (src/directory/links.rs) never
--    copies over it again; on a contact linked to the Directory its trigger turns the edit into a change row as
--    before. A new address starts unverified. Edits are logged as one 'person.edited' activity per person, field
--    and teammate, refreshed rather than repeated while someone keeps typing (autosave).
-- 3. Notes (activities of kind 'note') can be changed and deleted by their author, or by an Owner or Admin.
-- 4. set_person_never_contact(): puts every address of the person on the do-not-contact list (reason 'manual')
--    without erasing them, or takes those manual entries off again. Entries for any other reason (they
--    unsubscribed, complained, asked to stop, were erased before) are never removed here.
-- 5. person_contact_state(): what stops climbOS emailing the person, for their page.
-- 6. find_people(): people already in the workspace with one of these addresses or this LinkedIn profile.

alter table public.contacts
  add column if not exists other_emails text[] not null default '{}' check (cardinality(other_emails) <= 20),
  add column if not exists other_phones text[] not null default '{}' check (cardinality(other_phones) <= 20),
  add column if not exists location text check (location is null or char_length(location) <= 200),
  add column if not exists notes text check (notes is null or char_length(notes) <= 4000);

create index if not exists contacts_other_emails_idx on public.contacts using gin (other_emails) where other_emails <> '{}';
create index if not exists contacts_linkedin_idx on public.contacts (workspace_id, linkedin_url) where linkedin_url is not null;
create index if not exists enrichment_log_contact_idx on public.enrichment_log (contact_id, created_at desc) where contact_id is not null;
create index if not exists outreach_messages_contact_idx on public.outreach_messages (contact_id, created_at desc) where contact_id is not null;

-- When a note was last changed.
alter table public.activities add column if not exists edited_at timestamptz;

drop policy if exists activities_note_update on public.activities;
create policy activities_note_update on public.activities for update to authenticated
  using (kind = 'note' and public.can_edit_workspace(workspace_id) and (actor_id = (select auth.uid()) or public.is_workspace_owner(workspace_id)))
  with check (kind = 'note' and public.can_edit_workspace(workspace_id));
drop policy if exists activities_note_delete on public.activities;
create policy activities_note_delete on public.activities for delete to authenticated
  using (kind = 'note' and public.can_edit_workspace(workspace_id) and (actor_id = (select auth.uid()) or public.is_workspace_owner(workspace_id)));
-- Only a note's text and its edited time can change.
grant update (title, edited_at), delete on public.activities to authenticated;

create or replace function public.update_person(person uuid, patch jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
  n public.contacts;
  uid uuid := auth.uid();
  k text;
  v jsonb;
  allowed constant text[] := array['full_name', 'first_name', 'last_name', 'role', 'email', 'other_emails', 'phone', 'other_phones',
    'linkedin_url', 'company_id', 'location', 'notes'];
  -- Fields whose source is tracked (the Directory's shared fields, plus email and company).
  tracked constant text[] := array['full_name', 'first_name', 'last_name', 'role', 'email', 'phone', 'linkedin_url', 'company_id', 'location'];
  changed text[] := '{}';
  shown text[];
  other uuid;
  other_name text;
  e text;
  recent bigint;
  emails text[];
  phones text[];
begin
  if patch is null or jsonb_typeof(patch) <> 'object' then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  select * into c from public.contacts where id = person for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Person not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only people on the team can change leads.' using errcode = '42501';
  end if;
  for k in select jsonb_object_keys(patch) loop
    if not k = any (allowed) then
      raise exception 'That field can''t be changed here.' using errcode = '22023';
    end if;
  end loop;

  n := c;
  if patch ? 'full_name' then n.full_name := nullif(left(btrim(patch ->> 'full_name'), 200), ''); end if;
  if patch ? 'first_name' then n.first_name := nullif(left(btrim(patch ->> 'first_name'), 100), ''); end if;
  if patch ? 'last_name' then n.last_name := nullif(left(btrim(patch ->> 'last_name'), 100), ''); end if;
  if patch ? 'role' then n.role := nullif(left(btrim(patch ->> 'role'), 120), ''); end if;
  if patch ? 'phone' then n.phone := nullif(left(btrim(patch ->> 'phone'), 40), ''); end if;
  if patch ? 'location' then n.location := nullif(left(btrim(patch ->> 'location'), 200), ''); end if;
  if patch ? 'notes' then n.notes := nullif(left(btrim(patch ->> 'notes'), 4000), ''); end if;
  if patch ? 'linkedin_url' then n.linkedin_url := nullif(btrim(patch ->> 'linkedin_url'), ''); end if;
  if patch ? 'company_id' then n.company_id := nullif(patch ->> 'company_id', '')::uuid; end if;
  if patch ? 'email' then
    n.email := nullif(lower(btrim(patch ->> 'email')), '');
    if n.email is not null and n.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception 'That email doesn''t look right.' using errcode = '22023';
    end if;
  end if;
  if patch ? 'other_emails' then
    v := patch -> 'other_emails';
    if jsonb_typeof(v) <> 'array' then raise exception 'Other emails must be a list.' using errcode = '22023'; end if;
    emails := '{}';
    for e in select lower(btrim(x)) from jsonb_array_elements_text(v) x loop
      if e = '' then continue; end if;
      if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(e) > 320 then
        raise exception '"%" doesn''t look like an email.', left(e, 80) using errcode = '22023';
      end if;
      if not e = any (emails) then emails := emails || e; end if;
    end loop;
    n.other_emails := emails;
  end if;
  if patch ? 'other_phones' then
    v := patch -> 'other_phones';
    if jsonb_typeof(v) <> 'array' then raise exception 'Other phones must be a list.' using errcode = '22023'; end if;
    phones := '{}';
    for e in select btrim(x) from jsonb_array_elements_text(v) x loop
      if e = '' then continue; end if;
      if char_length(e) > 40 then raise exception 'Phone numbers are at most 40 characters.' using errcode = '22023'; end if;
      if not e = any (phones) then phones := phones || e; end if;
    end loop;
    n.other_phones := phones;
  end if;
  -- The main address and number are never repeated among the others.
  n.other_emails := array(select x from unnest(n.other_emails) x where x is distinct from n.email);
  n.other_phones := array(select x from unnest(n.other_phones) x where x is distinct from n.phone);
  if cardinality(n.other_emails) > 20 or cardinality(n.other_phones) > 20 then
    raise exception 'Keep it to 20 other emails and 20 other phones.' using errcode = '22023';
  end if;
  if n.full_name is null and n.email is null and (c.full_name is not null or c.email is not null) then
    raise exception 'A person needs a name or an email.' using errcode = '22023';
  end if;

  if n.email is distinct from c.email and n.email is not null then
    select x.id, coalesce(nullif(btrim(x.full_name), ''), x.email) into other, other_name
    from public.contacts x where x.workspace_id = c.workspace_id and lower(x.email) = n.email and x.id <> c.id limit 1;
    if other is not null then
      raise exception '% already has that email.', other_name using errcode = '23505', detail = other::text;
    end if;
  end if;
  if n.company_id is distinct from c.company_id and n.company_id is not null
     and not exists (select 1 from public.companies co where co.id = n.company_id and co.workspace_id = c.workspace_id) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;

  foreach k in array allowed loop
    if (to_jsonb(n) -> k) is distinct from (to_jsonb(c) -> k) then changed := changed || k; end if;
  end loop;
  if cardinality(changed) = 0 then
    return jsonb_build_object('id', c.id, 'changed', '[]'::jsonb);
  end if;

  -- A hand edit wins: it replaces what enrichment or the Directory wrote for that field.
  foreach k in array changed loop
    if k = any (tracked) then
      n.enrichment := jsonb_set(coalesce(n.enrichment, '{}'), array[k],
        jsonb_build_object('source', 'workspace', 'manual', true, 'by', uid, 'at', now()));
    end if;
  end loop;
  if 'email' = any (changed) then
    n.email_status := case when n.email is null then null else 'unverified' end;
    n.email_check := null;
    n.email_checked_at := null;
  end if;

  update public.contacts set
    full_name = n.full_name, first_name = n.first_name, last_name = n.last_name, role = n.role,
    email = n.email, other_emails = n.other_emails, phone = n.phone, other_phones = n.other_phones,
    linkedin_url = n.linkedin_url, company_id = n.company_id, location = n.location, notes = n.notes,
    enrichment = n.enrichment, email_status = n.email_status, email_check = n.email_check,
    email_checked_at = n.email_checked_at, updated_at = now()
  where id = c.id;

  -- One "edited" line per person, field set and teammate while they keep typing.
  shown := array(select x from unnest(changed) x where x not in ('first_name', 'last_name'));
  if cardinality(shown) = 0 then shown := array['full_name']; end if;
  select a.id into recent from public.activities a
  where a.contact_id = c.id and a.kind = 'person.edited' and a.actor_id is not distinct from uid
    and a.details -> 'fields' = to_jsonb(shown) and a.created_at > now() - interval '15 minutes'
  order by a.created_at desc limit 1;
  if recent is not null then
    update public.activities set created_at = now() where id = recent;
  else
    -- The person's own history only (not their company's).
    insert into public.activities (workspace_id, contact_id, kind, title, details, actor_id)
    values (c.workspace_id, c.id, 'person.edited', 'Edited by hand', jsonb_build_object('fields', to_jsonb(shown)), uid);
  end if;
  return jsonb_build_object('id', c.id, 'changed', to_jsonb(changed));
end;
$$;
revoke all on function public.update_person(uuid, jsonb) from public, anon;
grant execute on function public.update_person(uuid, jsonb) to authenticated, service_role;

-- Every address that stops climbOS emailing the person, with the reason.
create or replace function public.person_contact_state(person uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.contacts;
  addrs text[];
  blocks jsonb;
begin
  select * into c from public.contacts where id = person;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Person not found.' using errcode = 'P0002';
  end if;
  addrs := array(select distinct lower(btrim(x)) from unnest(array_prepend(c.email, c.other_emails)) x where x is not null and position('@' in x) > 1);
  select coalesce(jsonb_agg(jsonb_build_object(
      'value', case when s.value like 'sha256:%' then a else s.value end,
      'reason', s.reason,
      'kind', case when s.value like 'sha256:%' then 'erased' when position('@' in s.value) = 0 then 'domain' else 'address' end,
      'manual', s.reason = 'manual',
      'at', s.created_at) order by s.created_at), '[]'::jsonb)
  into blocks
  from unnest(addrs) a
  join public.suppressions s on s.workspace_id = c.workspace_id and s.value in (
    a, split_part(a, '@', 2), 'sha256:' || encode(sha256(convert_to(a, 'UTF8')), 'hex'));
  return jsonb_build_object(
    'addresses', to_jsonb(addrs),
    'unsubscribed_at', c.unsubscribed_at,
    'outreach_status', c.outreach_status,
    'blocks', blocks,
    'never_contact', exists (select 1 from jsonb_array_elements(blocks) b where (b ->> 'manual')::boolean));
end;
$$;
revoke all on function public.person_contact_state(uuid) from public, anon;
grant execute on function public.person_contact_state(uuid) to authenticated, service_role;

create or replace function public.set_person_never_contact(person uuid, never boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
  uid uuid := auth.uid();
  addrs text[];
  n integer := 0;
begin
  select * into c from public.contacts where id = person for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Person not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only people on the team can change leads.' using errcode = '42501';
  end if;
  addrs := array(select distinct lower(btrim(x)) from unnest(array_prepend(c.email, c.other_emails)) x where x is not null and position('@' in x) > 1);
  if cardinality(addrs) = 0 then
    raise exception 'Add an email first: the do-not-contact list works by address.' using errcode = '22023';
  end if;
  if never then
    insert into public.suppressions (workspace_id, value, reason, created_by)
    select c.workspace_id, a, 'manual', uid from unnest(addrs) a
    on conflict (workspace_id, value) do nothing;
    get diagnostics n = row_count;
  else
    -- Only the entries this switch adds; an unsubscribe, a complaint or an erasure stays.
    delete from public.suppressions s where s.workspace_id = c.workspace_id and s.value = any (addrs) and s.reason = 'manual';
    get diagnostics n = row_count;
  end if;
  if n > 0 then
    insert into public.activities (workspace_id, contact_id, kind, title, details, actor_id)
    values (c.workspace_id, c.id, 'person.never_contact',
      case when never then 'Marked never contact' else 'Never contact turned off' end,
      jsonb_build_object('on', never, 'addresses', n), uid);
  end if;
  return public.person_contact_state(person);
end;
$$;
revoke all on function public.set_person_never_contact(uuid, boolean) from public, anon;
grant execute on function public.set_person_never_contact(uuid, boolean) to authenticated, service_role;

-- People in the workspace with one of these addresses (main or other) or this LinkedIn profile: Add person
-- offers to open them instead of adding a second record.
create or replace function public.find_people(ws uuid, emails text[], linkedin text default null)
returns table (id uuid, full_name text, email text, matched_on text)
language sql stable security invoker set search_path = ''
as $$
  with want as (select array(select distinct lower(btrim(x)) from unnest(coalesce(emails, '{}')) x where btrim(x) <> '') as e)
  select c.id, c.full_name, c.email,
    case when lower(c.email) = any (w.e) or c.other_emails && w.e then 'email' else 'linkedin' end
  from public.contacts c, want w
  where c.workspace_id = ws
    and ((cardinality(w.e) > 0 and (lower(c.email) = any (w.e) or c.other_emails && w.e))
      or (nullif(btrim(linkedin), '') is not null and c.linkedin_url = btrim(linkedin)))
  order by c.created_at
  limit 5
$$;
grant execute on function public.find_people(uuid, text[], text) to authenticated, service_role;

-- 7. Erasing a person covers their other emails and phones too (same steps as 20261129320000_security_hardening.sql
--    for the main ones): form answers, receipts and email events found by any of them are scrubbed, campaign rows
--    for any address removed, and each address that was (or should stay) suppressed is kept only as a hash. Without
--    this, a "Never contact" entry for an other email would outlive the erasure in plain text.
create or replace function public.erase_contact(contact uuid, suppress boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
  ems text[];
  phs text[];
  em text;
  receipts uuid[];
begin
  select * into c from public.contacts where id = contact for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Contact not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only people on the team can erase people.' using errcode = '42501';
  end if;
  ems := array(select distinct lower(btrim(x)) from unnest(array_prepend(c.email, coalesce(c.other_emails, '{}'))) x where nullif(btrim(x), '') is not null);
  phs := array(select distinct btrim(x) from unnest(array_prepend(c.phone, coalesce(c.other_phones, '{}'))) x where nullif(btrim(x), '') is not null);

  update public.page_submissions s
  set fields = '{"erased": true}', user_agent_hash = null, contact_id = null
  where s.workspace_id = c.workspace_id
    and (s.contact_id = c.id or lower(s.fields ->> 'email') = any (ems) or s.fields ->> 'phone' = any (phs));

  select coalesce(array_agg(r.id), '{}') into receipts from public.message_receipts r
  where r.workspace_id = c.workspace_id and (r.contact_id = c.id or lower(r.to_address) = any (ems) or r.to_address = any (phs));
  update public.message_receipts set to_address = 'erased', contact_id = null where id = any (receipts);

  update public.email_events e set address = null, payload = '{"erased": true}'
  where e.workspace_id = c.workspace_id and (e.receipt_id = any (receipts) or lower(e.address) = any (ems));

  foreach em in array ems loop
    delete from public.outreach_items i where i.workspace_id = c.workspace_id and i.email = em;
    if coalesce(suppress, true) or c.unsubscribed_at is not null or exists (
         select 1 from public.suppressions s
         where s.workspace_id = c.workspace_id and s.value = em and (public.suppression_is_durable(s.reason) or s.reason = 'manual')) then
      insert into public.suppressions (workspace_id, value, reason)
      values (c.workspace_id, 'sha256:' || encode(sha256(convert_to(em, 'UTF8')), 'hex'), 'erased')
      on conflict (workspace_id, value) do nothing;
    end if;
    delete from public.suppressions s where s.workspace_id = c.workspace_id and s.value = em;
  end loop;

  delete from public.contacts where id = c.id;
  perform public.write_audit(c.workspace_id, 'contact.erased', 'contact', c.id::text, '{}');
end;
$$;
