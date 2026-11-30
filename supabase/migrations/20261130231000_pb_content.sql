-- Make it happen: the content, ads, experiments and insights playbooks.
--
-- Runs of these playbooks record five new kinds of things they make, so
-- "Undo this run" can remove them (packages/runs: actions/content.ts,
-- ads.ts, experiments.ts, insights.ts):
--
--   content_item       a draft post in Content. Removed unless it was posted
--                      (or is being posted right now). Removing it expires
--                      its waiting approval (content_items_deleted).
--   landing_page       a draft landing page. Removed unless it went live or
--                      has form responses; its waiting approval expires.
--   experiment         an experiment that hasn't started. Started ones are
--                      kept: experiments that ran are lessons.
--   ad_spend_cap       the monthly cap a run set. Put back to what it was
--                      only when nothing changed it since, and only by the
--                      owner when that raises it (the cap's own rule). With
--                      no cap before, it stays: a cap only limits spending.
--   notification_pref  ad alerts a run turned on: put back as they were.
--
-- The kinds are extended in place (the constraint is read, so kinds other
-- migrations added are kept), and the undo work runs in a trigger on
-- playbook_run_items, so undo_playbook_run() itself is unchanged.

do $$
declare
  extra text[] := array['content_item', 'landing_page', 'experiment', 'ad_spend_cap', 'notification_pref'];
  kinds text[];
  def text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c
  where c.conname = 'playbook_run_items_kind_check' and c.conrelid = 'public.playbook_run_items'::regclass;
  select array_agg(distinct k order by k) into kinds
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select unnest(extra)
  ) x
  where k <> '';
  if cardinality(kinds) < 12 + cardinality(extra) then
    raise exception 'playbook_run_items_kind_check lists fewer kinds than expected (%); update this migration.', def;
  end if;
  alter table public.playbook_run_items drop constraint playbook_run_items_kind_check;
  execute format('alter table public.playbook_run_items add constraint playbook_run_items_kind_check check (kind = any (%L::text[]))', kinds);
end;
$$;

-- Internal: undoes one item of these kinds. Returns null when it was undone,
-- or why it was kept. Called by the trigger below (as its owner).
create function public.undo_pb_content_item(i public.playbook_run_items)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid := i.workspace_id;
  c public.content_items;
  pg public.landing_pages;
  e public.experiments;
  cap public.ad_spend_caps;
  prev bigint;
  prev_currency text;
begin
  if i.kind = 'content_item' then
    select * into c from public.content_items where id = i.ref::uuid and workspace_id = ws for update;
    if c.id is null then
      return null;
    end if;
    if c.status = 'published' or exists (select 1 from public.post_attempts a where a.content_id = c.id and a.status = 'published') then
      return 'Already posted.';
    end if;
    if c.publish_lease_until is not null and c.publish_lease_until > now() and c.status = 'scheduled' then
      return 'It''s being posted right now.';
    end if;
    delete from public.content_items where id = c.id and workspace_id = ws;
    return null;

  elsif i.kind = 'landing_page' then
    select * into pg from public.landing_pages where id = i.ref::uuid and workspace_id = ws for update;
    if pg.id is null then
      return null;
    end if;
    if pg.status = 'published' or pg.published_data is not null then
      return 'Already live. Unpublish it in Landing pages if you don''t want it.';
    end if;
    if exists (select 1 from public.page_submissions s where s.page_id = pg.id) then
      return 'Kept: it has form responses.';
    end if;
    update public.approvals set status = 'expired', decided_at = now(), decision_note = coalesce(decision_note, 'The run that made it was undone.')
    where id = pg.publish_approval_id and status = 'pending';
    delete from public.landing_pages where id = pg.id and workspace_id = ws;
    return null;

  elsif i.kind = 'experiment' then
    select * into e from public.experiments where id = i.ref::uuid and workspace_id = ws for update;
    if e.id is null then
      return null;
    end if;
    if e.status <> 'draft' then
      return 'It has started: experiments that ran are kept as lessons.';
    end if;
    update public.approvals set status = 'expired', decided_at = now(), decision_note = coalesce(decision_note, 'The run that made it was undone.')
    where id = e.start_approval_id and status = 'pending';
    delete from public.experiments where id = e.id and workspace_id = ws;
    return null;

  elsif i.kind = 'ad_spend_cap' then
    prev := nullif(i.undo ->> 'previous', '')::bigint;
    prev_currency := i.undo ->> 'previous_currency';
    if prev is null then
      return 'A cap only limits spending, so it stays. Change it in Ads.';
    end if;
    select * into cap from public.ad_spend_caps where workspace_id = ws for update;
    if cap.workspace_id is null or cap.monthly_cap_minor <> (i.undo ->> 'set')::bigint or cap.currency <> (i.undo ->> 'currency') then
      return 'The cap changed again since.';
    end if;
    if prev_currency is distinct from cap.currency then
      return 'Change the cap''s currency back in Ads.';
    end if;
    if prev > cap.monthly_cap_minor and not public.is_workspace_owner(ws) then
      return 'Only the workspace owner can raise the cap back.';
    end if;
    update public.ad_spend_caps set monthly_cap_minor = prev, updated_by = (select auth.uid()), updated_at = now() where workspace_id = ws;
    perform public.write_audit(ws, 'ads.cap_set', 'workspace', ws::text,
      jsonb_build_object('monthly_cap_minor', prev, 'currency', cap.currency, 'previous', cap.monthly_cap_minor, 'undo', true));
    return null;

  elsif i.kind = 'notification_pref' then
    if jsonb_typeof(i.undo -> 'email') <> 'boolean' or jsonb_typeof(i.undo -> 'push') <> 'boolean' or (i.undo ->> 'category') is distinct from 'ads' then
      return 'This can''t be undone.';
    end if;
    update public.user_settings s
    set notification_prefs = jsonb_set(s.notification_prefs, array['ads'], jsonb_build_object('email', i.undo -> 'email', 'push', i.undo -> 'push'))
    where s.user_id = (i.undo ->> 'user')::uuid;
    return null;
  end if;
  return 'This can''t be undone.';
end;
$$;

revoke all on function public.undo_pb_content_item(public.playbook_run_items) from public, anon, authenticated;
grant execute on function public.undo_pb_content_item(public.playbook_run_items) to service_role;

-- When undo_playbook_run() marks one of these items undone, the trigger does
-- the work; when the item has to stay, it's marked kept with why.
-- undo_playbook_run() itself is unchanged (like 20261130230000_pb_journeys.sql).
create function public.undo_pb_content_item_trigger()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  why text;
begin
  if old.state <> 'made' or new.state <> 'undone'
     or old.kind not in ('content_item', 'landing_page', 'experiment', 'ad_spend_cap', 'notification_pref')
     or old.ref !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  why := public.undo_pb_content_item(old);
  if why is not null then
    new.state := 'kept';
    new.note := left(why, 300);
  end if;
  return new;
end;
$$;
create trigger playbook_run_items_undo_content before update of state on public.playbook_run_items
  for each row execute function public.undo_pb_content_item_trigger();

revoke all on function public.undo_pb_content_item_trigger() from public, anon, authenticated;
