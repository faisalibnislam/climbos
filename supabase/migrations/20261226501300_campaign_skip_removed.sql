-- Campaigns skip removed companies (owner, 2026-12-04; company removal is 20261226100000_company_remove.sql).
--
-- 1. outreach_items.held_reason: 'company_removed' while the person's company is removed. A held person gets no
--    email from a running campaign (the Mac engine's send step skips held items: apps/mac/src-tauri/src/tasks/
--    outreach/send.rs) and keeps their place: restoring the company clears the hold and they carry on. Not an
--    error, and nothing else about the person changes.
-- 2. A trigger on companies.removed_at sets and clears the hold for every queued or mid-sequence person at that
--    company (the campaign's company, or the person's company now).
-- 3. add_outreach_people (patched as it stands) never enrolls people whose company is removed; they count as
--    skipped, and the result says how many with 'company_removed' (left out when none).
--    People without a company (people lists, picked people) are enrolled too: the function joined companies, so
--    they were dropped; it now left-joins them (company filters and company lists still need a company).
-- 4. outreach_campaign_analytics counts held people as skipped ('skipped') and says how many ('company_removed').

alter table public.outreach_items add column held_reason text check (held_reason is null or held_reason in ('company_removed'));
create index outreach_items_held_idx on public.outreach_items (batch_id) where held_reason is not null;

create function public.outreach_items_follow_company_removal()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.removed_at is not null and old.removed_at is null then
    update public.outreach_items i set held_reason = 'company_removed', updated_at = now()
    where i.workspace_id = new.workspace_id and i.status in ('queued', 'emailed') and i.held_reason is null
      and (i.company_id = new.id or exists (select 1 from public.contacts c where c.id = i.contact_id and c.company_id = new.id));
  elsif new.removed_at is null and old.removed_at is not null then
    update public.outreach_items i set held_reason = null, updated_at = now()
    where i.workspace_id = new.workspace_id and i.held_reason = 'company_removed'
      and (i.company_id = new.id or exists (select 1 from public.contacts c where c.id = i.contact_id and c.company_id = new.id))
      -- Still held when the person's other company (the campaign's or their current one) is removed too.
      and not exists (select 1 from public.companies x where x.removed_at is not null and x.id <> new.id
                        and (x.id = i.company_id or x.id = (select c.company_id from public.contacts c where c.id = i.contact_id)));
  end if;
  return null;
end;
$$;
create trigger outreach_items_follow_company_removal after update of removed_at on public.companies
  for each row execute function public.outreach_items_follow_company_removal();

-- People already in campaigns at companies removed before this migration.
update public.outreach_items i set held_reason = 'company_removed'
where i.status in ('queued', 'emailed') and i.held_reason is null
  and exists (select 1 from public.companies x where x.id = i.company_id and x.removed_at is not null);

-- Enrolment leaves removed companies out (patched as add_outreach_people stands now: 20261201050000, then 20261226400000's people lists).
do $$
declare
  def text;
  p record;
begin
  def := pg_catalog.pg_get_functiondef('public.add_outreach_people(uuid, jsonb, boolean)'::regprocedure);
  if position('company_removed' in def) > 0 then
    return;
  end if;
  for p in
    select * from (values
      (E'  want integer;\n', E'  want integer;\n  removed_n integer;\n'),
      ('select count(*) into want', 'select count(*), count(*) filter (where co.removed_at is not null) into want, removed_n'),
      (E'      and c.kind = ''business''\n', E'      and c.kind = ''business''\n      and co.removed_at is null\n'),
      -- People without a company (on a people list, or picked by hand) are enrolled too.
      ('join public.companies co on co.id = c.company_id and co.workspace_id = ob.workspace_id',
       'left join public.companies co on co.id = c.company_id and co.workspace_id = ob.workspace_id'),
      ('return jsonb_build_object(''added'', n, ''skipped'', greatest(want - n, 0));',
       'return jsonb_build_object(''added'', n, ''skipped'', greatest(want - n, 0))
    || case when removed_n > 0 then jsonb_build_object(''company_removed'', removed_n) else ''{}''::jsonb end;')
    ) as x(from_text, to_text)
  loop
    if position(p.from_text in def) = 0 then
      raise exception 'add_outreach_people() no longer reads as expected (%); update this migration.', p.from_text;
    end if;
    def := replace(def, p.from_text, p.to_text);
  end loop;
  execute def;
end;
$$;

-- The campaign's numbers: skipped people (skipped, or held because their company is removed), and how many are held.
do $$
declare
  def text;
  anchor text := '''unsubscribed'', (select count(*) from items where status = ''opted_out''),';
begin
  def := pg_catalog.pg_get_functiondef('public.outreach_campaign_analytics(uuid)'::regprocedure);
  if position('company_removed' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'outreach_campaign_analytics() no longer reads as expected; update this migration.';
  end if;
  def := replace(def, anchor, anchor || E'\n      ''skipped'', (select count(*) from items where status = ''skipped'' or held_reason is not null),'
    || E'\n      ''company_removed'', (select count(*) from items where held_reason = ''company_removed''),');
  execute def;
end;
$$;

revoke all on function public.outreach_items_follow_company_removal() from public, anon, authenticated;
