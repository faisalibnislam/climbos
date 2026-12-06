-- Out-of-office replies pause until the person is back (docs/gaps-2026-12.md G22).
--
-- The Mac engine (apps/mac/src-tauri/src/tasks/outreach/ooo.rs) reads the return date from an away reply ("back on
-- Monday 14 December", "until 14/12") and moves the person's next email to the day after it, or 7 days on when no
-- date can be read. An away reply no longer stops the person for good when "stop on automatic replies" is on.
-- away_until keeps the date it read, for the campaign's People tab ("Away until 14 Dec").
alter table public.outreach_items add column away_until date;
