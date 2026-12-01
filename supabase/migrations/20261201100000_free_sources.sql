-- Free public sources for enrichment and intent (plan stage 2c, items 1, 2, 3,
-- 4 and 8): DNS records (SPF and verification TXT), phone checks
-- (libphonenumber, local), company blog and press feeds, the Wayback Machine
-- and Certificate Transparency (crt.sh).
--
-- 1. company_intent_checks takes four more detectors: dns, feeds, wayback and
--    crtsh. Enrichment and the weekly intent watch both write their state
--    there (the tools, feeds, page history and subdomains seen last time), so a
--    change is a signal once, whichever job sees it first. The state may now
--    be up to 16 KB (crt.sh keeps the subdomain names it has seen).
-- 2. intent_detector_kinds() maps them to the signal kinds they write, so a
--    workspace that turned those kinds off skips them.
-- 3. Platform settings, one switch per source, default on:
--    source_dns_records, source_phone_numbers, source_rss_feeds,
--    source_wayback_machine and source_certificate_logs. Staff turn them off
--    in Admin › Settings. Answers are cached in public.worker_cache (pruned
--    by the maintenance job), shared by every workspace: they're public facts
--    about a domain.

-- The detector list is extended from what is there, so another migration's additions are kept.
do $$
declare
  def text;
  detectors text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
  where c.conname = 'company_intent_checks_detector_check' and c.conrelid = 'public.company_intent_checks'::regclass;
  select array_agg(distinct d order by d) into detectors
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as d
    union select 'dns' union select 'feeds' union select 'wayback' union select 'crtsh'
  ) x
  where d <> '';
  if coalesce(cardinality(detectors), 0) < 9 then
    raise exception 'company_intent_checks_detector_check lists fewer detectors than expected (%); update this migration.', def;
  end if;
  alter table public.company_intent_checks drop constraint company_intent_checks_detector_check;
  execute format('alter table public.company_intent_checks add constraint company_intent_checks_detector_check check (detector = any (%L::text[]))', detectors);
end $$;

alter table public.company_intent_checks drop constraint company_intent_checks_state_check;
alter table public.company_intent_checks add constraint company_intent_checks_state_check
  check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 16000);

create or replace function public.intent_detector_kinds(detector text)
returns text[]
language sql immutable set search_path = ''
as $$
  select case detector
    when 'sec' then array['funding', 'leadership']
    when 'companies_house' then array['leadership']
    when 'npi' then array['expansion']
    when 'news' then array['news', 'funding', 'expansion', 'leadership']
    when 'tools' then array['tool_change', 'advertising']
    when 'dns' then array['tool_change']
    when 'feeds' then array['news', 'funding', 'expansion', 'leadership']
    when 'wayback' then array['website_change', 'hiring']
    when 'crtsh' then array['expansion', 'hiring', 'news', 'website_change']
  end
$$;

revoke all on function public.intent_detector_kinds(text) from public, anon, authenticated;
grant execute on function public.intent_detector_kinds(text) to service_role;

insert into public.platform_settings (key, value) values
  ('source_dns_records', 'true'::jsonb),
  ('source_phone_numbers', 'true'::jsonb),
  ('source_rss_feeds', 'true'::jsonb),
  ('source_wayback_machine', 'true'::jsonb),
  ('source_certificate_logs', 'true'::jsonb)
on conflict (key) do nothing;
