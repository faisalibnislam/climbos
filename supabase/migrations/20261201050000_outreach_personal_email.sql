-- Personal emails in outreach (owner decision, 2026-11-30).
--
-- Until now every address at a free/consumer mail provider (public.is_free_mail)
-- was left out of outreach everywhere. The owner chose a narrower rule:
--   * Small businesses with no domain of their own (sole traders and the like,
--     whose Gmail/Outlook address is their business address): allowed in every
--     country (the app shows a "Personal email" warning). Owner decision: many
--     small business owners have no custom email. In the UK and EU sole traders
--     count as individuals under the e-marketing rules; the pending legal review
--     of outreach must confirm this use.
--   * A personal address of someone at a company that has its own domain:
--     US contacts only, or anywhere with recorded consent (consent = 'opted_in').
-- Work addresses are unaffected. Both functions below are the outreach engine's
-- versions with only that one condition changed.

create or replace function public.outreach_personal_allowed(country text, email text, consent text, company_domain text)
returns boolean
language sql immutable set search_path = ''
as $$
  select not public.is_free_mail(email)
    or coalesce(consent, '') = 'opted_in'
    -- A business with no domain of its own: its personal-provider address is its business address.
    or nullif(btrim(coalesce(company_domain, '')), '') is null
    or public.is_free_mail('x@' || company_domain)
    or upper(btrim(coalesce(country, ''))) in ('US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA')
$$;

-- Only called inside the two security-definer functions below, so no grants.

create or replace function public.add_outreach_people(b uuid, source_in jsonb, verified_only boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ob public.outreach_batches;
  l public.lead_lists;
  f jsonb;
  q text;
  biz text;
  n integer;
  want integer;
  room integer;
  companies uuid[];
  people uuid[];
begin
  select * into ob from public.outreach_batches where id = b for update;
  if ob.id is null or not public.is_workspace_member(ob.workspace_id) then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ob.workspace_id) then
    raise exception 'Only owners and editors can add people.' using errcode = '42501';
  end if;
  if ob.status not in ('draft', 'pending') then
    raise exception 'This campaign was approved. Start a new campaign for more people.' using errcode = '55000';
  end if;
  if source_in is null or jsonb_typeof(source_in) <> 'object' then
    raise exception 'Pick who to add.' using errcode = '22023';
  end if;
  if source_in ? 'list_id' then
    select * into l from public.lead_lists where id = (source_in ->> 'list_id')::uuid and workspace_id = ob.workspace_id;
    if l.id is null then raise exception 'Pick one of your lead lists.' using errcode = 'P0002'; end if;
    f := l.filters;
    q := nullif(regexp_replace(coalesce(f ->> 'q', ''), '[%_\\]', '', 'g'), '');
  elsif jsonb_typeof(source_in -> 'company_ids') = 'array' then
    select coalesce(array_agg((x #>> '{}')::uuid), '{}') into companies
    from jsonb_array_elements(source_in -> 'company_ids') x where (x #>> '{}') ~* '^[0-9a-f-]{36}$';
  elsif jsonb_typeof(source_in -> 'contact_ids') = 'array' then
    select coalesce(array_agg((x #>> '{}')::uuid), '{}') into people
    from jsonb_array_elements(source_in -> 'contact_ids') x where (x #>> '{}') ~* '^[0-9a-f-]{36}$';
  else
    raise exception 'Pick a list, companies or people.' using errcode = '22023';
  end if;
  if coalesce(cardinality(companies), 0) > 1000 or coalesce(cardinality(people), 0) > 1000 then
    raise exception 'Add at most 1,000 at a time.' using errcode = '22023';
  end if;
  room := 5000 - (select count(*) from public.outreach_items where batch_id = b);
  if room <= 0 then
    raise exception 'A campaign holds at most 5,000 people.' using errcode = 'P0001';
  end if;
  select s.sender_name into biz from public.outreach_sender(ob.workspace_id) s;

  select count(*) into want
  from public.contacts c
  join public.companies co on co.id = c.company_id and co.workspace_id = ob.workspace_id
  where c.workspace_id = ob.workspace_id
    and (l.id is null or (l.kind = 'static' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))
         or (l.kind = 'filter'
          and (q is null or co.name ilike '%' || q || '%' or co.domain ilike '%' || q || '%')
          and (coalesce(f ->> 'category', '') = '' or co.category ilike '%' || (f ->> 'category') || '%')
          and (coalesce(f ->> 'city', '') = '' or co.city ilike '%' || (f ->> 'city') || '%')
          and (coalesce(f ->> 'min_score', '') !~ '^\d+$' or co.fit_score >= (f ->> 'min_score')::integer)
          and (coalesce(f ->> 'enriched', '') <> 'yes' or co.enriched_at is not null)
          and (coalesce(f ->> 'enriched', '') <> 'no' or co.enriched_at is null)))
    and (companies is null or co.id = any (companies))
    and (people is null or c.id = any (people));

  insert into public.outreach_items (workspace_id, batch_id, contact_id, company_id, email, linkedin_url, vars, legal_basis, email_source_url, recipient_tz)
  select ob.workspace_id, b, x.id, x.company_id, x.email, x.linkedin_url,
    x.vars || jsonb_build_object('notice',
      case when x.found_at is not null
        then 'I found your work address on ' || x.found_at || '. '
        else 'I found your work address through ' || x.found_via || '. ' end
      || coalesce(biz, 'We') || ' keeps it only to contact you about this; reply "stop" and you won''t hear from us again.'),
    x.basis, x.found_at, x.tz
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
      public.consent_only_region(co.country, c.email) as region,
      public.outreach_country_time_zone(co.country, to_jsonb(co) ->> 'region') as tz
    from public.contacts c
    join public.companies co on co.id = c.company_id and co.workspace_id = ob.workspace_id
    where c.workspace_id = ob.workspace_id
      and c.kind = 'business'
      and c.email is not null
      and c.unsubscribed_at is null
      and public.outreach_personal_allowed(co.country, c.email, c.consent::text, co.domain)
      and coalesce(c.email_status, 'unverified') <> 'invalid'
      and (not verified_only or c.email_status = 'valid')
      and not public.address_suppressed(ob.workspace_id, c.email)
      and not public.outreach_platform_suppressed(c.email)
      and not exists (
        select 1 from public.outreach_items oi join public.outreach_batches ob2 on ob2.id = oi.batch_id
        where oi.workspace_id = ob.workspace_id and oi.contact_id = c.id and oi.batch_id <> b
          and ob2.status <> 'cancelled' and oi.status <> 'skipped'
          and oi.created_at > now() - interval '90 days')
      and (l.id is null or (l.kind = 'static' and exists (select 1 from public.lead_list_members m where m.list_id = l.id and m.company_id = co.id))
        or (l.kind = 'filter'
          and (q is null or co.name ilike '%' || q || '%' or co.domain ilike '%' || q || '%')
          and (coalesce(f ->> 'category', '') = '' or co.category ilike '%' || (f ->> 'category') || '%')
          and (coalesce(f ->> 'city', '') = '' or co.city ilike '%' || (f ->> 'city') || '%')
          and (coalesce(f ->> 'min_score', '') !~ '^\d+$' or co.fit_score >= (f ->> 'min_score')::integer)
          and (coalesce(f ->> 'enriched', '') <> 'yes' or co.enriched_at is not null)
          and (coalesce(f ->> 'enriched', '') <> 'no' or co.enriched_at is null)))
      and (companies is null or co.id = any (companies))
      and (people is null or c.id = any (people))
  ) x
  where x.region is null or x.basis = 'consent' or x.found_at is not null
  order by x.fit_score desc nulls last, x.lead_score desc nulls last, x.created_at
  limit room
  on conflict (batch_id, contact_id) do nothing;
  get diagnostics n = row_count;
  perform public.write_audit(ob.workspace_id, 'outreach.people_added', 'outreach_batch', b::text,
    jsonb_build_object('added', n, 'source', case when l.id is not null then 'list' when companies is not null then 'companies' else 'people' end));
  return jsonb_build_object('added', n, 'skipped', greatest(want - n, 0));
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
  boxes uuid[];
  addrs text[];
  variants_n integer;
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

  if ob.engine = 'v2' then
    problem := public.outreach_settings_problem(ob.settings);
    if problem is not null then
      raise exception '%', problem using errcode = 'P0001';
    end if;
    select coalesce(array_agg(m.id order by m.address), '{}'), coalesce(array_agg(m.address order by m.address), '{}') into boxes, addrs
    from public.outreach_mailboxes m
    where m.workspace_id = ob.workspace_id and m.status in ('active', 'paused') and 'send' = any (m.capabilities)
      and (ob.mailbox_ids is null or m.id = any (ob.mailbox_ids));
    if cardinality(boxes) = 0 then
      raise exception 'Connect a Gmail or Outlook mailbox to send from first (Outreach › Mailboxes).' using errcode = 'P0001';
    end if;
    ch := null;
    addr := null;
  else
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
  end if;

  perform public.expire_outreach_approval(b, 'Replaced by a newer request.');

  delete from public.outreach_items i
  where i.batch_id = b and (
    public.address_suppressed(ob.workspace_id, i.email)
    or public.outreach_platform_suppressed(i.email)
    or not public.outreach_personal_allowed(
      (select co.country from public.contacts c join public.companies co on co.id = c.company_id where c.id = i.contact_id),
      i.email,
      (select c.consent::text from public.contacts c where c.id = i.contact_id),
      (select co.domain from public.contacts c join public.companies co on co.id = c.company_id where c.id = i.contact_id))
    or exists (select 1 from public.contacts c where c.id = i.contact_id and c.unsubscribed_at is not null));

  select count(*) into n from public.outreach_items where batch_id = b;
  if n = 0 then
    raise exception 'No one is left in this batch.' using errcode = 'P0001';
  end if;
  if ob.engine = 'v2' then
    update public.outreach_batches set mailbox_ids = boxes,
      sender_snapshot = (select jsonb_object_agg(m.id::text, jsonb_build_object(
          'address', m.address, 'provider', m.provider,
          'sender_name', coalesce(m.sender_name, f.sender_name), 'signature', m.signature))
        from public.outreach_mailboxes m where m.id = any (boxes))
    where id = b;
  else
    update public.outreach_batches set channel = ch, sender_address = addr where id = b;
  end if;
  steps_n := jsonb_array_length(ob.steps);
  select coalesce(sum(case when jsonb_typeof(s -> 'variants') = 'array' then jsonb_array_length(s -> 'variants') else 0 end), 0)::integer
    into variants_n from jsonb_array_elements(ob.steps) s;
  if ob.engine = 'v2' then
    lim := coalesce((ob.settings ->> 'daily_limit')::numeric::integer,
      (select coalesce(sum(least(m.daily_limit, public.outreach_mailbox_daily_max())), 0) from public.outreach_mailboxes m where m.id = any (boxes))::integer);
    how := 'from ' || case when cardinality(addrs) = 1 then addrs[1]
                           when cardinality(addrs) <= 3 then array_to_string(addrs, ', ')
                           else cardinality(addrs) || ' mailboxes (' || array_to_string(addrs[1:2], ', ') || ' and others)' end;
  else
    lim := public.outreach_daily_limit(ob.workspace_id);
    how := case ch
      when 'managed' then 'through climbOS managed sending, shown as "' || f.sender_name || ' via climbOS"'
      else 'from ' || addr || ' (' || case ch when 'gmail' then 'Gmail' else 'Outlook' end || ')'
    end;
  end if;
  h := public.outreach_batch_hash(b);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ob.workspace_id, 'outreach.email', 'Send outreach: ' || ob.name,
    'Email ' || n || ' business ' || case when n = 1 then 'contact' else 'contacts' end
      || ' ' || how || ': ' || steps_n || ' '
      || case when steps_n = 1 then 'email' else 'emails' end || ' each at most'
      || case when variants_n > 0 then ' (' || variants_n || ' other ' || case when variants_n = 1 then 'version' else 'versions' end || ' tested)' else '' end
      || ', stopping as soon as someone replies. '
      || 'At most ' || lim || ' new people a day. The first email says where the address was found; every email ends with your postal address and a way to opt out.',
    jsonb_build_object('batch_id', b, 'content_hash', h, 'people', n, 'steps', ob.steps,
      'channel', ch, 'sender_address', addr, 'engine', ob.engine,
      'mailboxes', case when ob.engine = 'v2' then to_jsonb(addrs) end,
      'settings', case when ob.engine = 'v2' then ob.settings end,
      'senders', case when ob.engine = 'v2' then (select x.sender_snapshot from public.outreach_batches x where x.id = b) end,
      'sender_name', f.sender_name, 'postal_address', f.postal_address, 'daily_limit', lim),
    h, (select auth.uid()))
  returning id into appr;
  update public.outreach_batches set status = 'pending', approval_id = appr where id = b;
  perform public.write_audit(ob.workspace_id, 'outreach.approval_requested', 'outreach_batch', b::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h, 'people', n, 'channel', ch, 'engine', ob.engine));
  return appr;
end;
$$;
