-- Intelligence step 3: first-party website intent, with consent (docs/intelligence-plan.md 4.3,
-- docs/site-intent.md).
--
-- A small script on the team's own websites (served by the climbOS relay, apps/relay) sends
-- page views, time on page, form submits that carry an email, clicks on tagged buttons and the
-- climbOS click id from outreach links, only after the visitor consents (Do Not Track and
-- Global Privacy Control turn it off). The relay queues them per site; the team's sending Mac
-- pulls them (apps/mac/src/engine/site/) and the worker code folds them in
-- (apps/worker/src/tasks/site-intent.ts). A visitor is tied to a person only when they identify
-- themselves: a form with their email, or arriving from a tracked climbOS email link. No
-- reverse-IP lookup, no fingerprinting, no third-party cookies, no raw IP addresses.
--
-- 1. workspace_sites: the team's websites (domains, a public site key, page rules, consent mode,
--    strict mode, whether form emails add people to Leads, retention). Owner and Admins change
--    them through save_workspace_site() / remove_workspace_site(); every change is audited.
-- 2. site_visitors: one row per consenting browser (a random first-party id), with the person
--    it belongs to once identified. site_page_views: per visitor, day and page, the views and
--    seconds. site_actions: form submits and tagged button clicks (no form contents, no email).
--    site_daily_stats: per site, day and page kind, views and visitors, plus anonymous views
--    sent before consent where a site allows them; kept as aggregates only.
-- 3. Signals: identified visitors' days become engagement signals (source 'site', "Your
--    website"), one per visitor, day and signal (dedupe_key). Their strength follows a band per
--    signal, configurable in intent_settings.site_bands (Owner and Admins). Unidentified visitors
--    never become company signals. No new signal kind: they are engagement, as other first-party
--    events are.
-- 4. Privacy: deleting (or erasing) a contact deletes their visitor rows, page views and actions,
--    including identities that only matched by email. Raw rows are kept for the site's retention
--    (30-365 days, default 90); the relay keeps undelivered events at most 30 days.
-- 5. Click ids: site_click_id(rfc) is what outreach adds as climbos_cid to links to the team's own
--    sites (packages/outreach/src/tracking.ts siteClickId gives the same value).

-- ---------------------------------------------------------------------------
-- 1. Sites
-- ---------------------------------------------------------------------------

create table public.workspace_sites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  domains text[] not null check (cardinality(domains) between 1 and 10),
  -- Public: it is in the snippet on the site. Events for other keys are refused by the relay.
  site_key text not null unique default ('cs_' || replace(gen_random_uuid()::text, '-', '')) check (site_key ~ '^cs_[a-f0-9]{32}$'),
  -- banner: the script shows its own consent banner. external: the site's consent tool calls climbos.consent(true).
  consent_mode text not null default 'banner' check (consent_mode in ('banner', 'external')),
  -- Strict (default): nothing at all before consent. Off: an anonymous page view (no id, nothing stored) before consent.
  strict boolean not null default true,
  -- [{ prefix: "/plans", kind: "pricing" }]: the team's own page rules, before the defaults.
  page_rules jsonb not null default '[]' check (jsonb_typeof(page_rules) = 'array' and jsonb_array_length(page_rules) <= 50 and octet_length(page_rules::text) <= 8000),
  -- A form with an email from someone not in Leads adds them as a person.
  add_contacts boolean not null default true,
  retention_days integer not null default 90 check (retention_days between 30 and 365),
  banner_text text check (banner_text is null or char_length(banner_text) between 1 and 300),
  policy_url text check (policy_url is null or (char_length(policy_url) <= 500 and policy_url ~ '^https://')),
  -- Relay state, written by the engine.
  relay_synced_at timestamptz,
  relay_error text check (relay_error is null or char_length(relay_error) <= 300),
  pulled_upto bigint not null default 0,
  last_event_at timestamptz,
  last_pulled_at timestamptz,
  removed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workspace_sites_workspace_idx on public.workspace_sites (workspace_id) where removed_at is null;
alter table public.workspace_sites enable row level security;
create policy workspace_sites_select on public.workspace_sites for select to authenticated using (public.is_workspace_member(workspace_id));
-- Writes go through the functions below (people) or the service role (the engine).

-- The page kinds a rule may name (keep in step with PAGE_KINDS in packages/leads/src/site/pages.ts).
create function public.site_page_kinds()
returns text[]
language sql immutable set search_path = ''
as $$
  select array['pricing', 'demo', 'contact', 'product', 'case_study', 'docs', 'integrations', 'security', 'comparison', 'careers', 'webinar', 'other']
$$;

-- Adds or changes a site. Owner and Admins of the team who belong to the workspace. Returns its id.
create function public.save_workspace_site(
  ws uuid, site uuid, name_in text, domains_in text[], consent_in text, strict_in boolean, rules_in jsonb,
  add_contacts_in boolean, retention_in integer, banner_in text default null, policy_in text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  doms text[];
  d text;
  r jsonb;
  rules jsonb := '[]';
  old public.workspace_sites;
  out_id uuid;
  clash text;
begin
  if not public.is_workspace_member(ws) or not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can set up websites.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(name_in, '')), '') is null or char_length(btrim(name_in)) > 100 then
    raise exception 'Give the website a name (up to 100 characters).' using errcode = '22023';
  end if;
  -- Hosts only: no scheme, path or port, lower case, without a leading www. (www. is accepted for each).
  select coalesce(array_agg(distinct x order by x), '{}') into doms from (
    select regexp_replace(regexp_replace(regexp_replace(lower(btrim(v)), '^[a-z]+://', ''), '[/:?#].*$', ''), '^www\.', '') as x
    from unnest(coalesce(domains_in, '{}')) v
  ) y where x <> '';
  if cardinality(doms) = 0 or cardinality(doms) > 10 then
    raise exception 'Add one to ten domains, like example.com.' using errcode = '22023';
  end if;
  foreach d in array doms loop
    if d !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' then
      raise exception '"%" isn''t a domain. Use a name like example.com.', d using errcode = '22023';
    end if;
  end loop;
  if coalesce(consent_in, '') not in ('banner', 'external') then
    raise exception 'Pick how visitors give consent.' using errcode = '22023';
  end if;
  if retention_in is null or retention_in < 30 or retention_in > 365 then
    raise exception 'Keep website visits for 30 to 365 days.' using errcode = '22023';
  end if;
  if policy_in is not null and btrim(policy_in) <> '' and (btrim(policy_in) !~ '^https://[^\s]+$' or char_length(btrim(policy_in)) > 500) then
    raise exception 'The privacy policy link must start with https://.' using errcode = '22023';
  end if;
  if banner_in is not null and char_length(btrim(banner_in)) > 300 then
    raise exception 'Keep the banner text under 300 characters.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(rules_in, '[]')) <> 'array' or jsonb_array_length(coalesce(rules_in, '[]')) > 50 then
    raise exception 'Up to 50 page rules.' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(coalesce(rules_in, '[]')) loop
    if jsonb_typeof(r) <> 'object' or coalesce(r ->> 'prefix', '') !~ '^/[A-Za-z0-9._~/%-]{0,199}$' or not ((r ->> 'kind') = any (public.site_page_kinds())) then
      raise exception 'Each page rule is a path starting with / and a page kind.' using errcode = '22023';
    end if;
    rules := rules || jsonb_build_array(jsonb_build_object('prefix', r ->> 'prefix', 'kind', r ->> 'kind'));
  end loop;
  -- A domain belongs to one site in the team.
  select x into clash from public.workspace_sites s, unnest(s.domains) x
  where s.removed_at is null and (site is null or s.id <> site) and x = any (doms) limit 1;
  if clash is not null then
    raise exception '% is already set up as a website in climbOS.', clash using errcode = '23505';
  end if;

  if site is null then
    insert into public.workspace_sites (workspace_id, name, domains, consent_mode, strict, page_rules, add_contacts, retention_days, banner_text, policy_url, created_by)
    values (ws, btrim(name_in), doms, consent_in, coalesce(strict_in, true), rules, coalesce(add_contacts_in, true), retention_in,
      nullif(btrim(coalesce(banner_in, '')), ''), nullif(btrim(coalesce(policy_in, '')), ''), (select auth.uid()))
    returning id into out_id;
    perform public.write_audit(ws, 'site.registered', 'site', out_id::text,
      jsonb_build_object('name', btrim(name_in), 'domains', to_jsonb(doms), 'consent', consent_in, 'strict', coalesce(strict_in, true)));
  else
    select * into old from public.workspace_sites where id = site and workspace_id = ws and removed_at is null for update;
    if old.id is null then
      raise exception 'Website not found.' using errcode = 'P0002';
    end if;
    update public.workspace_sites set name = btrim(name_in), domains = doms, consent_mode = consent_in, strict = coalesce(strict_in, true),
      page_rules = rules, add_contacts = coalesce(add_contacts_in, true), retention_days = retention_in,
      banner_text = nullif(btrim(coalesce(banner_in, '')), ''), policy_url = nullif(btrim(coalesce(policy_in, '')), ''),
      -- The relay learns the new domains and consent mode on the engine's next round.
      relay_synced_at = null, updated_at = now()
    where id = site
    returning id into out_id;
    perform public.write_audit(ws, 'site.updated', 'site', out_id::text, jsonb_strip_nulls(jsonb_build_object(
      'name', case when old.name is distinct from btrim(name_in) then btrim(name_in) end,
      'domains', case when old.domains is distinct from doms then to_jsonb(doms) end,
      'consent', case when old.consent_mode is distinct from consent_in then consent_in end,
      'strict', case when old.strict is distinct from coalesce(strict_in, true) then coalesce(strict_in, true) end,
      'add_contacts', case when old.add_contacts is distinct from coalesce(add_contacts_in, true) then coalesce(add_contacts_in, true) end,
      'retention_days', case when old.retention_days is distinct from retention_in then retention_in end,
      'page_rules', case when old.page_rules is distinct from rules then jsonb_array_length(rules) end)));
  end if;
  return out_id;
end;
$$;

-- Removes a site: the relay stops taking its events and its queue is deleted on the engine's next
-- round, then the row and its visits go. Owner and Admins.
create function public.remove_workspace_site(site uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s public.workspace_sites;
begin
  select * into s from public.workspace_sites where id = site and removed_at is null for update;
  if s.id is null or not public.is_workspace_member(s.workspace_id) then
    raise exception 'Website not found.' using errcode = 'P0002';
  end if;
  if not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can remove websites.' using errcode = '42501';
  end if;
  update public.workspace_sites set removed_at = now(), updated_at = now() where id = site;
  perform public.write_audit(s.workspace_id, 'site.removed', 'site', s.id::text, jsonb_build_object('name', s.name, 'domains', to_jsonb(s.domains)));
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Visitors, page views, actions, daily stats
-- ---------------------------------------------------------------------------

create table public.site_visitors (
  site_id uuid not null references public.workspace_sites (id) on delete cascade,
  -- The script's random first-party id (localStorage, after consent).
  visitor_id text not null check (visitor_id ~ '^[a-z0-9]{16,32}$'),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete cascade,
  -- The email they gave in a form (lower case), kept so they link when that person is added later.
  email text check (email is null or (char_length(email) <= 254 and position('@' in email) > 1)),
  identified_by text check (identified_by is null or identified_by in ('form', 'click')),
  identified_at timestamptz,
  -- Set when they were just identified: their earlier visits are turned into signals on the next pass.
  backfill boolean not null default false,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  sessions integer not null default 1 check (sessions >= 0),
  country text check (country is null or country ~ '^[A-Z]{2}$'),
  primary key (site_id, visitor_id)
);
create index site_visitors_contact_idx on public.site_visitors (contact_id) where contact_id is not null;
create index site_visitors_email_idx on public.site_visitors (workspace_id, email) where email is not null;
create index site_visitors_unlinked_idx on public.site_visitors (workspace_id) where email is not null and contact_id is null;
create index site_visitors_backfill_idx on public.site_visitors (site_id) where backfill;
alter table public.site_visitors enable row level security;
create policy site_visitors_select on public.site_visitors for select to authenticated using (public.is_workspace_member(workspace_id));

create table public.site_page_views (
  site_id uuid not null references public.workspace_sites (id) on delete cascade,
  visitor_id text not null,
  day date not null,
  path text not null check (char_length(path) between 1 and 300 and left(path, 1) = '/'),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  page_kind text not null,
  views integer not null default 0 check (views >= 0),
  seconds integer not null default 0 check (seconds >= 0),
  first_at timestamptz not null,
  last_at timestamptz not null,
  contact_id uuid references public.contacts (id) on delete cascade,
  primary key (site_id, visitor_id, day, path)
);
create index site_page_views_contact_idx on public.site_page_views (workspace_id, contact_id, day desc) where contact_id is not null;
create index site_page_views_day_idx on public.site_page_views (site_id, day);
alter table public.site_page_views enable row level security;
create policy site_page_views_select on public.site_page_views for select to authenticated using (public.is_workspace_member(workspace_id));

create table public.site_actions (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.workspace_sites (id) on delete cascade,
  visitor_id text not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('form', 'cta')),
  path text not null check (char_length(path) between 1 and 300),
  page_kind text not null,
  -- The form's name or the button's label (never what was typed).
  label text check (label is null or char_length(label) <= 80),
  occurred_at timestamptz not null,
  contact_id uuid references public.contacts (id) on delete cascade,
  -- The relay's event id: an event is folded in once.
  relay_id bigint not null,
  unique (site_id, relay_id)
);
create index site_actions_visitor_idx on public.site_actions (site_id, visitor_id, occurred_at);
create index site_actions_contact_idx on public.site_actions (workspace_id, contact_id, occurred_at desc) where contact_id is not null;
alter table public.site_actions enable row level security;
create policy site_actions_select on public.site_actions for select to authenticated using (public.is_workspace_member(workspace_id));

create table public.site_daily_stats (
  site_id uuid not null references public.workspace_sites (id) on delete cascade,
  day date not null,
  page_kind text not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Consenting visitors (from site_page_views for that day).
  views integer not null default 0 check (views >= 0),
  visitors integer not null default 0 check (visitors >= 0),
  identified integer not null default 0 check (identified >= 0),
  -- Page views sent before consent where the site isn't strict: counted, never stored per visitor.
  anonymous_views integer not null default 0 check (anonymous_views >= 0),
  primary key (site_id, day, page_kind)
);
create index site_daily_stats_workspace_idx on public.site_daily_stats (workspace_id, day desc);
alter table public.site_daily_stats enable row level security;
create policy site_daily_stats_select on public.site_daily_stats for select to authenticated using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- 3. Signal strength bands (Owner and Admins)
-- ---------------------------------------------------------------------------

alter table public.intent_settings
  -- { signal: "very_high" | "high" | "medium" | "low" | "very_low" | "off" } (missing: the default band).
  add column site_bands jsonb not null default '{}' check (jsonb_typeof(site_bands) = 'object' and octet_length(site_bands::text) <= 2000);

create function public.intent_settings_site_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.is_team_admin() then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.site_bands <> '{}'::jsonb) or (tg_op = 'UPDATE' and new.site_bands is distinct from old.site_bands) then
    raise exception 'Only the Owner and Admins can change website signal strengths.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger intent_settings_site_guard before insert or update on public.intent_settings
  for each row execute function public.intent_settings_site_guard();

-- Keep in step with SITE_SIGNALS in packages/leads/src/site/signals.ts.
create function public.site_signal_names()
returns text[]
language sql immutable set search_path = ''
as $$
  select array['demo_request', 'contact_request', 'form_submit', 'pricing_visit', 'comparison_visit', 'integration_visit', 'demo_page_visit',
    'repeat_visits', 'return_visit', 'case_study_visit', 'docs_visit', 'webinar_visit', 'security_visit', 'contact_page_visit', 'cta_click',
    'product_visit', 'content_visit', 'single_visit']
$$;

create function public.save_site_bands(ws uuid, bands_in jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  out_bands jsonb := '{}';
  k text;
  v jsonb;
begin
  if not public.is_workspace_member(ws) or not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can change website signal strengths.' using errcode = '42501';
  end if;
  for k, v in select * from jsonb_each(coalesce(bands_in, '{}')) loop
    if not (k = any (public.site_signal_names())) or jsonb_typeof(v) <> 'string'
       or (v #>> '{}') not in ('very_high', 'high', 'medium', 'low', 'very_low', 'off') then
      raise exception 'Each website signal is Very High to Very Low, or off.' using errcode = '22023';
    end if;
    out_bands := out_bands || jsonb_build_object(k, v);
  end loop;
  insert into public.intent_settings (workspace_id, site_bands, updated_by, updated_at)
  values (ws, out_bands, (select auth.uid()), now())
  on conflict (workspace_id) do update set site_bands = excluded.site_bands, updated_by = excluded.updated_by, updated_at = now();
  perform public.write_audit(ws, 'site.bands_changed', 'intent_settings', ws::text, out_bands);
  -- Existing website signals take the new strengths on the next pass.
  update public.site_visitors set backfill = true where workspace_id = ws and contact_id is not null;
  return out_bands;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Privacy: a deleted person takes their website visits with them
-- ---------------------------------------------------------------------------

-- Foreign keys remove rows linked to the contact; this also removes visitors that only matched
-- by email (identified while the person wasn't in Leads), and their page views and actions.
create function public.contacts_delete_site_data()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  em text := nullif(lower(btrim(coalesce(old.email, ''))), '');
begin
  with gone as (
    delete from public.site_visitors v
    where v.workspace_id = old.workspace_id and (v.contact_id = old.id or (em is not null and v.email = em))
    returning v.site_id, v.visitor_id
  ), pv as (
    delete from public.site_page_views p using gone g where p.site_id = g.site_id and p.visitor_id = g.visitor_id returning 1
  )
  delete from public.site_actions a using gone g where a.site_id = g.site_id and a.visitor_id = g.visitor_id;
  return old;
end;
$$;
create trigger contacts_delete_site_data before delete on public.contacts
  for each row execute function public.contacts_delete_site_data();

-- Raw website rows older than each site's retention, and anonymous visitors gone quiet as long.
-- Identified visitors stay while their person exists (their next visit still links). Daily
-- stats (aggregates, nothing personal) are kept 400 days. Run by the engine once a day.
create function public.prune_site_data()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  n_views integer;
  n_actions integer;
  n_visitors integer;
  n_stats integer;
  n_removed integer;
begin
  delete from public.site_page_views p using public.workspace_sites s
  where s.id = p.site_id and p.day < (now() - make_interval(days => s.retention_days))::date;
  get diagnostics n_views = row_count;
  delete from public.site_actions a using public.workspace_sites s
  where s.id = a.site_id and a.occurred_at < now() - make_interval(days => s.retention_days);
  get diagnostics n_actions = row_count;
  delete from public.site_visitors v using public.workspace_sites s
  where s.id = v.site_id and v.contact_id is null and v.last_seen_at < now() - make_interval(days => s.retention_days);
  get diagnostics n_visitors = row_count;
  delete from public.site_daily_stats where day < (now() - interval '400 days')::date;
  get diagnostics n_stats = row_count;
  -- Removed sites whose relay queue is gone (relay_synced_at cleared by the engine after removal), or a month after removal.
  delete from public.workspace_sites where removed_at is not null and (relay_synced_at is null or removed_at < now() - interval '30 days');
  get diagnostics n_removed = row_count;
  return jsonb_build_object('page_views', n_views, 'actions', n_actions, 'visitors', n_visitors, 'stats', n_stats, 'sites', n_removed);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Click ids from outreach
-- ---------------------------------------------------------------------------

-- The id outreach adds as climbos_cid to links to the team's own sites (siteClickId in
-- packages/outreach/src/tracking.ts). Derived from the email's Message-ID, so nothing new is stored.
create function public.site_click_id(rfc text)
returns text
language sql immutable set search_path = ''
as $$
  select left(md5('climbos-cid:' || rfc), 24)
$$;
create index outreach_messages_site_click_idx on public.outreach_messages (public.site_click_id(rfc_message_id))
  where direction = 'out' and rfc_message_id is not null;

-- ---------------------------------------------------------------------------
-- 6. Reads for the screens
-- ---------------------------------------------------------------------------

-- Website visits by a company's people or by one person: pages with dates and counts, and views
-- per day. Members.
create function public.site_visits(ws uuid, company uuid default null, contact uuid default null, max_pages integer default 30)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  people uuid[];
  pages jsonb;
  days jsonb;
  totals jsonb;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if contact is not null then
    people := array[contact];
  elsif company is not null then
    select coalesce(array_agg(c.id), '{}') into people from public.contacts c where c.workspace_id = ws and c.company_id = company;
  else
    return null;
  end if;
  select coalesce(jsonb_agg(x order by x.last_at desc), '[]') into pages from (
    select p.path, min(p.page_kind) as page_kind, sum(p.views)::integer as views, sum(p.seconds)::integer as seconds,
      count(distinct p.day)::integer as days, min(p.first_at) as first_at, max(p.last_at) as last_at,
      (array_agg(distinct s.domains[1]))[1] as domain
    from public.site_page_views p join public.workspace_sites s on s.id = p.site_id
    where p.workspace_id = ws and p.contact_id = any (people)
    group by p.path
    order by max(p.last_at) desc
    limit least(greatest(coalesce(max_pages, 30), 1), 100)
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'views', d.views) order by d.day), '[]') into days from (
    select p.day, sum(p.views)::integer as views from public.site_page_views p
    where p.workspace_id = ws and p.contact_id = any (people) group by p.day
  ) d;
  select jsonb_build_object('views', coalesce(sum(p.views), 0), 'seconds', coalesce(sum(p.seconds), 0), 'days', count(distinct p.day),
      'people', count(distinct p.contact_id), 'first_at', min(p.first_at), 'last_at', max(p.last_at))
    into totals from public.site_page_views p where p.workspace_id = ws and p.contact_id = any (people);
  return jsonb_build_object('pages', pages, 'days', days, 'totals', totals,
    'forms', (select count(*) from public.site_actions a where a.workspace_id = ws and a.contact_id = any (people) and a.kind = 'form'),
    'sites', (select count(*) from public.workspace_sites s where s.workspace_id = ws and s.removed_at is null));
end;
$$;

-- Aggregate website numbers for a workspace over the last `days` days (Leads › Intent and Admin).
create function public.site_summary(ws uuid, days integer default 7)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  since date := (now() - make_interval(days => least(greatest(coalesce(days, 7), 1), 400)))::date;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'sites', (select count(*) from public.workspace_sites s where s.workspace_id = ws and s.removed_at is null),
    'views', (select coalesce(sum(d.views + d.anonymous_views), 0) from public.site_daily_stats d where d.workspace_id = ws and d.day >= since),
    'visitors', (select count(distinct (p.site_id, p.visitor_id)) from public.site_page_views p where p.workspace_id = ws and p.day >= since),
    'identified', (select count(distinct (p.site_id, p.visitor_id)) from public.site_page_views p where p.workspace_id = ws and p.day >= since and p.contact_id is not null),
    'by_kind', (select coalesce(jsonb_object_agg(k.page_kind, k.views), '{}') from (
      select d.page_kind, sum(d.views + d.anonymous_views)::integer as views from public.site_daily_stats d
      where d.workspace_id = ws and d.day >= since group by d.page_kind) k),
    'last_event_at', (select max(s.last_event_at) from public.workspace_sites s where s.workspace_id = ws and s.removed_at is null));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.workspace_sites, public.site_visitors, public.site_page_views, public.site_actions, public.site_daily_stats from anon, authenticated;
grant all on public.workspace_sites, public.site_visitors, public.site_page_views, public.site_actions, public.site_daily_stats to service_role;
grant select on public.workspace_sites, public.site_visitors, public.site_page_views, public.site_actions, public.site_daily_stats to authenticated;

revoke all on function public.save_workspace_site(uuid, uuid, text, text[], text, boolean, jsonb, boolean, integer, text, text),
  public.remove_workspace_site(uuid), public.save_site_bands(uuid, jsonb), public.site_visits(uuid, uuid, uuid, integer),
  public.site_summary(uuid, integer), public.prune_site_data(), public.contacts_delete_site_data(), public.intent_settings_site_guard(),
  public.site_page_kinds(), public.site_signal_names(), public.site_click_id(text)
  from public, anon;
grant execute on function public.save_workspace_site(uuid, uuid, text, text[], text, boolean, jsonb, boolean, integer, text, text),
  public.remove_workspace_site(uuid), public.save_site_bands(uuid, jsonb), public.site_visits(uuid, uuid, uuid, integer),
  public.site_summary(uuid, integer), public.site_page_kinds(), public.site_signal_names(), public.site_click_id(text) to authenticated;
revoke execute on function public.prune_site_data() from authenticated;
grant execute on function public.prune_site_data() to service_role;
