-- The app saves personal settings with an upsert (insert … on conflict (user_id)
-- do update set user_id = excluded.user_id, …). Postgres checks UPDATE rights on
-- every column in that SET, even for a first insert, so without UPDATE on
-- user_id every theme and time zone save failed. The row policy still pins
-- user_id to the caller (using and with check user_id = auth.uid()), so this
-- lets nobody touch another person's row.
grant update (user_id) on public.user_settings to authenticated;
