-- Leads fixes.
--
--  1. Deal history survives deleting a company or erasing a person.
--     activities.company_id and activities.contact_id were "on delete
--     cascade", so deleting a company (or erasing a person) also deleted the
--     notes and stage moves of their deals. Both are now "on delete set null":
--     an activity that belongs to a deal stays on the deal with the reference
--     cleared. Activities with no deal are still removed with their company or
--     person (a trigger deletes them first), so a company's or person's own
--     notes, form submissions and outreach replies go with them as before.
--     Deal activities hold no copied personal details (a note's own text, or
--     the stage moved from and to), so erase_contact needs no change.
--  2. Background job notifications name the job and link to it for
--     enrich_company, bulk_enrich and leads_import. rescore_companies runs
--     when lead settings are saved, so it doesn't notify.
--  3. public.expire_stuck_enrichment_runs(): enrichment runs left "running"
--     (the worker stopped mid-run) are failed after 30 minutes. The worker's
--     five-minute expire_stuck_ai_runs task calls it. Service role only.

-- ---------------------------------------------------------------------------
-- 1. Activities: keep deal history
-- ---------------------------------------------------------------------------

alter table public.activities
  drop constraint activities_contact_id_fkey,
  drop constraint activities_company_id_fkey,
  add constraint activities_contact_id_fkey foreign key (contact_id) references public.contacts (id) on delete set null,
  add constraint activities_company_id_fkey foreign key (company_id) references public.companies (id) on delete set null;

-- Before a company or person is deleted, removes their activities that don't
-- belong to a deal (what the cascade used to do). Deal activities are left for
-- the foreign key to clear.
create function public.delete_subject_activities()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'companies' then
    delete from public.activities a where a.company_id = old.id and a.deal_id is null;
  else
    delete from public.activities a where a.contact_id = old.id and a.deal_id is null;
  end if;
  return old;
end;
$$;

create trigger companies_delete_activities before delete on public.companies
  for each row execute function public.delete_subject_activities();
create trigger contacts_delete_activities before delete on public.contacts
  for each row execute function public.delete_subject_activities();

create index if not exists activities_deal_idx on public.activities (deal_id, created_at desc) where deal_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Job notifications for enrichment and imports
-- ---------------------------------------------------------------------------

-- Same rules as before (whoever asked, final outcome only, no cache hits),
-- plus titles and links for the leads jobs.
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

-- ---------------------------------------------------------------------------
-- 3. Stuck enrichment runs
-- ---------------------------------------------------------------------------

-- Fails enrichment runs still "running" after older_than (the worker stopped
-- mid-run). Paid credit reservations expire on their own. Returns how many.
create function public.expire_stuck_enrichment_runs(older_than interval default interval '30 minutes', max_count integer default 500)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if older_than is null or older_than < interval '10 minutes' then
    raise exception 'Enrichment runs can only be expired after at least 10 minutes.' using errcode = '22023';
  end if;
  with stuck as (
    select r.id from public.enrichment_runs r
    where r.status = 'running' and r.started_at < now() - older_than
    order by r.started_at
    limit least(greatest(coalesce(max_count, 500), 1), 5000)
    for update skip locked
  ), failed as (
    update public.enrichment_runs r set status = 'failed', error = 'Stopped: took too long', finished_at = now()
    from stuck where r.id = stuck.id
    returning r.id
  )
  select count(*) into n from failed;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.delete_subject_activities(), public.notify_job_request_finished(),
  public.expire_stuck_enrichment_runs(interval, integer) from public, anon, authenticated;
grant execute on function public.delete_subject_activities(), public.notify_job_request_finished(),
  public.expire_stuck_enrichment_runs(interval, integer) to service_role;
