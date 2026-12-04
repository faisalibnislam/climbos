-- Exports follow the page (docs/audit-basics-2026-12.md, item 7): the Leads CSV exports read exactly the
-- companies or people the page shows (its filters, list or search) or the ticked ones, instead of the whole
-- table. Both read as the signed-in person (members of the workspace only) and are paged by the caller.
--
--  * companies_export(ws, f, ids): the ticked companies (ids), or every company the Companies filter f matches
--    (companies_matching: lists, saved filters and the Removed view included; removed companies stay out of the
--    other views).
--  * people_export(ws, ids, q, f, match_all, company_ids, company_f): the ticked people; everyone the People
--    search q and filters f match (match_all, contact_search's own rules); the people at the ticked companies or
--    at every company a Companies filter matches; or everyone. People on the do-not-contact list (by address
--    or whole domain) are always left out, as contacts_not_suppressed() does.

create function public.companies_export(ws uuid, f jsonb default null, ids uuid[] default null)
returns setof public.companies
language plpgsql stable security definer set search_path = ''
as $$
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return query
    select c.* from public.companies c
    where c.workspace_id = ws
      and (case when ids is not null then c.id = any (ids)
                else c.id in (select public.companies_matching(ws, coalesce(f, '{}'::jsonb))) end);
end;
$$;

create function public.people_export(
  ws uuid, ids uuid[] default null, q text default null, f jsonb default null, match_all boolean default false,
  company_ids uuid[] default null, company_f jsonb default null
)
returns setof public.contacts
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if ids is not null then
    v_ids := ids;
  elsif coalesce(match_all, false) then
    v_ids := public.contact_ids_matching(ws, q, coalesce(f, '{}'::jsonb), 100000);
  end if;
  return query
    select p.* from public.contacts p
    where p.workspace_id = ws
      and (v_ids is null or p.id = any (v_ids))
      and (company_ids is null or p.company_id = any (company_ids))
      and (company_f is null or p.company_id in (select public.companies_matching(ws, company_f)))
      and not exists (
        select 1 from public.suppressions s
        where s.workspace_id = ws and p.email is not null
          and (s.value = lower(p.email) or s.value = lower(split_part(p.email, '@', 2)))
      );
end;
$$;

revoke all on function public.companies_export(uuid, jsonb, uuid[]), public.people_export(uuid, uuid[], text, jsonb, boolean, uuid[], jsonb)
  from public, anon, authenticated;
grant execute on function public.companies_export(uuid, jsonb, uuid[]), public.people_export(uuid, uuid[], text, jsonb, boolean, uuid[], jsonb)
  to authenticated, service_role;
