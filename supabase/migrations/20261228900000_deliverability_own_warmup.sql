-- climbOS deliverability: own-mailbox warm-up and free blocklist checks
-- (owner's answers 2026-12-07, docs/gaps-2026-12.md G26 and G27).
--
-- 1. Warm-up between the team's own mailboxes is switched on. Every workspace
--    on this install is the team's, so the warm-up network is the team's
--    mailboxes that an Owner or Admin switched on, plus any warm-up seed
--    mailboxes added in Admin › Outreach engine. No paid pool. Limits (also in
--    tasks/outreach/warmup.rs): at most 40 warm-up emails a mailbox a day, and
--    at most 4 first emails a day between the same two mailboxes.
-- 2. Blocklists: free public lists whose terms allow low-volume free use
--    replace the Spamhaus DQS entries (no DQS: the owner chose not to buy it).
-- 3. outreach_deliverability_setup(): what the Deliverability page is missing,
--    named exactly, instead of empty results.

-- ---------------------------------------------------------------------------
-- 1. Own-mailbox warm-up
-- ---------------------------------------------------------------------------

insert into public.platform_settings (key, value, updated_at) values ('outreach_warmup_enabled', 'true'::jsonb, now())
on conflict (key) do update set value = 'true'::jsonb, updated_at = now();

-- The own-mailbox maximum is 40 a day (the column still allows up to 80 for older rows' sake).
update public.outreach_mailboxes set warmup_target = 40 where warmup_target > 40;

-- How many mailboxes this one can warm up with: the team's other switched-on
-- mailboxes on another domain, and active warm-up seeds on another domain.
create or replace function public.outreach_warmup_partners(mailbox uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select (select count(*) from public.outreach_mailboxes o join public.workspaces w on w.id = o.workspace_id
            where o.id <> m.id and o.warmup_enabled and o.status <> 'error' and 'modify' = any (o.capabilities)
              and public.workspace_is_active(w.id) and split_part(o.address, '@', 2) <> split_part(m.address, '@', 2))
         + (select count(*) from public.outreach_seed_mailboxes s
            where s.status = 'active' and 'warmup' = any (s.purposes) and split_part(s.address, '@', 2) <> split_part(m.address, '@', 2))
    from public.outreach_mailboxes m where m.id = mailbox), 0)::integer
$$;

-- Owners and Admins (both 'owner' in workspace roles) switch warm-up on or off for one mailbox.
create or replace function public.set_outreach_warmup(mailbox uuid, enabled_in boolean, consent_in text default null, slow_in boolean default null, target_in integer default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
begin
  select * into m from public.outreach_mailboxes where id = mailbox for update;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then raise exception 'Mailbox not found.' using errcode = 'P0002'; end if;
  if not public.is_workspace_owner(m.workspace_id) then raise exception 'Only an Owner or Admin can change warm-up.' using errcode = '42501'; end if;
  if enabled_in and not public.outreach_platform_flag('outreach_warmup_enabled') then
    raise exception 'Warm-up is switched off in Admin › Outreach engine.' using errcode = 'P0001';
  end if;
  if enabled_in and not m.warmup_enabled and char_length(btrim(coalesce(consent_in, ''))) < 40 then
    raise exception 'Read how warm-up works first.' using errcode = '22023';
  end if;
  if enabled_in and not ('modify' = any (m.capabilities)) then
    raise exception 'Sign in to this mailbox again so climbOS can move warm-up emails out of spam.' using errcode = 'P0001';
  end if;
  if target_in is not null and target_in not between 5 and 40 then raise exception 'The warm-up target is 5 to 40 emails a day.' using errcode = '22023'; end if;
  update public.outreach_mailboxes set
    warmup_enabled = coalesce(enabled_in, false),
    warmup_opted_in_at = case when enabled_in and not m.warmup_enabled then now() else warmup_opted_in_at end,
    warmup_opted_in_by = case when enabled_in and not m.warmup_enabled then (select auth.uid()) else warmup_opted_in_by end,
    warmup_consent = case when enabled_in and not m.warmup_enabled then left(btrim(consent_in), 2000) else warmup_consent end,
    warmup_started_at = case when enabled_in then coalesce(warmup_started_at, now()) else warmup_started_at end,
    warmup_slow = coalesce(slow_in, warmup_slow),
    warmup_target = coalesce(target_in, warmup_target),
    updated_at = now()
  where id = m.id;
  perform public.write_audit(m.workspace_id, case when enabled_in then 'outreach.warmup_on' else 'outreach.warmup_off' end, 'outreach_mailbox', m.id::text,
    jsonb_build_object('slow', coalesce(slow_in, m.warmup_slow), 'target', coalesce(target_in, m.warmup_target)));
end;
$$;

-- One mailbox's warm-up numbers (members), with what the progress view needs:
-- partners, today's count and the limits.
create or replace function public.outreach_warmup_stats(mailbox uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
begin
  select * into m from public.outreach_mailboxes where id = mailbox;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then raise exception 'Mailbox not found.' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'available', public.outreach_platform_flag('outreach_warmup_enabled'),
    'enabled', m.warmup_enabled,
    'started_at', m.warmup_started_at,
    'slow', m.warmup_slow,
    'target', m.warmup_target,
    'can_modify', 'modify' = any (m.capabilities),
    'partners', public.outreach_warmup_partners(m.id),
    'daily_max', 40,
    'pair_daily_cap', 4,
    'sent_today', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.parent_id is null and w.created_at >= date_trunc('day', now())),
    'sent_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.status = 'sent' and w.created_at > now() - interval '14 days'),
    'inbox_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.placement in ('inbox', 'promotions') and w.created_at > now() - interval '14 days'),
    'spam_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.placement = 'spam' and w.created_at > now() - interval '14 days'),
    'saved_14d', (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.rescued and w.created_at > now() - interval '14 days'),
    'replies_14d', (select count(*) from public.outreach_warmup_sends w where w.parent_id is not null and w.recipient_id = m.id and w.status = 'sent' and w.created_at > now() - interval '14 days'),
    'received_14d', (select count(*) from public.outreach_warmup_sends w where w.recipient_id = m.id and w.status = 'sent' and w.created_at > now() - interval '14 days'),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', d.day, 'sent', d.sent, 'inbox', d.inbox, 'spam', d.spam) order by d.day)
      from (
        select (w.created_at at time zone 'utc')::date as day, count(*) filter (where w.status = 'sent') as sent,
          count(*) filter (where w.placement in ('inbox', 'promotions')) as inbox, count(*) filter (where w.placement = 'spam') as spam
        from public.outreach_warmup_sends w where w.sender_id = m.id and w.created_at > now() - interval '30 days'
        group by 1
      ) d), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Free public blocklists
-- ---------------------------------------------------------------------------
-- Each list's terms, as read on 2026-12-07 (also in packages/outreach/src/dnsbl.ts):
-- - NordSpam (bl.nordspam.com for IPs, dbl.nordspam.com for domains): "free of
--   charge for both commercial and non-commercial purposes"; contact them
--   before more than 10,000 queries a day (https://www.nordspam.com/usage/).
--   Listed is 127.0.0.2. On.
-- - SpamCop (bl.spamcop.net, IPs): free public list with no stated query
--   limits; it asks users to donate (https://www.spamcop.net/fom-serve/cache/291.html).
--   Listed is 127.0.0.2. On.
-- - PSBL (psbl.surriel.com, IPs): free, anyone may remove an IP; its how-to
--   page couldn't be read on 2026-12-07, so it ships off until someone reads it.
-- - UCEPROTECT level 1 (dnsbl-1.uceprotect.net, IPs): DNS lookups for small
--   and medium servers, no fee stated, licence page not read; ships off.
-- Not used: Spamhaus (public mirrors are non-commercial; DQS is paid and the
-- owner declined it), Barracuda (resolvers must be registered first, otherwise
-- answers look clear), SORBS (closed in 2024), SURBL and URIBL (commercial use
-- needs a feed), Abusix (needs a key).
-- climbOS asks once a day per sending domain and mail server, far under every limit.
insert into public.platform_settings (key, value) values ('outreach_dnsbl_lists', '[]'::jsonb) on conflict (key) do nothing;
update public.platform_settings set value = (
  '[
    {"id": "nordspam_dbl", "name": "NordSpam DBL", "kind": "domain", "zone": "dbl.nordspam.com", "enabled": true,
     "terms_url": "https://www.nordspam.com/usage/", "terms_checked": "2026-12-07", "removal_url": "https://www.nordspam.com/"},
    {"id": "nordspam_bl", "name": "NordSpam", "kind": "ip", "zone": "bl.nordspam.com", "enabled": true,
     "terms_url": "https://www.nordspam.com/usage/", "terms_checked": "2026-12-07", "removal_url": "https://www.nordspam.com/"},
    {"id": "spamcop", "name": "SpamCop", "kind": "ip", "zone": "bl.spamcop.net", "enabled": true,
     "terms_url": "https://www.spamcop.net/fom-serve/cache/291.html", "terms_checked": "2026-12-07", "removal_url": "https://www.spamcop.net/bl.shtml"},
    {"id": "psbl", "name": "PSBL", "kind": "ip", "zone": "psbl.surriel.com", "enabled": false,
     "terms_url": "https://psbl.org/howto/", "terms_checked": null, "removal_url": "https://psbl.org/remove"},
    {"id": "uceprotect_1", "name": "UCEPROTECT level 1", "kind": "ip", "zone": "dnsbl-1.uceprotect.net", "enabled": false,
     "terms_url": "https://www.uceprotect.net/en/index.php?m=6&s=11", "terms_checked": null, "removal_url": "https://www.uceprotect.net/en/"}
  ]'::jsonb
  -- Lists staff added themselves stay, except the Spamhaus DQS entries.
  || coalesce((select jsonb_agg(x) from jsonb_array_elements(case when jsonb_typeof(value) = 'array' then value else '[]'::jsonb end) x
               where x ->> 'id' not like 'spamhaus%' and x ->> 'id' not in ('nordspam_dbl', 'nordspam_bl', 'spamcop', 'psbl', 'uceprotect_1')), '[]'::jsonb)),
  updated_at = now()
where key = 'outreach_dnsbl_lists';

-- ---------------------------------------------------------------------------
-- 3. What the Deliverability page is missing
-- ---------------------------------------------------------------------------

create or replace function public.outreach_deliverability_setup(ws uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_workspace_member(ws) then raise exception 'Workspace not found.' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'mailboxes', (select count(*) from public.outreach_mailboxes m where m.workspace_id = ws),
    'domains_checked', (select count(*) from public.outreach_domains d where d.workspace_id = ws and d.checked_at is not null),
    -- Seed addresses are never shown, only which providers have one.
    'placement_providers', coalesce((select jsonb_agg(distinct s.provider order by s.provider) from public.outreach_seed_mailboxes s
      where s.status = 'active' and 'placement' = any (s.purposes)), '[]'::jsonb),
    'dmarc_seed', exists (select 1 from public.outreach_seed_mailboxes s where s.status = 'active' and 'dmarc' = any (s.purposes)),
    'blocklists', coalesce((select jsonb_agg(x ->> 'name') from public.platform_settings p, jsonb_array_elements(p.value) x
      where p.key = 'outreach_dnsbl_lists' and jsonb_typeof(p.value) = 'array' and (x ->> 'enabled')::boolean and x ->> 'zone' not like '{key}%'), '[]'::jsonb),
    'warmup_on', public.outreach_platform_flag('outreach_warmup_enabled'),
    'warmup_mailboxes', (select count(*) from public.outreach_mailboxes m where m.workspace_id = ws and m.warmup_enabled),
    'warmup_domains', (select count(distinct split_part(m.address, '@', 2)) from public.outreach_mailboxes m where m.workspace_id = ws and m.warmup_enabled));
end;
$$;

revoke all on function public.outreach_warmup_partners(uuid), public.outreach_deliverability_setup(uuid) from public, anon, authenticated;
grant execute on function public.outreach_warmup_partners(uuid) to service_role;
grant execute on function public.outreach_deliverability_setup(uuid) to authenticated, service_role;
