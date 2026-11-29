-- CSV import consent: what the importer confirmed, and when it counts.
--
--  1. lead_imports keeps the attestation: whether the importer confirmed they
--     have permission to contact the people in the file, who, when, and the
--     exact wording they confirmed. lead_import_batches carries the wording to
--     the worker. A trigger stamps who and when from the session, so a direct
--     insert can't attest for someone else.
--  2. Consent a file states (any row marked opted in, legitimate interest or
--     customer, business or consumer alike) is kept only with the attestation.
--     Without it those people import with no consent, and the result says how
--     many (consent_dropped). Consumer imports without it are still refused.
--  3. People with a free-mail address (public.is_free_mail) are imported as
--     consumers even when the import says business contacts, and the result
--     counts them (free_mail_consumers).
--  4. The consent evidence the contacts trigger writes for an imported person
--     names the import: source 'csv_import:<lead_imports.id>', with the
--     file's own consent source kept in the evidence.

-- ---------------------------------------------------------------------------
-- 1. The attestation on the import record
-- ---------------------------------------------------------------------------

alter table public.lead_imports
  add column attested boolean not null default false,
  add column attested_by uuid references auth.users (id) on delete set null,
  add column attested_at timestamptz,
  add column attestation_text text,
  -- People whose file stated consent that wasn't kept (no attestation).
  add column rows_consent_dropped integer not null default 0 check (rows_consent_dropped >= 0),
  -- People imported as consumers because their address is free mail.
  add column rows_free_mail integer not null default 0 check (rows_free_mail >= 0),
  add constraint lead_imports_attestation_check check (
    (attested and attested_at is not null and attestation_text is not null and char_length(attestation_text) between 10 and 2000)
    or (not attested and attested_by is null and attested_at is null and attestation_text is null)
  );
create index lead_imports_attested_by_idx on public.lead_imports (attested_by) where attested_by is not null;

-- Who attested and when come from the session, not the caller.
create function public.lead_imports_attestation()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  if new.attested then
    if (select auth.uid()) is not null then
      new.attested_by := (select auth.uid());
      new.attested_at := now();
    end if;
    new.attested_at := coalesce(new.attested_at, now());
  else
    new.attested_by := null;
    new.attested_at := null;
    new.attestation_text := null;
  end if;
  return new;
end;
$$;
create trigger lead_imports_attestation before insert on public.lead_imports
  for each row execute function public.lead_imports_attestation();

alter table public.lead_import_batches
  add column attestation_text text check (char_length(attestation_text) <= 2000);

-- ---------------------------------------------------------------------------
-- 2-3. import_leads() with the attestation
-- ---------------------------------------------------------------------------

drop function public.import_leads(uuid, text, jsonb, text, boolean, text, jsonb, integer, jsonb);

-- Imports mapped CSV rows in one transaction and records the import.
--   kind:             'companies' or 'people'
--   rows:             companies { name, website, domain, email, phone, address, city, postcode,
--                     country, category, notes } or people { full_name, email, phone, role,
--                     linkedin_url, company, company_domain, consent, consent_source }
--   contact_kind:     what imported people are ('business' or 'consumer'). People with a
--                     free-mail address are consumers whatever this says.
--   attested:         the importer confirmed they have permission to contact these people,
--                     in the words of attestation_text (which it needs to count). Consent the
--                     file states is kept only with it, and consumers need it to be imported.
--   attestation_text: the exact wording the importer confirmed
--   pre_skipped:      rows the web app already skipped ({ line, reason }), for the record
-- Returns { added, with_consent, consent_dropped, free_mail_consumers, skipped: [{ line, reason }] }.
create function public.import_leads(
  ws uuid,
  kind text,
  rows jsonb,
  contact_kind text default 'business',
  attested boolean default false,
  filename text default null,
  mapping jsonb default '{}',
  rows_total integer default null,
  pre_skipped jsonb default '[]',
  attestation_text text default null
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_import uuid := gen_random_uuid();
  v_source jsonb := jsonb_build_object('kind', 'csv', 'filename', left(filename, 200), 'import_id', v_import);
  v_uid uuid := (select auth.uid());
  v_now timestamptz := now();
  v_text text := nullif(btrim(attestation_text), '');
  v_attested boolean := coalesce(attested, false) and coalesce(char_length(nullif(btrim(attestation_text), '')), 0) between 10 and 2000;
  v_added integer := 0;
  v_consent integer := 0;
  v_dropped integer := 0;
  v_free integer := 0;
  v_skipped jsonb := '[]';
  v_all jsonb;
  v_stored jsonb;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change leads. Ask an owner or editor.' using errcode = '42501';
  end if;
  if kind is null or kind not in ('companies', 'people') then
    raise exception 'Choose companies or people.' using errcode = '22023';
  end if;
  if contact_kind is null or contact_kind not in ('business', 'consumer') then
    raise exception 'People are either business contacts or consumers.' using errcode = '22023';
  end if;
  if rows is null or jsonb_typeof(rows) <> 'array' then
    raise exception 'The rows are not valid.' using errcode = '22023';
  end if;
  if jsonb_array_length(rows) > 5000 then
    raise exception 'Import at most 5,000 rows at a time.' using errcode = '22023';
  end if;
  if kind = 'people' and contact_kind = 'consumer' and not v_attested then
    raise exception 'Confirm that these people agreed to hear from you before importing consumers.' using errcode = '22023';
  end if;
  pre_skipped := case when jsonb_typeof(pre_skipped) = 'array' then pre_skipped else '[]' end;

  if kind = 'companies' then
    with input as (
      select
        e.ord::integer as ord,
        nullif(btrim(e.v ->> 'name'), '') as name,
        left(nullif(btrim(e.v ->> 'website'), ''), 300) as website,
        case when lower(btrim(e.v ->> 'domain')) ~ '^[a-z0-9.-]+\.[a-z]{2,}$' then lower(btrim(e.v ->> 'domain')) end as domain,
        lower(left(nullif(btrim(e.v ->> 'email'), ''), 300)) as email,
        left(nullif(btrim(e.v ->> 'phone'), ''), 300) as phone,
        left(nullif(btrim(e.v ->> 'address'), ''), 300) as address,
        left(nullif(btrim(e.v ->> 'city'), ''), 300) as city,
        left(nullif(btrim(e.v ->> 'postcode'), ''), 300) as postcode,
        left(nullif(btrim(e.v ->> 'country'), ''), 300) as country,
        left(nullif(btrim(e.v ->> 'category'), ''), 300) as category,
        left(nullif(btrim(e.v ->> 'notes'), ''), 2000) as notes
      from jsonb_array_elements(rows) with ordinality as e(v, ord)
    ),
    checked as (
      select i.*,
        case
          when i.name is null or char_length(i.name) > 200 then 'A row has no company name.'
          when i.domain is not null and exists (
            select 1 from public.companies c where c.workspace_id = ws and c.domain = i.domain
          ) then i.name || ': already in your leads.'
          when i.domain is not null and row_number() over (partition by i.domain order by i.ord) > 1
            then i.name || ': listed twice in this file.'
        end as problem
      from input i
    ),
    ins as (
      insert into public.companies (workspace_id, name, website, domain, email, phone, address, city, postcode, country, category, notes, source, created_by)
      select ws, c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.notes, v_source, v_uid
      from checked c
      where c.problem is null
      order by c.ord
      on conflict (workspace_id, domain) where domain is not null do nothing
      returning domain
    )
    select
      (select count(*) from ins),
      coalesce((
        select jsonb_agg(jsonb_build_object('line', 0, 'reason', coalesce(c.problem, c.name || ': already in your leads.')) order by c.ord)
        from checked c
        where c.problem is not null
           or (c.domain is not null and not exists (select 1 from ins where ins.domain = c.domain))
      ), '[]')
    into v_added, v_skipped;
  else
    -- Each company the file names, once: matched by domain (or by name when there is
    -- no domain), and created when it isn't in the workspace yet.
    insert into public.companies (workspace_id, name, domain, website, source, created_by)
    select ws, left(coalesce(k.company, k.company_domain), 200), k.company_domain,
      case when k.company_domain is not null then 'https://' || k.company_domain end, v_source, v_uid
    from (
      select distinct on (p.key) p.key, p.company, p.company_domain
      from public.import_people_rows(rows) p
      where p.key is not null
      order by p.key, p.ord
    ) k
    where not exists (
      select 1 from public.companies c
      where c.workspace_id = ws
        and ((k.company_domain is not null and c.domain = k.company_domain)
          or (k.company_domain is null and lower(c.name) = lower(k.company)))
    )
    on conflict (workspace_id, domain) where domain is not null do nothing;

    with input as (
      select p.*,
        -- What the file states, and what is kept: consent only with the attestation.
        p.consent as stated_consent,
        case when v_attested then p.consent else 'none'::public.consent_basis end as kept_consent,
        case when public.is_free_mail(p.email) then 'consumer' else contact_kind end as contact_kind_row
      from public.import_people_rows(rows) p
    ),
    company_ids as (
      select distinct on (x.key) x.key, x.id
      from (
        select 'd:' || c.domain as key, c.id, c.created_at
        from public.companies c
        where c.workspace_id = ws and c.domain in (select i.company_domain from input i where i.company_domain is not null)
        union all
        select 'n:' || lower(c.name), c.id, c.created_at
        from public.companies c
        where c.workspace_id = ws and lower(c.name) in (select lower(i.company) from input i where i.company_domain is null and i.company is not null)
      ) x
      order by x.key, x.created_at, x.id
    ),
    checked as (
      select i.*, ci.id as company_id,
        case
          when i.email is not null and exists (
            select 1 from public.contacts c where c.workspace_id = ws and lower(c.email) = i.email
          ) then i.email || ': already in your leads.'
          when i.email is not null and row_number() over (partition by i.email order by i.ord) > 1
            then i.email || ': listed twice in this file.'
        end as problem
      from input i
      left join company_ids ci on ci.key = i.key
    ),
    ins as (
      insert into public.contacts (
        workspace_id, company_id, full_name, email, email_status, phone, role, linkedin_url, kind,
        consent, consent_source, consent_at, source, enrichment, created_by
      )
      select ws, c.company_id, c.full_name, c.email, case when c.email is not null then 'unverified' end, c.phone, c.role,
        case when c.linkedin_url ~ '^https://www\.linkedin\.com/in/' then c.linkedin_url end,
        c.contact_kind_row,
        c.kept_consent,
        case when c.kept_consent <> 'none' then coalesce(c.consent_source, 'CSV import' || coalesce(': ' || left(filename, 200), '')) end,
        case when c.kept_consent <> 'none' then v_now end,
        v_source,
        jsonb_build_object('full_name', jsonb_build_object('source', 'csv', 'at', v_now, 'cost_credits', 0)),
        v_uid
      from checked c
      where c.problem is null
      order by c.ord
      on conflict (workspace_id, lower(email)) where email is not null do nothing
      returning email, consent, contacts.kind as row_kind
    ),
    -- The rows that went in (a row without an email can't clash with one already saved).
    added as (
      select c.* from checked c
      where c.problem is null and (c.email is null or exists (select 1 from ins where ins.email = c.email))
    )
    select
      (select count(*) from ins),
      (select count(*) from ins where ins.consent <> 'none'),
      (select count(*) from added a where a.stated_consent <> 'none' and a.kept_consent = 'none'),
      (select count(*) from ins where ins.row_kind = 'consumer' and contact_kind = 'business'),
      coalesce((
        select jsonb_agg(jsonb_build_object('line', 0, 'reason', coalesce(c.problem, c.email || ': already in your leads.')) order by c.ord)
        from checked c
        where c.problem is not null
           or (c.email is not null and not exists (select 1 from ins where ins.email = c.email))
      ), '[]')
    into v_added, v_consent, v_dropped, v_free, v_skipped;
  end if;

  -- The record keeps the first 200 skipped rows, within the column's 20 KB limit.
  v_all := pre_skipped || v_skipped;
  select coalesce(jsonb_agg(t.x order by t.o), '[]') into v_stored
  from jsonb_array_elements(v_all) with ordinality as t(x, o) where t.o <= 200;
  while octet_length(v_stored::text) > 20000 loop
    select coalesce(jsonb_agg(t.x order by t.o), '[]') into v_stored
    from jsonb_array_elements(v_stored) with ordinality as t(x, o) where t.o <= (jsonb_array_length(v_stored) * 3) / 4;
  end loop;

  insert into public.lead_imports (
    id, workspace_id, kind, filename, mapping, rows_total, rows_added, rows_skipped, rows_with_consent, skipped,
    attested, attestation_text, rows_consent_dropped, rows_free_mail
  )
  values (
    v_import, ws, kind, left(filename, 200),
    case when jsonb_typeof(mapping) = 'object' then mapping else '{}' end,
    greatest(coalesce(rows_total, jsonb_array_length(rows) + jsonb_array_length(pre_skipped)), 0),
    v_added, jsonb_array_length(v_all), v_consent, v_stored,
    v_attested, case when v_attested then v_text end, v_dropped, v_free
  );

  return jsonb_build_object(
    'added', v_added, 'with_consent', v_consent, 'consent_dropped', v_dropped,
    'free_mail_consumers', v_free, 'skipped', v_skipped);
end;
$$;

-- The worker's batches pass their wording through.
create or replace function public.import_lead_batch(ws uuid, batch uuid)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  b public.lead_import_batches;
begin
  -- Taking the row out first claims it: a second run finds nothing, and if the
  -- import fails the transaction puts it back.
  delete from public.lead_import_batches where id = batch and workspace_id = ws returning * into b;
  if b.id is null then
    raise exception 'This import has already run or was removed.' using errcode = 'P0002';
  end if;
  return public.import_leads(b.workspace_id, b.kind, b.data, b.contact_kind, b.attested, b.filename, b.mapping, b.rows_total,
    b.pre_skipped, b.attestation_text);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Consent evidence names the import
-- ---------------------------------------------------------------------------
-- As before, plus: a person inserted by a CSV import (source.import_id) gets
-- 'csv_import:<id>' as the evidence source, with the file's own consent source
-- in the evidence. The import record holds the attestation.

create or replace function public.contacts_consent_evidence()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_import text := case
    when tg_op = 'INSERT' and new.source ->> 'kind' = 'csv'
      and new.source ->> 'import_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then new.source ->> 'import_id' end;
begin
  if pg_trigger_depth() > 1 or current_setting('climbos.consent_recorded', true) = new.id::text then return new; end if;
  if (tg_op = 'INSERT' and new.consent <> 'none')
     or (tg_op = 'UPDATE' and new.consent is distinct from old.consent) then
    insert into public.contact_consents (workspace_id, contact_id, channel, purpose, basis, granted, wording, source, evidence, recorded_by)
    values (new.workspace_id, new.id, 'email', 'marketing', new.consent, new.consent <> 'none', null,
      case when v_import is not null then 'csv_import:' || v_import
        else left(coalesce(nullif(btrim(new.consent_source), ''), case when tg_op = 'INSERT' then 'added with consent' else 'changed' end), 300) end,
      jsonb_build_object('via', tg_op, 'source', new.source -> 'kind')
        || case when v_import is not null
          then jsonb_build_object('import_id', v_import, 'stated_source', left(new.consent_source, 300))
          else '{}' end,
      (select auth.uid()));
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants (default privileges give new functions to the service role only)
-- ---------------------------------------------------------------------------

revoke all on function
  public.import_leads(uuid, text, jsonb, text, boolean, text, jsonb, integer, jsonb, text),
  public.lead_imports_attestation()
from public, anon, authenticated;
grant execute on function public.import_leads(uuid, text, jsonb, text, boolean, text, jsonb, integer, jsonb, text)
  to authenticated, service_role;
-- import_leads() runs as the caller and checks each address.
grant execute on function public.is_free_mail(text) to authenticated;
