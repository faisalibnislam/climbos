-- Gap G18: catch-all addresses (the mail server accepts every address, so the mailbox can't be confirmed) are their
-- own email status, kept apart from other risky addresses, so a campaign can send to one and not the other.

alter table public.contacts drop constraint if exists contacts_email_status_check;
alter table public.contacts add constraint contacts_email_status_check
  check (email_status in ('unverified', 'valid', 'risky', 'catch_all', 'invalid'));

do $$
begin
  if to_regclass('public.directory_people') is not null then
    alter table public.directory_people drop constraint if exists directory_people_email_status_check;
    alter table public.directory_people add constraint directory_people_email_status_check
      check (email_status in ('unverified', 'valid', 'risky', 'catch_all', 'invalid'));
  end if;
end $$;
