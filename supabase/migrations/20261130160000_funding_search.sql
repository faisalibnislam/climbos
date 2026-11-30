-- Recently raised money: a lead search of US companies that filed an SEC
-- Form D (apps/worker/src/tasks/funding-search.ts, packages/leads/src/form-d.ts).
--
-- 1. Job kind funding_search: { state: 'TX' | 'all', industry, days: 30 | 90 | 180, min_amount? }.
--    The worker checks the payload. Owners and editors start it with
--    enqueue_job(), like every lead search (and within its 200 jobs an hour).
-- 2. One queue, 'sec', for every workspace's funding searches, so the
--    worker never sends the SEC more than one search's requests at a time
--    (the SEC allows 10 a second per client). Matches QUEUES.sec in
--    apps/worker/src/crontab.ts.
-- 3. The notification when a search finishes links back to Find.
--
-- Companies added from the results are saved by add_companies() with
-- source { kind: 'sec_form_d', id: accession number, url, cik, filed };
-- nothing new is needed there.

-- ---------------------------------------------------------------------------
-- 1 and 2. Job kind and queue
-- ---------------------------------------------------------------------------
-- Other migrations change these lists too, so they are extended in place (the
-- kinds already allowed stay), as in 20261129330000_performance.sql.

do $$
declare
  extra text[] := array['funding_search'];
  kinds text[];
  def text;
  patched text;
begin
  -- The constraint reads either "kind in ('a', 'b')" or, since 20261129330000_performance.sql,
  -- "kind = any ('{a,b}'::text[])": both forms are read, so no kind is lost.
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c
  where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(extra)
  ) x
  where k <> '';
  if cardinality(kinds) < 10 then
    raise exception 'job_requests_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.job_requests drop constraint job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);

  def := pg_catalog.pg_get_functiondef('public.enqueue_job(uuid, text, jsonb)'::regprocedure);
  if position('''funding_search''' in def) = 0 then
    patched := regexp_replace(def, '(kind not in \()([^)]*)(\))', '\1\2, ''funding_search''\3');
    if patched = def then
      raise exception 'enqueue_job() no longer lists its kinds as "kind not in (...)"; update this migration.';
    end if;
    execute patched;
  end if;

  def := pg_catalog.pg_get_functiondef('public.dispatch_job_request(uuid)'::regprocedure);
  if position('''funding_search''' in def) = 0 then
    patched := replace(def, $q$when r.kind = 'openoutreach_sync' then 'outreach'$q$,
      $q$when r.kind = 'openoutreach_sync' then 'outreach'
    when r.kind = 'funding_search' then 'sec'$q$);
    if patched = def then
      raise exception 'dispatch_job_request() no longer picks the outreach queue as expected; update this migration.';
    end if;
    execute patched;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Notifications
-- ---------------------------------------------------------------------------

-- Same as in 20261129366000_leads_fixes.sql, plus funding_search.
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
begin
  if new.kind in ('site_audit', 'rescore_companies') or new.requested_by is null
    or old.status not in ('queued', 'running') or new.status not in ('done', 'failed') then
    return null;
  end if;
  if ok and coalesce((new.result ->> 'cached')::boolean, false) then
    return null;
  end if;

  if new.kind = 'enrich_company' then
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
