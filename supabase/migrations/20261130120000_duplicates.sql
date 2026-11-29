-- Gap 6: find and merge duplicate companies and people.
--
-- * normalize_domain() turns "https://WWW.Acme.com/about" into "acme.com". A trigger
--   applies it to every company saved (by hand, from the map search, an import, the
--   API or the worker), so www.acme.com and acme.com collide on the existing unique
--   (workspace_id, domain) index. Existing rows are normalised where that is free.
-- * duplicate_companies() and duplicate_contacts() return groups of likely
--   duplicates with the reasons and a confidence, leaving out pairs someone marked
--   as "not duplicates" (duplicate_dismissals, via dismiss_duplicates()).
-- * merge_companies() and merge_contacts() fold rows into a keeper in one
--   transaction: every referencing row moves, empty fields are filled (never
--   overwritten), provenance is merged, consent is never raised, the others are
--   deleted and the merge is written to the activity feed and the audit log. Ids
--   that are already gone are skipped, so a retried merge is harmless.

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------
-- 1. Keys for comparing
-- ---------------------------------------------------------------------------

-- The host of a website or domain: lowercase, no scheme, path, port or leading
-- "www.". Null when what's left doesn't look like a domain.
create function public.normalize_domain(v text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select case when t.h ~ '^[a-z0-9.-]+\.[a-z]{2,}$' and t.h !~ '\.\.' and t.h !~ '^[.-]' then t.h end
  from (
    select regexp_replace(rtrim(regexp_replace(regexp_replace(regexp_replace(
      lower(btrim(v)),
      '^[a-z][a-z0-9+.-]*://', ''),   -- scheme
      '^[^/?#]*@', ''),               -- user@ in front of the host
      '[/?#:].*$', ''),               -- path, query, fragment, port
      '.'),                           -- a trailing dot
      '^(www[0-9]*\.)+', '') as h     -- www., www2.
  ) t
$$;

-- The registrable part of a domain, so uk.acme.com and shop.acme.com meet at
-- acme.com (and shop.acme.co.uk at acme.co.uk). Sites on shared hosts
-- (someone.wixsite.com) are different businesses, so those keep the full host.
create function public.domain_root(d text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select case
    when d is null then null
    when cardinality(s.l) <= 2 then d
    when s.l[cardinality(s.l)] ~ '^[a-z]{2}$'
      and s.l[cardinality(s.l) - 1] in ('co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ltd', 'plc', 'me', 'sch', 'nhs', 'or', 'ne', 'gob', 'nom')
      then case when array_to_string(s.l[cardinality(s.l) - 2:], '.') in ('wix.co.uk') then d
        else array_to_string(s.l[cardinality(s.l) - 2:], '.') end
    when array_to_string(s.l[cardinality(s.l) - 1:], '.') in (
      'wixsite.com', 'myshopify.com', 'blogspot.com', 'wordpress.com', 'squarespace.com', 'business.site',
      'square.site', 'godaddysites.com', 'weebly.com', 'webflow.io', 'github.io', 'netlify.app', 'vercel.app',
      'herokuapp.com', 'carrd.co', 'jimdosite.com', 'site123.me', 'webnode.page', 'ueniweb.com',
      'mystrikingly.com', 'tumblr.com', 'substack.com', 'notion.site', 'pages.dev', 'azurewebsites.net',
      'framer.website', 'google.com', 'facebook.com', 'linktr.ee', 'wix.com', 'shopify.com', 'square.com')
      then d
    else array_to_string(s.l[cardinality(s.l) - 1:], '.')
  end
  from (select string_to_array(d, '.') as l) s
$$;

-- A company name without case, punctuation or legal suffixes: "The Acme Co. Ltd" -> "acme".
create function public.company_name_key(n text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select nullif(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    lower(coalesce(n, '')),
    '&', ' and ', 'g'),
    '[^[:alnum:]]+', ' ', 'g'),
    '(^| )(the|ltd|limited|inc|incorporated|llc|llp|lp|plc|corp|corporation|co|company|gmbh|ag|sa|sas|sarl|srl|bv|nv|pty|pte|oy|ab|kg)(?= |$)', ' ', 'g'),
    ' +', ' ', 'g')), '')
$$;

-- The last nine digits of a phone number with at least seven, so +44 20 7946 0000
-- and 020 7946 0000 match.
create function public.phone_key(p text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select case when char_length(d) >= 7 then right(d, 9) end
  from (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') as d) s
$$;

-- "https://uk.linkedin.com/in/Jane-Doe/?x=1" -> "in/jane-doe".
create function public.linkedin_key(u text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select 'in/' || m from (select substring(lower(btrim(u)) from 'linkedin\.com/in/([^/?#]+)') as m) s where m is not null
$$;

-- A person's name for comparing: the full name, or first and last.
create function public.person_name_key(full_name text, first_name text, last_name text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select case when char_length(k) >= 3 then k end
  from (select lower(regexp_replace(btrim(coalesce(nullif(btrim(full_name), ''),
    concat_ws(' ', nullif(btrim(first_name), ''), nullif(btrim(last_name), '')))), '\s+', ' ', 'g')) as k) s
$$;

create index companies_name_key_trgm on public.companies
  using gin (public.company_name_key(name) extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 2. Prevention: one spelling of each domain
-- ---------------------------------------------------------------------------

create function public.companies_normalize_domain()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.domain is not null then
    new.domain := coalesce(public.normalize_domain(new.domain), new.domain);
  end if;
  return new;
end;
$$;

-- Existing rows first, one per normalised domain (an already-clean row wins). The
-- rest stay as they are and show up as duplicates to merge.
with ranked as (
  select c.id, public.normalize_domain(c.domain) as nd,
    row_number() over (
      partition by c.workspace_id, public.normalize_domain(c.domain)
      order by (c.domain = public.normalize_domain(c.domain)) desc, c.created_at, c.id
    ) as rn
  from public.companies c
  where c.domain is not null and public.normalize_domain(c.domain) is not null
)
update public.companies c set domain = r.nd
from ranked r
where c.id = r.id and r.rn = 1 and c.domain <> r.nd
  and not exists (select 1 from public.companies x where x.workspace_id = c.workspace_id and x.domain = r.nd);

create trigger a_companies_normalize_domain before insert or update of domain on public.companies
  for each row execute function public.companies_normalize_domain();

-- ---------------------------------------------------------------------------
-- 3. "Not duplicates"
-- ---------------------------------------------------------------------------

-- One row per pair someone said are different (a < b), so the pair stays apart
-- even when a new duplicate joins one of them.
create table public.duplicate_dismissals (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('companies', 'people')),
  a uuid not null,
  b uuid not null,
  dismissed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, kind, a, b),
  check (a < b)
);
alter table public.duplicate_dismissals enable row level security;
revoke all on table public.duplicate_dismissals from anon, authenticated;
grant select on table public.duplicate_dismissals to authenticated;
grant all on table public.duplicate_dismissals to service_role;
create policy duplicate_dismissals_read on public.duplicate_dismissals
  for select to authenticated using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- 4. Finding
-- ---------------------------------------------------------------------------

-- Joins pairs [{a, b, r (reason), c (confidence)}] into groups: everyone connected
-- by a pair is one group.
create function public.duplicate_cluster(pairs jsonb)
returns table (members uuid[], reasons text[], confidence numeric)
language sql stable set search_path = ''
as $$
  with recursive p as (
    select (x ->> 'a')::uuid as a, (x ->> 'b')::uuid as b, x ->> 'r' as reason, (x ->> 'c')::numeric as conf
    from jsonb_array_elements(coalesce(pairs, '[]')) x
  ),
  e as (select p.a, p.b from p union select p.b, p.a from p),
  walk (node, root) as (
    select e.a, e.a from e
    union
    select e.b, w.root from walk w join e on e.a = w.node
  ),
  comp as (select w.node, min(w.root::text) as cid from walk w group by w.node),
  info as (
    select c.cid, array_agg(distinct p.reason order by p.reason) as reasons, max(p.conf) as conf
    from p join comp c on c.node = p.a
    group by c.cid
  )
  select array_agg(c.node order by c.node), i.reasons, i.conf
  from comp c join info i on i.cid = c.cid
  group by c.cid, i.reasons, i.conf
$$;

-- Companies that look like the same business: the same website (after
-- normalising, or the same registrable domain), the same phone number, or a very
-- similar name in the same place (or where one has no location). Keys shared by
-- many companies (a booking platform's phone number) are ignored.
create function public.duplicate_companies(ws uuid, max_groups integer default 50)
returns table (members uuid[], reasons text[], confidence numeric)
language plpgsql stable security definer
set search_path = '' set pg_trgm.similarity_threshold = 0.6
as $$
declare
  v_pairs jsonb;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = '42501';
  end if;
  with c as materialized (
    select x.id, x.domain, public.domain_root(x.domain) as droot, public.phone_key(x.phone) as ph,
      public.company_name_key(x.name) as nk,
      nullif(lower(btrim(x.city)), '') as city,
      nullif(upper(regexp_replace(coalesce(x.postcode, ''), '\s', '', 'g')), '') as pc
    from public.companies x
    where x.workspace_id = ws
  ),
  by_domain as (
    select a.id as a, b.id as b, 'Same website'::text as reason,
      (case when a.domain = b.domain then 0.97 else 0.9 end)::numeric as conf
    from c a join c b on b.droot = a.droot and a.id < b.id
    where a.droot in (select c2.droot from c c2 where c2.droot is not null group by c2.droot having count(*) <= 10)
  ),
  by_phone as (
    select a.id, b.id, 'Same phone number'::text, 0.85::numeric
    from c a join c b on b.ph = a.ph and a.id < b.id
    where a.ph in (select c2.ph from c c2 where c2.ph is not null group by c2.ph having count(*) <= 5)
  ),
  by_name as (
    select a.id, b.id,
      (case when a.nk = b.nk then 'Same name' else 'Similar name' end)::text,
      round(0.45 + 0.5 * extensions.similarity(a.nk, b.nk)::numeric, 2)
    from c a
    join public.companies bx
      on bx.workspace_id = ws and public.company_name_key(bx.name) operator(extensions.%) a.nk and bx.id > a.id
    join c b on b.id = bx.id
    where a.nk is not null
      and extensions.similarity(a.nk, b.nk) >= 0.6
      and case
        when a.pc is not null and b.pc is not null then a.pc = b.pc
        when a.city is not null and b.city is not null then a.city = b.city
        else true
      end
      and (a.droot is null or b.droot is null or a.droot = b.droot)
  ),
  pairs as (
    select p.a, p.b, p.reason, p.conf
    from (select * from by_domain union all select * from by_phone union all select * from by_name) p
    where not exists (
      select 1 from public.duplicate_dismissals d
      where d.workspace_id = ws and d.kind = 'companies' and d.a = p.a and d.b = p.b
    )
    order by p.conf desc, p.a, p.b
    limit 5000
  )
  select jsonb_agg(jsonb_build_object('a', p.a, 'b', p.b, 'r', p.reason, 'c', p.conf)) into v_pairs from pairs p;

  return query
    select g.members[1:20], g.reasons, g.confidence
    from public.duplicate_cluster(v_pairs) g
    order by g.confidence desc, cardinality(g.members) desc, g.members[1]
    limit greatest(1, least(coalesce(max_groups, 50), 200));
end;
$$;

-- People who look like the same person: the same email address, the same
-- LinkedIn profile, or the same name at the same company.
create function public.duplicate_contacts(ws uuid, max_groups integer default 50)
returns table (members uuid[], reasons text[], confidence numeric)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_pairs jsonb;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = '42501';
  end if;
  with c as materialized (
    select x.id, nullif(lower(btrim(x.email)), '') as em, public.linkedin_key(x.linkedin_url) as li,
      public.person_name_key(x.full_name, x.first_name, x.last_name) as nm, x.company_id
    from public.contacts x
    where x.workspace_id = ws
  ),
  by_email as (
    select a.id as a, b.id as b, 'Same email'::text as reason, 0.99::numeric as conf
    from c a join c b on b.em = a.em and a.id < b.id
    where a.em in (select c2.em from c c2 where c2.em is not null group by c2.em having count(*) <= 10)
  ),
  by_linkedin as (
    select a.id, b.id, 'Same LinkedIn profile'::text, 0.95::numeric
    from c a join c b on b.li = a.li and a.id < b.id
    where a.li in (select c2.li from c c2 where c2.li is not null group by c2.li having count(*) <= 10)
  ),
  by_name as (
    select a.id, b.id, 'Same name at the same company'::text, 0.8::numeric
    from c a join c b on b.nm = a.nm and b.company_id = a.company_id and a.id < b.id
    where a.nm is not null and a.company_id is not null
  ),
  pairs as (
    select p.a, p.b, p.reason, p.conf
    from (select * from by_email union all select * from by_linkedin union all select * from by_name) p
    where not exists (
      select 1 from public.duplicate_dismissals d
      where d.workspace_id = ws and d.kind = 'people' and d.a = p.a and d.b = p.b
    )
    order by p.conf desc, p.a, p.b
    limit 5000
  )
  select jsonb_agg(jsonb_build_object('a', p.a, 'b', p.b, 'r', p.reason, 'c', p.conf)) into v_pairs from pairs p;

  return query
    select g.members[1:20], g.reasons, g.confidence
    from public.duplicate_cluster(v_pairs) g
    order by g.confidence desc, cardinality(g.members) desc, g.members[1]
    limit greatest(1, least(coalesce(max_groups, 50), 200));
end;
$$;

-- "These aren't duplicates": remembers every pair in the group.
create function public.dismiss_duplicates(ws uuid, kind text, ids uuid[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[] := array(select distinct x from unnest(ids) x where x is not null);
  v_found integer;
  n integer;
begin
  if not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = '42501';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can change leads.' using errcode = '42501';
  end if;
  if kind is null or kind not in ('companies', 'people') then
    raise exception 'Choose companies or people.' using errcode = '22023';
  end if;
  if cardinality(v_ids) < 2 or cardinality(v_ids) > 50 then
    raise exception 'Choose between 2 and 50 records.' using errcode = '22023';
  end if;
  if kind = 'companies' then
    select count(*) into v_found from public.companies c where c.id = any (v_ids) and c.workspace_id = ws;
  else
    select count(*) into v_found from public.contacts c where c.id = any (v_ids) and c.workspace_id = ws;
  end if;
  if v_found <> cardinality(v_ids) then
    raise exception 'Some of those records aren''t in this workspace.' using errcode = '42501';
  end if;
  insert into public.duplicate_dismissals (workspace_id, kind, a, b, dismissed_by)
  select ws, kind, x, y, (select auth.uid())
  from unnest(v_ids) x, unnest(v_ids) y
  where x < y
  on conflict do nothing;
  get diagnostics n = row_count;
  perform public.write_audit(ws, 'duplicates.dismissed', kind, null, jsonb_build_object('ids', to_jsonb(v_ids)));
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Merging
-- ---------------------------------------------------------------------------

-- Unions two jsonb arrays, keeping the first's order and dropping repeats.
create function public.jsonb_array_union(a jsonb, b jsonb)
returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_agg(x.e order by x.pos), '[]')
  from (
    select y.e, min(y.pos) as pos
    from (
      select e, ord as pos from jsonb_array_elements(case when jsonb_typeof(a) = 'array' then a else '[]' end) with ordinality as t(e, ord)
      union all
      select e, 1000000 + ord from jsonb_array_elements(case when jsonb_typeof(b) = 'array' then b else '[]' end) with ordinality as t(e, ord)
    ) y
    group by y.e
  ) x
$$;

-- Folds `others` into `keep`. Returns how many companies were merged in (0 when
-- they are already gone, so a retry does nothing).
create function public.merge_companies(keep uuid, others uuid[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
  k public.companies;
  ids uuid[];
  v_rows public.companies[];
  o public.companies;
  v_enrichment jsonb;
  v_socials jsonb;
  v_tech jsonb;
  v_notes text;
  v_merged jsonb := '[]';
begin
  if keep is null or others is null or cardinality(others) = 0 then
    raise exception 'Choose the company to keep and the ones to merge into it.' using errcode = '22023';
  end if;
  if cardinality(others) > 50 then
    raise exception 'Merge at most 50 companies at a time.' using errcode = '22023';
  end if;
  select c.workspace_id into ws from public.companies c where c.id = keep;
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can merge companies.' using errcode = '42501';
  end if;
  if exists (select 1 from public.companies c where c.id = any (others) and c.workspace_id <> ws) then
    raise exception 'Those companies aren''t all in this workspace.' using errcode = '42501';
  end if;
  -- Lock every row in one order, so two merges of the same companies queue up.
  perform 1 from public.companies c where c.id = keep or c.id = any (others) order by c.id for update;
  select * into k from public.companies where id = keep;
  if k.id is null then
    raise exception 'Company not found.' using errcode = 'P0002';
  end if;
  -- Oldest first: earlier records fill empty fields first.
  select coalesce(array_agg(c.id order by c.created_at, c.id), '{}'), coalesce(array_agg(c order by c.created_at, c.id), '{}')
  into ids, v_rows
  from public.companies c
  where c.id = any (others) and c.id <> keep and c.workspace_id = ws;
  if cardinality(ids) = 0 then
    return 0;
  end if;

  -- What the keeper will look like: its own values, gaps filled from the others.
  v_enrichment := coalesce(k.enrichment, '{}');
  v_socials := k.socials;
  v_tech := k.tech;
  v_notes := nullif(btrim(k.notes), '');
  foreach o in array v_rows loop
    k.domain := coalesce(k.domain, o.domain);
    k.website := coalesce(k.website, o.website);
    k.phone := coalesce(k.phone, o.phone);
    k.email := coalesce(k.email, o.email);
    k.address := coalesce(k.address, o.address);
    k.city := coalesce(k.city, o.city);
    k.postcode := coalesce(k.postcode, o.postcode);
    k.country := coalesce(k.country, o.country);
    k.category := coalesce(k.category, o.category);
    if (k.lat is null or k.lon is null) and o.lat is not null and o.lon is not null then
      k.lat := o.lat;
      k.lon := o.lon;
    end if;
    if k.fit_score is null and o.fit_score is not null then
      k.fit_score := o.fit_score;
      k.score_reasons := o.score_reasons;
      k.scored_at := o.scored_at;
    end if;
    k.email_pattern := coalesce(k.email_pattern, o.email_pattern);
    k.enriched_at := greatest(k.enriched_at, o.enriched_at);
    -- Provenance: the keeper's says where its values came from; a filled gap brings the other's.
    v_enrichment := (case when jsonb_typeof(o.enrichment) = 'object' then o.enrichment else '{}' end) || v_enrichment;
    v_socials := public.jsonb_array_union(v_socials, o.socials);
    v_tech := public.jsonb_array_union(v_tech, o.tech);
    if nullif(btrim(o.notes), '') is not null and v_notes is distinct from btrim(o.notes)
       and position(btrim(o.notes) in coalesce(v_notes, '')) = 0 then
      v_notes := concat_ws(E'\n\n', v_notes, btrim(o.notes));
    end if;
    v_merged := v_merged || jsonb_build_object('id', o.id, 'name', o.name, 'domain', o.domain, 'source', o.source, 'created_at', o.created_at);
  end loop;

  -- Everything that points at the others now points at the keeper.
  update public.contacts set company_id = keep, updated_at = now() where company_id = any (ids);
  update public.deals set company_id = keep where company_id = any (ids);
  update public.activities set company_id = keep where company_id = any (ids);
  update public.enrichment_runs set company_id = keep where company_id = any (ids);
  update public.enrichment_log set company_id = keep where company_id = any (ids);
  update public.outreach_items set company_id = keep where company_id = any (ids);
  -- A list that holds both keeps one entry: the keeper's, else the first other's.
  -- The rest go with the deleted companies.
  update public.lead_list_members m set company_id = keep
  where m.company_id = any (ids)
    and not exists (
      select 1 from public.lead_list_members x
      where x.list_id = m.list_id and (x.company_id = keep or (x.company_id = any (ids) and x.company_id < m.company_id))
    );
  delete from public.duplicate_dismissals d
  where d.workspace_id = ws and d.kind = 'companies' and (d.a = any (ids) or d.b = any (ids));

  delete from public.companies where id = any (ids);

  update public.companies set
    domain = k.domain, website = k.website, phone = k.phone, email = k.email, address = k.address,
    city = k.city, postcode = k.postcode, country = k.country, category = k.category, lat = k.lat, lon = k.lon,
    fit_score = k.fit_score, score_reasons = k.score_reasons, scored_at = k.scored_at,
    email_pattern = k.email_pattern, enriched_at = k.enriched_at,
    enrichment = v_enrichment, socials = v_socials, tech = v_tech, notes = v_notes,
    source = k.source || jsonb_build_object('merged', coalesce(case when jsonb_typeof(k.source -> 'merged') = 'array' then k.source -> 'merged' end, '[]') || v_merged),
    updated_at = now()
  where id = keep;

  insert into public.activities (workspace_id, company_id, kind, title, details, actor_id)
  values (ws, keep, 'merged',
    'Merged ' || cardinality(ids) || case when cardinality(ids) = 1 then ' duplicate' else ' duplicates' end || ' into this company',
    jsonb_build_object('merged', v_merged), (select auth.uid()));
  perform public.write_audit(ws, 'company.merged', 'company', keep::text, jsonb_build_object('merged', to_jsonb(ids)));
  return cardinality(ids);
end;
$$;

-- Folds `others` into `keep`. Consent is never raised: the keeper keeps its own
-- consent, gains everyone's consent evidence, and is unsubscribed if any of them
-- unsubscribed. The email status that goes with the kept address is the most
-- conclusive one (valid or invalid over risky over unverified; the latest check
-- breaks ties). Returns how many people were merged in.
create function public.merge_contacts(keep uuid, others uuid[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid;
  k public.contacts;
  ids uuid[];
  v_rows public.contacts[];
  o public.contacts;
  best public.contacts;
  was_unsubscribed boolean;
  v_unsub timestamptz;
  v_enrichment jsonb;
  v_merged jsonb := '[]';
begin
  if keep is null or others is null or cardinality(others) = 0 then
    raise exception 'Choose the person to keep and the ones to merge into them.' using errcode = '22023';
  end if;
  if cardinality(others) > 50 then
    raise exception 'Merge at most 50 people at a time.' using errcode = '22023';
  end if;
  select c.workspace_id into ws from public.contacts c where c.id = keep;
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Person not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(ws) then
    raise exception 'Only owners and editors can merge people.' using errcode = '42501';
  end if;
  if exists (select 1 from public.contacts c where c.id = any (others) and c.workspace_id <> ws) then
    raise exception 'Those people aren''t all in this workspace.' using errcode = '42501';
  end if;
  perform 1 from public.contacts c where c.id = keep or c.id = any (others) order by c.id for update;
  select * into k from public.contacts where id = keep;
  if k.id is null then
    raise exception 'Person not found.' using errcode = 'P0002';
  end if;
  select coalesce(array_agg(c.id order by c.created_at, c.id), '{}'), coalesce(array_agg(c order by c.created_at, c.id), '{}')
  into ids, v_rows
  from public.contacts c
  where c.id = any (others) and c.id <> keep and c.workspace_id = ws;
  if cardinality(ids) = 0 then
    return 0;
  end if;

  was_unsubscribed := k.unsubscribed_at is not null;
  v_unsub := k.unsubscribed_at;
  v_enrichment := coalesce(k.enrichment, '{}');
  foreach o in array v_rows loop
    k.company_id := coalesce(k.company_id, o.company_id);
    k.full_name := coalesce(nullif(btrim(k.full_name), ''), o.full_name);
    k.first_name := coalesce(k.first_name, o.first_name);
    k.last_name := coalesce(k.last_name, o.last_name);
    k.email := coalesce(k.email, o.email);
    k.phone := coalesce(k.phone, o.phone);
    k.role := coalesce(k.role, o.role);
    k.seniority := coalesce(k.seniority, o.seniority);
    k.linkedin_url := coalesce(k.linkedin_url, o.linkedin_url);
    if k.lead_score is null and o.lead_score is not null then
      k.lead_score := o.lead_score;
      k.score_reasons := o.score_reasons;
    end if;
    if k.outreach_status is null and o.outreach_status is not null then
      k.outreach_status := o.outreach_status;
      k.outreach_at := o.outreach_at;
    end if;
    if not was_unsubscribed and o.unsubscribed_at is not null then
      v_unsub := least(coalesce(v_unsub, o.unsubscribed_at), o.unsubscribed_at);
    end if;
    v_enrichment := (case when jsonb_typeof(o.enrichment) = 'object' then o.enrichment else '{}' end) || v_enrichment;
    v_merged := v_merged || jsonb_build_object('id', o.id, 'name', o.full_name, 'email', o.email, 'source', o.source,
      'consent', o.consent, 'created_at', o.created_at);
  end loop;

  -- The most conclusive check of the address the keeper ends up with.
  if k.email is not null then
    select x.* into best
    from unnest(array[k] || v_rows) x
    where lower(btrim(x.email)) = lower(btrim(k.email))
    order by case x.email_status when 'valid' then 3 when 'invalid' then 3 when 'risky' then 2 when 'unverified' then 1 else 0 end desc,
      x.email_checked_at desc nulls last, (x.id = k.id) desc
    limit 1;
    k.email_status := best.email_status;
    k.email_check := best.email_check;
    k.email_checked_at := best.email_checked_at;
  end if;

  -- Everything that points at the others now points at the keeper.
  update public.activities set contact_id = keep where contact_id = any (ids);
  update public.contact_consents set contact_id = keep where contact_id = any (ids);
  update public.deals set contact_id = keep where contact_id = any (ids);
  update public.enrichment_runs set contact_id = keep where contact_id = any (ids);
  update public.enrichment_log set contact_id = keep where contact_id = any (ids);
  update public.feedback set contact_id = keep where contact_id = any (ids);
  update public.message_receipts set contact_id = keep where contact_id = any (ids);
  update public.page_submissions set contact_id = keep where contact_id = any (ids);
  -- One enrollment per journey and one item per outreach batch: the keeper's, else
  -- the first other's. The rest go with the deleted people.
  update public.journey_enrollments j set contact_id = keep
  where j.contact_id = any (ids)
    and not exists (
      select 1 from public.journey_enrollments x
      where x.journey_id = j.journey_id and (x.contact_id = keep or (x.contact_id = any (ids) and x.contact_id < j.contact_id))
    );
  update public.outreach_items i set contact_id = keep
  where i.contact_id = any (ids)
    and not exists (
      select 1 from public.outreach_items x
      where x.batch_id = i.batch_id and (x.contact_id = keep or (x.contact_id = any (ids) and x.contact_id < i.contact_id))
    );
  delete from public.duplicate_dismissals d
  where d.workspace_id = ws and d.kind = 'people' and (d.a = any (ids) or d.b = any (ids));

  delete from public.contacts where id = any (ids);

  update public.contacts set
    company_id = k.company_id, full_name = k.full_name, first_name = k.first_name, last_name = k.last_name,
    email = k.email, email_status = k.email_status, email_check = k.email_check, email_checked_at = k.email_checked_at,
    phone = k.phone, role = k.role, seniority = k.seniority, linkedin_url = k.linkedin_url,
    lead_score = k.lead_score, score_reasons = k.score_reasons,
    outreach_status = k.outreach_status, outreach_at = k.outreach_at,
    unsubscribed_at = v_unsub,
    enrichment = v_enrichment,
    source = k.source || jsonb_build_object('merged', coalesce(case when jsonb_typeof(k.source -> 'merged') = 'array' then k.source -> 'merged' end, '[]') || v_merged),
    updated_at = now()
  where id = keep;

  if not was_unsubscribed and v_unsub is not null then
    update public.journey_enrollments set state = 'unsubscribed', state_reason = 'Unsubscribed.', next_send_at = null
    where contact_id = keep and state = 'active';
  end if;

  insert into public.activities (workspace_id, contact_id, company_id, kind, title, details, actor_id)
  values (ws, keep, k.company_id, 'merged',
    'Merged ' || cardinality(ids) || case when cardinality(ids) = 1 then ' duplicate' else ' duplicates' end || ' into this person',
    jsonb_build_object('merged', v_merged), (select auth.uid()));
  perform public.write_audit(ws, 'contact.merged', 'contact', keep::text, jsonb_build_object('merged', to_jsonb(ids)));
  return cardinality(ids);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Access
-- ---------------------------------------------------------------------------

revoke all on function
  public.normalize_domain(text), public.domain_root(text), public.company_name_key(text), public.phone_key(text),
  public.linkedin_key(text), public.person_name_key(text, text, text), public.companies_normalize_domain(),
  public.duplicate_cluster(jsonb), public.duplicate_companies(uuid, integer), public.duplicate_contacts(uuid, integer),
  public.dismiss_duplicates(uuid, text, uuid[]), public.jsonb_array_union(jsonb, jsonb),
  public.merge_companies(uuid, uuid[]), public.merge_contacts(uuid, uuid[])
from public, anon, authenticated;

grant execute on function
  public.duplicate_companies(uuid, integer), public.duplicate_contacts(uuid, integer),
  public.dismiss_duplicates(uuid, text, uuid[]),
  public.merge_companies(uuid, uuid[]), public.merge_contacts(uuid, uuid[])
to authenticated, service_role;
-- Saving a company evaluates these (the domain trigger, the name index), and
-- import_leads() runs as the caller.
grant execute on function public.normalize_domain(text), public.company_name_key(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. The add and import paths normalise domains the same way
-- ---------------------------------------------------------------------------
-- The same functions as before (20261129367000, 20261129330000, 20261129350000), with
-- normalize_domain() in place of the plain lowercase check, so www.acme.com in a file
-- matches acme.com already saved.

CREATE OR REPLACE FUNCTION public.add_companies(ws uuid, rows jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  n integer;
begin
  if rows is null or jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 500 then
    raise exception 'Add at most 500 companies at a time.' using errcode = '22023';
  end if;
  with picked as (
    select e.v, e.ord,
      public.normalize_domain(e.v ->> 'domain') as domain,
      left(btrim(e.v ->> 'name'), 200) as name
    from jsonb_array_elements(rows) with ordinality as e(v, ord)
    where nullif(btrim(e.v ->> 'name'), '') is not null
  ),
  fresh as (
    -- Without a domain: the first of each (name, listing or address) in this batch, and none already saved.
    select distinct on (lower(p.name), coalesce(p.v -> 'source' ->> 'id', lower(coalesce(p.v ->> 'address', ''))), p.domain is null)
      p.*
    from picked p
    where p.domain is not null
      or not exists (
        select 1 from public.companies c
        where c.workspace_id = ws and c.domain is null and lower(c.name) = lower(p.name)
          and (
            (p.v -> 'source' ->> 'id' is not null and c.source ->> 'id' = p.v -> 'source' ->> 'id')
            or lower(coalesce(c.address, '')) = lower(coalesce(p.v ->> 'address', ''))
          )
      )
    order by lower(p.name), coalesce(p.v -> 'source' ->> 'id', lower(coalesce(p.v ->> 'address', ''))), p.domain is null, p.ord
  ),
  ins as (
    insert into public.companies (workspace_id, name, domain, website, phone, email, address, city, postcode, country, category, lat, lon, source, created_by)
    select ws, f.name, f.domain,
      f.v ->> 'website', f.v ->> 'phone', f.v ->> 'email', f.v ->> 'address', f.v ->> 'city', f.v ->> 'postcode',
      f.v ->> 'country', f.v ->> 'category',
      case when jsonb_typeof(f.v -> 'lat') = 'number' then (f.v ->> 'lat')::double precision end,
      case when jsonb_typeof(f.v -> 'lon') = 'number' then (f.v ->> 'lon')::double precision end,
      case when jsonb_typeof(f.v -> 'source') = 'object' then f.v -> 'source' else '{"kind":"manual"}'::jsonb end,
      (select auth.uid())
    from fresh f
    order by f.ord
    on conflict (workspace_id, domain) where domain is not null do nothing
    returning 1
  )
  select count(*)::integer into n from ins;
  return n;
end;
$function$;

CREATE OR REPLACE FUNCTION public.import_people_rows(rows jsonb)
 RETURNS TABLE(ord integer, full_name text, email text, phone text, role text, linkedin_url text, company text, company_domain text, key text, consent consent_basis, consent_source text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select
    e.ord::integer,
    left(nullif(btrim(e.v ->> 'full_name'), ''), 200),
    lower(nullif(btrim(e.v ->> 'email'), '')),
    left(nullif(btrim(e.v ->> 'phone'), ''), 60),
    left(nullif(btrim(e.v ->> 'role'), ''), 120),
    left(nullif(btrim(e.v ->> 'linkedin_url'), ''), 300),
    left(nullif(btrim(e.v ->> 'company'), ''), 200),
    d.domain,
    case
      when d.domain is not null then 'd:' || d.domain
      when nullif(btrim(e.v ->> 'company'), '') is not null then 'n:' || lower(left(btrim(e.v ->> 'company'), 200))
    end,
    case when e.v ->> 'consent' in ('opted_in', 'legitimate_interest', 'customer')
      then (e.v ->> 'consent')::public.consent_basis else 'none'::public.consent_basis end,
    left(nullif(btrim(e.v ->> 'consent_source'), ''), 300)
  from jsonb_array_elements(rows) with ordinality as e(v, ord),
    lateral (select public.normalize_domain(e.v ->> 'company_domain') as domain) d
$function$;

CREATE OR REPLACE FUNCTION public.import_leads(ws uuid, kind text, rows jsonb, contact_kind text DEFAULT 'business'::text, attested boolean DEFAULT false, filename text DEFAULT NULL::text, mapping jsonb DEFAULT '{}'::jsonb, rows_total integer DEFAULT NULL::integer, pre_skipped jsonb DEFAULT '[]'::jsonb, attestation_text text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_import uuid := gen_random_uuid();
  v_source jsonb := jsonb_build_object('kind', 'csv', 'filename', left(filename, 200), 'import_id', v_import);
  v_uid uuid := (select auth.uid());
  v_now timestamptz := now();
  v_text text := nullif(btrim(attestation_text), '');
  v_attested boolean := coalesce(attested, false) and coalesce(char_length(nullif(btrim(attestation_text), '')), 0) between 10 and 2000;
  v_added integer := 0;
  v_consent integer := 0;
  v_dropped integer := 0;
  v_free integer := 0;
  v_skipped jsonb := '[]';
  v_all jsonb;
  v_stored jsonb;
begin
  if not public.can_edit_workspace(ws) then
    raise exception 'Viewers can''t change leads. Ask an owner or editor.' using errcode = '42501';
  end if;
  if kind is null or kind not in ('companies', 'people') then
    raise exception 'Choose companies or people.' using errcode = '22023';
  end if;
  if contact_kind is null or contact_kind not in ('business', 'consumer') then
    raise exception 'People are either business contacts or consumers.' using errcode = '22023';
  end if;
  if rows is null or jsonb_typeof(rows) <> 'array' then
    raise exception 'The rows are not valid.' using errcode = '22023';
  end if;
  if jsonb_array_length(rows) > 5000 then
    raise exception 'Import at most 5,000 rows at a time.' using errcode = '22023';
  end if;
  if kind = 'people' and contact_kind = 'consumer' and not v_attested then
    raise exception 'Confirm that these people agreed to hear from you before importing consumers.' using errcode = '22023';
  end if;
  pre_skipped := case when jsonb_typeof(pre_skipped) = 'array' then pre_skipped else '[]' end;

  if kind = 'companies' then
    with input as (
      select
        e.ord::integer as ord,
        nullif(btrim(e.v ->> 'name'), '') as name,
        left(nullif(btrim(e.v ->> 'website'), ''), 300) as website,
        public.normalize_domain(e.v ->> 'domain') as domain,
        lower(left(nullif(btrim(e.v ->> 'email'), ''), 300)) as email,
        left(nullif(btrim(e.v ->> 'phone'), ''), 300) as phone,
        left(nullif(btrim(e.v ->> 'address'), ''), 300) as address,
        left(nullif(btrim(e.v ->> 'city'), ''), 300) as city,
        left(nullif(btrim(e.v ->> 'postcode'), ''), 300) as postcode,
        left(nullif(btrim(e.v ->> 'country'), ''), 300) as country,
        left(nullif(btrim(e.v ->> 'category'), ''), 300) as category,
        left(nullif(btrim(e.v ->> 'notes'), ''), 2000) as notes
      from jsonb_array_elements(rows) with ordinality as e(v, ord)
    ),
    checked as (
      select i.*,
        case
          when i.name is null or char_length(i.name) > 200 then 'A row has no company name.'
          when i.domain is not null and exists (
            select 1 from public.companies c where c.workspace_id = ws and c.domain = i.domain
          ) then i.name || ': already in your leads.'
          when i.domain is not null and row_number() over (partition by i.domain order by i.ord) > 1
            then i.name || ': listed twice in this file.'
        end as problem
      from input i
    ),
    ins as (
      insert into public.companies (workspace_id, name, website, domain, email, phone, address, city, postcode, country, category, notes, source, created_by)
      select ws, c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.notes, v_source, v_uid
      from checked c
      where c.problem is null
      order by c.ord
      on conflict (workspace_id, domain) where domain is not null do nothing
      returning domain
    )
    select
      (select count(*) from ins),
      coalesce((
        select jsonb_agg(jsonb_build_object('line', 0, 'reason', coalesce(c.problem, c.name || ': already in your leads.')) order by c.ord)
        from checked c
        where c.problem is not null
           or (c.domain is not null and not exists (select 1 from ins where ins.domain = c.domain))
      ), '[]')
    into v_added, v_skipped;
  else
    -- Each company the file names, once: matched by domain (or by name when there is
    -- no domain), and created when it isn't in the workspace yet.
    insert into public.companies (workspace_id, name, domain, website, source, created_by)
    select ws, left(coalesce(k.company, k.company_domain), 200), k.company_domain,
      case when k.company_domain is not null then 'https://' || k.company_domain end, v_source, v_uid
    from (
      select distinct on (p.key) p.key, p.company, p.company_domain
      from public.import_people_rows(rows) p
      where p.key is not null
      order by p.key, p.ord
    ) k
    where not exists (
      select 1 from public.companies c
      where c.workspace_id = ws
        and ((k.company_domain is not null and c.domain = k.company_domain)
          or (k.company_domain is null and lower(c.name) = lower(k.company)))
    )
    on conflict (workspace_id, domain) where domain is not null do nothing;

    with input as (
      select p.*,
        -- What the file states, and what is kept: consent only with the attestation.
        p.consent as stated_consent,
        case when v_attested then p.consent else 'none'::public.consent_basis end as kept_consent,
        case when public.is_free_mail(p.email) then 'consumer' else contact_kind end as contact_kind_row
      from public.import_people_rows(rows) p
    ),
    company_ids as (
      select distinct on (x.key) x.key, x.id
      from (
        select 'd:' || c.domain as key, c.id, c.created_at
        from public.companies c
        where c.workspace_id = ws and c.domain in (select i.company_domain from input i where i.company_domain is not null)
        union all
        select 'n:' || lower(c.name), c.id, c.created_at
        from public.companies c
        where c.workspace_id = ws and lower(c.name) in (select lower(i.company) from input i where i.company_domain is null and i.company is not null)
      ) x
      order by x.key, x.created_at, x.id
    ),
    checked as (
      select i.*, ci.id as company_id,
        case
          when i.email is not null and exists (
            select 1 from public.contacts c where c.workspace_id = ws and lower(c.email) = i.email
          ) then i.email || ': already in your leads.'
          when i.email is not null and row_number() over (partition by i.email order by i.ord) > 1
            then i.email || ': listed twice in this file.'
        end as problem
      from input i
      left join company_ids ci on ci.key = i.key
    ),
    ins as (
      insert into public.contacts (
        workspace_id, company_id, full_name, email, email_status, phone, role, linkedin_url, kind,
        consent, consent_source, consent_at, source, enrichment, created_by
      )
      select ws, c.company_id, c.full_name, c.email, case when c.email is not null then 'unverified' end, c.phone, c.role,
        case when c.linkedin_url ~ '^https://www\.linkedin\.com/in/' then c.linkedin_url end,
        c.contact_kind_row,
        c.kept_consent,
        case when c.kept_consent <> 'none' then coalesce(c.consent_source, 'CSV import' || coalesce(': ' || left(filename, 200), '')) end,
        case when c.kept_consent <> 'none' then v_now end,
        v_source,
        jsonb_build_object('full_name', jsonb_build_object('source', 'csv', 'at', v_now, 'cost_credits', 0)),
        v_uid
      from checked c
      where c.problem is null
      order by c.ord
      on conflict (workspace_id, lower(email)) where email is not null do nothing
      returning email, consent, contacts.kind as row_kind
    ),
    -- The rows that went in (a row without an email can't clash with one already saved).
    added as (
      select c.* from checked c
      where c.problem is null and (c.email is null or exists (select 1 from ins where ins.email = c.email))
    )
    select
      (select count(*) from ins),
      (select count(*) from ins where ins.consent <> 'none'),
      (select count(*) from added a where a.stated_consent <> 'none' and a.kept_consent = 'none'),
      (select count(*) from ins where ins.row_kind = 'consumer' and contact_kind = 'business'),
      coalesce((
        select jsonb_agg(jsonb_build_object('line', 0, 'reason', coalesce(c.problem, c.email || ': already in your leads.')) order by c.ord)
        from checked c
        where c.problem is not null
           or (c.email is not null and not exists (select 1 from ins where ins.email = c.email))
      ), '[]')
    into v_added, v_consent, v_dropped, v_free, v_skipped;
  end if;

  -- The record keeps the first 200 skipped rows, within the column's 20 KB limit.
  v_all := pre_skipped || v_skipped;
  select coalesce(jsonb_agg(t.x order by t.o), '[]') into v_stored
  from jsonb_array_elements(v_all) with ordinality as t(x, o) where t.o <= 200;
  while octet_length(v_stored::text) > 20000 loop
    select coalesce(jsonb_agg(t.x order by t.o), '[]') into v_stored
    from jsonb_array_elements(v_stored) with ordinality as t(x, o) where t.o <= (jsonb_array_length(v_stored) * 3) / 4;
  end loop;

  insert into public.lead_imports (
    id, workspace_id, kind, filename, mapping, rows_total, rows_added, rows_skipped, rows_with_consent, skipped,
    attested, attestation_text, rows_consent_dropped, rows_free_mail
  )
  values (
    v_import, ws, kind, left(filename, 200),
    case when jsonb_typeof(mapping) = 'object' then mapping else '{}' end,
    greatest(coalesce(rows_total, jsonb_array_length(rows) + jsonb_array_length(pre_skipped)), 0),
    v_added, jsonb_array_length(v_all), v_consent, v_stored,
    v_attested, case when v_attested then v_text end, v_dropped, v_free
  );

  return jsonb_build_object(
    'added', v_added, 'with_consent', v_consent, 'consent_dropped', v_dropped,
    'free_mail_consumers', v_free, 'skipped', v_skipped);
end;
$function$;
