-- Long jobs leave a notification that says what ran, how it went and what it cost, and links to the result
-- (docs/ux-audit-1.5.md section 4, idea 1). Before this, a manual run (Enrich / Check buying intent, on Companies,
-- People, Opportunities or Find) ended as "Background job finished" with no body and no link, and every estimate the
-- run dialog asks for (a dry run, also a job request) left the same notification.
--
-- - Dry runs (payload dry_run) never notify.
-- - enrich_now, intent_check_now and directory_enrich_now say "Enrichment finished: 12 companies" (or "stopped" when
--   cancelled), the run's own sentence as the body (updated, fresh, failed, and the paid lookups used), and link to
--   the page the run started from (Companies, People, Opportunities, a list, or Find).
-- - outreach_test_send (20261225200200) says whether the test reached you, linking to the campaign.
-- Everything else is unchanged from 20261130160000_funding_search.sql.

create or replace function public.notify_job_request_finished()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  ok boolean := new.status = 'done';
  title text;
  page text;
  body text;
  company uuid;
  company_name text;
  targets integer;
begin
  if new.kind in ('site_audit', 'rescore_companies') or new.requested_by is null
    or old.status not in ('queued', 'running') or new.status not in ('done', 'failed') then
    return null;
  end if;
  if ok and coalesce((new.result ->> 'cached')::boolean, false) then
    return null;
  end if;
  -- An estimate (the run dialog's dry run) is part of a dialog the person is looking at, not a job to hear about.
  if coalesce((new.payload ->> 'dry_run')::boolean, false) or coalesce((new.result ->> 'dry_run')::boolean, false) then
    return null;
  end if;

  if new.kind in ('enrich_now', 'intent_check_now', 'directory_enrich_now') then
    targets := coalesce(jsonb_array_length(case when jsonb_typeof(new.payload -> 'company_ids') = 'array' then new.payload -> 'company_ids' end), 0)
      + coalesce(jsonb_array_length(case when jsonb_typeof(new.payload -> 'contact_ids') = 'array' then new.payload -> 'contact_ids' end), 0)
      + coalesce(jsonb_array_length(case when jsonb_typeof(new.payload -> 'person_ids') = 'array' then new.payload -> 'person_ids' end), 0);
    title := case when new.kind = 'intent_check_now' then 'Buying-intent check' else 'Enrichment' end || ' '
      || case when not ok then 'failed' when coalesce((new.result ->> 'cancelled')::boolean, false) then 'stopped' else 'finished' end
      || case
           when new.payload ? 'company_ids' and targets > 0 then ': ' || targets::text || case when targets = 1 then ' company' else ' companies' end
           when new.payload ? 'contact_ids' and targets > 0 then ': ' || targets::text || case when targets = 1 then ' person' else ' people' end
           when new.payload ? 'person_ids' and targets > 0 then ': ' || targets::text || ' Directory ' || case when targets = 1 then 'record' else 'records' end
           when new.payload ? 'list_id' then ': a list'
           else ': all matching'
         end;
    page := case
      when new.kind = 'directory_enrich_now' then 'leads/directory'
      when new.payload ? 'contact_ids' then 'leads/contacts'
      when new.payload ? 'opportunity_filter' then 'leads/opportunities'
      when new.payload ? 'list_id' then 'leads/lists'
      else 'leads/companies'
    end;
    body := nullif(btrim(new.result ->> 'message'), '');
  elsif new.kind = 'outreach_test_send' then
    -- A campaign's test send to yourself (20261225200200_campaign_test_send.sql).
    title := case when ok then 'Test email sent to you' else 'Test email not sent' end;
    page := case when (new.payload ->> 'batch_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then 'outreach/campaigns/' || (new.payload ->> 'batch_id') else 'outreach/campaigns' end;
    body := nullif(btrim(new.result ->> 'message'), '');
  elsif new.kind = 'enrich_company' then
    if (new.payload ->> 'company_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      company := (new.payload ->> 'company_id')::uuid;
      select c.name into company_name from public.companies c where c.id = company and c.workspace_id = new.workspace_id;
    end if;
    company_name := coalesce(nullif(btrim(new.payload ->> 'company_name'), ''), company_name, 'a company');
    title := 'Enrichment ' || case when ok then 'finished' else 'failed' end || ': ' || company_name;
    page := case when company is not null then 'leads/companies/' || company::text else 'leads/companies' end;
    if ok and jsonb_typeof(new.result -> 'summary' -> 'people_found') = 'number' then
      body := (new.result -> 'summary' ->> 'people_found') || ' people found';
    end if;
  elsif new.kind = 'bulk_enrich' then
    title := 'Bulk enrichment ' || case when ok then 'finished' else 'failed' end;
    page := 'leads/companies';
    if ok and jsonb_typeof(new.result -> 'done') = 'number' and jsonb_typeof(new.result -> 'total') = 'number' then
      body := (new.result ->> 'done') || ' of ' || (new.result ->> 'total') || ' companies enriched';
    end if;
  elsif new.kind = 'leads_import' then
    title := 'Import ' || case when ok then 'finished' else 'failed' end;
    page := 'leads/import';
    if ok and jsonb_typeof(new.result -> 'added') = 'number' then
      body := (new.result ->> 'added') || ' added'
        || case when jsonb_typeof(new.result -> 'skipped_total') = 'number' and (new.result ->> 'skipped_total')::integer > 0
             then ', ' || (new.result ->> 'skipped_total') || ' skipped' else '' end;
    end if;
  elsif new.kind = 'funding_search' then
    title := 'Search for companies that raised money ' || case when ok then 'finished' else 'failed' end;
    page := 'leads?find=funding&request=' || new.id::text;
    if ok and jsonb_typeof(new.result -> 'companies') = 'array' then
      body := jsonb_array_length(new.result -> 'companies')::text
        || case when jsonb_array_length(new.result -> 'companies') = 1 then ' company found' else ' companies found' end;
    end if;
  else
    title := left(case new.kind
        when 'lead_search' then 'Lead search for ' || coalesce(new.payload ->> 'category', 'businesses')
          || coalesce(' in ' || (new.payload ->> 'place'), '')
        when 'google_sync' then 'Google data sync'
        else 'Background job'
      end, 150) || case when ok then ' finished' else ' failed' end;
    page := case new.kind
      when 'lead_search' then 'leads?request=' || new.id::text
      when 'google_sync' then 'measure'
      else null
    end;
    if ok and new.kind = 'lead_search' and jsonb_typeof(new.result -> 'companies') = 'array' then
      body := jsonb_array_length(new.result -> 'companies')::text || ' businesses found';
    end if;
  end if;

  perform public.notify(new.workspace_id, 'job.' || new.status, left(title, 200),
    case when ok then body else new.error end,
    public.workspace_path(new.workspace_id, page), 'user', new.requested_by);
  return null;
end;
$$;
