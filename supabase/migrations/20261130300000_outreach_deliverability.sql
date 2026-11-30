-- climbOS outreach engine, part 5: deliverability and analytics.
--
-- 1. outreach_domains: per sending domain, the DNS checks in plain words
--    (Sender check (SPF), Signature check (DKIM), Domain policy (DMARC), Mail
--    server (MX), the tracking domain), blocklist results and the DMARC
--    report summary. The worker's outreach_domain_check job fills them
--    (also daily). Customers never edit DNS here: the page says what to ask
--    whoever manages their domain.
-- 2. outreach_dmarc_reports: totals from DMARC aggregate reports sent to the
--    staff-run report mailbox (a seed mailbox with purpose 'dmarc'), parsed
--    in TypeScript (packages/outreach/src/dmarc.ts).
-- 3. Inbox placement tests: a test email from one mailbox to every active
--    placement seed (Gmail, Outlook, Yahoo), then where each copy landed.
-- 4. Blocklists: staff keep the list (platform setting outreach_dnsbl_lists);
--    the Spamhaus DQS key is a platform secret (provider spamhaus_dqs).
-- 5. Analytics: per campaign, step, variant and mailbox, and a daily chart.

-- ---------------------------------------------------------------------------
-- 1 and 2. Domains and DMARC reports
-- ---------------------------------------------------------------------------

create table public.outreach_domains (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain text not null check (domain = lower(domain) and domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$' and char_length(domain) <= 253),
  providers text[] not null default '{}',
  -- [{ key, name, status: pass|warn|fail, detail, fix }]
  checks jsonb not null default '[]' check (jsonb_typeof(checks) = 'array'),
  -- { spf: pass|warn|fail, dkim, dmarc, mx, tracking }
  checks_summary jsonb not null default '{}' check (jsonb_typeof(checks_summary) = 'object'),
  -- [{ id, name, target, result: listed|clear|refused, removal_url }]
  blocklists jsonb not null default '[]' check (jsonb_typeof(blocklists) = 'array'),
  -- The customer's own tracking subdomain (e.g. track.example.com), once it points at climbOS.
  tracking_host text check (tracking_host is null or tracking_host ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  tracking_verified_at timestamptz,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (workspace_id, domain)
);

create table public.outreach_dmarc_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  domain text not null,
  org_name text not null check (char_length(org_name) <= 200),
  report_id text not null check (char_length(report_id) <= 200),
  begin_at timestamptz not null,
  end_at timestamptz not null,
  policy text check (policy is null or char_length(policy) <= 20),
  messages integer not null default 0,
  aligned integer not null default 0,
  failed integer not null default 0,
  quarantined integer not null default 0,
  rejected integer not null default 0,
  sources integer not null default 0,
  created_at timestamptz not null default now(),
  unique (workspace_id, domain, org_name, report_id)
);
create index outreach_dmarc_reports_domain_idx on public.outreach_dmarc_reports (workspace_id, domain, end_at desc);

-- ---------------------------------------------------------------------------
-- 3. Placement tests
-- ---------------------------------------------------------------------------

create table public.outreach_placement_tests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  mailbox_id uuid not null references public.outreach_mailboxes (id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'sending', 'checking', 'done', 'failed')),
  -- { inbox, spam, promotions, missing, by_provider: { gmail: {...}, outlook: {...}, yahoo: {...} } }
  summary jsonb not null default '{}' check (jsonb_typeof(summary) = 'object'),
  error text check (error is null or char_length(error) <= 500),
  requested_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index outreach_placement_tests_mailbox_idx on public.outreach_placement_tests (mailbox_id, created_at desc);

create table public.outreach_placement_results (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references public.outreach_placement_tests (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- The seed is staff's: its address is never shown to customers, only its provider.
  seed_id uuid references public.outreach_seed_mailboxes (id) on delete set null,
  provider text not null check (provider in ('gmail', 'outlook', 'yahoo')),
  rfc_message_id text not null unique check (char_length(rfc_message_id) <= 500),
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed', 'unknown')),
  placement text check (placement is null or placement in ('inbox', 'spam', 'promotions', 'other', 'missing')),
  sent_at timestamptz,
  checked_at timestamptz
);
create index outreach_placement_results_test_idx on public.outreach_placement_results (test_id);

alter table public.outreach_domains enable row level security;
alter table public.outreach_dmarc_reports enable row level security;
alter table public.outreach_placement_tests enable row level security;
alter table public.outreach_placement_results enable row level security;
create policy outreach_domains_select on public.outreach_domains for select to authenticated using (public.is_workspace_member(workspace_id));
create policy outreach_dmarc_reports_select on public.outreach_dmarc_reports for select to authenticated using (public.is_workspace_member(workspace_id));
create policy outreach_placement_tests_select on public.outreach_placement_tests for select to authenticated using (public.is_workspace_member(workspace_id));
create policy outreach_placement_results_select on public.outreach_placement_results for select to authenticated using (public.is_workspace_member(workspace_id));

-- Owners and editors ask for the checks now (also run daily by the worker).
create function public.run_outreach_domain_check(ws uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.can_edit_workspace(ws) then raise exception 'Only owners and editors can run checks.' using errcode = '42501'; end if;
  return public.enqueue_job(ws, 'outreach_domain_check', '{}');
end;
$$;

-- A placement test from one mailbox (owners and editors; three a day per mailbox).
create function public.start_outreach_placement_test(mailbox uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_mailboxes;
  t uuid;
begin
  select * into m from public.outreach_mailboxes where id = mailbox;
  if m.id is null or not public.is_workspace_member(m.workspace_id) then raise exception 'Mailbox not found.' using errcode = 'P0002'; end if;
  if not public.can_edit_workspace(m.workspace_id) then raise exception 'Only owners and editors can run placement tests.' using errcode = '42501'; end if;
  if m.status = 'error' then raise exception 'Sign in to this mailbox again first.' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.outreach_seed_mailboxes s where s.status = 'active' and 'placement' = any (s.purposes)) then
    raise exception 'Placement tests aren''t available yet. We''re finishing this on our side.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.outreach_placement_tests p where p.mailbox_id = m.id and p.created_at > now() - interval '1 day') >= 3 then
    raise exception 'You can run three tests a day per mailbox. Try again tomorrow.' using errcode = 'P0001';
  end if;
  insert into public.outreach_placement_tests (workspace_id, mailbox_id) values (m.workspace_id, m.id) returning id into t;
  perform public.enqueue_job(m.workspace_id, 'outreach_placement_test', jsonb_build_object('test_id', t));
  return t;
end;
$$;

-- Staff set which blocklists are checked (validated again in the admin console).
create function public.admin_set_outreach_blocklists(lists jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.require_platform_admin(true);
begin
  if lists is null or jsonb_typeof(lists) <> 'array' or jsonb_array_length(lists) > 20
     or exists (select 1 from jsonb_array_elements(lists) x
                where jsonb_typeof(x) <> 'object' or coalesce(x ->> 'id', '') !~ '^[a-z0-9_]{2,40}$'
                   or coalesce(x ->> 'zone', '') !~* '^(\{key\}\.)?[a-z0-9.-]+\.[a-z]{2,}$' or coalesce(x ->> 'terms_url', '') !~ '^https://'
                   or coalesce(x ->> 'kind', '') not in ('ip', 'domain') or jsonb_typeof(x -> 'enabled') <> 'boolean') then
    raise exception 'Each blocklist needs an id, a kind (ip or domain), a DNS zone, a link to its terms and an on/off switch.' using errcode = '22023';
  end if;
  insert into public.platform_settings (key, value, updated_by, updated_at) values ('outreach_dnsbl_lists', lists, me, now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public.write_platform_audit(null, 'admin.outreach_blocklists_changed', 'platform_setting', 'outreach_dnsbl_lists',
    jsonb_build_object('lists', jsonb_array_length(lists)));
end;
$$;

-- Spamhaus's Data Query Service key, kept like the other platform keys.
do $$
declare
  def text;
  providers text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def from pg_catalog.pg_constraint c
  where c.conname = 'platform_secrets_provider_check' and c.conrelid = 'public.platform_secrets'::regclass;
  select array_agg(distinct x.k order by x.k) into providers
  from (select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as k union select 'spamhaus_dqs') x where x.k <> '';
  if cardinality(providers) < 8 or not (providers @> array['anthropic', 'companies_house']) then
    raise exception 'platform_secrets_provider_check lists fewer providers than expected (%); update this migration.', def;
  end if;
  alter table public.platform_secrets drop constraint platform_secrets_provider_check;
  execute format('alter table public.platform_secrets add constraint platform_secrets_provider_check check (provider = any (%L::text[]))', providers);
end;
$$;

-- What ships: Spamhaus through its Data Query Service only, off until staff
-- add a key and switch it on (packages/outreach/src/dnsbl.ts DEFAULT_BLOCKLISTS).
insert into public.platform_settings (key, value) values ('outreach_dnsbl_lists', '[
  {"id": "spamhaus_zen", "name": "Spamhaus ZEN", "kind": "ip", "zone": "{key}.zen.dq.spamhaus.net", "enabled": false,
   "terms_url": "https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/", "terms_checked": "2026-11-30", "removal_url": "https://check.spamhaus.org/"},
  {"id": "spamhaus_dbl", "name": "Spamhaus DBL", "kind": "domain", "zone": "{key}.dbl.dq.spamhaus.net", "enabled": false,
   "terms_url": "https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/", "terms_checked": "2026-11-30", "removal_url": "https://check.spamhaus.org/"}
]'::jsonb) on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 5. Analytics (security invoker: row-level security keeps them to members)
-- ---------------------------------------------------------------------------

-- One campaign: totals, per step and variant, per mailbox, and the last 30 days.
-- Opens and clicks only when the campaign tracks them.
create function public.outreach_campaign_analytics(b uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  with ob as (select * from public.outreach_batches where id = b),
  sent as (select x.* from public.outreach_messages x where x.batch_id = b and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent'),
  replies as (select x.* from public.outreach_messages x where x.batch_id = b and x.direction = 'in' and x.kind = 'reply'),
  threads as (select t.* from public.outreach_threads t where t.batch_id = b),
  items as (select i.* from public.outreach_items i where i.batch_id = b),
  tracked as (select coalesce((ob.settings ->> 'track_opens')::boolean, false) as opens, coalesce((ob.settings ->> 'track_clicks')::boolean, false) as clicks from ob)
  select jsonb_build_object(
    'tracking', (select to_jsonb(tracked) from tracked),
    'totals', jsonb_build_object(
      'people', (select count(*) from items),
      'sent', (select count(*) from sent),
      'contacted', (select count(distinct item_id) from sent),
      'delivered', (select count(*) from sent) - (select count(*) from items where status = 'bounced'),
      'replies', (select count(distinct thread_id) from replies),
      'positive', (select count(*) from threads where label in ('interested', 'meeting_booked')),
      'meetings', (select count(*) from threads where label = 'meeting_booked'),
      'bounced', (select count(*) from items where status = 'bounced'),
      'unsubscribed', (select count(*) from items where status = 'opted_out'),
      'opportunities', (select count(*) from public.deals d join items i on i.contact_id = d.contact_id where d.source = 'outreach' and d.created_at >= (select min(created_at) from items)),
      'opened', case when (select opens from tracked) then (select count(*) from sent where opened_at is not null) end,
      'clicked', case when (select clicks from tracked) then (select count(*) from sent where clicked_at is not null) end),
    'steps', coalesce((select jsonb_agg(jsonb_build_object('step', s.step, 'variant', s.variant, 'sent', s.sent, 'replies', s.replies, 'positive', s.positive,
        'opened', case when (select opens from tracked) then s.opened end, 'clicked', case when (select clicks from tracked) then s.clicked end) order by s.step, s.variant)
      from (select x.step, coalesce(x.variant, 'A') as variant, count(*) as sent,
              count(*) filter (where exists (select 1 from replies r where r.thread_id = x.thread_id and r.received_at > x.sent_at)) as replies,
              count(*) filter (where exists (select 1 from threads t where t.id = x.thread_id and t.label in ('interested', 'meeting_booked'))) as positive,
              count(*) filter (where x.opened_at is not null) as opened, count(*) filter (where x.clicked_at is not null) as clicked
            from sent x where x.kind = 'campaign' group by x.step, coalesce(x.variant, 'A')) s), '[]'::jsonb),
    'mailboxes', coalesce((select jsonb_agg(jsonb_build_object('mailbox_id', s.mailbox_id, 'address', s.address, 'sent', s.sent, 'replies', s.replies, 'bounced', s.bounced) order by s.address)
      from (select x.mailbox_id, m.address, count(*) as sent,
              count(*) filter (where exists (select 1 from replies r where r.thread_id = x.thread_id and r.received_at > x.sent_at)) as replies,
              (select count(*) from items i where i.mailbox_id = x.mailbox_id and i.status = 'bounced') as bounced
            from sent x join public.outreach_mailboxes m on m.id = x.mailbox_id group by x.mailbox_id, m.address) s), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'sent', d.sent, 'replies', d.replies) order by d.day)
      from (select g.day::date as day,
              (select count(*) from sent x where (x.sent_at at time zone 'utc')::date = g.day::date) as sent,
              (select count(*) from replies r where (r.received_at at time zone 'utc')::date = g.day::date) as replies
            from generate_series((now() at time zone 'utc')::date - 29, (now() at time zone 'utc')::date, interval '1 day') g(day)) d), '[]'::jsonb),
    'winner', (select variant_state from ob))
$$;

-- The workspace: every campaign's headline numbers and the last 30 days, and per mailbox.
create function public.outreach_overview(ws uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'campaigns', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'sent', c.sent, 'replies', c.replies, 'positive', c.positive, 'people', c.people, 'bounced', c.bounced))
      from public.outreach_batches b
      cross join lateral (select
        (select count(*) from public.outreach_messages x where x.batch_id = b.id and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent') as sent,
        (select count(distinct x.thread_id) from public.outreach_messages x where x.batch_id = b.id and x.direction = 'in' and x.kind = 'reply') as replies,
        (select count(*) from public.outreach_threads t where t.batch_id = b.id and t.label in ('interested', 'meeting_booked')) as positive,
        (select count(*) from public.outreach_items i where i.batch_id = b.id) as people,
        (select count(*) from public.outreach_items i where i.batch_id = b.id and i.status = 'bounced') as bounced) c
      where b.workspace_id = ws), '[]'::jsonb),
    'mailboxes', coalesce((select jsonb_agg(jsonb_build_object('id', m.id,
        'sent_today', (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status in ('sending', 'sent', 'unknown') and x.created_at >= date_trunc('day', now())),
        'sent_7d', (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent' and x.sent_at > now() - interval '7 days'),
        'replies_7d', (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.direction = 'in' and x.kind = 'reply' and x.received_at > now() - interval '7 days'),
        'bounces_7d', (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.direction = 'in' and x.kind = 'bounce' and x.received_at > now() - interval '7 days')))
      from public.outreach_mailboxes m where m.workspace_id = ws), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'sent', d.sent, 'replies', d.replies, 'bounces', d.bounces) order by d.day)
      from (select g.day::date as day,
              (select count(*) from public.outreach_messages x where x.workspace_id = ws and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent' and (x.sent_at at time zone 'utc')::date = g.day::date) as sent,
              (select count(*) from public.outreach_messages x where x.workspace_id = ws and x.direction = 'in' and x.kind = 'reply' and (x.received_at at time zone 'utc')::date = g.day::date) as replies,
              (select count(*) from public.outreach_messages x where x.workspace_id = ws and x.direction = 'in' and x.kind = 'bounce' and (x.received_at at time zone 'utc')::date = g.day::date) as bounces
            from generate_series((now() at time zone 'utc')::date - 29, (now() at time zone 'utc')::date, interval '1 day') g(day)) d), '[]'::jsonb))
$$;

-- Opens and clicks (the web app's tracking routes, service role). Counted once per email for the rates.
create function public.record_outreach_tracking(rfc text, kind_in text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if kind_in = 'o' then
    update public.outreach_messages set opened_at = coalesce(opened_at, now()), open_count = open_count + 1 where rfc_message_id = rfc and direction = 'out';
  elsif kind_in = 'c' then
    update public.outreach_messages set clicked_at = coalesce(clicked_at, now()), click_count = click_count + 1,
      opened_at = coalesce(opened_at, now()) where rfc_message_id = rfc and direction = 'out';
  else
    return false;
  end if;
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.outreach_domains, public.outreach_dmarc_reports, public.outreach_placement_tests, public.outreach_placement_results from anon, authenticated;
grant select on public.outreach_domains, public.outreach_dmarc_reports, public.outreach_placement_tests, public.outreach_placement_results to authenticated;
grant all on public.outreach_domains, public.outreach_dmarc_reports, public.outreach_placement_tests, public.outreach_placement_results to service_role;

revoke all on function
  public.run_outreach_domain_check(uuid), public.start_outreach_placement_test(uuid), public.admin_set_outreach_blocklists(jsonb),
  public.outreach_campaign_analytics(uuid), public.outreach_overview(uuid), public.record_outreach_tracking(text, text)
from public, anon, authenticated;
grant execute on function
  public.run_outreach_domain_check(uuid), public.start_outreach_placement_test(uuid), public.admin_set_outreach_blocklists(jsonb),
  public.outreach_campaign_analytics(uuid), public.outreach_overview(uuid)
to authenticated;
grant execute on function
  public.run_outreach_domain_check(uuid), public.start_outreach_placement_test(uuid), public.admin_set_outreach_blocklists(jsonb),
  public.outreach_campaign_analytics(uuid), public.outreach_overview(uuid), public.record_outreach_tracking(text, text)
to service_role;
