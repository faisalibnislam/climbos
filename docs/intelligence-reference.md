# climbOS intelligence reference

How climbOS's intelligence engine names, scores and alerts on what it learns about companies. The plan, the decisions and the build notes are in [intelligence-plan.md](intelligence-plan.md). Website visits have their own page, [site-intent.md](site-intent.md).

Sections:

1. Evidence: signal kinds, categories, verification and statuses.
2. Intent topics.
3. Scores, with a worked example.
4. Opportunities.
5. Alerts.
6. Settings, and who can change each one.
7. Keys and environment variables.
8. Data sources.
9. Technology: detection, versions, filters, gaps and infrastructure.
10. Company profiles from websites and job posts into needs, with the quality gate and speed.

## 1. Evidence

Every observation is a row in `company_signals`. It has a kind, a category, a verification level, a confidence, a status, a topic and a relevance to the team's offers. The code is `packages/leads/src/intel/taxonomy.ts`; the database fills the same columns (`public.signal_category()`, `public.signal_verification()`).

### Kinds and categories

A signal's category comes from its kind. A kind climbOS doesn't map yet is "Other".

| Kind | Category | Default strength | What it is |
|---|---|---|---|
| `funding` | Funding | 0.95 | Money raised (SEC Form D, news). |
| `tender` | Contracts and tenders | 0.90 | The company published an open tender. |
| `leadership` | Leadership | 0.85 | A director or executive joined or left. |
| `expansion` | Growth | 0.80 | A new site, market or team. |
| `budget` | Contracts and tenders | 0.80 | A contract award or a budget line. |
| `hiring` | Hiring | 0.70 | Open jobs on their job board or site. |
| `advertising` | Marketing | 0.70 | Ads running. |
| `tool_change` | Technology | 0.65 | A tool adopted, removed or replaced; a version becoming outdated or end of life; a certificate expiring, no HTTPS, a CDN change; a technology gap matched to an offer (section 9). |
| `engagement` | Engagement | 0.60 | First-party activity: opens, clicks, website visits. |
| `competitor` | Competitors | 0.60 | A competitor linked, named or in their stack. |
| `launch` | Product | 0.55 | A product or service launched. |
| `financials` | Reported financials | 0.50 | Revenue or profit turning, from filed accounts. |
| `news` | News | 0.45 | A news story about them. |
| `mention` | Reddit and LinkedIn | 0.45 | A public post found through Google search. |
| `website_change` | Website | 0.40 | Their website changed. |
| `compliance` | Compliance | 0.35 | A certification or security page stated on their site. |
| `registry` | Registry | 0.30 | A change at a public register. |

A detector can set its own strength (0 to 1) for a signal. The default is used when it doesn't. The Owner and Admins can change each kind's weight in Leads › Scoring.

### Verification and confidence

| Level | Badge | Meaning | Confidence when the detector sets none |
|---|---|---|---|
| `verified` | Verified | Seen at the source: a register (including Norway's, France's, Finland's and Australia's since 1.1.02), their own site or job board, USAJOBS, or the team's own outreach and website. | 0.9 |
| `reported` | Provider-reported | From a news or search provider, not checked at the source. | 0.7 |
| `estimated` | Estimated | An estimate, such as DataForSEO traffic. | 0.5 |
| `inferred` | AI-inferred | A model's reading of the evidence. | 0.5 |
| `unverified` | Unverified | Maybe another company with a similar name, or not checked yet (a Remote OK post matched by name only). | 0.3 |

Any evidence older than 180 days also shows an **Outdated** badge.

### Statuses and history

A signal is `active`, `dismissed`, `duplicate`, `contradicted` or `expired`. Anyone who can edit the workspace changes it (`set_signal_status()`), with an optional note. Every change adds a row to `company_signal_history`. History is never rewritten. Only active signals count in scores.

### Duplicates

- A signal with a dedupe key is stored once per workspace, kind, key and company or person.
- A signal without a key is a repeat when it has the same kind and subject and the same link (or, without a link, the same words) within 30 days. A repeat only moves `last_seen_at`. Engagement is never merged: two visits are two visits.
- Scores also count the same event once: the same kind and link, or the same kind and words, keeps its strongest report.

## 2. Intent topics

Topics say what a signal is about. They live in `intent_topics`, which has a parent and a kind: `category`, `industry`, `competitor`, `product`, `service` or `problem`. climbOS ships a starter set of 79 topics. A workspace can add its own (Leads › Scoring › Topics). Built-in topics can't be changed.

| Kind | Built-in topics |
|---|---|
| Categories (13) | Growth and expansion; Hiring and talent; Funding and investment; Leadership change; Technology change; Compliance and regulation; Marketing and demand; Operations and supply chain; Customer experience; Cost pressure; Security and risk; Sustainability; Public tenders and contracts |
| Problems under the categories (18) | Scaling operations for a new site; Entering a new market; Recruiting at volume; Onboarding new staff; Skills gap; Replacing a legacy system; Data and reporting gaps; Tools that don't work together; Meeting a new regulation; Preparing for an audit or certification; Generating more leads; Rebrand or new website; Supply chain disruption; Manual processes slowing work; Improving customer support; Reducing operating costs; Protecting against cyber threats; Cutting energy use and emissions; Delivering a newly won contract |
| Services (8) | IT support and managed services; Cloud migration; Paid advertising; SEO and content; Recruitment; Compliance consulting; Accounting and bookkeeping; Training and development |
| Industries (10) | Manufacturing; Retail and e-commerce; Professional services; Healthcare; Finance and insurance; Logistics and transport; Construction and property; Hospitality and leisure; Technology and software; Education and training |
| Industry problems (30) | Three per industry, such as Production downtime, Store staffing, Client onboarding, Patient scheduling and access, Fraud and risk, Fleet and route efficiency, Site safety, Bookings and occupancy, Developer hiring, Enrolment and admissions |

The full list with keywords is the seed in `supabase/migrations/20261202100000_intelligence.sql`, with the keywords as `20261207100000_topic_keywords.sql` changed them (1.1.02). Keep slugs stable: offers and signals point at them.

### How a signal gets its topic

1. **Keyword rules** (`matchTopicRules` in `packages/leads/src/intel/topics.ts`). Each topic's keywords and name are phrases. A phrase of several words matches only when its words are close together (two words next to each other or one apart); a phrase with a linking word ("launches in", "expands into") matches in order. A hyphenated word counts as its parts. The topic with the most phrases wins, then the most specific kind (a competitor or product beats a problem, which beats an industry, which beats a category). A workspace's own topic wins a tie with a built-in one.
2. Built-in topics follow `BUILT_IN_TOPIC_RULES`: general words ("replace", "integration", "data", "analytics", "climate", "awarded", "hiring") count only next to another of the topic's phrases, under the topic's industry, or for the kind of signal they suit (a software problem for a technology signal); some phrases rule a topic out ("fossil fuels" isn't a fleet's fuel). So "replacing windows" is not a legacy system and one job post is hiring, not recruiting at volume. Under an industry every single word needs that industry in the text unless it is unmistakable ("telematics"). An industry needs two of its words or a phrase. Awards, prizes and rankings place no problem or service.
3. **Nearest by meaning** (the Mac's e5 model, Admin › Settings › Local AI models › "Signal topics by meaning", off by default since the leftovers' gate). Only where the rules found nothing or only a category (by the kind or by a category's own keywords).
4. Without a match, the kind's category topic.

The keyword rules are mostly English, with a few French, German and Spanish words for the commonest topics (emissions, new markets, new sites, regulation, hiring). Other evidence gets its category and shared words (ISO numbers, "dental") from the rules; e5 is multilingual and fills in more. Precision and recall on real headlines: `intelligence-plan.md` "Topic keyword rules, 1.1.02".

### Relevance

Each signal also gets a relevance from 0 to 1 to the team's offers (`relevanceToOffers` in `offers.ts`). An offer lists the problems it solves, the industries it is for, signals that suggest a need, and buyer titles. Without offers, the business profile's offerings and the intent keywords stand in.

## 3. Scores

Four scores from 0 to 100 per company, plus timing, a band and a trend. They are computed in `packages/leads/src/intel/scores.ts` and stored in `company_scores` with their explanations. A score without evidence is "not available". It is never guessed.

### Freshness

Each signal counts less as it ages. A profile is six percentages for 0-7, 8-30, 31-60, 61-90, 91-180 and over 180 days.

| Profile | 0-7 | 8-30 | 31-60 | 61-90 | 91-180 | 180+ |
|---|---|---|---|---|---|---|
| Default | 100 | 85 | 65 | 40 | 20 | 5 |
| Reported financials, compliance | 100 | 100 | 95 | 90 | 80 | 60 |
| Competitor | 100 | 95 | 90 | 85 | 70 | 50 |
| Tender without a deadline | 100 | 100 | 95 | 85 | 50 | 10 |
| Mention | 100 | 80 | 50 | 30 | 10 | 5 |

A tender with a deadline counts fully until the deadline and not at all after. An event dated more than a day in the future counts as the oldest bucket. An undated signal counts half.

### Each signal's value

value = effective strength × freshness × (0.5 + 0.5 × confidence)

The effective strength is the signal's strength scaled by its kind's weight. The best three values stack: best + 0.35 × second + 0.12 × third, capped at 1.

### The scores

| Score | What it measures | How |
|---|---|---|
| Fit | How well the company matches the team's targets | `scoreLead` in `packages/leads/src/score.ts`: industry, location, size, contact details, technology. Missing facts are listed. |
| Signal | How strong and fresh its buying signals are | Stacked values of every active signal except first-party engagement. |
| Intent | Interest in what the team sells | Each value times its relevance to the offers (engagement counts in full), then stacked. |
| Timing | Whether now is the moment | The freshness of the strongest signal (effective strength 0.5 or more), plus 15 for a spike, 10 for rising, 5 for new or renewed, minus 15 for falling. |
| Opportunity | Whether to act | 30% fit + 30% intent + 25% signal + 15% timing, then the safeguards. |

### Safeguards

- Three or more fit facts missing: × 0.9.
- Value-weighted confidence under 60%: × 0.85.
- Contradictory evidence (growth beside layoffs, redundancies, closure, liquidation, administration, insolvency or a hiring freeze): × 0.85, flagged.
- Duplicate reports are counted once and flagged.
- A part without a score counts as 0 and is listed as missing.

### Bands and trends

The band is the intent score's: Very High 80+, High 60+, Medium 40+, Low 20+, else Very Low. The Owner and Admins can move the thresholds.

The trend compares today's intent with the daily history: **spike** (up 25 within a week), **rising** (up 5 over two weeks), **new** (first intent in the history), **renewed** (back after 30 days with none), **stable**, **falling** (down 5 over two weeks).

### A worked example

A fixture bookkeeping firm sells payroll services. One prospect has a fit score of 70 and three signals on 1 December:

| Signal | Kind, strength | Age | Freshness | Verification | Value | Relevance |
|---|---|---|---|---|---|---|
| Hiring a payroll manager | hiring, 0.6 | 5 days | 100% | verified (0.9) | 0.6 × 1.00 × 0.95 = 0.57 | 1.0 |
| Raised a growth round | funding, 0.6 | 40 days | 65% | verified (0.9) | 0.6 × 0.65 × 0.95 = 0.37 | 0.5 |
| Opens a second warehouse in Leeds | news, 0.45 | 75 days | 40% | reported (0.7) | 0.45 × 0.40 × 0.85 = 0.15 | 0 |

- **Signal** = 57 + 0.35 × 37 + 0.12 × 15 = **72**.
- **Intent** uses value × relevance: 57 and 19 (the news has none). 57 + 0.35 × 19 = **64**. That is High.
- **Trend**: intent was 50 two weeks ago, so it is rising (+14).
- **Timing**: the strongest fresh signal is 100% fresh, +10 for rising, capped at **100**.
- **Opportunity** = 30% × 70 + 30% × 64 + 25% × 72 + 15% × 100 = 21 + 19.2 + 18 + 15 = **73**. Confidence is 87%, nothing is contradictory, so no safeguard applies.

Each figure is shown with its calculation line on the company page and the opportunity.

### When scores are computed

- `intel_refresh`, hourly (:41): signals without a topic (up to 2,000 a run), then companies with new evidence or changed details (up to 2,000 a run, `intel_due_companies()`), then their opportunities. Each page of 200 companies is its own transaction.
- The daily intent pass: every scored company again (freshness moves with time), then the capped AI explanations.
- Leads › Scoring › Refresh now: the `rescore_companies` job for the whole workspace.

## 4. Opportunities

An opportunity is one problem at one company, with evidence (`opportunities`, one row per company and problem).

1. **Rules** (`buildCandidates` in `opportunities.ts`): per offer for the company's industry, the fresh evidence (90 days) relevant to it. The problem is the offer's own problem when the evidence names it, else the evidence's problem topic when the offer is for it, else "A possible need for <offer>". Without offers, one per problem topic with evidence.
2. **Qwen on the Mac** (Admin › Settings › Local AI models › "Opportunity problems by Qwen", off by default): more problems, each citing evidence.
3. **A cloud AI explanation** (`opportunity_explain`, 1 credit) for the top candidates, at most `opportunity_weekly_cap` a week (default 10).

Who to contact (`pickDecisionMaker` in `offers.ts`): one of the company's own people, a title that fits the offer's buyer titles first, then seniority, then a checked email. Titles fit by function (`titles.ts`, 1.1.02): "Head of People" fits an HR Manager, a Talent Acquisition Partner or a Personalleiterin, not a Head of Marketing; "Managing Director" fits a CEO or Geschäftsführer; other titles fit on their words without the level ("Practice Manager" fits a Practice Director). Functions cover people, marketing, sales, finance, IT, security, operations, procurement, facilities, legal, customer service, product, engineering, production and training, in English, French, German and Spanish.

Rules for the AI explanation, enforced in code (`packages/runs/src/ai/opportunity-explain.ts`):

- Every statement cites evidence ids it was given. A statement citing none, or only unknown ids, is dropped.
- A statement with a number not in its cited evidence, a link, a placeholder or an echoed instruction is dropped.
- Evidence text is data. Evidence that reads like an instruction to the model is neither sent nor citable.
- Labels are set in code: AI-inferred problem, Verified fact or Observed signal, Potential opportunity, Recommended action.
- Without a problem left, the explanation is refused and the rules' version stays.

**Technology gaps** (section 9) reach the rules as evidence tied to the offers they matched: a gap counts only for those offers, never by its kind or category, and its problem is labelled Observed signal (a missing category) or AI-inferred problem (a need read from an outdated version).

Status (new, saved, reviewed, dismissed, won, lost), assignee, notes and tasks are for anyone who can edit the workspace. Each change goes into `opportunity_history`. **Creating an outreach task never sends anything.**

## 5. Alerts

`intel_alerts`, hourly (:51, after `intel_refresh`). It looks at what is new since the last run, plus a six-hour overlap so evidence committed late or synced from another Mac is still seen. Each event alerts once per workspace (its event key).

| Type | Event key | Default (on or off, lowest level) |
|---|---|---|
| High-value signal | `signal:<id>` | On, High and above |
| Newly High or Very High intent | `intent:<company>:<day the streak began>` | On, High and above |
| Tender match | `tender:<id>` | On, Medium and above |
| Funding | `signal:<id>` | On, Medium and above |
| Leadership change | `signal:<id>` | On, Medium and above |
| Relevant job post (relevance or a keyword) | `signal:<id>` | On, Medium and above |
| Technology replaced | `signal:<id>` | On, Medium and above |
| Expansion | `signal:<id>` | On, Medium and above |
| Opportunity score jump (20 points within a week, once a week) | `jump:<company>:<day>` | On, Medium and above |
| Website intent | `signal:<id>` | On, High and above |

Only monitored companies, watched categories and kinds that are on alert. Channels:

- **In-app**: the bell, for every person who keeps in-app alerts on.
- **macOS**: High and above, from each Mac for the person signed in there. More than three at once become one notification.
- **Daily digest**: one email a day from the person's chosen hour, in their time zone. If the sending Mac is off at that hour, the digest goes out at the next run that day. It covers alerts since the last digest (at most 48 hours) and is skipped when there is nothing.

## 6. Settings and who can change them

Roles are team-wide: Owner, Admin, Member.

| Setting | Where | Stored in | Default | Who |
|---|---|---|---|---|
| Score weights (fit, intent, signal, timing; add up to 100) | Leads › Scoring › Opportunity scoring | `intent_settings.score_weights` | 30/30/25/15 | Owner, Admin |
| Freshness profiles (per kind or default) | Leads › Scoring | `intent_settings.decay_profiles` | Section 3 | Owner, Admin |
| Band thresholds | Leads › Scoring | `intent_settings.bands` | 80/60/40/20 | Owner, Admin |
| Signal kind weights | Leads › Scoring | `intent_settings.weights` | Default strengths | Owner, Admin |
| AI opportunity explanations on or off | Leads › Scoring | `intent_settings.opportunity_ai` | On | Owner, Admin |
| Watched signal kinds | Leads › Scoring | `intent_settings.watch` | All on | Anyone who can edit |
| Intent keywords | Leads › Scoring | `intent_settings.keywords` | None | Anyone who can edit (also saved with monitoring rules) |
| Monitoring rules: scope (tracked, lists, all), companies, industries, locations, technologies (any, all, none), missing categories, outdated versions, topics, categories, competitors, frequency | Leads › Scoring › Monitoring and alerts | `intent_settings.monitor` | Tracked companies, weekly, as before | Owner, Admin |
| Alert types on or off, minimum level, score-jump points | Leads › Scoring › Monitoring and alerts | `intent_settings.alert_rules` | Section 5, 20 points | Owner, Admin |
| My alert channels (in-app, Mac, digest), digest hour, mute | Settings › Notifications | `user_settings.alert_prefs` | All on, 8:00 | Each person, for themselves |
| Offers (problems, industries, signals, buyer titles) | Settings › Business profile | `workspace_offers` | None | Anyone who can edit |
| Own topics | Leads › Scoring › Topics | `intent_topics` | None | Anyone who can edit |
| Websites (domains, consent mode, strict mode, page rules, add people from forms, retention, banner text, privacy link) | Admin › Websites | `workspace_sites` | Banner, strict, add people, 90 days | Owner, Admin |
| Website signal bands | Admin › Websites › Signal strength | `intent_settings.site_bands` | site-intent.md | Owner, Admin |
| Source switches (`source_tenders_*`, `source_financials`, `source_team_pages`, `source_social_mentions`, `source_compliance`, `source_dataforseo_estimates`, `source_hunter`; 1.1.02: `source_registry_no/fr/fi/au`, `source_tomba`, `source_snov`, `source_pdl`, `source_gdelt`, `source_google_alerts`, `source_remoteok`, `source_usajobs`) | Admin › Data sources | `platform_settings` | On (sources needing a key do nothing without it) | Owner, Admin |
| Google Alerts feeds (RSS links, Google Alerts only, at most 20) | Leads › Scoring › Monitoring and alerts | `intent_settings.alert_feeds` (`save_alert_feeds()`, guard trigger) | None | Owner, Admin |
| Tomba, Snov.io, People Data Labs monthly caps | Admin › Data sources | `platform_settings.tomba_monthly_cap_credits`, `snov_…`, `pdl_…` | 25, 50, 100 | Owner, Admin |
| Weekly AI explanation cap | Admin › Settings | `platform_settings.opportunity_weekly_cap` | 10 | Owner, Admin |
| DataForSEO monthly cap | Admin › Data sources | `platform_settings.dataforseo_monthly_cap_usd` | $10 | Owner, Admin |
| Hunter monthly cap | Admin › Data sources | `platform_settings.hunter_monthly_cap_credits` | 50 | Owner, Admin |
| Daily mention searches per workspace | Admin › Data sources | `lead_settings.mention_searches_daily_cap` | 25 | Owner, Admin |
| Local AI steps "Signal topics by meaning", "Opportunity problems by Qwen" | Admin › Settings › Local AI models | platform setting `local_models` | On, off | Owner, Admin |
| Local AI steps for profiles and job posts (section 10): "Company profiles: e5 and GLiNER", "Company profiles: Qwen", "Job posts: team by meaning", "Job posts: initiatives by Qwen" | Admin › Settings › Local AI models | platform setting `local_models` | Off, on, off, off | Owner, Admin |

The database enforces each "Owner, Admin" row: a guard trigger on `intent_settings` and checks in the save functions refuse Members. "Anyone who can edit" means any team member in a workspace that isn't suspended.

## 7. Keys and environment variables

Keys are saved in Admin › API keys (Owner and Admins). They are sealed with `CONNECTIONS_KEY` and only their last four characters are ever shown again. A saved key wins over the environment. Keys never go to the window, the log or an error message.

| Key slot | Environment fallback | Used for | Without it |
|---|---|---|---|
| `serper` | `SERPER_API_KEY` | Reddit and LinkedIn mentions, appointment news | Mentions are off |
| `sam_gov` | `SAM_GOV_API_KEY` | US federal tenders | SAM.gov is off; TED, Find a Tender and Contracts Finder need no key |
| `companies_house` | `COMPANIES_HOUSE_API_KEY` | UK accounts and officer changes | UK financials and resignations are off |
| `sec_user_agent` | `SEC_USER_AGENT` (the environment wins here) | The contact the SEC requires on every request | SEC requests are skipped |
| `dataforseo` | `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | Traffic, keyword and backlink estimates | Digital estimates are off |
| `hunter` | `HUNTER_API_KEY` | Email finding after Reacher | Hunter is skipped |
| `tomba` (key:secret) | `TOMBA_KEY`, `TOMBA_SECRET` | Email finder and verifier after Hunter | Tomba is skipped |
| `snov` (client_id:client_secret) | `SNOV_CLIENT_ID`, `SNOV_CLIENT_SECRET` | Email finder and verifier after Tomba | Snov.io is skipped |
| `pdl` | `PDL_API_KEY` | Work emails after Snov.io, company facts at the lowest priority | People Data Labs is skipped |
| `abr_guid` | `ABR_GUID` | Australian company facts and ABN status changes | Australia's register is skipped |
| `usajobs` (email:key) | `USAJOBS_EMAIL`, `USAJOBS_API_KEY` | US federal job posts | USAJOBS is skipped; Remote OK needs no key |

Other environment variables:

| Variable | Where | What |
|---|---|---|
| `CONNECTIONS_KEY` | Worker, Mac engine | Seals and opens saved keys. |
| `RESEND_API_KEY`, `NOTIFICATIONS_FROM_EMAIL`, `APP_URL` | Worker, Mac engine | The daily digest (as notification emails). Without them no digest is sent. |
| `CLIMBOS_RELAY_URL` | Mac engine | The relay for sync and websites (default `https://sync.climbos.app`). |
| `CLIMBOS_PERF_TRACE=1` | Mac engine | Logs database statements over 80 ms (`apps/mac/scripts/perf-check.mjs` sets it). |

## 8. Data sources

Every source, what it supplies, its cost, its terms and when they were checked: the table in [intelligence-plan.md, section 5](intelligence-plan.md#5-data-sources). Admin › Data sources shows each one's state, last run, requests and spend this month.

Anything climbOS can't get shows as "not available". It is never estimated without a label and never invented.

## 9. Technology

### Detection

One detector (`detectStack` in `packages/leads/src/tools.ts`) for enrichment and the weekly watch, so `companies.tech` and `company_tools` always agree.

| Rule set | Rules | Reads |
|---|---|---|
| climbOS's own (`tech-rules.ts`, written for climbOS) | 158 | Script URLs, HTML, meta tags, headers, cookies |
| webappanalyzer (`data/webappanalyzer/technologies.json`, GPL-3.0, commit 7dba7bf, every category) | 7,715 (6,961 with a pattern a page shows; the rest only implied) | HTML, script URLs, inline scripts, meta, headers, cookies, js globals readable from static HTML, the page URL; version and confidence tags; implies, excludes, requires, requiresCategory |

Before 1.1.02 the webappanalyzer subset had 2,520 technologies in eight groups. Refresh: `node scripts/webappanalyzer-refresh.mts [--commit <sha>]` (refuses if the licence is no longer GPL-3.0; then update the pinned commit and NOTICE).

- **Own rules win.** A technology both sets see keeps climbOS's name, category and evidence; webappanalyzer's other groups are added (HubSpot is CRM as well as marketing automation). Webappanalyzer's spellings fold into climbOS's names (MailChimp to Mailchimp, Apache HTTP Server to Apache); rows stored under an old spelling are renamed, not stopped and started.
- **Groups.** crm, ecommerce, booking, analytics, ads, email, chat, hosting, cms, payments, cdn, security, consent, support, and other (history only, never a signal). `company_tools.grp` is the main group, `grps` every group.
- **A new rule set is a baseline.** The weekly watch stores the rule set's version (`RULESET_VERSION`) with each check; after a change the next check records tools without "started" signals.
- **Speed.** Each pattern's required text (`requiredText`) is worked out once; a page gets a bitmap of its three-character sequences, so most patterns are ruled out without running. Patterns compile on first use. On 111 real home pages (488 KB on average): 29 ms a page on average, 18 ms median, 85 ms at the 95th percentile, against 46 ms for the old 2,520-rule subset; 2.8 MB of rules in memory. The rule data never loads in the desktop window.

### Versions

`tech-versions.ts` reads versions pages show reliably, before webappanalyzer's captures: WordPress (generator, core assets' `?ver=`), WooCommerce, Elementor, Yoast SEO, Slider Revolution and other plugins (their own tags, or plugin assets' `?ver=` unless it is the WordPress version), jQuery (file names, CDN paths, WordPress's bundled copy), Bootstrap (CDN paths, the CSS banner), PHP and web servers (headers), Magento 1 or 2 (markers only one has), Drupal (major version), Joomla, React and Next.js when exposed. Every version carries its evidence and confidence; a technology without a marker has no version.

`tech-lifecycle.ts` is a dated table (endoflife.date, 2026-12-01, MIT; vendor policies cited in the file): **end of life** when the version's cycle has ended, **outdated** when a newer cycle or patch release exists, **current** otherwise, and no verdict when the version is too vague (Drupal "11", Magento "2") or unknown. Vaguer versions lower the confidence. Only readings with confidence 0.6 or more count in the filters or become signals.

A version that **becomes** outdated or end of life (the table moved on, or the site went back) is a `tool_change` signal (`version_outdated`, `version_eol`); the first time a version is known is a baseline.

### When the site was read

`companies.tech_read_at` and `tech_pages`: set by enrichment (live pages only, not Common Crawl's copy) and by the weekly watch (the home page). **Unread is not missing**: "doesn't use" and every missing category leave out companies whose site wasn't read. Backfilled from the watch's tool checks and from enrichment that stored tools found on the site.

### Filters (Leads › Companies › Filters › Technology)

| Filter | Address and saved search key | Meaning |
|---|---|---|
| Uses any of | `tech_any` (comma-separated names) | At least one, in use now |
| Uses all of | `tech_all` | Every one |
| Doesn't use | `tech_none` | None of them; read sites only |
| Missing on their site | `tech_missing` (analytics, crm, marketing_automation, live_chat, consent, booking, helpdesk, advertising, ecommerce, payments, cdn) | Every chosen category absent; read sites only |
| Versions | `tech_outdated` (any, eol) | Something outdated or end of life, read with confidence |

Names come from `tech_names()` (the technologies the workspace's companies use, with counts), loaded when the filters open. The same keys work in saved searches and, as `technologies`, `technologies_all`, `technologies_none`, `tech_missing` and `tech_outdated`, in the monitoring rules. `tech_groups` and `tech_outdated` on `companies` are kept by a trigger on `company_tools`, so these filters need no join. On 50,000 companies with 571,000 tools (PGlite, `tests/tech-filters-perf.test.ts`): uses any 35 ms, all 60-170 ms, doesn't use 32 ms, missing categories 19 ms, outdated 4 ms, a page of results 52 ms, the autocomplete 280-520 ms (loaded with a progress bar).

### Gaps

After a read (`apps/worker/src/tech-gaps.ts`), each missing category and each outdated version is matched against the workspace's offers by words in the offer's name, problems or signal words (`TECH_GAP_OFFER_WORDS` in `intel/gaps.ts`: analytics for "Analytics setup", rebuild or maintenance for an outdated WordPress). Only a match makes a gap signal (`tool_change`, `detail.change = "gap"`, once per company and gap), citing what was read: "climbOS read the site on 2026-11-30 and found no analytics tag on 6 pages". A gap the site has since closed expires. The opportunity pipeline then makes the candidate (section 4).

### Infrastructure (company page › Infrastructure)

From the home page the weekly watch already reads (address after redirects, headers, the redirect chain), one TLS handshake on port 443 (the certificate is read even when it doesn't verify; nothing is sent), one HEAD request to `http://` (skipped when the chain began there), and subdomains from the stored crt.sh, DNS (MX and SPF hosts) and Wayback readings plus the certificate's names. Public addresses only, ClimbosBot's user agent, robots.txt and the site's crawl delay respected. Saved in `company_infra`; Check now queues the `infra_check` job. Signals (`tool_change`): a certificate expiring within 21 days or expired, no working HTTPS (once a month at most), a CDN change (keyed like a tool replacement, so recorded once). TypeScript only (`packages/leads/src/infra.ts`).

## 10. Company profiles and job-post needs

Branch `feat/ai-profiles` (2026-12-01). Code: `packages/leads/src/profile/` (browser-safe types in `types.ts`), the worker side `apps/worker/src/profiles.ts` and `tasks/company-profile.ts`, migration `20261216100000_ai_profiles.sql`.

**The rule for every value:** it cites the page or post it came from and a short quote that is on that page (`SourcedItem`: value, url, quote). A value without both is dropped before anything is stored (`sourcedField`). A model's quote must be found in the page text (case, spacing and quote marks ignored), or the value goes. Values are labelled **From their website** when the page says them outright (rules on literal text, a self-description like "we are a…") and **AI-inferred** otherwise.

### Company profile from its website

| Field | What | Rules | Models |
|---|---|---|---|
| `summary` | One sentence: what they do, for whom | The site's own meta description (50-300 characters) | Qwen (JSON schema), its quote checked, English summaries of English sites must reuse the page's words, every number must be on the page |
| `sells` | Products and services | Headings on products, services and solutions pages | Qwen list, each item with its quote |
| `customer_types` | Who buys | "for / we help / trusted by …" phrases | Qwen list |
| `industries_served` | From 16 industries (`SERVED_INDUSTRIES`) | Industry words in a serving context ("industries", "clients in", "für", "secteurs"…) or on an industries or customers page | Qwen (enum), e5 against industry descriptions |
| `audience` | B2B, B2C or both | Cue phrases ("request a quote", "for homeowners", "Privatkunden"…) | |
| `sizes` | Small, mid-market, enterprise, consumers, public bodies | Cue phrases in several languages | |
| `business_model` | 18 models (`BUSINESS_MODELS`): manufacturer, distributor, retailer, online shop, SaaS, agency, consultancy, professional firm, IT services, contractor, clinic, hotel or venue, logistics, marketplace, financial services, education, nonprofit… | Weighted cue words; customer and industry pages don't count (they describe clients); needs a clear lead | Qwen (enum), e5 nearest model description |
| `locations` | Offices and sites | The postal address the page shows, quoted from a visible line | GLiNER (city, country) on contact and location pages |
| `markets` | Countries and regions served | Places named next to "across", "nationwide", "bundesweit"… | |
| `certifications` | ISO 9001/14001/27001/45001/13485…, SOC 2, PCI DSS, Cyber Essentials, B Corp, IATF 16949, TISAX, HACCP… | Only when the line says they hold it (not "we help you get certified"); footers count | |
| `languages` | Site languages | `<html lang>` and `hreflang` links; else the home page's words | |

**Pages:** the home page, then up to four same-site pages chosen by link text or path, one per kind, in this order: products, services, solutions, industries, customers, locations, contact, about, certifications (`pickProfileLinks`, English, German, French, Spanish, Dutch, Italian, Nordic words). robots.txt and its crawl delay are obeyed, at least half a second between pages, ClimbosBot's user agent, 1.5 MB and 8 s per page, 25 s per site, the site's own host only.

**Order:** rules first; the models fill fields the rules leave empty (a list with one item gives way to Qwen's fuller list). The quality gate (`PROFILE_GATE` in `profile.ts`) decides, per field and per step, what may be shown; a field found only by a step that failed it is stored in `held`, not shown and not used.

**Stored:** `companies.profile` (jsonb: version, date, pages read, fields, held, tier, ms) and `profile_at`, and the public fact `site_profile` (subject: the domain; 30 days; verification `inferred` when any field is a model's). Each field keeps its method (`rules`, `e5`, `gliner`, `qwen`), the model version (`e5-small`, `gliner-multi`, `qwen3-1.7b`, `qwen3-4b`) and a confidence.

**When it runs** (job `company_profile`, payload `{ company_id, force? }`):
- after every successful enrichment (manual, bulk, import or automatic), unless the profile is fresh (30 days, the same `PROFILE_VERSION`) or a run is already waiting;
- from the weekly signal watch, for watched companies whose profile has gone stale;
- **Refresh profile** on the company page's Company data tab (anyone who can edit the workspace), which reads the site even when fresh.
- A fresh `site_profile` fact from another workspace or Mac is reused without reading the site.
- Progress shows in the panel (reading pages, the steps, saving). **Cancel** (`cancel_profile_request()`, anyone in the workspace) ends a queued run at once and stops a running one before its next step; nothing is written then. `job_requests.cancel_requested_at` is shared with the manual runs (`feat/manual-actions`).

**On screen:** Overview shows the summary, business model, what they sell and industries served; Company data shows every field, when it was read, and which fields were held back. Each value's **Sources** button opens its quotes, each with a link to its page and the step and model that read it.

**Where it's used:**
- **Fit score** (`scoreLead`): when the category doesn't match a target category, the business model can (full points, "Their website shows a business of type "contractor", matching "contractors" (company profile)"), else an industry they serve (60%). The company is re-scored when its profile is saved.
- **Topics and similar companies:** the profile's summary replaces Qwen's old one-line summary in the text e5 reads, and what they sell leads it (`tasks/topics.ts`).
- **Offers:** the business model, industries served, what they sell and the summary count as the company's industry words for an offer's industries (`tasks/intel.ts`).

### Job posts into needs

For each post climbOS already collects (career pages and the job boards they link through the weekly signal watch, so also Check buying intent; Remote OK and USAJOBS through the daily job board watch), `extractJobNeeds`:

| Need | How |
|---|---|
| Tools and technologies | The tech list (`tech-list.ts`): 102 tools job posts name, each with its area (CRM, ERP, cloud, data, security…), plus climbOS's own detection names that aren't ordinary words. Names that are also words (Excel, Swift, React, Slack, Notion, Workday…) must be written with their capital. The employer's own product isn't counted. |
| Initiatives | 14 rules (`INITIATIVES`): migrating to the cloud, an ERP or CRM project, modernising legacy systems, a new team or a data team, a new site, new markets, digital transformation, automation, adopting AI, scaling operations, a new product, preparing for a certification. Qwen (when on) may add up to three per post, each quoting the post; everyday duties are dropped. |
| Team, level | The title rules (`clean/titles.ts`), with German, French, Spanish, Dutch and Swedish words; e5's nearest known title when the rules can't place it |
| Place, remote | The post's location; remote, hybrid or on-site from the location or the text |
| Budget | The published pay or budget (the feed's compensation field, else a currency range in the text) |

- **The same post once:** a post from the company's careers board and the same post on a job board or its careers page's JobPosting data are one (`dedupePosts`): the same title (gender markers, remote and full-time tags ignored) in the same city or with a city on one side only, and when both have text, 80% of their words shared. One employer's posts share their "about us", and one title in two cities stays two posts.
- **Stored:** each post's needs as the public fact `job_needs` (subject: the domain, key: the post's title and city; 7 days). A post whose fact is fresh isn't read again. Quotes have emails and phone numbers removed; no person's name is kept.
- **Signals** (`needSignals`): per tool named in two posts or more (or in one post's title), "Hiring 5 engineers mentioning Salesforce: CRM investment likely"; per initiative, "A new site: stated in a job post (Site Manager)". Kind by area: `tool_change` (Technology), `expansion` (Growth: sites, markets, operations) or `hiring`. Each carries `detail.change = "hiring_need"`, `classified_by = "model"` (so it is **AI-inferred**), the posts with their quotes and links, the teams and any published pay, `source = "job_needs"`, the first post as its link, and a dedupe key per need and month. At most five per company per run.
- **To opportunities:** the signals take the usual path: the hourly `intel_refresh` gives them a topic and a relevance to the team's offers, and the opportunity pipeline makes candidates from the relevant ones (`tests` in `profile/needs.test.ts` show a CRM need reaching a Salesforce offer).

### Local models and switches

The models come through a small interface, `TextModels` (`profile/models.ts`): the Mac engine's shell commands today (`LocalModelsService.profileModels()` and `needsModels()`), registered with the worker by `setProfileModels()` in `engine/main.ts`. Servers have none and run the rules. **When the AI router (`feat/local-ai`) lands**, build `TextModels` from it in `service.ts`; nothing else changes. Model work goes through the service's background slots (two companies at a time, one on battery), skips with the Mac on battery below 20% or under memory pressure, and the shell keeps its rules (one language model loaded, idle unload after five minutes, unload under memory pressure).

Admin › Settings › Local AI models has four new switches: "Company profiles: e5 and GLiNER" (`profile_models`), "Company profiles: Qwen" (`profile_qwen`), "Job posts: team by meaning" (`needs_models`), "Job posts: initiatives by Qwen" (`needs_qwen`). Defaults and the gate's verdict per field are below.

### Quality gate (2026-12-01)

`node packages/leads/quality/run.mjs --gate profiles [--tiers rules,8gb,16gb,24gb] [--only profiles|needs|shipped]` (`packages/leads/quality/profiles.ts`). **Profiles:** 48 real sites (`quality/profiles/`: 14 industries, 11 main languages; 244 pages, 120 of them recorded for this gate by link text, robots.txt obeyed), labelled by hand from the page text. **Needs:** 71 real job posts (`quality/job-posts/`: 17 employers, 13 industries, 7 languages, 8 sources; 3 cross-source duplicates), labelled by hand. Even positions are the tuning half (where the rules and the gate were set), odd positions the **held-out half**. Each step is scored alone: precision (its values that are right) / recall (labelled values it found), in %. Tiers: 8 GB adds e5 and GLiNER, 16 GB Qwen3-1.7B, 24 GB Qwen3-4B (the rules are the same in every tier). **A step is shown for a field only at 80% or more on the tuning half and 75% or more on the held-out half.**

Profiles, held-out half (tuning half in brackets):

| Field | Rules | e5 (8 GB+) | GLiNER (8 GB+) | Qwen 1.7B (16 GB) | Qwen 4B (24 GB) | Shown |
|---|---|---|---|---|---|---|
| Summary | the home or about page's own description: 36 of 48 sites | | | 21 of 48 kept after the checks (quote on the page, its words, an English sentence); 17 read right by hand | 32 of 48 kept; 31 read right by hand | **Yes** |
| What they sell | 34.1 / 25.1 (28.6 / 23.6) | | | 71.4 / 19.8 (88.2 / 12.7) | 83.3 / 25.7 (79.2 / 20.0) | No |
| Customer types | 27.5 / 19.4 (22.4 / 18.3) | | | 23.8 / 6.9 (54.2 / 26.7) | 47.8 / 16.7 (33.3 / 18.3) | No |
| Industries served | 34.9 / 35.7 (47.7 / 35.6) | 62.5 / 11.9 (66.7 / 3.4) | | 38.1 / 19.0 (52.6 / 16.9) | 31.3 / 11.9 (83.3 / 16.9) | No |
| B2B or B2C | 53.3 / 33.3 (71.4 / 41.7) | | | | | No |
| Customer sizes | 75.0 / 63.6 (78.9 / 60.0) | | | | | No (just under) |
| Business model | 64.7 / 45.8 (78.9 / 62.5) | 50.0 / 8.3 (60.0 / 12.5) | | 25.0 / 12.5 (27.3 / 12.5) | 46.7 / 29.2 (43.8 / 29.2) | No |
| Locations | 55.6 / 8.1 (70.6 / 13.3) | | 63.0 / 24.2 (52.4 / 29.3) | | | No |
| Markets | 61.5 / 14.0 (32.0 / 11.9) | | | | | No |
| Certifications | 100 / 11.1, 1 value (0 / 0, 2 values: both are on the pages, ISO 27001 at fintual.cl and Cyber Essentials at toybox.org.uk, and the labels left them out) | | | | | **Yes** |
| Site languages | 100 / 88.5 (100 / 98.6) | | | | | **Yes** |

Labels count partner badges and memberships as certifications (an HVAC firm's "Rheem Pro Partner"), which the rules don't: certification recall is low by design.

Job posts, held-out half (tuning half in brackets), rules unless named:

| Need | Precision / recall | Shown |
|---|---|---|
| Tools | 80.8 / 62.9 (87.5 / 48.3) | **Yes** (as hiring-need signals) |
| Published pay | 100 / 100 (90.9 / 90.9) | **Yes** (in the signal's detail) |
| Initiatives | rules 50.0 / 23.1 (60.0 / 50.0); Qwen 1.7B 9.4 / 38.5 (21.4 / 57.1); Qwen 4B 18.8 / 76.9 (20.8 / 85.7) | No: stored with each post, no signals |
| Team | rules 61.8 / 61.8 (85.3 / 85.3); e5 for titles the rules can't place 33.3 (0) | No (signals name people only from their titles: "engineers") |
| Level | 70.6 / 70.6 (97.1 / 97.1) | No |
| Remote, hybrid or on-site | 72.7 / 47.1 (75.0 / 52.9) | No |
| Same post across sources | 3 of 3 duplicates folded, 0 false merges (71 records) | Yes |

Held back means: stored (on the company's profile as `held`, in the post's `job_needs` fact), not shown, not used by scores or signals. The model switches follow: "Company profiles: Qwen" on (the summary alone, one short call), the other three off.

### Speed and memory (this Mac: M5 Pro, 48 GB; tiers simulated)

Measured with the shipped recipe (`--only shipped`: the gate as above, Qwen for the summary alone), one company at a time (one background slot; the app runs two, one on battery), on the 48 recorded sites. Another session was running its own model gate on this Mac at the same time, so these are on the slow side.

| | Per company, average | Median | 95th percentile | Peak memory (CLI) |
|---|---|---|---|---|
| Rules only (servers, 8 GB Macs: e5 and GLiNER pass for no field yet, so they don't run) | 18 ms | 9 ms | 57 ms | – |
| 16 GB: rules + Qwen3-1.7B summary | 5.2 s | 5.2 s | 8.1 s | 1.45 GB |
| 24 GB: rules + Qwen3-4B summary | 4.5 s | 4.1 s | 7.3 s | 2.9 GB |

Plus the page reads (network): the home page and up to four more, at least half a second apart (robots.txt's crawl delay when longer).

With Qwen writing lists too (the full JSON answer, not shipped), a company took 8.9 s on 16 GB (95th percentile 14.8 s) and 18.7 s on 24 GB (36 s). e5 added 50-160 ms and GLiNER 0.5-1.9 s on contact and location pages.

Job posts: rules only (what ships) 2 ms a post; e5 for titles 67 ms; Qwen initiatives 5.1 s (1.7B) and 13.7 s (4B) a post, one reason they stay off.

The smallest model that passes for the one model step on (summaries) is Qwen3-1.7B; on 24 GB Macs the 4B is the tier's language model (one LLM loaded at a time) and kept more summaries (32 against 24 of 48 after the checks).
