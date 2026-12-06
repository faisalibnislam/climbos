-- Saved Directory searches can alert (docs/gaps-2026-12.md G9).
--
-- "Tell me when new UK marketing directors appear": a saved search with
-- alert on is run again after each Directory import or rebuild against the
-- people who are new since it last ran, and the person who turned the alert
-- on gets a bell notification with the count; "Open" shows only those people.
-- Which people are new is this Mac's own business (Directory ids differ from
-- Mac to Mac), so that part lives in climbos_local, not here.

alter table public.directory_saved_searches
  add column if not exists alert boolean not null default false,
  -- Who gets the notification: whoever last turned the alert on.
  add column if not exists alert_by uuid references auth.users (id) on delete set null;

create index if not exists directory_saved_searches_alert_idx on public.directory_saved_searches (workspace_id) where alert;

create or replace function public.directory_saved_searches_alert_by()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.alert and (tg_op = 'INSERT' or not coalesce(old.alert, false)) then
    new.alert_by := coalesce(auth.uid(), new.alert_by);
  end if;
  return new;
end;
$$;

drop trigger if exists directory_saved_searches_alert_by on public.directory_saved_searches;
create trigger directory_saved_searches_alert_by before insert or update of alert on public.directory_saved_searches
  for each row execute function public.directory_saved_searches_alert_by();
