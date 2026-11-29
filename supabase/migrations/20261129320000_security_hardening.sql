-- Security and compliance hardening (review of 2026-11-29).
--
-- Safe on a database that already has every earlier migration (and whatever
-- 20261129300000 / 20261129310000 add): every change is a create-or-replace,
-- an "if not exists", or a catalogue-driven loop. Sections:
--
--   1. Default privileges (H2)                12. Platform admin limits (M8)
--   2. job_requests insert (M4)               13. Free plan expiry, top-up refunds (M9)
--   3. Connections (M1, set_connection_settings) 14. Lows
--   4. Durable unsubscribes (M2)              15. Legacy owner functions
--   5. Consent records and evidence (M3)      16. Managed outreach switch, cold outreach rules
--   6. Landing form (M3)                      17. Erasure, export, retention
--   7. Approved media (H3)                    18. Ad special categories
--   8. Journey sender snapshot (M5)           19. my_workspace_ids() and policies (M10)
--   9. Ad pause while launching (M6)          20. Missing foreign key indexes (M10)
--  10. Users can be deleted (M7)              21. Function grants (H2), last so it
--  11. API keys follow ownership                  covers everything above

-- ---------------------------------------------------------------------------
-- 1. Default privileges (H2)
-- ---------------------------------------------------------------------------
-- Supabase grants every new function, table and sequence in public to anon and
-- authenticated. From here on nothing is granted by default: each migration
-- grants what it means to. (Section 21 cleans up what already exists.)

alter default privileges in schema public revoke all on functions from public, anon, authenticated;
-- PUBLIC's execute on new functions is a global default, which a per-schema
-- entry can't take away (only functions this role creates from now on).
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public grant all on functions to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

-- No table or sequence in public is for anon: public pages go through functions.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. job_requests: only through enqueue_job (M4)
-- ---------------------------------------------------------------------------
revoke insert on public.job_requests from authenticated;

-- ---------------------------------------------------------------------------
-- 3. Connections (M1)
-- ---------------------------------------------------------------------------
-- Which providers people may connect, and who. Mailboxes, AI keys and ad
-- accounts spend money or send as the business: owners only. Analytics, stores,
-- forms and social accounts: owners and editors. Anything else is refused.

create or replace function public.connection_provider_role(provider_in text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when provider_in in ('gmail', 'outlook', 'meta_ads', 'google_ads') or provider_in like 'ai\_%' then 'owner'
    when provider_in in ('google', 'livoform', 'shopify', 'stripe', 'woocommerce')
      or provider_in in ('social_linkedin', 'social_x', 'social_facebook', 'social_instagram', 'social_threads', 'social_bluesky')
      then 'editor'
  end
$$;

create or replace function public.save_connection(ws uuid, provider_in text, external_id_in text, label text, scopes_in text[], secret text, settings_in jsonb default '{}')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
  need text := public.connection_provider_role(provider_in);
begin
  if need is null then
    raise exception 'climbOS can''t connect that service.' using errcode = '22023';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can connect services.' using errcode = '42501';
  end if;
  if need = 'owner' and not public.is_workspace_owner(ws) then
    raise exception 'Only workspace owners can connect this.' using errcode = '42501';
  end if;
  if settings_in is not null and jsonb_typeof(settings_in) <> 'object' then
    raise exception 'Connection settings must be an object.' using errcode = '22023';
  end if;
  insert into public.connections (workspace_id, provider, external_id, account_label, scopes, secret_ciphertext, settings, connected_by, status)
  values (ws, provider_in, external_id_in, label, scopes_in, secret, coalesce(settings_in, '{}'), (select auth.uid()), 'connected')
  on conflict (workspace_id, provider, external_id) do update set
    account_label = excluded.account_label, scopes = excluded.scopes, secret_ciphertext = excluded.secret_ciphertext,
    settings = public.connections.settings || excluded.settings, status = 'connected', last_error = null, updated_at = now()
  returning id into cid;
  perform public.write_audit(ws, 'connection.saved', 'connection', cid::text, jsonb_build_object('provider', provider_in, 'account', label));
  return cid;
end;
$$;

create or replace function public.connection_secret(conn uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.connections;
begin
  select * into c from public.connections where id = conn;
  if c.id is null or not public.can_edit_workspace(c.workspace_id)
     or (c.provider in ('gmail', 'outlook') and not public.is_workspace_owner(c.workspace_id)) then
    raise exception 'Connection not found.' using errcode = 'P0002';
  end if;
  return c.secret_ciphertext;
end;
$$;

-- People no longer write connections directly: settings go through
-- set_connection_settings, errors through record_connection_error.
revoke update on public.connections from authenticated;

-- Changes the settings people may choose on a connection. Only keys listed for
-- the provider are written; others in `settings` are ignored, so callers can
-- send the whole object back. Store identity (shop, site URL) never changes here.
create or replace function public.set_connection_settings(conn uuid, settings jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.connections;
  allowed text[];
  k text;
  v jsonb;
  patch jsonb := '{}';
begin
  select * into c from public.connections where id = conn for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Connection not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only owners and editors can change connections.' using errcode = '42501';
  end if;
  if settings is null or jsonb_typeof(settings) <> 'object' or octet_length(settings::text) > 200000 then
    raise exception 'Connection settings must be an object.' using errcode = '22023';
  end if;
  allowed := case
    when c.provider = 'google' then array['searchConsoleSite', 'analyticsProperty']
    when c.provider like 'social\_%' then array['primary']
    when c.provider in ('shopify', 'stripe', 'woocommerce') then array['currency', 'insights', 'insightsWindow', 'sync']
    when c.provider = 'livoform' then array['lastImportAt', 'lastImportRunAt']
    -- What the platform listed for the sign-in (refreshAdConnection); tokens stay sealed.
    when c.provider = 'meta_ads' then array['adAccounts', 'pages', 'tokenExpiresAt', 'discoveredAt', 'discoveryError']
    when c.provider = 'google_ads' then array['customers', 'discoveredAt', 'discoveryError']
    else array[]::text[]
  end;
  for k, v in select e.key, e.value from jsonb_each(settings) e loop
    continue when not (k = any (allowed));
    if k = 'searchConsoleSite' and v <> 'null'::jsonb and not (
         jsonb_typeof(v) = 'string' and char_length(v #>> '{}') <= 300
         and (v #>> '{}') ~* '^(sc-domain:[a-z0-9.-]+|https?://[^\s]+)$'
         and coalesce(c.settings -> 'searchConsoleSites', '[]'::jsonb) @> jsonb_build_array(v)) then
      raise exception 'Choose a Search Console site from the list.' using errcode = '22023';
    end if;
    if k = 'analyticsProperty' and v <> 'null'::jsonb and not (
         jsonb_typeof(v) = 'string' and (v #>> '{}') ~ '^\d{1,20}$'
         and exists (select 1 from jsonb_array_elements(coalesce(c.settings -> 'analyticsProperties', '[]'::jsonb)) p
                     where p ->> 'id' = v #>> '{}')) then
      raise exception 'Choose an Analytics property from the list.' using errcode = '22023';
    end if;
    if k = 'primary' and jsonb_typeof(v) <> 'boolean' then
      raise exception 'primary must be true or false.' using errcode = '22023';
    end if;
    if k in ('lastImportAt', 'lastImportRunAt') and not (jsonb_typeof(v) = 'string' and char_length(v #>> '{}') <= 40) then
      raise exception '% must be a date.', k using errcode = '22023';
    end if;
    if k in ('adAccounts', 'pages', 'customers') and jsonb_typeof(v) <> 'array' then
      raise exception '% must be a list.', k using errcode = '22023';
    end if;
    if k = 'currency' and v <> 'null'::jsonb and not (jsonb_typeof(v) = 'string' and (v #>> '{}') ~ '^[A-Z]{3}$') then
      raise exception 'currency must be a three-letter code.' using errcode = '22023';
    end if;
    patch := patch || jsonb_build_object(k, v);
  end loop;
  update public.connections x set settings = x.settings || patch, updated_at = now() where x.id = c.id;
end;
$$;

-- Marks a connection as failing (a sync that broke), with a short reason.
create or replace function public.record_connection_error(conn uuid, message text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.connections;
begin
  select * into c from public.connections where id = conn;
  if c.id is null or not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Connection not found.' using errcode = 'P0002';
  end if;
  update public.connections
  set status = case when status = 'revoked' then status else 'error' end,
      last_error = left(coalesce(nullif(btrim(message), ''), 'Sync failed'), 300), updated_at = now()
  where id = c.id;
end;
$$;

-- Mailboxes, own AI keys and ad accounts are removed by owners only.
drop policy if exists connections_delete on public.connections;
create policy connections_delete on public.connections for delete to authenticated
  using (public.can_edit_workspace(workspace_id)
    and (public.connection_provider_role(provider) is distinct from 'owner'
         or public.is_workspace_owner(workspace_id)));
drop policy if exists connections_update on public.connections;

-- ---------------------------------------------------------------------------
-- 4. Durable unsubscribes (M2)
-- ---------------------------------------------------------------------------
-- A suppression someone earned (unsubscribed, bounced, complained, asked to
-- stop, erased) can't be edited or deleted by people directly; owners can lift
-- one through remove_suppression, which is audited. Manual entries stay editable.

create or replace function public.suppression_is_durable(reason text)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(reason, '') not in ('manual', 'requested', 'deleted')
$$;

create or replace function public.suppressions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') and public.suppression_is_durable(old.reason) then
    raise exception 'This address unsubscribed, bounced or complained, so it stays on the do-not-contact list. A workspace owner can lift it.'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists suppressions_guard on public.suppressions;
create trigger suppressions_guard before update or delete on public.suppressions
  for each row execute function public.suppressions_guard();

-- Owner-only, audited way to lift any suppression.
create or replace function public.remove_suppression(ws uuid, value_in text, why text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  s public.suppressions;
begin
  if not public.is_workspace_owner(ws) or not public.workspace_is_active(ws) then
    raise exception 'Only workspace owners can lift a suppression.' using errcode = '42501';
  end if;
  if coalesce(char_length(btrim(why)), 0) < 5 then
    raise exception 'Say why this address may be contacted again.' using errcode = '22023';
  end if;
  delete from public.suppressions where workspace_id = ws and value = lower(btrim(value_in)) returning * into s;
  if s.id is null then return false; end if;
  perform public.write_audit(ws, 'suppression.removed', 'suppression', s.id::text,
    jsonb_build_object('value', s.value, 'reason', s.reason, 'why', left(btrim(why), 500)));
  return true;
end;
$$;

-- True when this address (or its domain) is suppressed in the workspace,
-- including erased people kept only as a hash.
create or replace function public.address_suppressed(ws uuid, address text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select address is not null and position('@' in address) > 1 and exists (
    select 1 from public.suppressions s
    where s.workspace_id = ws and s.value in (
      lower(btrim(address)),
      lower(split_part(btrim(address), '@', 2)),
      'sha256:' || encode(sha256(convert_to(lower(btrim(address)), 'UTF8')), 'hex')))
$$;

-- Hashed suppressions (left behind when a person is erased).
alter table public.suppressions drop constraint if exists suppressions_value_check;
alter table public.suppressions add constraint suppressions_value_check
  check (value = lower(value) and (position('@' in value) > 1 or value ~ '^[a-z0-9.-]+\.[a-z]{2,}$' or value ~ '^sha256:[0-9a-f]{64}$'));

-- A contact added (again) with an address that unsubscribed or was erased comes
-- back unsubscribed, and an erased address is suppressed in plain form again
-- now that the business holds it once more.
create or replace function public.contacts_remember_unsubscribe()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  e text := lower(btrim(new.email));
  h text;
begin
  if e is null or position('@' in e) <= 1 then return new; end if;
  if tg_op = 'UPDATE' and lower(btrim(old.email)) is not distinct from e then return new; end if;
  h := 'sha256:' || encode(sha256(convert_to(e, 'UTF8')), 'hex');
  if exists (select 1 from public.suppressions s where s.workspace_id = new.workspace_id and s.value = h) then
    insert into public.suppressions (workspace_id, value, reason) values (new.workspace_id, e, 'erased')
    on conflict (workspace_id, value) do nothing;
    new.unsubscribed_at := coalesce(new.unsubscribed_at, now());
  elsif exists (select 1 from public.suppressions s where s.workspace_id = new.workspace_id and s.value = e
                and s.reason in ('unsubscribed', 'complained')) then
    new.unsubscribed_at := coalesce(new.unsubscribed_at, now());
  end if;
  return new;
end;
$$;
drop trigger if exists contacts_remember_unsubscribe on public.contacts;
create trigger contacts_remember_unsubscribe before insert or update of email on public.contacts
  for each row execute function public.contacts_remember_unsubscribe();

-- Enrollments: an unsubscribed (or finished) enrollment never becomes active
-- again, and nobody is enrolled while unsubscribed or suppressed. Inserts of
-- such people are skipped (so bulk enrolments keep the rest); updates fail.
create or replace function public.journey_enrollments_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
  ch text;
  blocked text;
begin
  -- (Security definer, so the caller's role is read from the session, not current_user.)
  if tg_op = 'UPDATE' and old.state in ('unsubscribed', 'completed', 'failed') and new.state is distinct from old.state
     and coalesce(current_setting('role', true), '') in ('authenticated', 'anon') then
    raise exception 'This enrollment has ended and can''t be restarted.' using errcode = '42501';
  end if;
  if new.state <> 'active' or (tg_op = 'UPDATE' and old.state = 'active') then
    return new;
  end if;
  select * into c from public.contacts where id = new.contact_id;
  select j.channel into ch from public.journeys j where j.id = new.journey_id;
  blocked := case
    when c.id is null then 'missing'
    when c.unsubscribed_at is not null then 'This person unsubscribed.'
    when ch = 'email' and public.address_suppressed(c.workspace_id, c.email) then 'This address is on the do-not-contact list.'
    when ch in ('sms', 'whatsapp') and not public.contact_marketing_ok(c.id, ch) then 'This person hasn''t agreed to messages on this channel.'
  end;
  if blocked is null then return new; end if;
  if tg_op = 'INSERT' then return null; end if;
  raise exception '%', blocked using errcode = '42501';
end;
$$;

drop trigger if exists journey_enrollments_guard on public.journey_enrollments;
create trigger journey_enrollments_guard before insert or update on public.journey_enrollments
  for each row execute function public.journey_enrollments_guard();

create or replace function public.outreach_items_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
begin
  select * into c from public.contacts where id = new.contact_id;
  if c.id is null or c.unsubscribed_at is not null
     or public.address_suppressed(new.workspace_id, new.email)
     or public.outreach_platform_suppressed(new.email)
     or public.is_free_mail(new.email) then
    return null;
  end if;
  return new;
end;
$$;
drop trigger if exists outreach_items_guard on public.outreach_items;
create trigger outreach_items_guard before insert on public.outreach_items
  for each row execute function public.outreach_items_guard();

-- ---------------------------------------------------------------------------
-- 5. Consent records and evidence (M3, per-channel consent)
-- ---------------------------------------------------------------------------
-- One row per consent given or withdrawn: which channel, for what purpose
-- (marketing, or answering an enquiry, which never makes someone eligible for
-- journeys), the exact wording, when, where and who recorded it.

create table if not exists public.contact_consents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  channel text not null check (channel in ('email', 'sms', 'whatsapp')),
  purpose text not null check (purpose in ('marketing', 'enquiry')),
  basis public.consent_basis not null,
  granted boolean not null,
  wording text check (char_length(wording) <= 2000),
  source text not null check (char_length(source) between 1 and 300),
  evidence jsonb not null default '{}' check (jsonb_typeof(evidence) = 'object' and octet_length(evidence::text) <= 4000),
  recorded_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists contact_consents_contact_idx on public.contact_consents (contact_id, channel, created_at desc);
create index if not exists contact_consents_workspace_idx on public.contact_consents (workspace_id, created_at desc);
alter table public.contact_consents enable row level security;
drop policy if exists contact_consents_select on public.contact_consents;
create policy contact_consents_select on public.contact_consents for select to authenticated
  using (public.is_workspace_member(workspace_id));
revoke all on public.contact_consents from anon, authenticated;
grant all on public.contact_consents to service_role;
grant select on public.contact_consents to authenticated;

-- The channels a contact agreed to marketing on. Null for contacts from before
-- per-channel records (their contacts.consent still applies to email only).
alter table public.contacts add column if not exists marketing_channels text[]
  check (marketing_channels is null or marketing_channels <@ array['email', 'sms', 'whatsapp']::text[]);

create or replace function public.contact_consents_apply()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- A request recorded without being applied (an existing contact on a public form) changes nothing.
  if new.purpose = 'marketing' and coalesce(new.evidence ->> 'applied', 'true') <> 'false' then
    update public.contacts c
    set marketing_channels = case when new.granted
        then (select array_agg(distinct x order by x) from unnest(coalesce(c.marketing_channels, '{}') || array[new.channel]) x)
        else array_remove(coalesce(c.marketing_channels, '{}'), new.channel) end
    where c.id = new.contact_id;
  end if;
  return new;
end;
$$;
drop trigger if exists contact_consents_apply on public.contact_consents;
create trigger contact_consents_apply after insert on public.contact_consents
  for each row execute function public.contact_consents_apply();

-- May this contact get marketing on this channel? Email falls back to the
-- legacy contacts.consent for contacts without per-channel records; SMS and
-- WhatsApp always need their own opt-in.
create or replace function public.contact_marketing_ok(contact uuid, channel_in text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select c.unsubscribed_at is null and case
      when c.marketing_channels is not null then channel_in = any (c.marketing_channels)
        or (channel_in = 'email' and c.consent in ('customer', 'legitimate_interest'))
      when channel_in = 'email' then c.consent <> 'none'
      else false end
    from public.contacts c where c.id = contact), false)
$$;

-- Consent changes by people go through set_contact_consent, which records
-- evidence. (Inserts with stated consent, such as a CSV import, are recorded
-- by the trigger below.)
do $$
declare cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
  from pg_attribute a
  where a.attrelid = 'public.contacts'::regclass and a.attnum > 0 and not a.attisdropped
    and a.attname not in ('id', 'workspace_id', 'consent', 'consent_source', 'consent_at', 'unsubscribed_at',
                          'marketing_channels', 'created_by', 'created_at');
  execute 'revoke update on public.contacts from authenticated';
  execute format('grant update (%s) on public.contacts to authenticated', cols);
end $$;

create or replace function public.contacts_consent_evidence()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if pg_trigger_depth() > 1 or current_setting('climbos.consent_recorded', true) = new.id::text then return new; end if;
  if (tg_op = 'INSERT' and new.consent <> 'none')
     or (tg_op = 'UPDATE' and new.consent is distinct from old.consent) then
    insert into public.contact_consents (workspace_id, contact_id, channel, purpose, basis, granted, wording, source, evidence, recorded_by)
    values (new.workspace_id, new.id, 'email', 'marketing', new.consent, new.consent <> 'none', null,
      left(coalesce(nullif(btrim(new.consent_source), ''), case when tg_op = 'INSERT' then 'added with consent' else 'changed' end), 300),
      jsonb_build_object('via', tg_op, 'source', new.source -> 'kind'), (select auth.uid()));
  end if;
  return new;
end;
$$;
drop trigger if exists contacts_consent_evidence on public.contacts;
create trigger contacts_consent_evidence after insert or update of consent on public.contacts
  for each row execute function public.contacts_consent_evidence();

create or replace function public.set_contact_consent(
  contact uuid, basis_in public.consent_basis, source_in text, wording_in text default null,
  channels_in text[] default array['email']
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
  ch text;
begin
  select * into c from public.contacts where id = contact for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Contact not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only owners and editors can change consent.' using errcode = '42501';
  end if;
  if basis_in <> 'none' and coalesce(char_length(btrim(source_in)), 0) < 3 then
    raise exception 'Say where this consent came from.' using errcode = '22023';
  end if;
  if basis_in = 'opted_in' and coalesce(char_length(btrim(wording_in)), 0) < 10 then
    raise exception 'Add the wording the person agreed to.' using errcode = '22023';
  end if;
  if channels_in is null or cardinality(channels_in) = 0 or not channels_in <@ array['email', 'sms', 'whatsapp'] then
    raise exception 'Choose email, SMS or WhatsApp.' using errcode = '22023';
  end if;
  if c.unsubscribed_at is not null and basis_in <> 'none' then
    raise exception 'People who unsubscribed can only opt in again themselves.' using errcode = '42501';
  end if;
  if basis_in in ('legitimate_interest', 'customer') and channels_in <> array['email'] then
    raise exception 'Text and WhatsApp messages need an opt-in.' using errcode = '22023';
  end if;
  -- This function writes the full record below; the evidence trigger stands aside.
  perform set_config('climbos.consent_recorded', c.id::text, true);
  update public.contacts
  set consent = case when 'email' = any (channels_in) then basis_in else consent end,
      consent_source = case when 'email' = any (channels_in) then nullif(left(btrim(source_in), 300), '') else consent_source end,
      consent_at = case when 'email' = any (channels_in) then case when basis_in = 'none' then null else now() end else consent_at end,
      updated_at = now()
  where id = c.id;
  perform set_config('climbos.consent_recorded', '', true);
  foreach ch in array channels_in loop
    insert into public.contact_consents (workspace_id, contact_id, channel, purpose, basis, granted, wording, source, recorded_by)
    values (c.workspace_id, c.id, ch, 'marketing', basis_in, basis_in <> 'none', left(btrim(wording_in), 2000),
      coalesce(nullif(left(btrim(source_in), 300), ''), 'withdrawn'), (select auth.uid()));
  end loop;
  perform public.write_audit(c.workspace_id, 'contact.consent_changed', 'contact', c.id::text,
    jsonb_build_object('from', c.consent, 'to', basis_in, 'channels', channels_in, 'source', left(btrim(source_in), 300)));
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Landing page form (M3)
-- ---------------------------------------------------------------------------
-- The server action calls this with the service role (anon can't). The wording
-- people agreed to comes from the published page in SQL, never the caller. An
-- enquiry tick only lets the business answer; marketing is a separate tick.
-- Consent is set only on contacts this form creates: an existing contact is
-- never upgraded (anyone can type anyone's address), though the request is kept.

-- The form block on a published page, by its id.
create or replace function public.published_form_block(page_data jsonb, block_id text)
returns jsonb
language sql immutable set search_path = ''
as $$
  select b from (
    select jsonb_array_elements(case when jsonb_typeof(page_data -> 'content') = 'array' then page_data -> 'content' else '[]' end) b
    union all
    select jsonb_array_elements(z.value)
    from jsonb_each(case when jsonb_typeof(page_data -> 'zones') = 'object' then page_data -> 'zones' else '{}' end) z
    where jsonb_typeof(z.value) = 'array'
  ) x
  where b ->> 'type' = 'LeadForm' and b -> 'props' ->> 'id' = block_id
  limit 1
$$;

-- Fills {business} and {address} into consent wording.
create or replace function public.consent_wording(template text, fallback text, business text, address text)
returns text
language sql immutable set search_path = ''
as $$
  select left(replace(replace(coalesce(nullif(btrim(template), ''), fallback), '{business}', coalesce(business, 'this business')),
    '{address}', coalesce(address, '')), 1000)
$$;

alter table public.page_submissions
  add column if not exists marketing_consent boolean not null default false,
  add column if not exists marketing_consent_text text check (char_length(marketing_consent_text) <= 1000);

drop function if exists public.submit_landing_form(text, text, jsonb, boolean, text, text);
create or replace function public.submit_landing_form(
  ws_slug text, page_slug text, block_id text, fields jsonb,
  enquiry_consent boolean, marketing_consent boolean default false, ua_hash text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
  w public.workspaces;
  blk jsonb;
  props jsonb;
  biz text;
  addr text;
  enquiry_text text;
  marketing_text text;
  clean jsonb := '{}';
  k text;
  v text;
  limits constant jsonb := '{"name": 200, "email": 254, "phone": 40, "message": 5000}';
  em text;
  nm text;
  ph text;
  cid uuid;
  created boolean := false;
  sid uuid;
  recent integer;
  ok_enquiry boolean := coalesce(enquiry_consent, false);
  ok_marketing boolean := false;
begin
  select lp.* into p from public.landing_pages lp
  join public.workspaces ws on ws.id = lp.workspace_id
  where ws.slug = ws_slug and lp.slug = page_slug and lp.status = 'published' and ws.suspended_at is null;
  if p.id is null then
    raise exception 'This page isn''t published.' using errcode = 'P0002';
  end if;
  select * into w from public.workspaces where id = p.workspace_id;
  blk := public.published_form_block(p.published_data, block_id);
  if blk is null then
    raise exception 'This form has changed. Reload the page and try again.' using errcode = 'P0002';
  end if;
  props := coalesce(blk -> 'props', '{}');
  select nullif(btrim(b.sender_name), ''), nullif(btrim(b.postal_address), '') into biz, addr
  from public.business_profiles b where b.workspace_id = p.workspace_id;
  biz := coalesce(biz, w.name);
  enquiry_text := public.consent_wording(props ->> 'consentText',
    'I agree to {business} contacting me about my enquiry. I can ask them to stop at any time.', biz, addr);
  -- Marketing needs its own wording on the page (with the sender and how to unsubscribe).
  if coalesce(nullif(btrim(props ->> 'marketingText'), ''), '') <> '' then
    marketing_text := public.consent_wording(props ->> 'marketingText', '', biz, addr);
    ok_marketing := coalesce(marketing_consent, false);
  end if;

  if fields is null or jsonb_typeof(fields) <> 'object' then
    raise exception 'Fill in the form first.' using errcode = '22023';
  end if;
  for k, v in select key, value #>> '{}' from jsonb_each(fields) loop
    if limits ? k and v is not null and btrim(v) <> '' then
      if char_length(btrim(v)) > (limits ->> k)::integer then
        raise exception 'The % is too long.', k using errcode = '22001';
      end if;
      clean := clean || jsonb_build_object(k, btrim(v));
    end if;
  end loop;
  em := lower(clean ->> 'email');
  nm := clean ->> 'name';
  ph := clean ->> 'phone';
  if em is null and ph is null then
    raise exception 'Leave an email address or phone number.' using errcode = '22023';
  end if;
  if em is not null and em !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if ua_hash is not null and ua_hash !~ '^[0-9a-f]{64}$' then
    ua_hash := null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p.id::text, 42));
  select count(*) into recent from public.page_submissions
  where page_id = p.id and created_at > now() - interval '1 minute';
  if recent >= 30 then
    raise exception 'Too many responses right now. Try again in a minute.' using errcode = '54000';
  end if;

  if em is not null then
    select c.id into cid from public.contacts c
    where c.workspace_id = p.workspace_id and lower(c.email) = em
    limit 1 for update;
  end if;
  if cid is null then
    insert into public.contacts (workspace_id, full_name, email, phone, kind, consent, consent_source, consent_at, source, marketing_channels)
    values (p.workspace_id, nm, em, ph, 'consumer',
      case when ok_marketing then 'opted_in'::public.consent_basis else 'none'::public.consent_basis end,
      case when ok_marketing then 'landing_page:' || p.slug end,
      case when ok_marketing then now() end,
      jsonb_build_object('kind', 'landing_page', 'page_id', p.id, 'slug', p.slug),
      '{}')
    returning id into cid;
    created := true;
  else
    update public.contacts c
    set full_name = coalesce(c.full_name, nm), phone = coalesce(c.phone, ph), updated_at = now()
    where c.id = cid;
  end if;

  insert into public.page_submissions (page_id, workspace_id, fields, consent, consent_text, user_agent_hash, contact_id,
    marketing_consent, marketing_consent_text)
  values (p.id, p.workspace_id, clean, ok_enquiry, enquiry_text, ua_hash, cid,
    ok_marketing, case when ok_marketing then marketing_text end)
  returning id into sid;

  -- Evidence. The evidence trigger already logged the new contact's email
  -- opt-in without wording; this is the full record.
  delete from public.contact_consents where contact_id = cid and created and wording is null;
  if ok_enquiry then
    insert into public.contact_consents (workspace_id, contact_id, channel, purpose, basis, granted, wording, source, evidence)
    values (p.workspace_id, cid, 'email', 'enquiry', 'none', true, enquiry_text, 'landing_page:' || p.slug,
      jsonb_build_object('submission_id', sid, 'page_id', p.id));
  end if;
  if ok_marketing then
    insert into public.contact_consents (workspace_id, contact_id, channel, purpose, basis, granted, wording, source, evidence)
    values (p.workspace_id, cid, 'email', 'marketing', 'opted_in', true, marketing_text, 'landing_page:' || p.slug,
      jsonb_build_object('submission_id', sid, 'page_id', p.id, 'applied', created,
        'note', case when created then null else 'Existing contact: consent not changed.' end));
  end if;

  insert into public.activities (workspace_id, contact_id, kind, title, details)
  values (p.workspace_id, cid, 'page.submission', 'Filled in the form on ' || p.title,
    jsonb_build_object('page_id', p.id, 'submission_id', sid, 'consent', ok_enquiry, 'marketing', ok_marketing));
  return sid;
end;
$$;

-- Published pages of suspended workspaces go dark.
create or replace function public.get_published_page(ws_slug text, page_slug text)
returns table (page_id uuid, workspace_name text, data jsonb, seo jsonb, published_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select p.id, w.name, p.published_data, p.published_seo, p.published_at
  from public.landing_pages p
  join public.workspaces w on w.id = p.workspace_id
  where w.slug = ws_slug and p.slug = page_slug and p.status = 'published' and p.published_data is not null
    and w.suspended_at is null
$$;

create or replace function public.get_published_page_footer(ws_slug text, page_slug text)
returns table (sender_name text, postal_address text)
language sql stable security definer set search_path = ''
as $$
  select nullif(btrim(b.sender_name), ''), nullif(btrim(b.postal_address), '')
  from public.landing_pages p
  join public.workspaces w on w.id = p.workspace_id
  left join public.business_profiles b on b.workspace_id = w.id
  where w.slug = ws_slug and p.slug = page_slug and p.status = 'published' and p.published_data is not null
    and w.suspended_at is null
$$;

create or replace function public.record_page_view(ws_slug text, page_slug text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
begin
  select lp.* into p from public.landing_pages lp
  join public.workspaces w on w.id = lp.workspace_id
  where w.slug = ws_slug and lp.slug = page_slug and lp.status = 'published' and w.suspended_at is null;
  if p.id is null then return; end if;
  insert into public.page_views (page_id, workspace_id, day, views)
  values (p.id, p.workspace_id, (now() at time zone 'utc')::date, 1)
  on conflict (page_id, day) do update set views = public.page_views.views + 1;
end;
$$;

-- The slug is part of what was approved (low): re-hash waiting requests first
-- so they keep matching.
create or replace function public.landing_page_hash_v2(p public.landing_pages)
returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'data', p.data,
    'slug', p.slug,
    'seo', jsonb_build_object('title', p.title, 'seo_title', p.seo_title,
      'seo_description', p.seo_description, 'theme_color', p.theme_color)
  )::text, 'UTF8')), 'hex')
$$;
update public.approvals a
set payload_hash = public.landing_page_hash_v2(p),
    payload = jsonb_set(a.payload, '{content_hash}', to_jsonb(public.landing_page_hash_v2(p)))
from public.landing_pages p
where p.publish_approval_id = a.id and a.kind = 'page.publish' and a.status = 'pending'
  and a.payload_hash = public.landing_page_hash(p);
create or replace function public.landing_page_hash(p public.landing_pages)
returns text
language sql immutable set search_path = ''
as $$
  select public.landing_page_hash_v2(p)
$$;

-- Every form on a page needs a privacy notice link before it can go live.
create or replace function public.page_forms_problem(page_data jsonb)
returns text
language sql immutable set search_path = ''
as $$
  select case when exists (
    select 1 from (
      select jsonb_array_elements(case when jsonb_typeof(page_data -> 'content') = 'array' then page_data -> 'content' else '[]' end) b
      union all
      select jsonb_array_elements(z.value)
      from jsonb_each(case when jsonb_typeof(page_data -> 'zones') = 'object' then page_data -> 'zones' else '{}' end) z
      where jsonb_typeof(z.value) = 'array'
    ) x
    where b ->> 'type' = 'LeadForm' and coalesce(b -> 'props' ->> 'privacyUrl', '') !~ '^https://[^\s<>"]+$'
  ) then 'Add a link to your privacy notice (https://...) to every form on the page.' end
$$;

create or replace function public.landing_pages_publish_check()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
  problem text;
begin
  if new.kind <> 'page.publish' then return new; end if;
  select * into p from public.landing_pages where id = (new.payload ->> 'page_id')::uuid;
  problem := public.page_forms_problem(p.data);
  if problem is not null then
    raise exception '%', problem using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists approvals_page_forms_check on public.approvals;
create trigger approvals_page_forms_check before insert on public.approvals
  for each row execute function public.landing_pages_publish_check();

-- ---------------------------------------------------------------------------
-- 7. Approved media can't be swapped (H3)
-- ---------------------------------------------------------------------------
-- An object that a post waiting for approval, approved or scheduled points at
-- can't be overwritten or deleted, so what goes out is what was approved.
-- (Uploads use fresh random names, so a new file never needs an old name.)

create or replace function public.content_media_locked(object_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.content_items ci
    left join public.approvals a on a.id = ci.approval_id
    where ci.workspace_id = public.content_media_workspace(object_name)
      and ('storage:' || object_name) = any (ci.media_urls)
      and ci.status not in ('published', 'cancelled')
      and (ci.status = 'scheduled' or a.status in ('pending', 'approved'))
  )
$$;

drop policy if exists content_media_update on storage.objects;
create policy content_media_update on storage.objects for update to authenticated
  using (bucket_id = 'content-media' and public.can_edit_workspace(public.content_media_workspace(name))
    and not public.content_media_locked(name))
  with check (bucket_id = 'content-media' and public.can_edit_workspace(public.content_media_workspace(name))
    and not public.content_media_locked(name));
drop policy if exists content_media_delete on storage.objects;
create policy content_media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'content-media' and public.can_edit_workspace(public.content_media_workspace(name))
    and not public.content_media_locked(name));

-- ---------------------------------------------------------------------------
-- 8. Journeys: the sender is part of what was approved (M5)
-- ---------------------------------------------------------------------------
-- The sender name, postal address and from address actually used (journey
-- fields, else the business profile, else the workspace name, plus the verified
-- domain) go into the hash. When any of them changes, active journeys whose
-- approval no longer matches are paused and waiting requests expire.

create or replace function public.journey_content_hash(j uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'name', jr.name, 'kind', jr.kind, 'channel', jr.channel,
    'quiet', jsonb_build_array(jr.quiet_start, jr.quiet_end, jr.timezone),
    'from', jsonb_build_array(jr.from_name, jr.reply_to, jr.postal_address, jr.link_url),
    'sender', jsonb_build_array(
      coalesce(nullif(btrim(jr.from_name), ''), nullif(btrim(bp.sender_name), ''), w.name),
      coalesce(nullif(btrim(jr.postal_address), ''), nullif(btrim(bp.postal_address), '')),
      public.workspace_from_address(jr.workspace_id)),
    'steps', coalesce((
      select jsonb_agg(jsonb_build_array(s.id, s.position, s.wait_hours, s.subject, s.body, s.condition) order by s.position, s.created_at)
      from public.journey_steps s where s.journey_id = jr.id
    ), '[]'::jsonb)
  )::text, 'UTF8')), 'hex')
  from public.journeys jr
  join public.workspaces w on w.id = jr.workspace_id
  left join public.business_profiles bp on bp.workspace_id = jr.workspace_id
  where jr.id = j
$$;

-- Approvals made before the sender was part of the hash: re-hash the journeys
-- still covered by them, so nothing pauses just because of this migration.
update public.approvals a
set payload_hash = public.journey_content_hash(j.id),
    payload = jsonb_set(a.payload, '{content_hash}', to_jsonb(public.journey_content_hash(j.id)))
from public.journeys j
where j.activation_approval_id = a.id and a.kind = 'journey.activate' and a.status in ('pending', 'approved')
  and a.payload_hash = encode(sha256(convert_to(jsonb_build_object(
    'name', j.name, 'kind', j.kind, 'channel', j.channel,
    'quiet', jsonb_build_array(j.quiet_start, j.quiet_end, j.timezone),
    'from', jsonb_build_array(j.from_name, j.reply_to, j.postal_address, j.link_url),
    'steps', coalesce((
      select jsonb_agg(jsonb_build_array(s.id, s.position, s.wait_hours, s.subject, s.body, s.condition) order by s.position, s.created_at)
      from public.journey_steps s where s.journey_id = j.id
    ), '[]'::jsonb))::text, 'UTF8')), 'hex');

create or replace function public.recheck_workspace_journeys(ws uuid, why text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  j record;
begin
  for j in
    select jr.id, jr.status, jr.activation_approval_id, a.payload_hash, a.status as appr_status
    from public.journeys jr left join public.approvals a on a.id = jr.activation_approval_id
    where jr.workspace_id = ws and jr.activation_approval_id is not null
  loop
    continue when j.payload_hash is not distinct from public.journey_content_hash(j.id);
    if j.status = 'active' then
      update public.journeys set status = 'paused', paused_reason = why, activation_approval_id = null where id = j.id;
      perform public.write_audit(ws, 'journey.paused', 'journey', j.id::text, jsonb_build_object('reason', why));
    elsif j.appr_status = 'pending' then
      perform public.expire_journey_activation(j.id);
    end if;
  end loop;
end;
$$;

create or replace function public.journeys_sender_changed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  ws uuid := case when tg_table_name = 'workspaces' then (r ->> 'id')::uuid else (r ->> 'workspace_id')::uuid end;
begin
  if exists (select 1 from public.workspaces w where w.id = ws) then
    perform public.recheck_workspace_journeys(ws, 'The sender details changed. Ask for approval again to turn it back on.');
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists business_profiles_journeys_sender on public.business_profiles;
create trigger business_profiles_journeys_sender after update of sender_name, postal_address on public.business_profiles
  for each row execute function public.journeys_sender_changed();
drop trigger if exists workspaces_journeys_sender on public.workspaces;
create trigger workspaces_journeys_sender after update of name on public.workspaces
  for each row execute function public.journeys_sender_changed();
drop trigger if exists sending_domains_journeys_sender on public.sending_domains;
create trigger sending_domains_journeys_sender after insert or update of from_local, status, verified_at or delete on public.sending_domains
  for each row execute function public.journeys_sender_changed();

-- ---------------------------------------------------------------------------
-- 9. Pausing an ad campaign while it launches (M6)
-- ---------------------------------------------------------------------------
-- A campaign the worker is launching (launch_token set, migration
-- 20261129300000) keeps its status: the pause is queued (pause_requested_at),
-- which makes ads_launch_still_ok stop the launch, instead of the campaign going
-- back to draft while platform objects are being created.

create or replace function public.request_ad_pause(campaign uuid)
returns public.ad_campaign_status
language plpgsql security definer set search_path = ''
as $$
declare
  d public.ad_campaign_drafts;
begin
  select * into d from public.ad_campaign_drafts where id = campaign for update;
  if d.id is null or not public.is_workspace_member(d.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(d.workspace_id) then
    raise exception 'Only owners and editors can pause campaigns.' using errcode = '42501';
  end if;
  if d.status = 'pending' then
    perform public.expire_ad_request(d.approval_id, 'The campaign was stopped before approval.');
    update public.ad_campaign_drafts set status = 'draft' where id = campaign;
    return 'draft';
  elsif (d.status = 'approved' and (d.platform_campaign_id is not null or to_jsonb(d) ->> 'launch_token' is not null))
        or d.status = 'live' then
    update public.ad_campaign_drafts set pause_requested_at = now(), resume_requested_at = null where id = campaign;
    perform public.enqueue_ads_job('ads_guard', campaign, d.workspace_id);
    perform public.write_audit(d.workspace_id, 'ads.pause_requested', 'ad_campaign', campaign::text,
      jsonb_build_object('status', d.status));
    return d.status;
  elsif d.status = 'approved' then
    update public.ad_campaign_drafts set status = 'draft' where id = campaign;
    return 'draft';
  end if;
  return d.status;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. People can be deleted (M7)
-- ---------------------------------------------------------------------------
-- Every reference to auth.users that would block deleting the person becomes
-- "on delete set null": the record stays, without who made it. Workspace
-- membership already goes with the person; a sole owner is stopped by
-- keep_an_owner until they delete the workspace or make someone else owner.
--
-- Account deletion path: the person (1) deletes or hands over each workspace
-- where account_deletion_blockers() lists them as the only owner, then (2) the
-- server deletes the auth user with the service role (deleteMyAccount in
-- apps/web/src/app/actions.ts). Profiles, memberships, notifications and push
-- subscriptions go with the user; authored rows keep their content.

do $$
declare
  r record;
begin
  for r in
    select c.conname, c.conrelid::regclass as tbl, a.attname as col, a.attnotnull as notnull
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'auth.users'::regclass and array_length(c.conkey, 1) = 1
      and c.connamespace = 'public'::regnamespace and c.confdeltype in ('a', 'r')
  loop
    if r.notnull then
      execute format('alter table %s alter column %I drop not null', r.tbl, r.col);
    end if;
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
    execute format('alter table %s add constraint %I foreign key (%I) references auth.users (id) on delete set null',
      r.tbl, r.conname, r.col);
  end loop;
end $$;

-- Workspaces where the signed-in person is the only owner (they must delete or
-- hand these over before their account can be deleted).
create or replace function public.account_deletion_blockers()
returns table (workspace_id uuid, name text, slug text, members integer)
language sql stable security definer set search_path = ''
as $$
  select w.id, w.name, w.slug, (select count(*)::integer from public.workspace_members x where x.workspace_id = w.id)
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = (select auth.uid()) and m.role = 'owner'
    and not exists (select 1 from public.workspace_members o
                    where o.workspace_id = m.workspace_id and o.role = 'owner' and o.user_id <> m.user_id)
  order by w.name
$$;

-- Deletes a workspace and everything in it. Owners only; the name must be typed
-- to confirm. Audit rows the platform keeps (admin actions) stay, unlinked.
create or replace function public.delete_workspace(ws uuid, confirm_name text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w public.workspaces;
begin
  select * into w from public.workspaces where id = ws for update;
  if w.id is null or not public.is_workspace_owner(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if confirm_name is distinct from w.name then
    raise exception 'Type the workspace name exactly to confirm.' using errcode = '22023';
  end if;
  if exists (select 1 from public.ad_campaign_drafts d where d.workspace_id = ws and d.status in ('live', 'approved')
             and d.platform_campaign_id is not null and d.ended_at is null) then
    raise exception 'Pause or end your live ad campaigns first, so nothing keeps spending.' using errcode = 'P0001';
  end if;
  perform public.write_platform_audit(null, 'workspace.deleted', 'workspace', ws::text,
    jsonb_build_object('name', w.name, 'slug', w.slug, 'by', (select auth.uid())));
  delete from public.workspaces where id = ws;
end;
$$;

-- Workspace audit rows go with the workspace; platform rows (admin actions) stay
-- with workspace_id set to null.
alter table public.audit_log drop constraint if exists audit_log_workspace_id_fkey;
alter table public.audit_log add constraint audit_log_workspace_id_fkey
  foreign key (workspace_id) references public.workspaces (id) on delete set null;
create or replace function public.workspaces_drop_audit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.audit_log where workspace_id = old.id and not platform;
  return old;
end;
$$;
drop trigger if exists workspaces_drop_audit on public.workspaces;
create trigger workspaces_drop_audit before delete on public.workspaces
  for each row execute function public.workspaces_drop_audit();

-- ---------------------------------------------------------------------------
-- 11. API keys follow ownership
-- ---------------------------------------------------------------------------
-- A key works only while whoever created it is still an owner of the workspace
-- (or a platform owner, for keys made in the admin console) and not suspended.
-- Demoting or removing an owner revokes the keys they made.

create or replace function public.resolve_api_key(hash text)
returns table (key_id uuid, workspace_id uuid, workspace_slug text, scopes text[], rate_limit integer)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  k public.api_keys;
  slug text;
  suspended boolean;
begin
  if hash is null or hash !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select * into k from public.api_keys a
  where a.key_hash = hash and a.revoked_at is null and (a.expires_at is null or a.expires_at > now());
  if k.id is null or k.created_by is null or public.is_user_suspended(k.created_by) then
    return;
  end if;
  if not exists (select 1 from public.workspace_members m
                 where m.workspace_id = k.workspace_id and m.user_id = k.created_by and m.role = 'owner')
     and not exists (select 1 from public.platform_admins p where p.user_id = k.created_by and p.role = 'owner') then
    return;
  end if;
  select w.slug, w.suspended_at is not null into slug, suspended from public.workspaces w where w.id = k.workspace_id;
  if suspended then
    return;
  end if;
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.api_keys set last_used_at = now() where api_keys.id = k.id;
  end if;
  return query select k.id, k.workspace_id, slug, k.scopes, k.rate_limit;
end;
$$;

create or replace function public.revoke_former_owner_keys()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    update public.api_keys set revoked_at = now(), revoked_by = (select auth.uid())
    where workspace_id = old.workspace_id and created_by = old.user_id and revoked_at is null;
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists workspace_members_revoke_keys on public.workspace_members;
create trigger workspace_members_revoke_keys after update of role or delete on public.workspace_members
  for each row execute function public.revoke_former_owner_keys();

-- ---------------------------------------------------------------------------
-- 12. Platform admin limits (M8)
-- ---------------------------------------------------------------------------
-- Plans and credits are money: platform owners only (support staff can look,
-- not change). Recording a sending domain's status is audited.

create or replace function public.admin_set_plan(ws uuid, new_plan text, free_until timestamptz default null, note text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  old_plan text;
begin
  perform public.require_platform_admin(true);
  if new_plan not in ('free', 'starter', 'growth', 'pro', 'agency') then
    raise exception 'Choose free, starter, growth, pro or agency.' using errcode = '22023';
  end if;
  if free_until is not null and free_until <= now() then
    raise exception 'Pick a free-until date in the future.' using errcode = '22023';
  end if;
  select plan into old_plan from public.workspaces where id = ws for update;
  if old_plan is null then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  update public.workspaces
  set plan = new_plan, plan_free_until = free_until, plan_note = nullif(trim(coalesce(note, '')), '')
  where id = ws;
  perform public.write_platform_audit(ws, 'admin.plan_changed', 'workspace', ws::text,
    jsonb_build_object('from', old_plan, 'to', new_plan, 'free_until', free_until, 'note', note));
end;
$$;

create or replace function public.admin_adjust_credits(ws uuid, amount integer, note text default null, ref text default null)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  bal bigint;
  r text := coalesce(nullif(trim(coalesce(ref, '')), ''), 'admin:' || gen_random_uuid()::text);
begin
  perform public.require_platform_admin(true);
  if amount is null or amount = 0 or abs(amount) > 10000000 then
    raise exception 'Enter a whole number of credits, not zero.' using errcode = '22023';
  end if;
  if coalesce(char_length(btrim(note)), 0) < 3 then
    raise exception 'Add a note saying why.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = ws for update;
  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select coalesce(sum(delta), 0) into bal from public.credit_ledger where workspace_id = ws;
  if bal + amount < 0 then
    raise exception 'That would take the balance below zero (it is %).', bal using errcode = '22023';
  end if;
  insert into public.credit_ledger (workspace_id, delta, reason, reference)
  values (ws, amount, case when amount > 0 then 'admin.grant' else 'admin.remove' end, r);
  perform public.write_platform_audit(ws, case when amount > 0 then 'admin.credits_granted' else 'admin.credits_removed' end,
    'workspace', ws::text, jsonb_build_object('amount', amount, 'reference', r, 'note', note));
  return bal + amount;
end;
$$;

create or replace function public.admin_record_sending_domain(domain_id uuid, provider_id_in text, status_in text, records_in jsonb default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.sending_domains;
begin
  perform public.require_platform_admin();
  select * into d from public.sending_domains where id = domain_id for update;
  if d.id is null then
    raise exception 'Sending domain not found.' using errcode = 'P0002';
  end if;
  if status_in not in ('not_started', 'pending', 'verified', 'failed', 'temporary_failure') then
    raise exception 'Unknown domain status.' using errcode = '22023';
  end if;
  update public.sending_domains set
    provider_id = coalesce(nullif(btrim(provider_id_in), ''), provider_id),
    status = status_in,
    records = coalesce(records_in, records),
    last_checked_at = now(),
    verified_at = case when status_in = 'verified' then coalesce(verified_at, now()) else null end
  where id = domain_id;
  perform public.write_platform_audit(d.workspace_id, 'admin.sending_domain_recorded', 'sending_domain', d.id::text,
    jsonb_build_object('domain', d.domain, 'from', d.status, 'to', status_in,
      'provider_id', coalesce(nullif(btrim(provider_id_in), ''), d.provider_id)));
end;
$$;

-- ---------------------------------------------------------------------------
-- 13. Free plans that ran out, and refunded top-ups (M9)
-- ---------------------------------------------------------------------------

-- Moves workspaces whose admin-given free period ended (and that have no paid
-- subscription for that plan) back to the free plan. Runs daily from
-- prune_old_rows; safe to call any time.
create or replace function public.expire_free_plans()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  n integer := 0;
begin
  for w in
    select ws.id, ws.plan, ws.plan_free_until from public.workspaces ws
    where ws.plan <> 'free' and ws.plan_free_until is not null and ws.plan_free_until <= now()
      and not exists (select 1 from public.subscriptions s where s.workspace_id = ws.id and s.plan = ws.plan
                      and s.ended_at is null and s.status in ('active', 'trialing', 'past_due'))
    for update skip locked
  loop
    update public.workspaces set plan = 'free', plan_free_until = null where id = w.id;
    perform public.write_platform_audit(w.id, 'billing.free_period_ended', 'workspace', w.id::text,
      jsonb_build_object('from', w.plan, 'free_until', w.plan_free_until));
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Takes back the credits of a refunded top-up (all of them, or the refunded
-- share), never below a zero balance. Idempotent per order and refunded share.
create or replace function public.refund_topup_credits(ws uuid, order_id text, refunded_share numeric default 1)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  granted integer;
  already integer;
  target integer;
  bal bigint;
  take integer;
begin
  if order_id is null or char_length(order_id) = 0 then
    raise exception 'Missing order id.' using errcode = '22023';
  end if;
  if refunded_share is null or refunded_share <= 0 or refunded_share > 1 then
    raise exception 'The refunded share must be between 0 and 1.' using errcode = '22023';
  end if;
  perform 1 from public.workspaces where id = ws for update;
  if not found then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  select delta into granted from public.credit_ledger where workspace_id = ws and reference = 'topup:' || order_id;
  if granted is null then return 0; end if;
  select coalesce(-sum(delta), 0) into already from public.credit_ledger
  where workspace_id = ws and reference like 'topup_refund:' || order_id || ':%';
  target := least(granted, ceil(granted * refunded_share)::integer);
  select coalesce(sum(delta), 0) into bal from public.credit_ledger where workspace_id = ws;
  take := greatest(0, least(target - already, bal));
  if take = 0 then return 0; end if;
  insert into public.credit_ledger (workspace_id, delta, reason, reference)
  values (ws, -take, 'topup.refund', 'topup_refund:' || order_id || ':' || (already + take))
  on conflict (workspace_id, reference) do nothing;
  if not found then return 0; end if;
  perform public.write_audit(ws, 'billing.topup_refunded', 'order', order_id,
    jsonb_build_object('credits', take, 'shortfall', target - already - take));
  return take;
end;
$$;

-- ---------------------------------------------------------------------------
-- 14. Lows
-- ---------------------------------------------------------------------------

-- keep_an_owner: lock the workspace row so two owners leaving at once can't
-- both pass the check.
create or replace function public.keep_an_owner()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    perform 1 from public.workspaces w where w.id = old.workspace_id for update;
    if found and not exists (
       select 1 from public.workspace_members m
       where m.workspace_id = old.workspace_id and m.role = 'owner' and m.user_id <> old.user_id
     ) then
      raise exception 'A workspace needs at least one owner.' using errcode = 'P0001';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

-- Confirmed email addresses only, for the first admin and for invites.
create or replace function public.can_claim_first_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select auth.uid()) is not null
    and not exists (select 1 from public.platform_admins)
    and not public.is_user_suspended((select auth.uid()))
    and exists (
      select 1
      from auth.users u, public.platform_settings s,
           jsonb_array_elements_text(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) e(email)
      where u.id = (select auth.uid()) and s.key = 'bootstrap_admin_emails'
        and u.email_confirmed_at is not null
        and lower(trim(e.email)) = lower(u.email)
    )
$$;

create or replace function public.accept_invite(token_hash_in text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_email text;
  inv public.workspace_invites;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select lower(u.email) into my_email from auth.users u where u.id = me and u.email_confirmed_at is not null;
  if my_email is null then
    raise exception 'Confirm your email address first.' using errcode = '42501';
  end if;
  select * into inv from public.workspace_invites i
  where i.token_hash = token_hash_in and i.accepted_at is null and i.expires_at > now()
  for update;
  if inv.id is null then
    raise exception 'This invite has expired or was already used.' using errcode = 'P0002';
  end if;
  if lower(inv.email) <> my_email then
    raise exception 'This invite was sent to a different email address.' using errcode = '42501';
  end if;
  insert into public.workspace_members (workspace_id, user_id, role)
  values (inv.workspace_id, me, inv.role)
  on conflict (workspace_id, user_id) do nothing;
  update public.workspace_invites set accepted_at = now() where id = inv.id;
  perform public.write_audit(inv.workspace_id, 'member.joined', 'user', me::text, jsonb_build_object('role', inv.role));
  return inv.workspace_id;
end;
$$;

-- A push endpoint belongs to whoever registered it; another account can't take it over.
create or replace function public.save_push_subscription(endpoint_in text, p256dh_in text, auth_in text, user_agent_in text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  sid uuid;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if exists (select 1 from public.web_push_subscriptions where endpoint = endpoint_in and user_id <> me) then
    raise exception 'This browser gets notifications for another account. Turn them off there first.' using errcode = '42501';
  end if;
  if (select count(*) from public.web_push_subscriptions where user_id = me and endpoint <> endpoint_in) >= 20 then
    raise exception 'Too many devices have notifications on. Turn some off first.' using errcode = 'P0001';
  end if;
  insert into public.web_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (me, endpoint_in, p256dh_in, auth_in, left(user_agent_in, 300))
  on conflict (endpoint) do update set
    p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, created_at = now()
  where public.web_push_subscriptions.user_id = me
  returning id into sid;
  if sid is null then
    raise exception 'This browser gets notifications for another account. Turn them off there first.' using errcode = '42501';
  end if;
  return sid;
end;
$$;
revoke insert on public.web_push_subscriptions from authenticated;

-- created_by is whoever is signed in, on every table people insert into.
create or replace function public.force_created_by()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    new.created_by := (select auth.uid());
  end if;
  return new;
end;
$$;
do $$
declare
  t text;
begin
  for t in
    select c.relname from pg_class c
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'created_by' and not a.attisdropped
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
      and has_table_privilege('authenticated', c.oid, 'insert')
  loop
    execute format('drop trigger if exists %I on public.%I', 'a_' || t || '_created_by', t);
    execute format('create trigger %I before insert on public.%I for each row execute function public.force_created_by()',
      'a_' || t || '_created_by', t);
  end loop;
end $$;

-- Results of a stopped experiment are final.
create or replace function public.experiment_results_frozen()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.experiments e where e.id = coalesce(new.experiment_id, old.experiment_id) and e.status = 'stopped')
     and exists (select 1 from public.workspaces w where w.id = coalesce(new.workspace_id, old.workspace_id))
     and (tg_op <> 'DELETE' or pg_trigger_depth() = 1) then
    raise exception 'This experiment has stopped, so its results can''t change.' using errcode = '55000';
  end if;
  return coalesce(new, old);
end;
$$;
drop trigger if exists experiment_results_frozen on public.experiment_results;
create trigger experiment_results_frozen before insert or update or delete on public.experiment_results
  for each row execute function public.experiment_results_frozen();

-- Tracked links only ever send people to plain http(s) addresses.
create or replace function public.safe_destination(url text)
returns boolean
language sql immutable set search_path = ''
as $$
  select url ~* '^https?://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?(/[^\s\\<>"]*)?$' and char_length(url) <= 2000
$$;
alter table public.tracked_links drop constraint if exists tracked_links_destination_safe;
alter table public.tracked_links add constraint tracked_links_destination_safe check (public.safe_destination(destination)) not valid;

create or replace function public.follow_link(link_code text, click_country text default null, click_referrer text default null)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  l public.tracked_links;
begin
  select t.* into l from public.tracked_links t
  join public.workspaces w on w.id = t.workspace_id and w.suspended_at is null
  where t.code = link_code;
  if l.id is null or not public.safe_destination(l.destination) then
    return null;
  end if;
  insert into public.link_clicks (link_id, workspace_id, country, referrer_host)
  values (l.id, l.workspace_id, left(click_country, 2), left(click_referrer, 120));
  update public.tracked_links set clicks = clicks + 1 where id = l.id;
  return l.destination;
end;
$$;

-- ---------------------------------------------------------------------------
-- 15. Legacy owner functions now live in the admin console
-- ---------------------------------------------------------------------------
-- (Their execute grants are dropped in section 21.) Workspaces don't write
-- sending domains or webhook endpoints directly any more. Outreach settings
-- (daily limit, pause) stay with workspace owners, under their RLS policy.
revoke insert, update, delete on public.sending_domains from authenticated;
revoke update, delete on public.webhook_endpoints from authenticated;

-- ---------------------------------------------------------------------------
-- 16. Managed outreach switch and cold outreach rules
-- ---------------------------------------------------------------------------
-- Owner decision: climbOS managed sending stays off until a legal review. It is
-- used only when the platform setting outreach_managed_enabled is true;
-- otherwise outreach goes from the workspace's own Gmail or Outlook mailbox.
-- The worker must check outreach_managed_enabled() before managed sending.

insert into public.platform_settings (key, value) values ('outreach_managed_enabled', 'false')
on conflict (key) do nothing;

create or replace function public.outreach_managed_enabled()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select s.value = 'true'::jsonb from public.platform_settings s where s.key = 'outreach_managed_enabled'), false)
$$;

create or replace function public.platform_settings_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.key = 'outreach_managed_enabled' and jsonb_typeof(new.value) <> 'boolean' then
    raise exception 'outreach_managed_enabled must be true or false.' using errcode = '22023';
  end if;
  return new;
end;
$$;
drop trigger if exists platform_settings_check on public.platform_settings;
create trigger platform_settings_check before insert or update on public.platform_settings
  for each row execute function public.platform_settings_check();

create or replace function public.outreach_managed_available()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.outreach_managed_enabled() and coalesce((
    select s.enabled and s.bridge_ciphertext is not null
      and exists (select 1 from public.outreach_pool_mailboxes m where m.status = 'active' and m.password_ciphertext is not null)
    from public.outreach_managed_service s where s.id
  ), false)
$$;

-- Free-mail addresses belong to people, not businesses: never cold-emailed.
create or replace function public.is_free_mail(email text)
returns boolean
language sql immutable set search_path = ''
as $$
  select lower(split_part(btrim(coalesce(email, '')), '@', 2)) in (
    'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.fr', 'yahoo.de', 'yahoo.es', 'yahoo.it', 'yahoo.ca',
    'yahoo.com.au', 'ymail.com', 'rocketmail.com', 'hotmail.com', 'hotmail.co.uk', 'hotmail.fr', 'hotmail.de', 'hotmail.it',
    'hotmail.es', 'outlook.com', 'outlook.co.uk', 'live.com', 'live.co.uk', 'live.ca', 'live.com.au', 'msn.com', 'aol.com',
    'aol.co.uk', 'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.de', 'gmx.net',
    'gmx.co.uk', 'web.de', 'mail.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'zoho.com', 'zohomail.com', 'fastmail.com',
    'hey.com', 'tutanota.com', 'tuta.io', 'btinternet.com', 'sky.com', 'virginmedia.com', 'talktalk.net', 'ntlworld.com',
    'blueyonder.co.uk', 'orange.fr', 'free.fr', 'laposte.net', 'wanadoo.fr', 'libero.it', 'virgilio.it', 't-online.de',
    'qq.com', '163.com', '126.com', 'naver.com', 'rediffmail.com', 'shaw.ca', 'rogers.com', 'sympatico.ca', 'bigpond.com',
    'bigpond.net.au', 'optusnet.com.au', 'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'cox.net', 'earthlink.net')
$$;

-- CA or AU (by country, or by the address's own domain), where cold email needs
-- the address to be conspicuously published by the business.
create or replace function public.consent_only_region(country text, email text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when upper(btrim(coalesce(country, ''))) in ('CA', 'CAN', 'CANADA') or lower(coalesce(email, '')) ~ '\.ca$' then 'CA'
    when upper(btrim(coalesce(country, ''))) in ('AU', 'AUS', 'AUSTRALIA') or lower(coalesce(email, '')) ~ '\.au$' then 'AU'
  end
$$;

-- Where the address was published, when it came from the company's own site.
create or replace function public.email_published_url(c public.contacts, company_domain text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when c.enrichment -> 'email' ->> 'source' = 'website'
      and (c.enrichment -> 'email' ->> 'url') ~* '^https?://'
      and company_domain is not null
      and lower(split_part(regexp_replace(c.enrichment -> 'email' ->> 'url', '^https?://(www\.)?', '', 'i'), '/', 1))
          in (lower(company_domain), 'www.' || lower(company_domain))
    then left(c.enrichment -> 'email' ->> 'url', 500)
  end
$$;

alter table public.outreach_items
  add column if not exists legal_basis text check (legal_basis is null or legal_basis in ('consent', 'legitimate_interest', 'conspicuous_publication')),
  add column if not exists email_source_url text check (email_source_url is null or char_length(email_source_url) <= 500);

create or replace function public.create_outreach_batch(ws uuid, name_in text, list_in uuid, verified_only boolean default true)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  l public.lead_lists;
  b uuid;
  n integer;
  f jsonb;
  q text;
  biz text;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can build outreach batches.' using errcode = '42501';
  end if;
  select * into l from public.lead_lists where id = list_in and workspace_id = ws;
  if l.id is null then
    raise exception 'Pick one of your lead lists.' using errcode = 'P0002';
  end if;
  f := l.filters;
  q := nullif(regexp_replace(coalesce(f ->> 'q', ''), '[%_\\]', '', 'g'), '');
  select s.sender_name into biz from public.outreach_sender(ws) s;

  insert into public.outreach_batches (workspace_id, name, list_id, steps, created_by)
  values (ws, coalesce(nullif(trim(name_in), ''), l.name), l.id, '[]', (select auth.uid()))
  returning id into b;

  insert into public.outreach_items (workspace_id, batch_id, contact_id, company_id, email, linkedin_url, vars, legal_basis, email_source_url)
  select ws, b, x.id, x.company_id, x.email, x.linkedin_url,
    x.vars || jsonb_build_object('notice',
      case when x.found_at is not null
        then 'I found your work address on ' || x.found_at || '. '
        else 'I found your work address through ' || x.found_via || '. ' end
      || coalesce(biz, 'We') || ' keeps it only to contact you about this; reply "stop" and you won''t hear from us again.'),
    x.basis, x.found_at
  from (
    select c.id, co.id as company_id, lower(c.email) as email, c.linkedin_url, c.created_at,
      co.fit_score, c.lead_score,
      jsonb_strip_nulls(jsonb_build_object(
        'first_name', nullif(trim(c.first_name), ''),
        'last_name', nullif(trim(c.last_name), ''),
        'full_name', nullif(trim(c.full_name), ''),
        'title', nullif(trim(c.role), ''),
        'company', nullif(trim(co.name), ''),
        'website', nullif(trim(co.website), ''),
        'city', nullif(trim(co.city), ''))) as vars,
      public.email_published_url(c, co.domain) as found_at,
      case coalesce(c.enrichment -> 'email' ->> 'source', c.source ->> 'kind')
        when 'csv' then 'a list you shared with us' when 'website' then 'your company''s website'
        else 'a business directory' end as found_via,
      case when c.consent = 'opted_in' then 'consent'
           when public.consent_only_region(co.country, c.email) is not null then 'conspicuous_publication'
           else 'legitimate_interest' end as basis,
      public.consent_only_region(co.country, c.email) as region
    from public.contacts c
    join public.companies co on co.id = c.company_id and co.workspace_id = ws
    where c.workspace_id = ws
      and c.kind = 'business'
      and c.email is not null
      and c.unsubscribed_at is null
      and not public.is_free_mail(c.email)
      and coalesce(c.email_status, 'unverified') <> 'invalid'
      and (not verified_only or c.email_status = 'valid')
      and not public.address_suppressed(ws, c.email)
      and not exists (
        select 1 from public.outreach_items oi join public.outreach_batches ob on ob.id = oi.batch_id
        where oi.workspace_id = ws and oi.contact_id = c.id and oi.batch_id <> b
          and ob.status <> 'cancelled' and oi.status <> 'skipped'
          and oi.created_at > now() - interval '90 days')
      and (
        (l.kind = 'static' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))
        or (l.kind = 'filter'
          and (q is null or co.name ilike '%' || q || '%' or co.domain ilike '%' || q || '%')
          and (coalesce(f ->> 'category', '') = '' or co.category ilike '%' || (f ->> 'category') || '%')
          and (coalesce(f ->> 'city', '') = '' or co.city ilike '%' || (f ->> 'city') || '%')
          and (coalesce(f ->> 'min_score', '') !~ '^\d+$' or co.fit_score >= (f ->> 'min_score')::integer)
          and (coalesce(f ->> 'enriched', '') <> 'yes' or co.enriched_at is not null)
          and (coalesce(f ->> 'enriched', '') <> 'no' or co.enriched_at is null))
      )
  ) x
  -- Canada and Australia: only addresses the business published on its own website (or opt-ins).
  where x.region is null or x.basis = 'consent' or x.found_at is not null
  order by x.fit_score desc nulls last, x.lead_score desc nulls last, x.created_at
  limit 500
  on conflict (batch_id, contact_id) do nothing;
  get diagnostics n = row_count;

  if n = 0 then
    raise exception 'No one on this list can be contacted: people need a % work email (not Gmail, Outlook.com and the like), must be business contacts, and can''t be on your do-not-contact list or in another batch from the last 90 days. In Canada and Australia the address must be published on their company''s website.',
      case when verified_only then 'verified' else 'usable' end using errcode = 'P0001';
  end if;
  perform public.write_audit(ws, 'outreach.batch_created', 'outreach_batch', b::text,
    jsonb_build_object('list_id', l.id, 'people', n));
  return b;
end;
$$;

create or replace function public.request_outreach_approval(b uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  f record;
  own record;
  problem text;
  n integer;
  steps_n integer;
  lim integer;
  ch text;
  addr text;
  how text;
  appr uuid;
  h text;
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Batch not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can ask to send outreach.' using errcode = '42501';
  end if;
  if ob.status not in ('draft', 'pending') then
    raise exception 'This batch was already decided.' using errcode = 'P0001';
  end if;
  problem := public.outreach_steps_problem(ob.steps);
  if problem is not null then
    raise exception '%', problem using errcode = 'P0001';
  end if;
  select * into f from public.outreach_sender(ob.workspace_id);
  if f.postal_address is null then
    raise exception 'Add your business''s postal address in Business profile first. The law needs it in every outreach email.' using errcode = 'P0001';
  end if;

  select * into own from public.outreach_own_mailbox(ob.workspace_id);
  if own.provider is not null then
    if own.status <> 'connected' then
      raise exception 'Reconnect your % mailbox first.', case own.provider when 'gmail' then 'Gmail' else 'Outlook' end using errcode = 'P0001';
    end if;
    ch := own.provider;
    addr := own.address;
  elsif public.outreach_managed_available() then
    ch := 'managed';
    addr := null;
  else
    raise exception 'Connect Gmail or Outlook to send.' using errcode = 'P0001';
  end if;

  perform public.expire_outreach_approval(b, 'Replaced by a newer request.');

  delete from public.outreach_items i
  where i.batch_id = b and (
    public.address_suppressed(ob.workspace_id, i.email)
    or public.outreach_platform_suppressed(i.email)
    or public.is_free_mail(i.email)
    or exists (select 1 from public.contacts c where c.id = i.contact_id and c.unsubscribed_at is not null));

  select count(*) into n from public.outreach_items where batch_id = b;
  if n = 0 then
    raise exception 'No one is left in this batch.' using errcode = 'P0001';
  end if;
  update public.outreach_batches set channel = ch, sender_address = addr where id = b;
  steps_n := jsonb_array_length(ob.steps);
  lim := public.outreach_daily_limit(ob.workspace_id);
  how := case ch
    when 'managed' then 'through climbOS managed sending, shown as "' || f.sender_name || ' via climbOS"'
    else 'from ' || addr || ' (' || case ch when 'gmail' then 'Gmail' else 'Outlook' end || ')'
  end;
  h := public.outreach_batch_hash(b);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ob.workspace_id, 'outreach.email', 'Send outreach: ' || ob.name,
    'Email ' || n || ' business ' || case when n = 1 then 'contact' else 'contacts' end
      || ' ' || how || ': ' || steps_n || ' '
      || case when steps_n = 1 then 'email' else 'emails' end || ' each at most, stopping as soon as someone replies. '
      || 'At most ' || lim || ' new people a day. The first email says where the address was found; every email ends with your postal address and a way to opt out.',
    jsonb_build_object('batch_id', b, 'content_hash', h, 'people', n, 'steps', ob.steps,
      'channel', ch, 'sender_address', addr,
      'sender_name', f.sender_name, 'postal_address', f.postal_address, 'daily_limit', lim),
    h, (select auth.uid()))
  returning id into appr;
  update public.outreach_batches set status = 'pending', approval_id = appr where id = b;
  perform public.write_audit(ob.workspace_id, 'outreach.approval_requested', 'outreach_batch', b::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h, 'people', n, 'channel', ch));
  return appr;
end;
$$;

-- ---------------------------------------------------------------------------
-- 17. Erasure, retention
-- ---------------------------------------------------------------------------

-- Erases a person: deletes the contact and scrubs the copies of their details
-- (form answers, message addresses, outreach rows, email events). The address
-- is kept only as a hash on the do-not-contact list, so they are never
-- contacted again (always when they unsubscribed, bounced or complained; for a
-- plain clean-up, suppress => false keeps no trace). Owners and editors.
create or replace function public.erase_contact(contact uuid, suppress boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.contacts;
  em text;
  ph text;
  receipts uuid[];
begin
  select * into c from public.contacts where id = contact for update;
  if c.id is null or not public.is_workspace_member(c.workspace_id) then
    raise exception 'Contact not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(c.workspace_id) then
    raise exception 'Only owners and editors can erase people.' using errcode = '42501';
  end if;
  em := nullif(lower(btrim(c.email)), '');
  ph := nullif(btrim(c.phone), '');

  update public.page_submissions s
  set fields = '{"erased": true}', user_agent_hash = null, contact_id = null
  where s.workspace_id = c.workspace_id
    and (s.contact_id = c.id or (em is not null and lower(s.fields ->> 'email') = em) or (ph is not null and s.fields ->> 'phone' = ph));

  select coalesce(array_agg(r.id), '{}') into receipts from public.message_receipts r
  where r.workspace_id = c.workspace_id and (r.contact_id = c.id or (em is not null and lower(r.to_address) = em) or (ph is not null and r.to_address = ph));
  update public.message_receipts set to_address = 'erased', contact_id = null where id = any (receipts);

  update public.email_events e set address = null, payload = '{"erased": true}'
  where e.workspace_id = c.workspace_id and (e.receipt_id = any (receipts) or (em is not null and lower(e.address) = em));

  if em is not null then
    delete from public.outreach_items i where i.workspace_id = c.workspace_id and i.email = em;
    if coalesce(suppress, true) or c.unsubscribed_at is not null or exists (
         select 1 from public.suppressions s
         where s.workspace_id = c.workspace_id and s.value = em and public.suppression_is_durable(s.reason)) then
      insert into public.suppressions (workspace_id, value, reason)
      values (c.workspace_id, 'sha256:' || encode(sha256(convert_to(em, 'UTF8')), 'hex'), 'erased')
      on conflict (workspace_id, value) do nothing;
    end if;
    delete from public.suppressions s where s.workspace_id = c.workspace_id and s.value = em;
  end if;

  delete from public.contacts where id = c.id;
  perform public.write_audit(c.workspace_id, 'contact.erased', 'contact', c.id::text, '{}');
end;
$$;

-- Personal data kept no longer than the schedule in the privacy policy:
--   contacts with no consent and no activity for 12 months
--   email events and link clicks after 13 months
--   landing page form answers after 24 months
create or replace function public.prune_personal_data(batch_size integer default 5000)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  lim integer := least(greatest(coalesce(batch_size, 5000), 1), 50000);
  n_contacts integer;
  n_events integer;
  n_clicks integer;
  n_submissions integer;
begin
  delete from public.contacts x where x.id in (
    select c.id from public.contacts c
    where c.consent = 'none' and c.unsubscribed_at is null
      and c.created_at < now() - interval '12 months' and c.updated_at < now() - interval '12 months'
      and not exists (select 1 from public.activities a where a.contact_id = c.id and a.created_at > now() - interval '12 months')
      and not exists (select 1 from public.deals d where d.contact_id = c.id and d.closed_at is null)
      and not exists (select 1 from public.deals d where d.contact_id = c.id and d.closed_at > now() - interval '12 months')
      and not exists (select 1 from public.outreach_items i where i.contact_id = c.id and i.updated_at > now() - interval '12 months')
      and not exists (select 1 from public.journey_enrollments e where e.contact_id = c.id and (e.state = 'active' or e.updated_at > now() - interval '12 months'))
      and not exists (select 1 from public.page_submissions s where s.contact_id = c.id and s.created_at > now() - interval '12 months')
    order by c.updated_at
    limit lim
  );
  get diagnostics n_contacts = row_count;

  delete from public.email_events x where x.id in (
    select e.id from public.email_events e where e.created_at < now() - interval '13 months' order by e.created_at limit lim);
  get diagnostics n_events = row_count;

  delete from public.link_clicks x where x.id in (
    select k.id from public.link_clicks k where k.created_at < now() - interval '13 months' order by k.created_at limit lim);
  get diagnostics n_clicks = row_count;

  delete from public.page_submissions x where x.id in (
    select s.id from public.page_submissions s where s.created_at < now() - interval '24 months' order by s.created_at limit lim);
  get diagnostics n_submissions = row_count;

  return jsonb_build_object('contacts', n_contacts, 'email_events', n_events, 'link_clicks', n_clicks, 'page_submissions', n_submissions);
end;
$$;

-- The nightly cleanup (worker task prune_old_rows) now also applies the
-- personal data schedule and ends free periods that ran out. Same signature.
create or replace function public.prune_old_rows(batch_size integer default 5000)
returns table (webhook_deliveries integer, webhook_attempts integer, api_rate_counters integer, notifications integer)
language plpgsql security definer set search_path = ''
as $$
declare
  lim integer := least(greatest(coalesce(batch_size, 5000), 1), 50000);
  doomed uuid[];
  n_deliveries integer;
  n_attempts integer;
  n_counters integer;
  n_notifications integer;
begin
  select coalesce(array_agg(d.id), '{}') into doomed from (
    select d.id from public.webhook_deliveries d
    where (d.status = 'succeeded' and d.created_at < now() - interval '30 days')
       or (d.status in ('failed', 'pending', 'sending') and d.created_at < now() - interval '90 days')
    order by d.created_at
    limit lim
  ) d;
  select count(*) into n_attempts from public.webhook_attempts a where a.delivery_id = any (doomed);
  delete from public.webhook_deliveries d where d.id = any (doomed);
  get diagnostics n_deliveries = row_count;

  delete from public.api_rate_counters c where (c.key_id, c.window_start) in (
    select x.key_id, x.window_start from public.api_rate_counters x
    where x.window_start < now() - interval '1 hour'
    limit lim
  );
  get diagnostics n_counters = row_count;

  delete from public.notifications x where x.id in (
    select y.id from public.notifications y
    where y.read_at is not null and y.created_at < now() - interval '180 days'
    order by y.created_at
    limit lim
  );
  get diagnostics n_notifications = row_count;

  perform public.prune_personal_data(lim);
  perform public.expire_free_plans();

  return query select n_deliveries, n_attempts, n_counters, n_notifications;
end;
$$;

-- ---------------------------------------------------------------------------
-- 18. Ads: special categories
-- ---------------------------------------------------------------------------
-- Every campaign answers whether it is about housing, employment, credit or
-- financial products, or social issues, elections or politics (the campaign
-- form asks each time; existing campaigns start at "no"). The answers are part
-- of what is approved; "yes" to any is blocked for now (those ads need platform
-- declarations and audience limits climbOS doesn't handle yet). All-"no" hashes
-- as before, so approvals made before this migration still match.

create or replace function public.ad_special_categories_valid(sc jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(sc) = 'object'
    and sc - array['housing', 'employment', 'credit', 'social_issues'] = '{}'::jsonb
    and not exists (select 1 from jsonb_each_text(sc) e where e.value not in ('yes', 'no'))
$$;
alter table public.ad_campaign_drafts add column if not exists special_categories jsonb not null
  default '{"housing": "no", "employment": "no", "credit": "no", "social_issues": "no"}'
  check (public.ad_special_categories_valid(special_categories));
grant insert (special_categories), update (special_categories) on public.ad_campaign_drafts to authenticated;

create or replace function public.ad_campaign_hash_at(d public.ad_campaign_drafts, daily bigint, cap bigint)
returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to((jsonb_build_object(
    'account', d.ad_account_id,
    'objective', d.objective,
    'audience', d.audience,
    'creatives', d.creatives,
    'landing_url', d.landing_url,
    'url_tags', d.url_tags,
    'currency', d.currency,
    'daily_budget_minor', daily,
    'lifetime_cap_minor', cap,
    'start', extract(epoch from d.start_at),
    'end', extract(epoch from d.end_at)
  ) || case when d.special_categories is not distinct from
         '{"housing": "no", "employment": "no", "credit": "no", "social_issues": "no"}'::jsonb then '{}'::jsonb
       else jsonb_build_object('special_categories', d.special_categories) end)::text, 'UTF8')), 'hex')
$$;

create or replace function public.ad_special_categories_problem(sc jsonb)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when not (coalesce(sc, '{}') ?& array['housing', 'employment', 'credit', 'social_issues'])
      then 'Answer the special category questions (housing, employment, credit, social issues or politics) first.'
    when exists (select 1 from jsonb_each_text(sc) e where e.value = 'yes')
      then 'climbOS can''t run housing, employment, credit, or social issue and political ads yet.'
  end
$$;

create or replace function public.ad_request_checks(d public.ad_campaign_drafts, daily bigint, cap bigint)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  acc public.ad_accounts;
  mcap public.ad_spend_caps;
  problem text := public.ad_special_categories_problem(d.special_categories);
begin
  if problem is not null then
    raise exception '%', problem using errcode = 'P0001';
  end if;
  select * into acc from public.ad_accounts where id = d.ad_account_id;
  if acc.status <> 'active' then
    raise exception 'That ad account is switched off.' using errcode = 'P0001';
  end if;
  if acc.currency <> d.currency then
    raise exception 'This ad account bills in %, not %.', acc.currency, d.currency using errcode = 'P0001';
  end if;
  select * into mcap from public.ad_spend_caps where workspace_id = d.workspace_id;
  if mcap.workspace_id is null then
    raise exception 'Set a monthly ad spend cap for the workspace first.' using errcode = 'P0001';
  end if;
  if mcap.currency <> d.currency then
    raise exception 'Your monthly ad cap is in %; this campaign is in %.', mcap.currency, d.currency using errcode = 'P0001';
  end if;
  if daily is null or cap is null or daily <= 0 or cap <= 0 or daily > cap then
    raise exception 'The total cap must be at least the daily budget.' using errcode = 'P0001';
  end if;
  if daily > mcap.monthly_cap_minor then
    raise exception 'The daily budget is more than the monthly cap.' using errcode = 'P0001';
  end if;
  if d.end_at <= now() then
    raise exception 'Pick an end date in the future.' using errcode = 'P0001';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 19. Faster policies (M10)
-- ---------------------------------------------------------------------------
-- The workspaces a person belongs to (or can edit), computed once per query
-- instead of once per row. Policies that only checked is_workspace_member /
-- can_edit_workspace on their own workspace_id now use these.

create or replace function public.my_workspace_ids()
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.workspace_id from public.workspace_members m
  where m.user_id = (select auth.uid()) and not public.is_user_suspended(m.user_id)
$$;

create or replace function public.my_editable_workspace_ids()
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.workspace_id from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id and w.suspended_at is null
  where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor') and not public.is_user_suspended(m.user_id)
$$;

do $$
declare
  p record;
  q text;
  c text;
  stmt text;
begin
  for p in
    select pol.polname, cls.relname, pg_get_expr(pol.polqual, pol.polrelid) as qual,
           pg_get_expr(pol.polwithcheck, pol.polrelid) as chk
    from pg_policy pol
    join pg_class cls on cls.oid = pol.polrelid
    where cls.relnamespace = 'public'::regnamespace
  loop
    q := p.qual;
    c := p.chk;
    q := regexp_replace(q, '(public\.)?is_workspace_member\(workspace_id\)', '(workspace_id IN (SELECT public.my_workspace_ids()))', 'g');
    q := regexp_replace(q, '(public\.)?can_edit_workspace\(workspace_id\)', '(workspace_id IN (SELECT public.my_editable_workspace_ids()))', 'g');
    c := regexp_replace(c, '(public\.)?is_workspace_member\(workspace_id\)', '(workspace_id IN (SELECT public.my_workspace_ids()))', 'g');
    c := regexp_replace(c, '(public\.)?can_edit_workspace\(workspace_id\)', '(workspace_id IN (SELECT public.my_editable_workspace_ids()))', 'g');
    if q is not distinct from p.qual and c is not distinct from p.chk then
      continue;
    end if;
    stmt := format('alter policy %I on public.%I', p.polname, p.relname);
    if q is not null then stmt := stmt || format(' using (%s)', q); end if;
    if c is not null then stmt := stmt || format(' with check (%s)', c); end if;
    execute stmt;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 20. Missing foreign key indexes (M10)
-- ---------------------------------------------------------------------------
create index if not exists journey_enrollments_workspace_idx on public.journey_enrollments (workspace_id);
create index if not exists link_clicks_workspace_idx on public.link_clicks (workspace_id, created_at);
create index if not exists journey_steps_workspace_idx on public.journey_steps (workspace_id);
create index if not exists deals_contact_idx on public.deals (contact_id) where contact_id is not null;
create index if not exists deals_company_idx on public.deals (company_id) where company_id is not null;
create index if not exists message_receipts_contact_idx on public.message_receipts (contact_id) where contact_id is not null;
create index if not exists page_submissions_contact_idx on public.page_submissions (contact_id) where contact_id is not null;
create index if not exists enrichment_log_contact_idx on public.enrichment_log (contact_id) where contact_id is not null;
create index if not exists experiments_start_approval_idx on public.experiments (start_approval_id) where start_approval_id is not null;
create index if not exists ad_campaign_drafts_ad_account_idx on public.ad_campaign_drafts (ad_account_id);
create index if not exists deliverables_partner_idx on public.deliverables (partner_id);
create index if not exists email_events_created_idx on public.email_events (created_at);
create index if not exists page_submissions_created_idx on public.page_submissions (created_at);

-- ---------------------------------------------------------------------------
-- 21. Function grants (H2)
-- ---------------------------------------------------------------------------
-- Every function in public: nothing for PUBLIC or anon, execute for the service
-- role, and for signed-in people only what the app calls as them, plus the
-- helpers row-level security, check constraints, defaults and index expressions
-- evaluate. Trigger functions need no grants. tests/grants.test.ts pins the
-- resulting lists.
--
-- Functions not listed here (the AI functions, and those from migrations
-- written alongside this one) keep an explicit grant to authenticated, but lose
-- one that only came from Supabase's default privileges (granted to anon and
-- authenticated alike).

do $$
declare
  f record;
  exprs text;
  anon_allow constant text[] := array[
    'get_published_page', 'get_published_page_footer', 'record_page_view', 'follow_link'];
  auth_allow constant text[] := array[
    -- workspace and membership
    'accept_invite', 'create_invite', 'create_workspace', 'decide_approval', 'credit_balance',
    'is_workspace_member', 'can_edit_workspace', 'is_workspace_owner', 'workspace_role_of', 'workspace_is_active',
    'my_workspace_ids', 'my_editable_workspace_ids', 'my_workspace_summaries', 'search_workspace', 'touch_last_seen',
    'mark_notifications_read', 'save_push_subscription', 'platform_defaults',
    'delete_workspace', 'account_deletion_blockers',
    -- platform admin console (each checks require_platform_admin)
    'is_platform_admin', 'platform_admin_role', 'can_claim_first_admin', 'claim_first_admin',
    -- features
    'start_site_audit', 'finish_site_audit', 'fail_site_audit', 'set_plan_item_status', 'enqueue_job',
    'enrichment_paid_this_month', 'import_feedback', 'set_feedback_analysis', 'contacts_not_suppressed', 'is_suppressed',
    'request_ad_budget_change', 'request_ad_campaign_launch', 'request_ad_pause', 'request_ad_resume', 'set_ad_spend_cap',
    'request_content_publish', 'content_media_info', 'content_media_workspace',
    'request_experiment_start', 'stop_experiment',
    'request_journey_activation', 'pause_journey',
    'request_page_publish', 'unpublish_page',
    'create_outreach_batch', 'cancel_outreach_batch', 'request_outreach_approval', 'outreach_sending',
    'save_outreach_mailbox', 'disconnect_outreach_mailbox',
    'begin_commerce_link', 'commerce_link_status',
    'save_connection', 'connection_secret', 'upsert_facts', 'set_connection_settings', 'record_connection_error',
    'partner_balance',
    'remove_suppression', 'set_contact_consent', 'erase_contact'];
  -- Earlier grants to authenticated that are taken back: internal helpers and
  -- the owner functions that moved to the admin console.
  auth_deny constant text[] := array[
    'ad_campaign_hash', 'ad_campaign_hash_at', 'content_goes_out', 'experiment_config_hash', 'start_experiment',
    'expire_outreach_approval', 'expire_workspace_outreach_approvals', 'outreach_approval_matches', 'outreach_batch_hash',
    'outreach_daily_limit', 'outreach_managed_available', 'outreach_own_mailbox', 'outreach_platform_limit',
    'outreach_platform_suppressed', 'outreach_sender', 'outreach_steps_problem',
    'create_api_key', 'revoke_api_key', 'create_webhook_endpoint', 'webhook_endpoint_secret', 'send_test_webhook',
    'save_ai_key', 'remove_ai_key', 'set_ai_daily_cap',
    'submit_landing_form', 'unsubscribe_contact', 'admin_require_workspace'];
begin
  -- Everything that row-level security, constraints, defaults and indexes evaluate as the caller.
  select string_agg(e, ' ') into exprs from (
    select coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' ' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') as e
    from pg_policy p join pg_class c on c.oid = p.polrelid
    where c.relnamespace in ('public'::regnamespace, 'storage'::regnamespace)
    union all
    select pg_get_constraintdef(k.oid) from pg_constraint k where k.connamespace = 'public'::regnamespace and k.contype = 'c'
    union all
    select pg_get_expr(d.adbin, d.adrelid) from pg_attrdef d join pg_class c on c.oid = d.adrelid
    where c.relnamespace = 'public'::regnamespace
    union all
    select pg_get_indexdef(i.indexrelid) from pg_index i join pg_class c on c.oid = i.indrelid
    where c.relnamespace = 'public'::regnamespace and (i.indexprs is not null or i.indpred is not null)
    union all
    -- Functions that run as the caller (non security definer triggers and helpers) need what they call.
    select p.prosrc from pg_proc p where p.pronamespace = 'public'::regnamespace and not p.prosecdef
  ) x;

  for f in
    select p.oid::regprocedure::text as sig, p.proname as name, p.prorettype = 'pg_catalog.trigger'::regtype as is_trigger,
           has_function_privilege('authenticated', p.oid, 'execute') as had_auth,
           has_function_privilege('anon', p.oid, 'execute') as had_anon
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
    continue when f.is_trigger;
    if f.name = any (anon_allow) then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    elsif f.name = any (auth_allow)
       or (f.name like 'admin\_%' and not f.name = any (auth_deny))
       or exprs ~ ('(^|[^a-z0-9_])' || f.name || '\(')
       or (f.had_auth and not f.had_anon and not f.name = any (auth_deny)) then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;
