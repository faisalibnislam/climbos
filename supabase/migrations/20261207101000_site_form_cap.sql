-- climbOS 1.1.02: a daily cap on people added from a website's forms.
--
-- "Add people from forms" (workspace_sites.add_contacts) adds whoever sends a form with an email.
-- The relay takes events only from the site's own origins, but the Origin header can be faked
-- from a script, so one script could add up to 1,200 people a minute per site (permission to
-- email "none", but a flooded Leads list all the same). Each site now adds at most
-- form_contacts_daily_max new people a day (UTC); past it, the visitor keeps the email and is
-- linked when that person is added another way, as with the switch off. The day's counts are
-- kept on the site (ingestion holds the site row while it folds a batch in), and Admin ›
-- Websites shows how many were held back today.
--
-- Default 50 a day: far above what a small business's forms bring in a day, far below a flood.

alter table public.workspace_sites
  add column form_contacts_daily_max integer not null default 50 check (form_contacts_daily_max between 1 and 1000),
  add column form_contacts_day date,
  add column form_contacts_added integer not null default 0 check (form_contacts_added >= 0),
  add column form_contacts_held integer not null default 0 check (form_contacts_held >= 0);

comment on column public.workspace_sites.form_contacts_daily_max is 'At most this many people added from the site''s forms a day (UTC); 1.1.02.';

-- Sets a site's daily cap. Owner and Admins of the team who belong to the site's workspace, as save_workspace_site.
create function public.set_site_form_cap(site uuid, cap integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s public.workspace_sites;
begin
  select * into s from public.workspace_sites w where w.id = site and w.removed_at is null for update;
  if s.id is null or not public.is_workspace_member(s.workspace_id) then
    raise exception 'Website not found.' using errcode = 'P0002';
  end if;
  if not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can set up websites.' using errcode = '42501';
  end if;
  if cap is null or cap < 1 or cap > 1000 then
    raise exception 'Add 1 to 1,000 people a day.' using errcode = '22023';
  end if;
  if s.form_contacts_daily_max = cap then
    return;
  end if;
  update public.workspace_sites set form_contacts_daily_max = cap, updated_at = now() where id = site;
  perform public.write_audit(s.workspace_id, 'site.updated', 'site', site::text,
    jsonb_build_object('form_contacts_daily_max', cap, 'was', s.form_contacts_daily_max));
end;
$$;

revoke all on function public.set_site_form_cap(uuid, integer) from public, anon;
grant execute on function public.set_site_form_cap(uuid, integer) to authenticated;
