-- Intelligence step 2 on step 1's evidence model (20261202100000_intelligence.sql):
-- the new kinds get their categories and the new sources their verification,
-- so company_signals_evidence() fills them on insert instead of "other".
-- Keep in step with packages/leads/src/intel/taxonomy.ts (categoryOf,
-- verificationOf); tests/intelligence.test.ts checks they agree.
--
--   tender      -> procurement   (a tracked company published a tender)
--   financials  -> financials    (growth or decline in reported accounts)
--   mention     -> social        (Reddit and LinkedIn posts through web search)
--   compliance  -> compliance    (certifications, security.txt, consent tools)
--   competitor  -> competition   (the workspace's competitors on their site or in their stack)
--
-- Verified: the official procurement platforms (sam_gov, ted, find_a_tender)
-- and the company's own team page (team_page). Reported: search results from
-- Reddit and LinkedIn (serper_reddit, serper_linkedin), like serper_news.

create or replace function public.signal_category(kind text)
returns text
language sql immutable set search_path = ''
as $$
  select case kind
    when 'funding' then 'funding'
    when 'budget' then 'procurement'
    when 'tender' then 'procurement'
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
    when 'financials' then 'financials'
    when 'mention' then 'social'
    when 'compliance' then 'compliance'
    when 'competitor' then 'competition'
    else 'other'
  end
$$;

create or replace function public.signal_verification(source text, kind text, detail jsonb, reason text)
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
                    'recruitee', 'personio', 'teamtailor', 'dns', 'crtsh', 'github', 'wayback', 'rss',
                    'sam_gov', 'ted', 'find_a_tender', 'team_page') then 'verified'
    when source in ('gdelt', 'serper_news', 'brave_news', 'dataforseo_news', 'hackernews', 'serper_reddit', 'serper_linkedin') then 'reported'
    when source is null and kind in ('hiring', 'registry', 'website_change') then 'verified'
    when source is not null then 'reported'
    else 'unverified'
  end
$$;

-- Rows written before this migration (if any) take the new categories and verification.
update public.company_signals
set category = public.signal_category(kind), verification = public.signal_verification(source, kind, detail, reason)
where kind in ('tender', 'financials', 'mention', 'compliance', 'competitor')
   or source in ('sam_gov', 'ted', 'find_a_tender', 'team_page', 'serper_reddit', 'serper_linkedin');
