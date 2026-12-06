-- Gap G4: "Add to my leads" keeps what Find showed. The Mac engine copies each person's seniority and department
-- (person_facts) and their company's industry, size, revenue, founded year and LinkedIn page (company_facts, in
-- companies.facts' shape, source "directory") into public.directory_people; directory_add_to_leads puts them on the
-- contact and fills the company facts it doesn't have yet. A register's or the website's facts always win.

alter table public.directory_people
  add column if not exists person_facts jsonb not null default '{}',
  add column if not exists company_facts jsonb not null default '{}';

-- The person's department (Find's Department filter: sales, marketing, engineering...).
alter table public.contacts add column if not exists department text check (department is null or char_length(department) <= 60);

create or replace function public.directory_add_to_leads(ws uuid, people bigint[])
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_cap integer := public.directory_monthly_cap();
  v_used integer := 0;
  v_ids bigint[];
  p public.directory_people;
  v_company uuid;
  v_contact uuid;
  v_source jsonb;
  v_now timestamptz := now();
  v_found integer := 0;
  v_added integer := 0;
  v_already integer := 0;
  v_skipped integer := 0;
  v_limited integer := 0;
  v_out jsonb := '[]';
  v_seniority text;
  v_department text;
  v_company_facts jsonb;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t add leads. Ask an owner or editor.' using errcode = '42501';
  end if;
  if not public.directory_enabled() then
    raise exception 'The climbOS Directory is turned off.' using errcode = 'P0001';
  end if;
  select array_agg(distinct x order by x) into v_ids from unnest(people) as x where x is not null;
  if v_ids is null then
    raise exception 'Choose who to add.' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 100 then
    raise exception 'Add at most 100 people at a time.' using errcode = '22023';
  end if;
  -- One add at a time per workspace, so the monthly count can't be raced past.
  perform pg_advisory_xact_lock(hashtextextended('directory_reveals:' || ws::text, 0));
  if v_cap is not null then
    select count(*) into v_used from public.directory_reveals r
    where r.workspace_id = ws and r.revealed_at >= date_trunc('month', v_now);
  end if;

  for p in select * from public.directory_people d where d.id = any (v_ids) order by d.id loop
    v_found := v_found + 1;
    if p.region_blocked or p.email_status = 'invalid' or public.directory_suppressed(ws, p.email, p.email_domain) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- What Find showed about the person and the company, kept on the lead with its source and date (gap G4).
    v_seniority := case
      when p.person_facts->>'seniority' in ('owner', 'founder', 'c_suite', 'partner') then 'owner'
      when p.person_facts->>'seniority' in ('vp', 'head', 'director') then 'director'
      when p.person_facts->>'seniority' = 'manager' then 'manager'
      when p.person_facts->>'seniority' in ('senior', 'staff', 'entry', 'intern') then 'staff'
    end;
    v_department := nullif(left(p.person_facts->>'department', 60), '');
    v_company_facts := case when jsonb_typeof(p.company_facts) = 'object' then p.company_facts else '{}' end;

    v_contact := null;
    select c.id into v_contact from public.contacts c
    where c.workspace_id = ws
      and ((p.email is not null and lower(c.email) = p.email) or (p.email is null and c.linkedin_url = p.linkedin_url))
    order by c.created_at limit 1;
    if v_contact is not null then
      -- Already a lead: only what's still empty is filled in.
      update public.contacts c set seniority = coalesce(c.seniority, v_seniority), department = coalesce(c.department, v_department),
        enrichment = jsonb_strip_nulls(jsonb_build_object(
          'seniority', case when c.seniority is null and v_seniority is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
          'department', case when c.department is null and v_department is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end)) || c.enrichment
      where c.id = v_contact and ((c.seniority is null and v_seniority is not null) or (c.department is null and v_department is not null));
      if v_company_facts <> '{}' then
        update public.companies co set facts = v_company_facts || co.facts
        from public.contacts c where c.id = v_contact and co.id = c.company_id and not (co.facts @> v_company_facts);
      end if;
      v_already := v_already + 1;
      v_out := v_out || jsonb_build_object('person_id', p.id, 'contact_id', v_contact, 'added', false);
      continue;
    end if;

    if v_cap is not null and v_used + v_added >= v_cap then
      v_limited := v_limited + 1;
      continue;
    end if;

    v_source := jsonb_build_object('kind', 'directory', 'dataset', p.dataset_ids[1], 'person_id', p.id);
    v_company := null;
    if p.company_domain is not null then
      select c.id into v_company from public.companies c where c.workspace_id = ws and c.domain = p.company_domain;
      if v_company is null then
        insert into public.companies (workspace_id, name, domain, website, country, source, created_by)
        values (ws, left(coalesce(p.company_name, p.company_domain), 200), p.company_domain,
          coalesce(p.website, 'https://' || p.company_domain), p.country, v_source, v_uid)
        on conflict (workspace_id, domain) where domain is not null do nothing
        returning id into v_company;
        if v_company is null then
          select c.id into v_company from public.companies c where c.workspace_id = ws and c.domain = p.company_domain;
        end if;
      end if;
    elsif p.company_name is not null then
      select c.id into v_company from public.companies c
      where c.workspace_id = ws and lower(c.name) = lower(p.company_name) order by c.created_at limit 1;
      if v_company is null then
        insert into public.companies (workspace_id, name, website, country, source, created_by)
        values (ws, p.company_name, p.website, p.country, v_source, v_uid)
        returning id into v_company;
      end if;
    end if;

    -- The company's facts from the Directory fill the ones it doesn't have yet (a register or the website wins).
    if v_company is not null and v_company_facts <> '{}' then
      update public.companies co set facts = v_company_facts || co.facts where co.id = v_company and not (co.facts @> v_company_facts);
    end if;

    insert into public.contacts (
      workspace_id, company_id, full_name, first_name, last_name, email, email_status, phone, role, linkedin_url,
      seniority, department, kind, consent, source, enrichment, created_by
    )
    values (
      ws, v_company, p.full_name, p.first_name, p.last_name, p.email,
      case when p.email is not null then p.email_status end,
      case when p.phone is not null then left(p.phone, 60) end,
      left(p.title, 120), p.linkedin_url, v_seniority, v_department,
      case when p.email is not null and public.is_free_mail(p.email) then 'consumer' else 'business' end,
      'none', v_source,
      jsonb_strip_nulls(jsonb_build_object(
        'full_name', case when p.full_name is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'email', case when p.email is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'phone', case when p.phone is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'linkedin_url', case when p.linkedin_url is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'seniority', case when v_seniority is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end,
        'department', case when v_department is not null then jsonb_build_object('source', 'directory', 'at', v_now, 'cost_credits', 0) end)),
      v_uid
    )
    on conflict (workspace_id, lower(email)) where email is not null do nothing
    returning id into v_contact;
    if v_contact is null then
      -- Added by someone else a moment ago.
      select c.id into v_contact from public.contacts c where c.workspace_id = ws and lower(c.email) = p.email;
      v_already := v_already + 1;
      v_out := v_out || jsonb_build_object('person_id', p.id, 'contact_id', v_contact, 'added', false);
      continue;
    end if;

    insert into public.directory_reveals (workspace_id, person_id, user_id, contact_id) values (ws, p.id, v_uid, v_contact);
    v_added := v_added + 1;
    v_out := v_out || jsonb_build_object('person_id', p.id, 'contact_id', v_contact, 'added', true);
  end loop;

  -- Ids that aren't in the directory (any more).
  v_skipped := v_skipped + (cardinality(v_ids) - v_found);
  if v_added > 0 then
    perform public.write_audit(ws, 'directory.leads_added', 'directory', null,
      jsonb_build_object('added', v_added, 'already', v_already, 'skipped', v_skipped, 'limited', v_limited));
  end if;
  return jsonb_build_object('added', v_added, 'already', v_already, 'skipped', v_skipped, 'limited', v_limited, 'people', v_out);
end;
$$;
