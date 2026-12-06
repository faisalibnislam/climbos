-- An owner for what a CSV import adds (follow-up to docs/audit-basics-2026-12.md items 8 and 9). Imports left the
-- owner empty; the import page now has an optional Owner (default "No owner": me or a teammate).
--
--  * import_leads_with_owner(...import_leads' arguments..., owner): import_leads, with `owner` set as the assignee of
--    every company and person the import creates (a before-insert trigger reads it from a transaction-local
--    setting, so new rows get no "owner changed" history line), and, for a people import, of the existing companies
--    it linked people to when they have no owner yet. Rows the import only matched keep their owner. The owner must
--    be on the team (as everywhere else, lead_marks_guard).
--  * lead_import_batches.owner: big files queued for the engine (leads_import) carry it; import_lead_batch passes it.

alter table public.lead_import_batches add column owner uuid references auth.users (id) on delete set null;

create function public.import_owner_fill()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  v text := nullif(current_setting('climbos.import_owner', true), '');
begin
  if v is not null and coalesce(new.source ->> 'kind', '') = 'csv' then
    if new.assignee is null then
      new.assignee := v::uuid;
    end if;
    -- Which import this is, for import_leads_with_owner's companies step.
    perform set_config('climbos.import_id', coalesce(new.source ->> 'import_id', ''), true);
  end if;
  return new;
end;
$$;
-- Before lead_marks_guard (triggers run in name order), which checks the owner is on the team.
create trigger import_owner_fill before insert on public.companies for each row execute function public.import_owner_fill();
create trigger import_owner_fill before insert on public.contacts for each row execute function public.import_owner_fill();

create function public.import_leads_with_owner(
  ws uuid,
  kind text,
  rows jsonb,
  contact_kind text default 'business',
  attested boolean default false,
  filename text default null,
  mapping jsonb default '{}',
  rows_total integer default null,
  pre_skipped jsonb default '[]',
  attestation_text text default null,
  owner uuid default null
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  r jsonb;
  v_import uuid;
begin
  if owner is not null and not exists (select 1 from public.team_members t where t.user_id = owner) then
    raise exception 'The owner must be someone on the team.' using errcode = '22023';
  end if;
  perform set_config('climbos.import_owner', coalesce(owner::text, ''), true);
  perform set_config('climbos.import_id', '', true);
  r := public.import_leads(ws, kind, rows, contact_kind, attested, filename, mapping, rows_total, pre_skipped, attestation_text);
  perform set_config('climbos.import_owner', '', true);
  if owner is not null and kind = 'people' then
    -- The import's id (the trigger noted it as rows went in), then the companies its new people are at.
    v_import := nullif(current_setting('climbos.import_id', true), '')::uuid;
    perform set_config('climbos.import_id', '', true);
    if v_import is not null then
      update public.companies c set assignee = owner
      where c.workspace_id = ws and c.assignee is null
        and c.id in (select p.company_id from public.contacts p where p.workspace_id = ws and p.company_id is not null and p.source ->> 'import_id' = v_import::text);
    end if;
  end if;
  return r;
end;
$$;

-- The engine's batches pass their owner through.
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
  return public.import_leads_with_owner(b.workspace_id, b.kind, b.data, b.contact_kind, b.attested, b.filename, b.mapping, b.rows_total,
    b.pre_skipped, b.attestation_text, b.owner);
end;
$$;

revoke all on function public.import_owner_fill() from public, anon, authenticated;
revoke all on function public.import_leads_with_owner(uuid, text, jsonb, text, boolean, text, jsonb, integer, jsonb, text, uuid) from public, anon;
grant execute on function public.import_leads_with_owner(uuid, text, jsonb, text, boolean, text, jsonb, integer, jsonb, text, uuid) to authenticated, service_role;
