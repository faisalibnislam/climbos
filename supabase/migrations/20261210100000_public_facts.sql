-- Public facts store (docs/local-compute-plan.md, "1. Public facts store", phase 1).
--
-- Company-level facts anyone could look up (a website's tech stack, its DNS,
-- a registry record, job posts, news), kept once per subject and reused by
-- every workspace until they're stale. No workspace id and no personal data:
-- people's names stay in workspace tables. That is what lets the store be
-- shared across customers later.
--
-- 1. public_fact_kinds: the freshness policy, one row per fact kind with its
--    default maximum age. Paid kinds are "on demand only": the scheduler
--    never refreshes them; only a person asking does (owner rule).
-- 2. public_facts: the current value per (subject, kind, fact_key). It is
--    written only when the value's content hash changes, so sync carries a
--    fact once per change. observed_at is when this value was first seen.
-- 3. public_fact_history: every value a fact had before (never rewritten).
-- 4. public_fact_checks: "checked again, nothing changed", per (subject,
--    kind). Touches come in batches and are coarse (a stamp moves only when
--    it is older than an eighth of the kind's maximum age, at most a day), so
--    re-checks add little to sync.
-- 5. fact_subject() normalises a subject; fact_record() upserts if the
--    content changed; fact_touch() is the batched last-checked touch;
--    public_fact_staleness and fact_staleness(kind) say what is due;
--    fact_due(kind, subjects) says which of a list need a fetch (the cache
--    check before any paid call); facts_for(subject) is the read helper.
--
-- Writes and the helper functions go through the service role (the worker,
-- the Mac engine). Every signed-in person may read the tables: the facts are
-- public by nature.

-- 1. The freshness policy ------------------------------------------------------------

create table public.public_fact_kinds (
  kind text primary key check (kind ~ '^[a-z][a-z0-9_]{1,39}$'),
  label text not null check (char_length(label) between 1 and 80),
  max_age interval not null check (max_age >= interval '1 hour'),
  -- A paid provider supplies it (its own budget in the relay's ledger).
  paid boolean not null default false,
  -- Never scheduled: refreshed only when a person asks (enrich, Run now, opening a company).
  on_demand_only boolean not null default false,
  updated_at timestamptz not null default now(),
  check (not paid or on_demand_only)
);

insert into public.public_fact_kinds (kind, label, max_age, paid, on_demand_only) values
  ('tech', 'Tech stack', interval '7 days', false, false),
  ('versions', 'Software versions', interval '7 days', false, false),
  ('dns', 'DNS records (MX, SPF, TXT)', interval '7 days', false, false),
  ('tls', 'TLS certificate', interval '14 days', false, false),
  ('infrastructure', 'Hosting and infrastructure', interval '14 days', false, false),
  ('site_meta', 'Website pages and metadata', interval '14 days', false, false),
  ('registry', 'Registry record', interval '30 days', false, false),
  ('financials', 'Filed financials', interval '90 days', false, false),
  ('jobs', 'Job posts', interval '3 days', false, false),
  ('news', 'News items', interval '1 day', false, false),
  ('tenders', 'Tenders', interval '1 day', false, false),
  ('mentions', 'Mentions', interval '7 days', false, false),
  ('crux', 'Chrome UX Report metrics', interval '28 days', false, false),
  ('subdomains', 'Subdomains', interval '30 days', false, false),
  ('robots', 'robots.txt', interval '1 day', false, false),
  ('seo_metrics', 'Traffic and keyword estimates (DataForSEO)', interval '30 days', true, true),
  ('firmographics', 'Company profile (paid provider)', interval '90 days', true, true)
on conflict (kind) do nothing;

-- 2. Current facts ---------------------------------------------------------------------

-- A subject is a normalised domain ("example.co.uk"), a registry id as "scheme:ID"
-- ("lei:5493001KJTIIGC8Y1R12", "gb-coh:01234567", "fr-siren:552100554", "au-abn:51824753556"),
-- or a feed as "url:https://…".
create function public.fact_subject(raw text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  s text := btrim(coalesce(raw, ''));
  m text[];
begin
  if s = '' then
    return null;
  end if;
  if lower(s) like 'url:%' then
    s := 'url:' || btrim(substr(s, 5));
    return case when s ~ '^url:https?://[^\s]{3,240}$' then s end;
  end if;
  m := regexp_match(s, '^([A-Za-z][A-Za-z0-9-]{1,15}):\s*([A-Za-z0-9][A-Za-z0-9 ./-]{0,63})$');
  if m is not null and lower(m[1]) not in ('http', 'https') then
    return lower(m[1]) || ':' || upper(regexp_replace(m[2], '\s', '', 'g'));
  end if;
  -- A domain or a URL: host only, lower case, no "www.", no port, no trailing dot.
  s := lower(s);
  s := regexp_replace(s, '^[a-z][a-z0-9+.-]*://', '');
  s := regexp_replace(s, '^[^/@]*@', '');
  s := split_part(split_part(split_part(split_part(s, '/', 1), '?', 1), '#', 1), ':', 1);
  s := regexp_replace(s, '\.+$', '');
  s := regexp_replace(s, '^www\d*\.', '');
  return case when s ~ '^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$' and char_length(s) <= 253 then s end;
end;
$$;

create table public.public_facts (
  subject text not null check (char_length(subject) between 3 and 255),
  kind text not null references public.public_fact_kinds (kind),
  -- Several facts of one kind per subject (a news item's URL, a job post's id); '' when there is one.
  fact_key text not null default '' check (char_length(fact_key) <= 200),
  value jsonb not null check (octet_length(value::text) <= 64000),
  -- sha256 of value::text (jsonb's text form is canonical: equal values, equal hashes).
  content_hash text not null check (content_hash ~ '^[a-f0-9]{64}$'),
  source text not null check (source ~ '^[a-z][a-z0-9_.-]{1,39}$'),
  evidence_url text check (evidence_url is null or (evidence_url ~ '^https?://' and char_length(evidence_url) <= 2000)),
  -- When this value was first seen (re-checks that find the same value go to public_fact_checks).
  observed_at timestamptz not null,
  confidence real check (confidence is null or confidence between 0 and 1),
  -- The intelligence engine's levels (docs/intelligence-reference.md, "Verification and confidence").
  verification text not null default 'verified' check (verification in ('verified', 'reported', 'estimated', 'inferred', 'unverified')),
  primary key (subject, kind, fact_key)
);
create index public_facts_kind_idx on public.public_facts (kind, observed_at);

-- 3. History ---------------------------------------------------------------------------

create table public.public_fact_history (
  subject text not null,
  kind text not null,
  fact_key text not null default '',
  content_hash text not null,
  value jsonb not null,
  source text not null,
  evidence_url text,
  observed_at timestamptz not null,
  confidence real,
  verification text not null,
  superseded_at timestamptz not null,
  primary key (subject, kind, fact_key, observed_at, content_hash)
);

-- 4. Checks ----------------------------------------------------------------------------

create table public.public_fact_checks (
  subject text not null check (char_length(subject) between 3 and 255),
  kind text not null references public.public_fact_kinds (kind),
  checked_at timestamptz not null,
  -- ok: checked (the value is in public_facts, or there is none to have); the others say why nothing was stored.
  outcome text not null default 'ok' check (outcome in ('ok', 'not_found', 'failed', 'blocked')),
  primary key (subject, kind)
);
create index public_fact_checks_due_idx on public.public_fact_checks (kind, checked_at);

-- 5. Writes ------------------------------------------------------------------------------

-- Upsert-if-changed. Returns 'new', 'changed', 'same' (nothing written to the fact) or 'older'
-- (a different value observed before the current one: kept in history only, so a slow Mac's late
-- result never overwrites a newer one).
create function public.fact_record(
  p_subject text,
  p_kind text,
  p_value jsonb,
  p_source text,
  p_evidence_url text default null,
  p_observed_at timestamptz default now(),
  p_confidence real default null,
  p_verification text default 'verified',
  p_fact_key text default ''
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  s text := public.fact_subject(p_subject);
  h text;
  cur public.public_facts;
  k text := coalesce(p_fact_key, '');
begin
  if s is null then
    raise exception 'Not a fact subject: %', left(coalesce(p_subject, ''), 80) using errcode = '22023';
  end if;
  if p_value is null then
    raise exception 'A fact needs a value.' using errcode = '22023';
  end if;
  h := encode(sha256(convert_to(p_value::text, 'UTF8')), 'hex');
  select * into cur from public.public_facts f where f.subject = s and f.kind = p_kind and f.fact_key = k for update;
  if not found then
    insert into public.public_facts (subject, kind, fact_key, value, content_hash, source, evidence_url, observed_at, confidence, verification)
    values (s, p_kind, k, p_value, h, p_source, p_evidence_url, p_observed_at, p_confidence, coalesce(p_verification, 'verified'));
    return 'new';
  end if;
  if cur.content_hash = h then
    perform public.fact_touch(array[s], array[p_kind], null, p_observed_at);
    return 'same';
  end if;
  if p_observed_at < cur.observed_at then
    insert into public.public_fact_history (subject, kind, fact_key, content_hash, value, source, evidence_url, observed_at, confidence, verification, superseded_at)
    values (s, p_kind, k, h, p_value, p_source, p_evidence_url, p_observed_at, p_confidence, coalesce(p_verification, 'verified'), cur.observed_at)
    on conflict do nothing;
    return 'older';
  end if;
  insert into public.public_fact_history (subject, kind, fact_key, content_hash, value, source, evidence_url, observed_at, confidence, verification, superseded_at)
  values (cur.subject, cur.kind, cur.fact_key, cur.content_hash, cur.value, cur.source, cur.evidence_url, cur.observed_at, cur.confidence, cur.verification, p_observed_at)
  on conflict do nothing;
  update public.public_facts f
     set value = p_value, content_hash = h, source = p_source, evidence_url = p_evidence_url, observed_at = p_observed_at,
         confidence = p_confidence, verification = coalesce(p_verification, 'verified')
   where f.subject = s and f.kind = p_kind and f.fact_key = k;
  return 'changed';
end;
$$;

-- The batched last-checked touch: parallel arrays of subjects and kinds (and optional outcomes).
-- A stamp moves only when it is older than an eighth of the kind's maximum age (at most a day),
-- or the outcome changed, so re-checking adds little to sync. Returns the rows written.
create function public.fact_touch(p_subjects text[], p_kinds text[], p_outcomes text[] default null, p_at timestamptz default now())
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if coalesce(cardinality(p_subjects), 0) <> coalesce(cardinality(p_kinds), 0)
     or (p_outcomes is not null and cardinality(p_outcomes) <> cardinality(p_subjects)) then
    raise exception 'fact_touch needs one kind (and outcome) per subject.' using errcode = '22023';
  end if;
  with input as (
    select distinct on (public.fact_subject(x.subject), x.kind) public.fact_subject(x.subject) as subject, x.kind, coalesce(x.outcome, 'ok') as outcome
    from unnest(p_subjects, p_kinds, coalesce(p_outcomes, array_fill(null::text, array[cardinality(p_subjects)]))) as x(subject, kind, outcome)
    where public.fact_subject(x.subject) is not null
    order by public.fact_subject(x.subject), x.kind, x.outcome
  ),
  wanted as (
    select i.subject, i.kind, i.outcome
    from input i
    join public.public_fact_kinds k on k.kind = i.kind
    left join public.public_fact_checks c on c.subject = i.subject and c.kind = i.kind
    -- A fact's own observed_at counts as a check: re-checking a value stored a moment ago writes nothing.
    left join lateral (select max(f.observed_at) as at from public.public_facts f where f.subject = i.subject and f.kind = i.kind) f on true
    where coalesce(c.outcome, 'ok') <> i.outcome
       or coalesce(greatest(c.checked_at, f.at), '-infinity'::timestamptz) < p_at - least(k.max_age / 8, interval '1 day')
  ),
  written as (
    insert into public.public_fact_checks (subject, kind, checked_at, outcome)
    select subject, kind, p_at, outcome from wanted
    on conflict (subject, kind) do update set checked_at = greatest(public_fact_checks.checked_at, excluded.checked_at), outcome = excluded.outcome
    returning 1
  )
  select count(*)::integer into n from written;
  return n;
end;
$$;

-- 6. Reads ---------------------------------------------------------------------------------

-- When each (subject, kind) was last checked, and whether it is due by the policy.
create view public.public_fact_staleness with (security_invoker = true) as
select x.subject, x.kind, x.last_checked, k.max_age, x.last_checked + k.max_age as due_at,
       x.last_checked + k.max_age <= now() as stale, k.paid, k.on_demand_only
from (
  select a.subject, a.kind, max(a.at) as last_checked
  from (
    select f.subject, f.kind, f.observed_at as at from public.public_facts f
    union all
    select c.subject, c.kind, c.checked_at from public.public_fact_checks c
  ) a
  group by a.subject, a.kind
) x
join public.public_fact_kinds k on k.kind = x.kind;

-- Stale subjects of one kind, the longest overdue first, for the scheduler. Empty for
-- on-demand-only (paid) kinds: those are never refreshed on a schedule.
create function public.fact_staleness(p_kind text, p_limit integer default 500)
returns table (subject text, last_checked timestamptz, due_at timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select s.subject, s.last_checked, s.due_at
  from public.public_fact_staleness s
  where s.kind = p_kind and s.stale and not s.on_demand_only
  order by s.due_at
  limit greatest(1, least(coalesce(p_limit, 500), 10000));
$$;

-- Which of these subjects need fetching for a kind: never checked, or stale. The cache check before
-- any fetch (and before any paid call). Scheduled callers leave p_on_demand false, which answers
-- nothing for on-demand-only kinds; a person's request passes true.
create function public.fact_due(p_kind text, p_subjects text[], p_on_demand boolean default false)
returns table (subject text)
language sql stable security invoker set search_path = ''
as $$
  with k as (select * from public.public_fact_kinds where kind = p_kind),
  s as (select distinct public.fact_subject(x) as subject from unnest(p_subjects) as x where public.fact_subject(x) is not null),
  last as (
    select s.subject,
      greatest(
        (select max(f.observed_at) from public.public_facts f where f.subject = s.subject and f.kind = p_kind),
        (select c.checked_at from public.public_fact_checks c where c.subject = s.subject and c.kind = p_kind)
      ) as at
    from s
  )
  select last.subject from last, k
  where (p_on_demand or not k.on_demand_only)
    and (last.at is null or last.at + k.max_age <= now())
  order by last.subject;
$$;

-- Every current fact about one subject (optionally only some kinds), with when it was last checked
-- and whether it is stale.
create function public.facts_for(p_subject text, p_kinds text[] default null)
returns table (subject text, kind text, fact_key text, value jsonb, content_hash text, source text, evidence_url text,
               observed_at timestamptz, last_checked timestamptz, confidence real, verification text, stale boolean)
language sql stable security invoker set search_path = ''
as $$
  select f.subject, f.kind, f.fact_key, f.value, f.content_hash, f.source, f.evidence_url, f.observed_at,
         greatest(f.observed_at, c.checked_at) as last_checked, f.confidence, f.verification,
         greatest(f.observed_at, c.checked_at) + k.max_age <= now() as stale
  from public.public_facts f
  join public.public_fact_kinds k on k.kind = f.kind
  left join public.public_fact_checks c on c.subject = f.subject and c.kind = f.kind
  where f.subject = public.fact_subject(p_subject) and (p_kinds is null or f.kind = any (p_kinds))
  order by f.kind, f.fact_key;
$$;

-- Privileges --------------------------------------------------------------------------------------

alter table public.public_fact_kinds enable row level security;
alter table public.public_facts enable row level security;
alter table public.public_fact_history enable row level security;
alter table public.public_fact_checks enable row level security;
create policy public_fact_kinds_select on public.public_fact_kinds for select to authenticated using (true);
create policy public_facts_select on public.public_facts for select to authenticated using (true);
create policy public_fact_history_select on public.public_fact_history for select to authenticated using (true);
create policy public_fact_checks_select on public.public_fact_checks for select to authenticated using (true);

revoke all on public.public_fact_kinds, public.public_facts, public.public_fact_history, public.public_fact_checks, public.public_fact_staleness from anon, authenticated;
grant select on public.public_fact_kinds, public.public_facts, public.public_fact_history, public.public_fact_checks, public.public_fact_staleness to authenticated;
grant all on public.public_fact_kinds, public.public_facts, public.public_fact_history, public.public_fact_checks to service_role;
grant select on public.public_fact_staleness to service_role;

revoke all on function public.fact_record(text, text, jsonb, text, text, timestamptz, real, text, text), public.fact_touch(text[], text[], text[], timestamptz)
  from public, anon, authenticated;
grant execute on function public.fact_record(text, text, jsonb, text, text, timestamptz, real, text, text), public.fact_touch(text[], text[], text[], timestamptz) to service_role;
-- The read functions are for the worker and the engine (service role) until a page needs them; people read the tables.
revoke all on function public.fact_subject(text), public.fact_staleness(text, integer), public.fact_due(text, text[], boolean), public.facts_for(text, text[]) from public, anon, authenticated;
grant execute on function public.fact_subject(text), public.fact_staleness(text, integer), public.fact_due(text, text[], boolean), public.facts_for(text, text[]) to service_role;
