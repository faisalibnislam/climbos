-- Intelligence and opportunity engine, step 1 (docs/intelligence-plan.md, sections 3 and 4.1).
--
-- 1. Evidence model. company_signals stays the one evidence store and gains:
--      category       the signal's category (from its kind: funding, hiring, growth…; 'other' for kinds this
--                     migration doesn't know, so another branch's new kinds still land)
--      topic_id       the intent topic it is about (rules, or e5 on the Mac when the local model is on)
--      verification   verified | reported | estimated | inferred | unverified (from the source)
--      first_seen_at, last_seen_at
--      status         active | dismissed | duplicate | contradicted | expired
--      confidence     0..1 (filled from the verification when a detector gives none)
--      relevance      0..1, how close it is to the team's offers (null until topics were mapped)
--    Existing rows are backfilled (first/last seen from detected_at; verification from the source;
--    category from the kind). A signal without a dedupe key that repeats one already recorded (same
--    kind and subject, the same link or the same words, within 30 days; engagement excepted) isn't
--    added again: the first one's last_seen_at moves instead. Scoring counts active signals only.
-- 2. company_signal_history: one row per change of status, verification, confidence, relevance or
--    topic (and one when the signal is recorded). Appended by a trigger; never updated.
-- 3. intent_topics: a hierarchical topic list (category, industry, competitor, product, service,
--    problem). Built-in starter topics (workspace_id null) cover many industries; each workspace adds
--    its own. Members read; the team adds and archives custom topics through save_intent_topic().
-- 4. workspace_offers: what the team sells (name, problems it solves, target industries, signals that
--    suggest a need, the titles that usually decide). Members read and edit (autosave).
-- 5. Scores: company_scores holds four 0..100 scores per company (fit, intent, signal, opportunity),
--    plus timing, the intent band and trend, confidence, the topics and a JSON explanation of each.
--    Written by the worker (packages/leads/src/intel/scores.ts) with apply_company_scores();
--    company_score_history keeps one row per company per day for trends. intent_settings gains the
--    opportunity weights, decay profiles per signal kind and the band thresholds; only the Owner and
--    Admins change them (or the signal weights), whichever function writes them.
--    The SQL intent decay (intent_recency) now follows the default profile: 100/85/65/40/20/5% for
--    0-7, 8-30, 31-60, 61-90, 91-180 and 180+ days (score.ts recencyFactor matches).
-- 6. Opportunities: one per company and problem, with the evidence ids, the matched offer, a
--    decision-maker, statements that each cite evidence and carry a label, status, assignee, notes,
--    history and tasks. "Create outreach task" only adds a task. AI feature opportunity_explain
--    (1 credit), at most opportunity_weekly_cap runs per workspace in any 7 days (platform setting,
--    default 10). It supersedes intent_match's "Likely need" (old answers stay readable).
-- 7. Reads for the screens: signal_search, intent_search, opportunity_search and intel_overview.

-- ---------------------------------------------------------------------------
-- 1. Evidence model
-- ---------------------------------------------------------------------------

-- A signal's category, from its kind. Kinds added later fall into 'other' until they're mapped here.
create function public.signal_category(kind text)
returns text
language sql immutable set search_path = ''
as $$
  select case kind
    when 'funding' then 'funding'
    when 'budget' then 'procurement'
    when 'leadership' then 'leadership'
    when 'hiring' then 'hiring'
    when 'expansion' then 'growth'
    when 'launch' then 'product'
    when 'advertising' then 'marketing'
    when 'tool_change' then 'technology'
    when 'engagement' then 'engagement'
    when 'news' then 'news'
    when 'website_change' then 'web'
    when 'registry' then 'registry'
    else 'other'
  end
$$;

-- How sure climbOS can be of a signal, from where it came from (keep in step with
-- packages/leads/src/intel/taxonomy.ts verificationOf).
create function public.signal_verification(source text, kind text, detail jsonb, reason text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when coalesce(detail ->> 'classified_by', '') in ('ai', 'e5', 'qwen', 'model') then 'inferred'
    when coalesce(detail ->> 'estimated', '') = 'true' then 'estimated'
    when coalesce(detail ->> 'ambiguous', '') = 'true' then 'unverified'
    when coalesce(reason, '') ilike 'probable match%' then 'unverified'
    when kind = 'engagement' then 'verified'
    when source in ('sec_form_d', 'sec_edgar', 'companies_house', 'npi', 'usaspending', 'contracts_finder', 'gleif',
                    'outreach', 'journeys', 'landing_page', 'livoform',
                    'website', 'webappanalyzer', 'greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters',
                    'recruitee', 'personio', 'teamtailor', 'dns', 'crtsh', 'github', 'wayback', 'rss') then 'verified'
    when source in ('gdelt', 'serper_news', 'brave_news', 'dataforseo_news', 'hackernews') then 'reported'
    when source is null and kind in ('hiring', 'registry', 'website_change') then 'verified'
    when source is not null then 'reported'
    else 'unverified'
  end
$$;

-- The confidence a verification level gives a signal when its detector didn't set one.
create function public.verification_confidence(v text)
returns real
language sql immutable set search_path = ''
as $$
  select (case v when 'verified' then 0.9 when 'reported' then 0.7 when 'estimated' then 0.5 when 'inferred' then 0.5 else 0.3 end)::real
$$;

-- A link, normalised for comparing: no scheme, no www., no query or fragment, no trailing slash, lower case.
create function public.normalise_url(u text)
returns text
language sql immutable set search_path = ''
as $$
  select nullif(rtrim(lower(regexp_replace(regexp_replace(regexp_replace(coalesce(u, ''), '^[a-z]+://', '', 'i'), '^www\.', '', 'i'), '[?#].*$', '')), '/'), '')
$$;

alter table public.company_signals
  add column category text check (category is null or category ~ '^[a-z_]{1,40}$'),
  add column topic_id uuid,
  add column verification text check (verification is null or verification in ('verified', 'reported', 'estimated', 'inferred', 'unverified')),
  add column first_seen_at timestamptz,
  add column last_seen_at timestamptz,
  add column status text not null default 'active' check (status in ('active', 'dismissed', 'duplicate', 'contradicted', 'expired')),
  add column confidence real check (confidence is null or (confidence >= 0 and confidence <= 1)),
  add column relevance real check (relevance is null or (relevance >= 0 and relevance <= 1));

-- Backfill: category from the kind, verification from the source, first and last seen from when it was found.
update public.company_signals set
  category = public.signal_category(kind),
  verification = public.signal_verification(source, kind, detail, reason),
  confidence = coalesce(confidence, public.verification_confidence(public.signal_verification(source, kind, detail, reason))),
  first_seen_at = detected_at,
  last_seen_at = detected_at;

alter table public.company_signals
  alter column category set not null,
  alter column verification set not null,
  alter column first_seen_at set not null,
  alter column first_seen_at set default now(),
  alter column last_seen_at set not null,
  alter column last_seen_at set default now();

create index company_signals_workspace_category_idx on public.company_signals (workspace_id, category, detected_at desc);
create index company_signals_topic_idx on public.company_signals (workspace_id, topic_id) where topic_id is not null;
-- Signals whose topic hasn't been looked for yet (the worker maps them in pages).
create index company_signals_unmapped_idx on public.company_signals (workspace_id, detected_at) where relevance is null;
create index company_signals_workspace_seen_idx on public.company_signals (workspace_id, last_seen_at desc);

-- Fills the evidence columns on insert, and stops a repeat of an event already recorded.
create function public.company_signals_evidence()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  existing uuid;
  url text;
  at_time timestamptz;
begin
  new.category := coalesce(new.category, public.signal_category(new.kind));
  new.verification := coalesce(new.verification, public.signal_verification(new.source, new.kind, new.detail, new.reason));
  new.confidence := coalesce(new.confidence, public.verification_confidence(new.verification));
  new.first_seen_at := coalesce(new.first_seen_at, new.detected_at, now());
  new.last_seen_at := coalesce(new.last_seen_at, new.first_seen_at);
  -- First-party engagement is one event per row (opening a page twice is twice).
  if new.dedupe_key is null and new.kind <> 'engagement' then
    -- Same kind and subject, the same link (or, without one, the same words), within 30 days of each other.
    url := public.normalise_url(coalesce(new.source_url, new.detail ->> 'url'));
    at_time := coalesce(new.event_at, new.detected_at, now());
    select s.id into existing
    from public.company_signals s
    where s.workspace_id = new.workspace_id and s.kind = new.kind
      and s.company_id is not distinct from new.company_id and s.contact_id is not distinct from new.contact_id
      and s.dedupe_key is null and s.status <> 'dismissed'
      and abs(extract(epoch from (coalesce(s.event_at, s.detected_at) - at_time))) <= 30 * 86400
      and (case when url is not null then public.normalise_url(coalesce(s.source_url, s.detail ->> 'url')) = url
                else lower(btrim(s.title)) = lower(btrim(new.title)) end)
    order by s.detected_at
    limit 1;
    if existing is not null then
      update public.company_signals set last_seen_at = greatest(last_seen_at, now()) where id = existing;
      return null;
    end if;
  end if;
  return new;
end;
$$;
create trigger company_signals_evidence before insert on public.company_signals
  for each row execute function public.company_signals_evidence();

-- ---------------------------------------------------------------------------
-- 2. Signal history (append only)
-- ---------------------------------------------------------------------------

create table public.company_signal_history (
  id bigint generated always as identity primary key,
  signal_id uuid not null references public.company_signals (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  company_id uuid references public.companies (id) on delete cascade,
  field text not null check (field in ('recorded', 'status', 'verification', 'confidence', 'relevance', 'topic')),
  old_value text check (old_value is null or char_length(old_value) <= 200),
  new_value text check (new_value is null or char_length(new_value) <= 200),
  note text check (note is null or char_length(note) <= 300),
  changed_by uuid references auth.users (id) on delete set null,
  changed_at timestamptz not null default now()
);
create index company_signal_history_signal_idx on public.company_signal_history (signal_id, changed_at);
create index company_signal_history_company_idx on public.company_signal_history (company_id, changed_at desc);
alter table public.company_signal_history enable row level security;
create policy company_signal_history_select on public.company_signal_history for select to authenticated
  using (public.is_workspace_member(workspace_id));

create function public.company_signals_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
  note text := nullif(current_setting('climbos.signal_note', true), '');
begin
  if tg_op = 'INSERT' then
    insert into public.company_signal_history (signal_id, workspace_id, company_id, field, new_value, changed_by)
    values (new.id, new.workspace_id, new.company_id, 'recorded', new.status, who);
    return null;
  end if;
  if new.status is distinct from old.status then
    insert into public.company_signal_history (signal_id, workspace_id, company_id, field, old_value, new_value, note, changed_by)
    values (new.id, new.workspace_id, new.company_id, 'status', old.status, new.status, note, who);
  end if;
  if new.verification is distinct from old.verification then
    insert into public.company_signal_history (signal_id, workspace_id, company_id, field, old_value, new_value, changed_by)
    values (new.id, new.workspace_id, new.company_id, 'verification', old.verification, new.verification, who);
  end if;
  if new.confidence is distinct from old.confidence then
    insert into public.company_signal_history (signal_id, workspace_id, company_id, field, old_value, new_value, changed_by)
    values (new.id, new.workspace_id, new.company_id, 'confidence', round(old.confidence::numeric, 2)::text, round(new.confidence::numeric, 2)::text, who);
  end if;
  if new.relevance is distinct from old.relevance and old.relevance is not null then
    insert into public.company_signal_history (signal_id, workspace_id, company_id, field, old_value, new_value, changed_by)
    values (new.id, new.workspace_id, new.company_id, 'relevance', round(old.relevance::numeric, 2)::text, round(new.relevance::numeric, 2)::text, who);
  end if;
  if new.topic_id is distinct from old.topic_id then
    insert into public.company_signal_history (signal_id, workspace_id, company_id, field, old_value, new_value, changed_by)
    values (new.id, new.workspace_id, new.company_id, 'topic', old.topic_id::text, new.topic_id::text, who);
  end if;
  return null;
end;
$$;
create trigger company_signals_history after insert or update of status, verification, confidence, relevance, topic_id on public.company_signals
  for each row execute function public.company_signals_history();

-- History is never rewritten (rows go only when their signal or workspace does).
create function public.append_only()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'History can''t be changed.' using errcode = '42501';
end;
$$;
create trigger company_signal_history_append_only before update on public.company_signal_history
  for each row execute function public.append_only();

-- Rescoring follows what changes a score, not the last-seen time (a repeat moves only that).
drop trigger company_signals_rescore on public.company_signals;
create trigger company_signals_rescore after insert or delete or update of company_id, contact_id, kind, strength, event_at, status on public.company_signals
  for each row execute function public.company_signals_rescore();

-- A person changes a signal's status (dismiss it, mark it a duplicate or contradicted, or make it active
-- again), with an optional note kept in its history. Everyone on the team.
create function public.set_signal_status(signal uuid, status_in text, note_in text default null)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  s public.company_signals;
begin
  select * into s from public.company_signals where id = signal;
  if s.id is null or not public.can_edit_workspace(s.workspace_id) then
    raise exception 'Signal not found.' using errcode = '42501';
  end if;
  if status_in not in ('active', 'dismissed', 'duplicate', 'contradicted', 'expired') then
    raise exception 'Unknown status.' using errcode = '22023';
  end if;
  perform set_config('climbos.signal_note', left(btrim(coalesce(note_in, '')), 300), true);
  update public.company_signals set status = status_in where id = signal;
  perform set_config('climbos.signal_note', '', true);
  return status_in;
end;
$$;

-- Decay now follows the default profile (packages/leads/src/intel/decay.ts DEFAULT_DECAY; score.ts recencyFactor).
create or replace function public.intent_recency(at timestamptz, now_at timestamptz)
returns double precision
language sql immutable set search_path = ''
as $$
  select case
    when at is null then 0.5
    when extract(epoch from (now_at - at)) / 86400 < -1 then 0.05
    when extract(epoch from (now_at - at)) / 86400 <= 7 then 1
    when extract(epoch from (now_at - at)) / 86400 <= 30 then 0.85
    when extract(epoch from (now_at - at)) / 86400 <= 60 then 0.65
    when extract(epoch from (now_at - at)) / 86400 <= 90 then 0.4
    when extract(epoch from (now_at - at)) / 86400 <= 180 then 0.2
    else 0.05
  end::double precision
$$;

-- The intent scores count active signals only (a dismissed, duplicate or contradicted one drops out).
create or replace function public.intent_company_scores(ws uuid, only_companies uuid[] default null, at_time timestamptz default now())
returns table (company_id uuid, signal_score double precision, score integer, reasons jsonb, kinds text[])
language sql stable security definer set search_path = ''
as $$
  with s as (
    select cs.id, cs.company_id, cs.kind, coalesce(nullif(btrim(cs.reason), ''), cs.title) as text,
      coalesce(cs.event_at, cs.detected_at) as at,
      round((least(1, greatest(0,
        least(1, greatest(0, coalesce(cs.strength, public.intent_default_strength(cs.kind))))
        * public.intent_weight(ws, cs.kind) / public.intent_default_strength(cs.kind)))
        * public.intent_recency(coalesce(cs.event_at, cs.detected_at), at_time))::numeric, 3) as value
    from public.company_signals cs
    where cs.workspace_id = ws and cs.company_id is not null and cs.status = 'active'
      and (only_companies is null or cs.company_id = any (only_companies))
  ), v as (
    select s.*, row_number() over (partition by s.company_id order by s.value desc, s.at desc, s.id::text) as rn
    from s where s.value > 0
  ), total as (
    select v.company_id,
      round(least(1, sum(case v.rn when 1 then v.value when 2 then v.value * 0.35 when 3 then v.value * 0.12 else 0 end))::numeric, 3)::double precision as ss,
      array_agg(distinct v.kind order by v.kind) as kinds
    from v group by v.company_id
  ), g as (
    select v.company_id, v.kind, lower(v.text) as k,
      (array_agg(v.text order by v.value desc, v.at desc, v.id::text))[1] as text,
      (array_agg(v.id order by v.value desc, v.at desc, v.id::text))[1] as signal_id,
      count(*)::integer as n, max(v.at) as at, max(v.value) as value
    from v group by v.company_id, v.kind, lower(v.text)
  ), gr as (
    select g.*, row_number() over (partition by g.company_id order by g.value desc, g.at desc) as gn from g
  )
  select t.company_id, t.ss, round((t.ss * 100)::numeric)::integer,
    coalesce((select jsonb_agg(jsonb_build_object('signal_id', gr.signal_id, 'kind', gr.kind, 'text', left(gr.text, 200), 'count', gr.n, 'at', gr.at) order by gr.gn)
      from gr where gr.company_id = t.company_id and gr.gn <= 3), '[]'::jsonb),
    t.kinds
  from total t
$$;

create or replace function public.intent_contact_scores(ws uuid, only_contacts uuid[] default null, at_time timestamptz default now())
returns table (contact_id uuid, signal_score double precision, score integer, reasons jsonb)
language sql stable security definer set search_path = ''
as $$
  with s as (
    select cs.id, cs.contact_id, cs.kind, coalesce(nullif(btrim(cs.reason), ''), cs.title) as text,
      coalesce(cs.event_at, cs.detected_at) as at,
      round((least(1, greatest(0,
        least(1, greatest(0, coalesce(cs.strength, public.intent_default_strength(cs.kind))))
        * public.intent_weight(ws, cs.kind) / public.intent_default_strength(cs.kind)))
        * public.intent_recency(coalesce(cs.event_at, cs.detected_at), at_time))::numeric, 3) as value
    from public.company_signals cs
    where cs.workspace_id = ws and cs.contact_id is not null and cs.status = 'active'
      and (only_contacts is null or cs.contact_id = any (only_contacts))
  ), v as (
    select s.*, row_number() over (partition by s.contact_id order by s.value desc, s.at desc, s.id::text) as rn
    from s where s.value > 0
  ), total as (
    select v.contact_id,
      round(least(1, sum(case v.rn when 1 then v.value when 2 then v.value * 0.35 when 3 then v.value * 0.12 else 0 end))::numeric, 3)::double precision as ss
    from v group by v.contact_id
  ), g as (
    select v.contact_id, v.kind, lower(v.text) as k,
      (array_agg(v.text order by v.value desc, v.at desc, v.id::text))[1] as text,
      (array_agg(v.id order by v.value desc, v.at desc, v.id::text))[1] as signal_id,
      count(*)::integer as n, max(v.at) as at, max(v.value) as value
    from v group by v.contact_id, v.kind, lower(v.text)
  ), gr as (
    select g.*, row_number() over (partition by g.contact_id order by g.value desc, g.at desc) as gn from g
  )
  select t.contact_id, t.ss, round((t.ss * 100)::numeric)::integer,
    coalesce((select jsonb_agg(jsonb_build_object('signal_id', gr.signal_id, 'kind', gr.kind, 'text', left(gr.text, 200), 'count', gr.n, 'at', gr.at) order by gr.gn)
      from gr where gr.contact_id = t.contact_id and gr.gn <= 3), '[]'::jsonb)
  from total t
$$;

-- ---------------------------------------------------------------------------
-- 3. Intent topics
-- ---------------------------------------------------------------------------

create table public.intent_topics (
  id uuid primary key default gen_random_uuid(),
  -- null: a built-in starter topic every workspace sees.
  workspace_id uuid references public.workspaces (id) on delete cascade,
  parent_id uuid references public.intent_topics (id) on delete cascade,
  kind text not null check (kind in ('category', 'industry', 'competitor', 'product', 'service', 'problem')),
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text check (description is null or char_length(description) <= 300),
  -- Words and phrases that place a signal under this topic (rules).
  keywords text[] not null default '{}' check (cardinality(keywords) <= 40),
  archived_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index intent_topics_slug_idx on public.intent_topics (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), slug);
create index intent_topics_parent_idx on public.intent_topics (parent_id);
create index intent_topics_workspace_idx on public.intent_topics (workspace_id) where workspace_id is not null;
alter table public.intent_topics enable row level security;
create policy intent_topics_select on public.intent_topics for select to authenticated
  using (workspace_id is null or public.is_workspace_member(workspace_id));

alter table public.company_signals
  add constraint company_signals_topic_fkey foreign key (topic_id) references public.intent_topics (id) on delete set null;

-- A topic's parent is built in or the same workspace's, and never itself.
create function public.intent_topics_parent_check()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.parent_id is not null then
    if new.parent_id = new.id or not exists (
      select 1 from public.intent_topics p
      where p.id = new.parent_id and (p.workspace_id is null or p.workspace_id = new.workspace_id)
    ) then
      raise exception 'That parent topic isn''t available.' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Topics can''t move between workspaces.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger intent_topics_parent_check before insert or update on public.intent_topics
  for each row execute function public.intent_topics_parent_check();

-- The starter set: cross-industry categories with the problems and services under them, and ten
-- industries with their own problems. Keep slugs stable: workspaces' offers and signals point at them.
with seed(slug, parent, kind, name, description, keywords) as (values
  ('growth', null, 'category', 'Growth and expansion', 'New sites, markets, products and teams.', array['expansion', 'expanding', 'new office', 'new location', 'opening', 'new market', 'new site', 'relocation']),
  ('hiring', null, 'category', 'Hiring and talent', 'Recruiting, onboarding and keeping people.', array['hiring', 'recruiting', 'recruitment', 'headcount', 'job opening', 'vacancy', 'talent']),
  ('funding', null, 'category', 'Funding and investment', 'Money raised, grants won, acquisitions.', array['raised', 'funding', 'investment', 'series a', 'series b', 'seed round', 'grant', 'acquisition', 'acquired']),
  ('leadership', null, 'category', 'Leadership change', 'New directors, executives and owners.', array['appointed', 'appoints', 'new ceo', 'chief executive', 'joins as', 'new director', 'managing director']),
  ('technology', null, 'category', 'Technology change', 'Systems adopted, replaced or removed.', array['migration', 'migrating', 'implementation', 'new system', 'erp', 'crm', 'cloud', 'software', 'platform']),
  ('compliance', null, 'category', 'Compliance and regulation', 'Rules, audits, licences and certifications.', array['compliance', 'regulation', 'regulatory', 'audit', 'gdpr', 'iso', 'certification', 'licence', 'license', 'accreditation']),
  ('marketing', null, 'category', 'Marketing and demand', 'Campaigns, advertising, brand and website.', array['advertising', 'campaign', 'rebrand', 'brand', 'website', 'seo', 'marketing', 'lead generation']),
  ('operations', null, 'category', 'Operations and supply chain', 'How work gets done and goods move.', array['supply chain', 'logistics', 'inventory', 'procurement', 'warehouse', 'operations', 'efficiency', 'process']),
  ('customer', null, 'category', 'Customer experience', 'Service, support, reviews and retention.', array['customer service', 'customer support', 'reviews', 'complaints', 'retention', 'customer experience']),
  ('cost', null, 'category', 'Cost pressure', 'Cutting costs, restructuring, protecting margin.', array['cost cutting', 'cost reduction', 'layoffs', 'redundancies', 'restructuring', 'savings', 'margin']),
  ('security', null, 'category', 'Security and risk', 'Cyber security, fraud and business risk.', array['cyber', 'security', 'breach', 'ransomware', 'fraud', 'risk', 'incident']),
  ('sustainability', null, 'category', 'Sustainability', 'Energy, emissions and environmental targets.', array['net zero', 'carbon', 'sustainability', 'esg', 'emissions', 'renewable', 'energy efficiency']),
  ('procurement', null, 'category', 'Public tenders and contracts', 'Contracts, tenders and frameworks.', array['tender', 'contract awarded', 'rfp', 'request for proposal', 'procurement', 'framework', 'bid']),

  ('scaling-new-site', 'growth', 'problem', 'Scaling operations for a new site', 'Opening a location means new staff, systems and suppliers.', array['new office', 'new location', 'opening', 'new site', 'new branch', 'new store']),
  ('entering-new-market', 'growth', 'problem', 'Entering a new market', 'Selling in a new region or to a new kind of customer.', array['new market', 'international', 'expands into', 'launches in', 'enters']),
  ('recruiting-at-volume', 'hiring', 'problem', 'Recruiting at volume', 'Many open roles at once.', array['hiring', 'open roles', 'recruiting', 'vacancies', 'headcount']),
  ('onboarding-staff', 'hiring', 'problem', 'Onboarding new staff', 'Getting new people productive quickly.', array['onboarding', 'training', 'new starters', 'induction']),
  ('skills-gap', 'hiring', 'problem', 'Skills gap', 'Roles that are hard to fill.', array['skills shortage', 'skills gap', 'hard to fill', 'apprenticeship']),
  ('replacing-legacy-system', 'technology', 'problem', 'Replacing a legacy system', 'Moving off old or unsupported tools.', array['legacy', 'replace', 'replacing', 'migration', 'migrating', 'switch', 'removed']),
  ('data-reporting-gaps', 'technology', 'problem', 'Data and reporting gaps', 'Decisions slowed by missing or scattered data.', array['data', 'reporting', 'analytics', 'dashboard', 'business intelligence']),
  ('tool-integration', 'technology', 'problem', 'Tools that don''t work together', 'Manual work between systems.', array['integration', 'integrate', 'api', 'automation', 'workflow']),
  ('new-regulation', 'compliance', 'problem', 'Meeting a new regulation', 'A rule change that affects how they work.', array['regulation', 'new rules', 'legislation', 'compliance deadline', 'regulator']),
  ('audit-certification', 'compliance', 'problem', 'Preparing for an audit or certification', 'Evidence, policies and controls to show.', array['audit', 'certification', 'iso 27001', 'iso 9001', 'soc 2', 'accreditation']),
  ('more-leads', 'marketing', 'problem', 'Generating more leads', 'Filling the pipeline.', array['lead generation', 'advertising', 'campaign', 'google ads', 'meta ads', 'paid search']),
  ('rebrand-website', 'marketing', 'problem', 'Rebrand or new website', 'A new look, site or message.', array['rebrand', 'new website', 'redesign', 'brand refresh', 'relaunch']),
  ('supply-disruption', 'operations', 'problem', 'Supply chain disruption', 'Late, short or costly supply.', array['supply chain', 'shortage', 'delays', 'supplier', 'disruption']),
  ('manual-processes', 'operations', 'problem', 'Manual processes slowing work', 'Paper, spreadsheets and re-keying.', array['manual', 'spreadsheet', 'paper', 'process improvement', 'efficiency']),
  ('customer-support', 'customer', 'problem', 'Improving customer support', 'Response times, channels and quality.', array['customer support', 'customer service', 'help desk', 'contact centre', 'complaints']),
  ('reduce-costs', 'cost', 'problem', 'Reducing operating costs', 'Pressure to spend less for the same output.', array['cost reduction', 'cost cutting', 'savings', 'restructuring', 'efficiency']),
  ('cyber-threats', 'security', 'problem', 'Protecting against cyber threats', 'Attacks, breaches and the controls to stop them.', array['cyber', 'breach', 'ransomware', 'phishing', 'security']),
  ('energy-emissions', 'sustainability', 'problem', 'Cutting energy use and emissions', 'Targets for carbon and energy.', array['net zero', 'carbon', 'emissions', 'energy', 'solar']),
  ('winning-contracts', 'procurement', 'problem', 'Delivering a newly won contract', 'Capacity to deliver work just awarded.', array['contract awarded', 'awarded', 'won a contract', 'framework', 'tender']),

  ('it-support', 'technology', 'service', 'IT support and managed services', null, array['it support', 'managed services', 'help desk', 'it services']),
  ('cloud-migration', 'technology', 'service', 'Cloud migration', null, array['cloud', 'aws', 'azure', 'google cloud', 'migration']),
  ('paid-advertising', 'marketing', 'service', 'Paid advertising', null, array['google ads', 'meta ads', 'linkedin ads', 'ppc', 'paid search']),
  ('seo-content', 'marketing', 'service', 'SEO and content', null, array['seo', 'search engine', 'content marketing', 'blog']),
  ('recruitment-services', 'hiring', 'service', 'Recruitment', null, array['recruitment agency', 'recruiter', 'staffing', 'executive search']),
  ('compliance-consulting', 'compliance', 'service', 'Compliance consulting', null, array['compliance', 'consultant', 'policies', 'gap analysis']),
  ('accounting-services', 'cost', 'service', 'Accounting and bookkeeping', null, array['accounting', 'bookkeeping', 'payroll', 'tax', 'finance team']),
  ('training-services', 'hiring', 'service', 'Training and development', null, array['training', 'learning', 'courses', 'development programme']),

  ('manufacturing', null, 'industry', 'Manufacturing', 'Factories, production and engineering.', array['manufacturing', 'manufacturer', 'factory', 'production', 'engineering', 'plant']),
  ('retail', null, 'industry', 'Retail and e-commerce', 'Shops, online stores and consumer brands.', array['retail', 'retailer', 'store', 'shop', 'e-commerce', 'ecommerce', 'online store']),
  ('professional-services', null, 'industry', 'Professional services', 'Law, accounting, consulting and agencies.', array['law firm', 'solicitors', 'accountants', 'consulting', 'consultancy', 'agency', 'advisory']),
  ('healthcare', null, 'industry', 'Healthcare', 'Clinics, practices, care and health providers.', array['healthcare', 'clinic', 'practice', 'hospital', 'care home', 'dental', 'medical', 'pharmacy']),
  ('finance', null, 'industry', 'Finance and insurance', 'Banks, lenders, insurers and fintech.', array['bank', 'banking', 'lender', 'insurance', 'insurer', 'fintech', 'wealth management', 'financial services']),
  ('logistics', null, 'industry', 'Logistics and transport', 'Freight, delivery, warehousing and fleets.', array['logistics', 'freight', 'haulage', 'courier', 'delivery', 'warehousing', 'transport', 'fleet']),
  ('construction', null, 'industry', 'Construction and property', 'Builders, contractors, trades and property.', array['construction', 'contractor', 'builder', 'building', 'property', 'civil engineering', 'housing']),
  ('hospitality', null, 'industry', 'Hospitality and leisure', 'Hotels, restaurants, venues and travel.', array['hotel', 'restaurant', 'hospitality', 'cafe', 'bar', 'venue', 'leisure', 'travel']),
  ('technology-industry', null, 'industry', 'Technology and software', 'Software, IT and digital companies.', array['software', 'saas', 'technology company', 'it company', 'digital', 'app', 'platform']),
  ('education', null, 'industry', 'Education and training', 'Schools, colleges, universities and training.', array['school', 'college', 'university', 'academy', 'education', 'training provider', 'nursery']),

  ('mfg-downtime', 'manufacturing', 'problem', 'Production downtime', 'Lines stopped by breakdowns or shortages.', array['downtime', 'maintenance', 'breakdown', 'production line', 'capacity']),
  ('mfg-quality', 'manufacturing', 'problem', 'Quality control', 'Defects, recalls and standards.', array['quality', 'defects', 'recall', 'inspection', 'iso 9001']),
  ('mfg-automation', 'manufacturing', 'problem', 'Factory automation', 'Robots, sensors and connected machines.', array['automation', 'robotics', 'iot', 'industry 4.0', 'plc']),
  ('retail-stock', 'retail', 'problem', 'Inventory and stock control', 'Too much or too little stock.', array['inventory', 'stock', 'stock control', 'replenishment', 'warehouse']),
  ('retail-online', 'retail', 'problem', 'Growing online sales', 'Selling more through their own store and marketplaces.', array['online store', 'e-commerce', 'shopify', 'marketplace', 'conversion']),
  ('retail-staffing', 'retail', 'problem', 'Store staffing', 'Rotas and seasonal staff.', array['store staff', 'seasonal', 'rota', 'shift', 'sales assistant']),
  ('ps-utilisation', 'professional-services', 'problem', 'Billable time and utilisation', 'Time capture, billing and capacity.', array['billable', 'time tracking', 'utilisation', 'billing', 'practice management']),
  ('ps-client-onboarding', 'professional-services', 'problem', 'Client onboarding', 'Checks, engagement letters and first steps.', array['client onboarding', 'kyc', 'aml', 'engagement letter', 'intake']),
  ('health-scheduling', 'healthcare', 'problem', 'Patient scheduling and access', 'Appointments, waiting lists and no-shows.', array['appointments', 'booking', 'waiting list', 'patients', 'scheduling', 'no-shows']),
  ('health-compliance', 'healthcare', 'problem', 'Clinical compliance', 'Inspections, records and standards.', array['cqc', 'inspection', 'clinical governance', 'patient records', 'hipaa']),
  ('health-staffing', 'healthcare', 'problem', 'Staffing shortages', 'Nurses, carers and clinicians.', array['nurse', 'carer', 'clinician', 'locum', 'staff shortage']),
  ('fin-reporting', 'finance', 'problem', 'Regulatory reporting', 'Returns and reports to regulators.', array['regulatory reporting', 'fca', 'sec filing', 'basel', 'solvency']),
  ('fin-fraud', 'finance', 'problem', 'Fraud and risk', 'Detecting and stopping fraud.', array['fraud', 'risk', 'aml', 'anti-money laundering', 'kyc']),
  ('fin-digital-onboarding', 'finance', 'problem', 'Digital customer onboarding', 'Opening accounts online.', array['onboarding', 'digital account', 'identity verification', 'mobile app']),
  ('log-fleet', 'logistics', 'problem', 'Fleet and route efficiency', 'Fuel, routes and vehicle use.', array['fleet', 'routes', 'route planning', 'fuel', 'telematics', 'drivers']),
  ('log-warehouse', 'logistics', 'problem', 'Warehouse capacity', 'Space, picking and throughput.', array['warehouse', 'fulfilment', 'picking', 'distribution centre', 'capacity']),
  ('log-visibility', 'logistics', 'problem', 'Shipment visibility', 'Knowing where goods are.', array['tracking', 'visibility', 'shipment', 'proof of delivery']),
  ('con-delays', 'construction', 'problem', 'Project delays and overruns', 'Late and over-budget projects.', array['delays', 'overrun', 'project management', 'programme', 'scheduling']),
  ('con-safety', 'construction', 'problem', 'Site safety', 'Accidents, inspections and training.', array['health and safety', 'site safety', 'hse', 'accident', 'cscs']),
  ('con-tendering', 'construction', 'problem', 'Tendering for work', 'Winning and pricing bids.', array['tender', 'bid', 'framework', 'estimating', 'pre-qualification']),
  ('hosp-bookings', 'hospitality', 'problem', 'Bookings and occupancy', 'Filling rooms and tables.', array['bookings', 'reservations', 'occupancy', 'covers', 'direct booking']),
  ('hosp-staffing', 'hospitality', 'problem', 'Seasonal staffing', 'Finding staff for busy periods.', array['seasonal', 'chef', 'front of house', 'kitchen staff', 'housekeeping']),
  ('hosp-reviews', 'hospitality', 'problem', 'Guest reviews and reputation', 'Ratings that drive bookings.', array['reviews', 'tripadvisor', 'google reviews', 'reputation', 'guest experience']),
  ('tech-scaling', 'technology-industry', 'problem', 'Scaling infrastructure', 'Systems that must grow with users.', array['scaling', 'infrastructure', 'kubernetes', 'devops', 'performance']),
  ('tech-security-compliance', 'technology-industry', 'problem', 'Security and compliance for software', 'Certifications buyers ask for.', array['soc 2', 'iso 27001', 'penetration test', 'security review', 'compliance']),
  ('tech-dev-hiring', 'technology-industry', 'problem', 'Developer hiring', 'Engineers are hard to find.', array['software engineer', 'developer', 'engineering team', 'frontend', 'backend']),
  ('edu-enrolment', 'education', 'problem', 'Enrolment and admissions', 'Filling places and courses.', array['enrolment', 'enrollment', 'admissions', 'open day', 'applications']),
  ('edu-learning-platforms', 'education', 'problem', 'Learning platforms', 'Online and blended learning tools.', array['learning platform', 'lms', 'online learning', 'virtual classroom', 'edtech']),
  ('edu-funding', 'education', 'problem', 'Funding and grants', 'Budgets and grant applications.', array['funding', 'grant', 'budget', 'trust', 'academy trust'])
),
top as (
  insert into public.intent_topics (slug, kind, name, description, keywords)
  select s.slug, s.kind, s.name, s.description, s.keywords from seed s where s.parent is null
  returning id, slug
)
insert into public.intent_topics (slug, parent_id, kind, name, description, keywords)
select s.slug, t.id, s.kind, s.name, s.description, s.keywords
from seed s join top t on t.slug = s.parent;

-- Adds or changes a workspace's own topic. Built-in topics can't be changed. Returns its id.
create function public.save_intent_topic(ws uuid, topic uuid, parent uuid, kind_in text, name_in text, description_in text, keywords_in text[])
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  nm text := left(btrim(regexp_replace(coalesce(name_in, ''), '\s+', ' ', 'g')), 80);
  sl text;
  kw text[];
  out_id uuid;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Only the team can change topics.' using errcode = '42501';
  end if;
  if char_length(nm) < 2 then
    raise exception 'Give the topic a name.' using errcode = '22023';
  end if;
  if kind_in not in ('category', 'industry', 'competitor', 'product', 'service', 'problem') then
    raise exception 'Unknown topic kind.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into kw
  from (select left(lower(btrim(regexp_replace(t, '\s+', ' ', 'g'))), 60) as x from unnest(coalesce(keywords_in, '{}')) t) y
  where char_length(x) >= 2;
  if cardinality(kw) > 40 then
    raise exception 'At most 40 keywords.' using errcode = '22023';
  end if;
  if topic is null then
    sl := left(trim(both '-' from regexp_replace(lower(nm), '[^a-z0-9]+', '-', 'g')), 60);
    if sl = '' then sl := 'topic'; end if;
    sl := sl || '-' || substr(md5(gen_random_uuid()::text), 1, 6);
    insert into public.intent_topics (workspace_id, parent_id, kind, slug, name, description, keywords, created_by)
    values (ws, parent, kind_in, sl, nm, nullif(left(btrim(coalesce(description_in, '')), 300), ''), kw, (select auth.uid()))
    returning id into out_id;
  else
    update public.intent_topics set parent_id = parent, kind = kind_in, name = nm,
      description = nullif(left(btrim(coalesce(description_in, '')), 300), ''), keywords = kw
    where id = topic and workspace_id = ws
    returning id into out_id;
    if out_id is null then
      raise exception 'Only your own topics can be changed.' using errcode = '42501';
    end if;
  end if;
  -- Signals are looked at again for topics on the next refresh.
  update public.company_signals set relevance = null where workspace_id = ws and relevance is not null and status = 'active';
  return out_id;
end;
$$;

create function public.archive_intent_topic(topic uuid, archive boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select t.workspace_id into ws from public.intent_topics t where t.id = topic;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Only your own topics can be archived.' using errcode = '42501';
  end if;
  update public.intent_topics set archived_at = case when archive then now() else null end where id = topic;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Offers
-- ---------------------------------------------------------------------------

create table public.workspace_offers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- The problems it solves, in the team's words.
  problems text[] not null default '{}' check (cardinality(problems) <= 10),
  -- Industries it is for (topic slugs or free words); empty means any.
  industries text[] not null default '{}' check (cardinality(industries) <= 20),
  -- Signals that suggest a need: signal kinds, topic slugs or words.
  signals text[] not null default '{}' check (cardinality(signals) <= 20),
  -- Titles of the people who usually decide (for the decision-maker).
  buyer_titles text[] not null default '{}' check (cardinality(buyer_titles) <= 10),
  position integer not null default 0,
  -- Where it came from: the business profile, the intent keywords, or typed in.
  origin text not null default 'manual' check (origin in ('profile', 'keywords', 'manual')),
  archived_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workspace_offers_workspace_idx on public.workspace_offers (workspace_id, position);
alter table public.workspace_offers enable row level security;
create policy workspace_offers_select on public.workspace_offers for select to authenticated using (public.is_workspace_member(workspace_id));
create policy workspace_offers_insert on public.workspace_offers for insert to authenticated with check (public.can_edit_workspace(workspace_id));
create policy workspace_offers_update on public.workspace_offers for update to authenticated using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy workspace_offers_delete on public.workspace_offers for delete to authenticated using (public.can_edit_workspace(workspace_id));

-- Lists are trimmed, de-duplicated and capped; the time of the change is kept.
create function public.workspace_offers_clean()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.name := left(btrim(regexp_replace(new.name, '\s+', ' ', 'g')), 80);
  select coalesce(array_agg(x order by o), '{}') into new.problems from (select distinct on (lower(x)) x, o from (select left(btrim(t), 160) as x, o from unnest(new.problems) with ordinality u(t, o)) a where char_length(x) >= 2 order by lower(x), o) b;
  select coalesce(array_agg(x order by o), '{}') into new.industries from (select distinct on (lower(x)) x, o from (select left(btrim(t), 80) as x, o from unnest(new.industries) with ordinality u(t, o)) a where char_length(x) >= 2 order by lower(x), o) b;
  select coalesce(array_agg(x order by o), '{}') into new.signals from (select distinct on (lower(x)) x, o from (select left(btrim(t), 80) as x, o from unnest(new.signals) with ordinality u(t, o)) a where char_length(x) >= 2 order by lower(x), o) b;
  select coalesce(array_agg(x order by o), '{}') into new.buyer_titles from (select distinct on (lower(x)) x, o from (select left(btrim(t), 80) as x, o from unnest(new.buyer_titles) with ordinality u(t, o)) a where char_length(x) >= 2 order by lower(x), o) b;
  new.updated_at := now();
  if tg_op = 'UPDATE' and new.workspace_id <> old.workspace_id then
    raise exception 'Rows can''t move between workspaces.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger workspace_offers_clean before insert or update on public.workspace_offers
  for each row execute function public.workspace_offers_clean();

-- ---------------------------------------------------------------------------
-- 5. Scores
-- ---------------------------------------------------------------------------

alter table public.intent_settings
  -- { fit, intent, signal, timing }: the opportunity score's weights (missing: 30/30/25/15).
  add column score_weights jsonb not null default '{}' check (jsonb_typeof(score_weights) = 'object' and octet_length(score_weights::text) <= 500),
  -- { default: [6 percentages], <kind>: [...] } for 0-7, 8-30, 31-60, 61-90, 91-180, 180+ days.
  add column decay_profiles jsonb not null default '{}' check (jsonb_typeof(decay_profiles) = 'object' and octet_length(decay_profiles::text) <= 3000),
  -- { very_high, high, medium, low }: the lowest intent score of each band (missing: 80/60/40/20).
  add column bands jsonb not null default '{}' check (jsonb_typeof(bands) = 'object' and octet_length(bands::text) <= 300),
  -- Whether a cloud AI run may write the explanation of the top opportunities.
  add column opportunity_ai boolean not null default true;

-- Only the Owner and Admins change weights, profiles and bands, whichever function writes them.
-- (The worker writes as the service role, without a person, and only touches learned weights.)
create function public.intent_settings_admin_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.is_team_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.weights <> '{}'::jsonb or new.score_weights <> '{}'::jsonb or new.decay_profiles <> '{}'::jsonb or new.bands <> '{}'::jsonb then
      raise exception 'Only the Owner and Admins can change scoring weights.' using errcode = '42501';
    end if;
  elsif new.weights is distinct from old.weights or new.score_weights is distinct from old.score_weights
     or new.decay_profiles is distinct from old.decay_profiles or new.bands is distinct from old.bands
     or new.opportunity_ai is distinct from old.opportunity_ai then
    raise exception 'Only the Owner and Admins can change scoring weights.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger intent_settings_admin_guard before insert or update on public.intent_settings
  for each row execute function public.intent_settings_admin_guard();

-- Saves the opportunity weights, decay profiles, bands and the AI switch. Owner and Admins.
create function public.save_intelligence_settings(ws uuid, score_weights_in jsonb, decay_in jsonb, bands_in jsonb, opportunity_ai_in boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  sw jsonb := '{}';
  dp jsonb := '{}';
  bd jsonb := '{}';
  k text;
  v jsonb;
  total numeric := 0;
  prev numeric;
  x numeric;
  saved public.intent_settings;
begin
  if not public.is_workspace_member(ws) or not public.is_team_admin() then
    raise exception 'Only the Owner and Admins can change scoring weights.' using errcode = '42501';
  end if;
  for k, v in select * from jsonb_each(coalesce(score_weights_in, '{}')) loop
    if k not in ('fit', 'intent', 'signal', 'timing') or jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 0 or (v #>> '{}')::numeric > 100 then
      raise exception 'Weights are fit, intent, signal and timing, each 0 to 100.' using errcode = '22023';
    end if;
    sw := sw || jsonb_build_object(k, round((v #>> '{}')::numeric));
    total := total + round((v #>> '{}')::numeric);
  end loop;
  if sw <> '{}'::jsonb and total <> 100 then
    raise exception 'The four weights must add up to 100.' using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(coalesce(decay_in, '{}')) loop
    if k !~ '^[a-z_]{1,40}$' or jsonb_typeof(v) <> 'array' or jsonb_array_length(v) <> 6 then
      raise exception 'Each decay profile has six percentages.' using errcode = '22023';
    end if;
    prev := 101;
    for x in select (e #>> '{}')::numeric from jsonb_array_elements(v) e loop
      if x is null or x < 0 or x > 100 or x > prev then
        raise exception 'Decay percentages go from 100 down to 0 and never rise.' using errcode = '22023';
      end if;
      prev := x;
    end loop;
    dp := dp || jsonb_build_object(k, v);
  end loop;
  prev := 101;
  for k in select unnest(array['very_high', 'high', 'medium', 'low']) loop
    if bands_in ? k then
      if jsonb_typeof(bands_in -> k) <> 'number' then
        raise exception 'Band thresholds are numbers.' using errcode = '22023';
      end if;
      x := round((bands_in ->> k)::numeric);
      if x < 1 or x > 100 or x >= prev then
        raise exception 'Bands go down from Very High to Low.' using errcode = '22023';
      end if;
      prev := x;
      bd := bd || jsonb_build_object(k, x);
    end if;
  end loop;
  insert into public.intent_settings (workspace_id, score_weights, decay_profiles, bands, opportunity_ai, updated_by, updated_at)
  values (ws, sw, dp, bd, coalesce(opportunity_ai_in, true), (select auth.uid()), now())
  on conflict (workspace_id) do update set score_weights = excluded.score_weights, decay_profiles = excluded.decay_profiles,
    bands = excluded.bands, opportunity_ai = excluded.opportunity_ai, updated_by = excluded.updated_by, updated_at = now()
  returning * into saved;
  -- Every company is scored again on the next refresh.
  update public.company_scores set computed_at = '-infinity' where workspace_id = ws;
  return jsonb_build_object('score_weights', saved.score_weights, 'decay_profiles', saved.decay_profiles, 'bands', saved.bands, 'opportunity_ai', saved.opportunity_ai);
end;
$$;

create table public.company_scores (
  company_id uuid primary key references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  fit smallint check (fit between 0 and 100),
  intent smallint check (intent between 0 and 100),
  signal smallint check (signal between 0 and 100),
  timing smallint check (timing between 0 and 100),
  opportunity smallint check (opportunity between 0 and 100),
  band text check (band is null or band in ('very_high', 'high', 'medium', 'low', 'very_low')),
  trend text check (trend is null or trend in ('rising', 'falling', 'stable', 'new', 'renewed', 'spike')),
  confidence real check (confidence is null or (confidence >= 0 and confidence <= 1)),
  topic_ids uuid[] not null default '{}',
  -- { fit, intent, signal, timing, opportunity }: each { score, factors, positives, negatives, missing,
  -- reliability, freshness, confidence, calculation, evidence_ids } (packages/leads/src/intel/scores.ts).
  explanation jsonb not null default '{}' check (jsonb_typeof(explanation) = 'object' and octet_length(explanation::text) <= 60000),
  -- The newest evidence the scores saw (new evidence after it makes the company due again).
  evidence_at timestamptz,
  computed_at timestamptz not null default now()
);
create index company_scores_opportunity_idx on public.company_scores (workspace_id, opportunity desc nulls last, company_id);
create index company_scores_intent_idx on public.company_scores (workspace_id, intent desc nulls last, company_id);
create index company_scores_topics_idx on public.company_scores using gin (topic_ids);
alter table public.company_scores enable row level security;
create policy company_scores_select on public.company_scores for select to authenticated using (public.is_workspace_member(workspace_id));

create table public.company_score_history (
  company_id uuid not null references public.companies (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  fit smallint,
  intent smallint,
  signal smallint,
  opportunity smallint,
  primary key (company_id, day)
);
create index company_score_history_workspace_idx on public.company_score_history (workspace_id, day desc);
alter table public.company_score_history enable row level security;
create policy company_score_history_select on public.company_score_history for select to authenticated using (public.is_workspace_member(workspace_id));

-- Companies whose scores are due: new evidence since they were scored (or never scored, or their
-- details changed, or a day has passed so decay moved). At most max_count, the longest-waiting first.
create function public.intel_due_companies(ws uuid, max_count integer, daily boolean default false)
returns table (company_id uuid)
language sql stable security definer set search_path = ''
as $$
  select c.id
  from public.companies c
  left join public.company_scores cs on cs.company_id = c.id
  where c.workspace_id = ws
    and (
      cs.company_id is null
      or cs.computed_at < greatest(c.updated_at, c.enriched_at, c.scored_at)
      or exists (select 1 from public.company_signals s
                 where s.company_id = c.id and s.workspace_id = ws
                   and greatest(s.detected_at, s.last_seen_at) > cs.computed_at)
      or exists (select 1 from public.contacts p where p.company_id = c.id and p.workspace_id = ws and p.updated_at > cs.computed_at)
      or (daily and cs.computed_at < now() - interval '20 hours' and (cs.intent is not null or cs.signal is not null))
    )
  order by cs.computed_at nulls first, c.id
  limit greatest(least(max_count, 5000), 0)
$$;

-- Writes scores: [{ company_id, fit, intent, signal, timing, opportunity, band, trend, confidence,
-- topic_ids, explanation, evidence_at }], at most 1,000. Also keeps today's row in the history.
create function public.apply_company_scores(ws uuid, scores jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if scores is null or jsonb_typeof(scores) <> 'array' or jsonb_array_length(scores) > 1000 then
    raise exception 'Send at most 1,000 scores at a time.' using errcode = '22023';
  end if;
  with s as (
    select x.* from jsonb_to_recordset(scores) as x(company_id uuid, fit integer, intent integer, signal integer, timing integer, opportunity integer,
      band text, trend text, confidence real, topic_ids uuid[], explanation jsonb, evidence_at timestamptz)
    join public.companies c on c.id = x.company_id and c.workspace_id = ws
  ), up as (
    insert into public.company_scores (company_id, workspace_id, fit, intent, signal, timing, opportunity, band, trend, confidence, topic_ids, explanation, evidence_at, computed_at)
    select s.company_id, ws, s.fit, s.intent, s.signal, s.timing, s.opportunity, s.band, s.trend, s.confidence, coalesce(s.topic_ids, '{}'),
      coalesce(s.explanation, '{}'), s.evidence_at, now()
    from s
    on conflict (company_id) do update set fit = excluded.fit, intent = excluded.intent, signal = excluded.signal, timing = excluded.timing,
      opportunity = excluded.opportunity, band = excluded.band, trend = excluded.trend, confidence = excluded.confidence,
      topic_ids = excluded.topic_ids, explanation = excluded.explanation, evidence_at = excluded.evidence_at, computed_at = now()
    returning company_id, fit, intent, signal, opportunity
  ), hist as (
    insert into public.company_score_history (company_id, workspace_id, day, fit, intent, signal, opportunity)
    select up.company_id, ws, (now() at time zone 'utc')::date, up.fit, up.intent, up.signal, up.opportunity from up
    on conflict (company_id, day) do update set fit = excluded.fit, intent = excluded.intent, signal = excluded.signal, opportunity = excluded.opportunity
    returning 1
  )
  select count(*)::integer into n from up;
  delete from public.company_score_history where workspace_id = ws and day < (now() at time zone 'utc')::date - 400;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Opportunities
-- ---------------------------------------------------------------------------

create table public.opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  offer_id uuid references public.workspace_offers (id) on delete set null,
  -- The decision-maker (from the company's people, by title and seniority).
  contact_id uuid references public.contacts (id) on delete set null,
  problem text not null check (char_length(problem) between 1 and 300),
  -- One open opportunity per company and problem (the offer and the problem, normalised).
  problem_key text not null check (char_length(problem_key) between 1 and 200),
  -- The statements: { problem, solution, why, approach, next_action, decision_maker, evidence, signals,
  -- topics }, each { text, label, evidence_ids } (packages/leads/src/intel/opportunities.ts).
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 30000),
  evidence_ids uuid[] not null default '{}' check (cardinality(evidence_ids) between 1 and 30),
  topic_ids uuid[] not null default '{}',
  score smallint check (score between 0 and 100),
  confidence real check (confidence is null or (confidence >= 0 and confidence <= 1)),
  status text not null default 'new' check (status in ('new', 'saved', 'reviewed', 'dismissed', 'won', 'lost')),
  assignee uuid references auth.users (id) on delete set null,
  notes text not null default '' check (char_length(notes) <= 4000),
  generated_by text not null default 'rules' check (generated_by in ('rules', 'local', 'ai')),
  explained_at timestamptz,
  ai_run_id uuid,
  first_detected_at timestamptz not null default now(),
  last_updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, company_id, problem_key)
);
create index opportunities_workspace_idx on public.opportunities (workspace_id, status, score desc nulls last, id);
create index opportunities_company_idx on public.opportunities (company_id, last_updated_at desc);
create index opportunities_assignee_idx on public.opportunities (workspace_id, assignee) where assignee is not null;
create trigger opportunities_links before insert or update on public.opportunities
  for each row execute function public.same_workspace_links();
alter table public.opportunities enable row level security;
create policy opportunities_select on public.opportunities for select to authenticated using (public.is_workspace_member(workspace_id));

create table public.opportunity_history (
  id bigint generated always as identity primary key,
  opportunity_id uuid not null references public.opportunities (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  action text not null check (action in ('created', 'status', 'assignee', 'notes', 'evidence', 'explained', 'task', 'score')),
  old_value text check (old_value is null or char_length(old_value) <= 300),
  new_value text check (new_value is null or char_length(new_value) <= 300),
  actor uuid references auth.users (id) on delete set null,
  at timestamptz not null default now()
);
create index opportunity_history_idx on public.opportunity_history (opportunity_id, at);
alter table public.opportunity_history enable row level security;
create policy opportunity_history_select on public.opportunity_history for select to authenticated using (public.is_workspace_member(workspace_id));
create trigger opportunity_history_append_only before update on public.opportunity_history
  for each row execute function public.append_only();

create table public.opportunity_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  opportunity_id uuid not null references public.opportunities (id) on delete cascade,
  company_id uuid references public.companies (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  status text not null default 'open' check (status in ('open', 'done')),
  assignee uuid references auth.users (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index opportunity_tasks_idx on public.opportunity_tasks (opportunity_id, created_at desc);
create index opportunity_tasks_open_idx on public.opportunity_tasks (workspace_id, assignee) where status = 'open';
create trigger opportunity_tasks_links before insert or update on public.opportunity_tasks
  for each row execute function public.same_workspace_links();
alter table public.opportunity_tasks enable row level security;
create policy opportunity_tasks_select on public.opportunity_tasks for select to authenticated using (public.is_workspace_member(workspace_id));

-- Every change worth knowing is appended to the history, by whoever made it (the worker: nobody).
create function public.opportunities_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor)
    values (new.id, new.workspace_id, 'created', left(new.problem, 300), who);
    return null;
  end if;
  if new.status is distinct from old.status then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor) values (new.id, new.workspace_id, 'status', old.status, new.status, who);
  end if;
  if new.assignee is distinct from old.assignee then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor) values (new.id, new.workspace_id, 'assignee', old.assignee::text, new.assignee::text, who);
  end if;
  if new.notes is distinct from old.notes then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor) values (new.id, new.workspace_id, 'notes', left(new.notes, 300), who);
  end if;
  if new.evidence_ids is distinct from old.evidence_ids then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor)
    values (new.id, new.workspace_id, 'evidence', cardinality(old.evidence_ids)::text, cardinality(new.evidence_ids)::text, who);
  end if;
  if new.explained_at is distinct from old.explained_at and new.explained_at is not null then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor) values (new.id, new.workspace_id, 'explained', new.generated_by, who);
  end if;
  if new.score is distinct from old.score and abs(coalesce(new.score, 0) - coalesce(old.score, 0)) >= 5 then
    insert into public.opportunity_history (opportunity_id, workspace_id, action, old_value, new_value, actor) values (new.id, new.workspace_id, 'score', old.score::text, new.score::text, who);
  end if;
  return null;
end;
$$;
create trigger opportunities_history after insert or update on public.opportunities
  for each row execute function public.opportunities_history();

-- Status, assignee and notes, by anyone on the team. Pass only what changes (null leaves a field;
-- clear_assignee removes the assignee).
create function public.update_opportunity(opp uuid, status_in text default null, assignee_in uuid default null, notes_in text default null, clear_assignee boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.opportunities;
begin
  select * into o from public.opportunities where id = opp;
  if o.id is null or not public.can_edit_workspace(o.workspace_id) then
    raise exception 'Opportunity not found.' using errcode = '42501';
  end if;
  if status_in is not null and status_in not in ('new', 'saved', 'reviewed', 'dismissed', 'won', 'lost') then
    raise exception 'Unknown status.' using errcode = '22023';
  end if;
  if assignee_in is not null and not exists (select 1 from public.team_members t where t.user_id = assignee_in) then
    raise exception 'Assign it to someone on the team.' using errcode = '22023';
  end if;
  if notes_in is not null and char_length(notes_in) > 4000 then
    raise exception 'Notes are at most 4,000 characters.' using errcode = '22023';
  end if;
  update public.opportunities set
    status = coalesce(status_in, status),
    assignee = case when clear_assignee then null else coalesce(assignee_in, assignee) end,
    notes = coalesce(notes_in, notes),
    last_updated_at = now()
  where id = opp
  returning * into o;
  return jsonb_build_object('id', o.id, 'status', o.status, 'assignee', o.assignee, 'notes', o.notes);
end;
$$;

-- "Create outreach task": a task for someone on the team, linked to the opportunity and the company.
-- It never sends anything.
create function public.create_opportunity_task(opp uuid, title_in text, contact_in uuid default null, assignee_in uuid default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  o public.opportunities;
  t text := left(btrim(regexp_replace(coalesce(title_in, ''), '\s+', ' ', 'g')), 200);
  out_id uuid;
begin
  select * into o from public.opportunities where id = opp;
  if o.id is null or not public.can_edit_workspace(o.workspace_id) then
    raise exception 'Opportunity not found.' using errcode = '42501';
  end if;
  if char_length(t) < 2 then
    raise exception 'Say what the task is.' using errcode = '22023';
  end if;
  if assignee_in is not null and not exists (select 1 from public.team_members m where m.user_id = assignee_in) then
    raise exception 'Assign it to someone on the team.' using errcode = '22023';
  end if;
  insert into public.opportunity_tasks (workspace_id, opportunity_id, company_id, contact_id, title, assignee, created_by)
  values (o.workspace_id, o.id, o.company_id, coalesce(contact_in, o.contact_id), t, coalesce(assignee_in, o.assignee, (select auth.uid())), (select auth.uid()))
  returning id into out_id;
  insert into public.opportunity_history (opportunity_id, workspace_id, action, new_value, actor) values (o.id, o.workspace_id, 'task', t, (select auth.uid()));
  insert into public.activities (workspace_id, company_id, contact_id, kind, title, details, actor_id)
  values (o.workspace_id, o.company_id, coalesce(contact_in, o.contact_id), 'task', 'Outreach task: ' || t, jsonb_build_object('opportunity_id', o.id, 'task_id', out_id), (select auth.uid()));
  update public.opportunities set last_updated_at = now() where id = opp;
  return out_id;
end;
$$;

create function public.set_opportunity_task_done(task uuid, done boolean default true)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  select t.workspace_id into ws from public.opportunity_tasks t where t.id = task;
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Task not found.' using errcode = '42501';
  end if;
  update public.opportunity_tasks set status = case when done then 'done' else 'open' end, done_at = case when done then now() else null end where id = task;
end;
$$;

-- AI feature opportunity_explain, extended from what is there so other migrations' features are kept.
do $$
declare
  def text;
  features text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
  where c.conname = 'ai_runs_feature_check' and c.conrelid = 'public.ai_runs'::regclass;
  select array_agg(distinct f order by f) into features
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as f
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select 'opportunity_explain'
  ) x
  where f <> '';
  if coalesce(cardinality(features), 0) < 10 or not ('intent_match' = any (features)) then
    raise exception 'ai_runs_feature_check lists fewer features than expected (%); update this migration.', def;
  end if;
  alter table public.ai_runs drop constraint ai_runs_feature_check;
  execute format('alter table public.ai_runs add constraint ai_runs_feature_check check (feature = any (%L::text[]))', features);
end $$;

do $$
declare
  def text := pg_get_functiondef('public.ai_feature_cost(text)'::regprocedure);
  patched text;
begin
  if def ~ 'opportunity_explain' then
    return;
  end if;
  patched := replace(def, $q$when 'intent_match' then 1$q$, $q$when 'intent_match' then 1
    when 'opportunity_explain' then 1$q$);
  if patched = def then
    raise exception 'ai_feature_cost() no longer lists intent_match as expected; update this migration.';
  end if;
  execute patched;
end $$;

insert into public.platform_settings (key, value) values ('opportunity_weekly_cap', '10'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 7. Reads for the screens
-- ---------------------------------------------------------------------------

-- Leads › Signals. f: { q (company name), kind, category, verification, status (default active), topic,
-- since_days, min_strength, company }. sort: newest | strongest | oldest. Returns the page and the total.
create function public.signal_search(ws uuid, f jsonb default '{}', sort text default 'newest', lim integer default 50, off integer default 0)
returns table (id uuid, company_id uuid, company_name text, contact_id uuid, kind text, category text, title text, reason text,
  strength real, confidence real, relevance real, verification text, status text, source text, source_url text, topic_id uuid, topic_name text,
  event_at timestamptz, detected_at timestamptz, first_seen_at timestamptz, last_seen_at timestamptz, total bigint)
language sql stable security invoker set search_path = ''
as $$
  with m as (
    select s.*, c.name as company_name, t.name as topic_name
    from public.company_signals s
    left join public.companies c on c.id = s.company_id
    left join public.intent_topics t on t.id = s.topic_id
    where s.workspace_id = ws
      and s.status = coalesce(nullif(f ->> 'status', ''), 'active')
      and (nullif(f ->> 'kind', '') is null or s.kind = f ->> 'kind')
      and (nullif(f ->> 'category', '') is null or s.category = f ->> 'category')
      and (nullif(f ->> 'verification', '') is null or s.verification = f ->> 'verification')
      and (nullif(f ->> 'topic', '') is null or s.topic_id = (f ->> 'topic')::uuid
           or s.topic_id in (select x.id from public.intent_topics x where x.parent_id = (f ->> 'topic')::uuid))
      and (nullif(f ->> 'company', '') is null or s.company_id = (f ->> 'company')::uuid)
      and (nullif(f ->> 'since_days', '') is null or coalesce(s.event_at, s.detected_at) > now() - make_interval(days => least(3650, (f ->> 'since_days')::integer)))
      and (nullif(f ->> 'min_strength', '') is null or coalesce(s.strength, public.intent_default_strength(s.kind), 0) >= (f ->> 'min_strength')::real)
      and (nullif(f ->> 'q', '') is null or c.name ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%' or s.title ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%')
  )
  select m.id, m.company_id, m.company_name, m.contact_id, m.kind, m.category, m.title, m.reason, m.strength, m.confidence, m.relevance,
    m.verification, m.status, m.source, m.source_url, m.topic_id, m.topic_name, m.event_at, m.detected_at, m.first_seen_at, m.last_seen_at,
    count(*) over () as total
  from m
  order by
    case when sort = 'strongest' then coalesce(m.strength, public.intent_default_strength(m.kind), 0) end desc nulls last,
    case when sort = 'oldest' then coalesce(m.event_at, m.detected_at) end asc,
    coalesce(m.event_at, m.detected_at) desc, m.id
  limit greatest(least(lim, 200), 1) offset greatest(least(off, 10000), 0)
$$;

-- Leads › Intent: companies with an intent or signal score. f: { q, band, trend, topic, min_intent }.
-- sort: intent | opportunity | signal | newest.
create function public.intent_search(ws uuid, f jsonb default '{}', sort text default 'intent', lim integer default 50, off integer default 0)
returns table (company_id uuid, name text, category text, city text, fit smallint, intent smallint, signal smallint, timing smallint, opportunity smallint,
  band text, trend text, confidence real, topic_ids uuid[], evidence_at timestamptz, computed_at timestamptz, open_opportunities bigint, total bigint)
language sql stable security invoker set search_path = ''
as $$
  with m as (
    select cs.*, c.name, c.category, c.city
    from public.company_scores cs
    join public.companies c on c.id = cs.company_id
    where cs.workspace_id = ws and (cs.intent is not null or cs.signal is not null)
      and (nullif(f ->> 'band', '') is null or cs.band = f ->> 'band')
      and (nullif(f ->> 'trend', '') is null or cs.trend = f ->> 'trend')
      and (nullif(f ->> 'topic', '') is null or (f ->> 'topic')::uuid = any (cs.topic_ids))
      and (nullif(f ->> 'min_intent', '') is null or cs.intent >= (f ->> 'min_intent')::integer)
      and (nullif(f ->> 'q', '') is null or c.name ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%')
  )
  select m.company_id, m.name, m.category, m.city, m.fit, m.intent, m.signal, m.timing, m.opportunity, m.band, m.trend, m.confidence, m.topic_ids,
    m.evidence_at, m.computed_at,
    (select count(*) from public.opportunities o where o.company_id = m.company_id and o.status in ('new', 'saved', 'reviewed')),
    count(*) over ()
  from m
  order by
    case sort when 'opportunity' then m.opportunity when 'signal' then m.signal when 'newest' then null else m.intent end desc nulls last,
    case when sort = 'newest' then m.evidence_at end desc nulls last,
    m.intent desc nulls last, m.company_id
  limit greatest(least(lim, 200), 1) offset greatest(least(off, 10000), 0)
$$;

-- Leads › Opportunities. f: { q, status (or 'open' = new, saved, reviewed; default open), offer, assignee
-- ('me' or an id), min_score, company, label }. sort: score | newest | updated.
create function public.opportunity_search(ws uuid, f jsonb default '{}', sort text default 'score', lim integer default 50, off integer default 0)
returns table (id uuid, company_id uuid, company_name text, offer_id uuid, offer_name text, contact_id uuid, contact_name text, contact_role text,
  problem text, score smallint, confidence real, status text, assignee uuid, generated_by text, evidence_count integer,
  first_detected_at timestamptz, last_updated_at timestamptz, explained_at timestamptz, total bigint)
language sql stable security invoker set search_path = ''
as $$
  with m as (
    select o.*, c.name as company_name, w.name as offer_name, p.full_name as contact_name, p.role as contact_role
    from public.opportunities o
    join public.companies c on c.id = o.company_id
    left join public.workspace_offers w on w.id = o.offer_id
    left join public.contacts p on p.id = o.contact_id
    where o.workspace_id = ws
      and (case coalesce(nullif(f ->> 'status', ''), 'open')
             when 'open' then o.status in ('new', 'saved', 'reviewed')
             when 'all' then true
             else o.status = f ->> 'status' end)
      and (nullif(f ->> 'offer', '') is null or o.offer_id = (f ->> 'offer')::uuid)
      and (nullif(f ->> 'assignee', '') is null
           or (f ->> 'assignee' = 'me' and o.assignee = (select auth.uid()))
           or (f ->> 'assignee' = 'none' and o.assignee is null)
           or (f ->> 'assignee' ~ '^[0-9a-f-]{36}$' and o.assignee = (f ->> 'assignee')::uuid))
      and (nullif(f ->> 'min_score', '') is null or o.score >= (f ->> 'min_score')::integer)
      and (nullif(f ->> 'company', '') is null or o.company_id = (f ->> 'company')::uuid)
      and (nullif(f ->> 'explained', '') is null or (f ->> 'explained' = 'yes') = (o.explained_at is not null))
      and (nullif(f ->> 'q', '') is null or c.name ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%' or o.problem ilike '%' || replace(replace(f ->> 'q', '%', ''), '_', '') || '%')
  )
  select m.id, m.company_id, m.company_name, m.offer_id, m.offer_name, m.contact_id, m.contact_name, m.contact_role, m.problem, m.score, m.confidence,
    m.status, m.assignee, m.generated_by, cardinality(m.evidence_ids), m.first_detected_at, m.last_updated_at, m.explained_at, count(*) over ()
  from m
  order by
    case when sort = 'newest' then m.first_detected_at end desc nulls last,
    case when sort = 'updated' then m.last_updated_at end desc nulls last,
    m.score desc nulls last, m.last_updated_at desc, m.id
  limit greatest(least(lim, 200), 1) offset greatest(least(off, 10000), 0)
$$;

-- Overview's intelligence summary, from real records only: counts, signals per week by category for
-- 12 weeks, intent bands, opportunities by status, and the top open opportunities.
create function public.intel_overview(ws uuid)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'signals_week', (select count(*) from public.company_signals s where s.workspace_id = ws and s.status = 'active' and s.detected_at > now() - interval '7 days'),
    'signals_total', (select count(*) from public.company_signals s where s.workspace_id = ws and s.status = 'active'),
    'scored', (select count(*) from public.company_scores cs where cs.workspace_id = ws and cs.intent is not null),
    'open_opportunities', (select count(*) from public.opportunities o where o.workspace_id = ws and o.status in ('new', 'saved', 'reviewed')),
    'new_opportunities', (select count(*) from public.opportunities o where o.workspace_id = ws and o.status = 'new'),
    'weeks', coalesce((
      select jsonb_agg(jsonb_build_object('week', w.week, 'category', w.category, 'n', w.n) order by w.week, w.category)
      from (
        select to_char(date_trunc('week', s.detected_at), 'YYYY-MM-DD') as week, s.category, count(*) as n
        from public.company_signals s
        where s.workspace_id = ws and s.status = 'active' and s.detected_at > date_trunc('week', now()) - interval '11 weeks'
        group by 1, 2
      ) w), '[]'::jsonb),
    'bands', coalesce((
      select jsonb_object_agg(b.band, b.n) from (
        select cs.band, count(*) as n from public.company_scores cs where cs.workspace_id = ws and cs.band is not null group by cs.band
      ) b), '{}'::jsonb),
    'statuses', coalesce((
      select jsonb_object_agg(x.status, x.n) from (
        select o.status, count(*) as n from public.opportunities o where o.workspace_id = ws group by o.status
      ) x), '{}'::jsonb),
    'top', coalesce((
      select jsonb_agg(t) from (
        select o.id, o.company_id, c.name as company_name, o.problem, o.score, o.status
        from public.opportunities o join public.companies c on c.id = o.company_id
        where o.workspace_id = ws and o.status in ('new', 'saved', 'reviewed')
        order by o.score desc nulls last, o.last_updated_at desc
        limit 5
      ) t), '[]'::jsonb)
  )
$$;

-- The weekly opportunity explanations still allowed for a workspace (the platform cap minus runs in 7 days).
create function public.opportunity_runs_left(ws uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select greatest(0,
    coalesce((select (s.value #>> '{}')::int from public.platform_settings s where s.key = 'opportunity_weekly_cap' and jsonb_typeof(s.value) = 'number'), 10)
    - (select count(*)::int from public.ai_runs a where a.workspace_id = ws and a.feature = 'opportunity_explain' and a.created_at > now() - interval '7 days'))
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.company_signal_history, public.intent_topics, public.workspace_offers, public.company_scores,
  public.company_score_history, public.opportunities, public.opportunity_history, public.opportunity_tasks from anon, authenticated;
grant all on public.company_signal_history, public.intent_topics, public.workspace_offers, public.company_scores,
  public.company_score_history, public.opportunities, public.opportunity_history, public.opportunity_tasks to service_role;
grant select on public.company_signal_history, public.intent_topics, public.company_scores, public.company_score_history,
  public.opportunities, public.opportunity_history, public.opportunity_tasks to authenticated;
grant select, insert, update, delete on public.workspace_offers to authenticated;

revoke all on function public.signal_category(text), public.signal_verification(text, text, jsonb, text), public.verification_confidence(text),
  public.normalise_url(text), public.company_signals_evidence(), public.company_signals_history(), public.append_only(),
  public.set_signal_status(uuid, text, text), public.intent_topics_parent_check(),
  public.save_intent_topic(uuid, uuid, uuid, text, text, text, text[]), public.archive_intent_topic(uuid, boolean),
  public.workspace_offers_clean(), public.intent_settings_admin_guard(), public.save_intelligence_settings(uuid, jsonb, jsonb, jsonb, boolean),
  public.intel_due_companies(uuid, integer, boolean), public.apply_company_scores(uuid, jsonb), public.opportunities_history(),
  public.update_opportunity(uuid, text, uuid, text, boolean), public.create_opportunity_task(uuid, text, uuid, uuid),
  public.set_opportunity_task_done(uuid, boolean), public.signal_search(uuid, jsonb, text, integer, integer),
  public.intent_search(uuid, jsonb, text, integer, integer), public.opportunity_search(uuid, jsonb, text, integer, integer),
  public.intel_overview(uuid), public.opportunity_runs_left(uuid)
  from public, anon, authenticated;
grant execute on function public.signal_category(text), public.signal_verification(text, text, jsonb, text), public.verification_confidence(text),
  public.normalise_url(text), public.set_signal_status(uuid, text, text),
  public.save_intent_topic(uuid, uuid, uuid, text, text, text, text[]), public.archive_intent_topic(uuid, boolean),
  public.save_intelligence_settings(uuid, jsonb, jsonb, jsonb, boolean),
  public.update_opportunity(uuid, text, uuid, text, boolean), public.create_opportunity_task(uuid, text, uuid, uuid),
  public.set_opportunity_task_done(uuid, boolean), public.signal_search(uuid, jsonb, text, integer, integer),
  public.intent_search(uuid, jsonb, text, integer, integer), public.opportunity_search(uuid, jsonb, text, integer, integer),
  public.intel_overview(uuid)
  to authenticated, service_role;
grant execute on function public.intel_due_companies(uuid, integer, boolean), public.apply_company_scores(uuid, jsonb), public.opportunity_runs_left(uuid)
  to service_role;
-- The screens' reads sort by a kind's default strength.
grant execute on function public.intent_default_strength(text) to authenticated;
