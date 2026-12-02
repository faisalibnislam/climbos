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
10. Manual runs: Enrich / Re-enrich and Check buying intent.
11. Search: plain language read as filter chips on the Leads pages and in ⌘K.
12. Company profiles from websites and job posts into needs, with the quality gate and speed.
13. The business profile and relevance: what every suggestion is matched to.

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

Each signal also gets a relevance from 0 to 1 to what the team sells, read from its business profile (`signalRelevance` in `packages/leads/src/business-profile/targets.ts`, section 13): its offers (`offerRelevance` in `offers.ts`: the problems an offer solves, the industries it is for, signals that suggest a need, buyer titles), the pains it solves, its keywords and competitors, weighted by its buying triggers. A company the profile excludes has relevance 0. Without offers or pains, the first profile's offerings text stands in.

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
| Fit | How well the company matches who buys (section 13) | `scoreLead` in `packages/leads/src/score.ts`: industry, location, size, contact details, technology. Missing facts are listed. A company the profile excludes scores 0 and says why. |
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
| Offers (problems, price band, industries, signals, buyer titles) | Settings › Business profile | `workspace_offers` | None | Anyone who can edit |
| Business profile v2 (descriptions, keywords, who buys, pains, triggers, competitors, exclusions, markets, languages) | Settings › Business profile | `business_profiles.profile` (`save_business_profile()`) | From the first profile (section 10) | Anyone who can edit |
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
| Run Enrich or Check buying intent (free sources) | Lists and records (section 10) | `job_requests` | | Anyone who can edit |
| Include paid lookups in a manual run | The run's dialog (section 10) | `job_requests.payload.include_paid` | Off | Owner, Admin |
| Local AI steps for profiles and job posts (section 12): "Company profiles: e5 and GLiNER", "Company profiles: Qwen", "Job posts: team by meaning", "Job posts: initiatives by Qwen" | Admin › Settings › Local AI models | platform setting `local_models` | Off, on, off, off | Owner, Admin |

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

## 10. Manual runs

"Enrich / Re-enrich" and "Check buying intent" run on chosen records whenever someone asks, beside the scheduled watches. Job kinds `enrich_now` and `intent_check_now` (`apps/worker/src/tasks/manual-run.ts`, both runtimes), and `directory_enrich_now` for Directory people in Find (`apps/mac/src/engine/directory/enrich-now.ts`, Mac only, through the Directory's own kind helper). The shared rules (parts, freshness, the estimate, the sentences) are `packages/leads/src/manual-run.ts`. Migration `20261213100000_manual_runs.sql`.

### Where

| Place | Enrich | Check buying intent | Targets |
|---|---|---|---|
| Company page header (subtitle "Enriched … · Intent checked …") | Enrich / Re-enrich | Yes | The company |
| Person page header (same line) | Enrich / Re-enrich | Their company | The person |
| Leads › Companies bulk bar | Yes | Yes | Ticked rows (up to 150) or all matching the filters (up to 5,000) |
| Leads › People selection bar | Yes | Their companies | Ticked people (up to 150) |
| Leads › Opportunities selection bar | Yes | Yes | The companies behind ticked or all matching opportunities |
| Leads › Lists, each list | Yes | Yes | Every company on the list (saved filters resolved at run time) |
| Leads › Signals and Tenders row menus, Leads › Intent rows | | Yes | The company behind the row |
| Find: person sheet and bulk bar | Enrich (the Directory record) | | Ticked people or all matching the search |

Runs on more than 10 records go to the background: the dialog says so, and the Manual runs panel at the top of Leads lists the last six hours' runs with the bar, what's happening and what's slow, Cancel, and each run's summary.

### What each part does, and when it's fresh

Free and local sources always run. Paid parts run only with "Include paid lookups".

| Part | Sources | Fresh for | Paid |
|---|---|---|---|
| Read the website (people, emails by pattern, tech, hiring, registries) | The enrichment pipeline | 7 days (`companies.enriched_at`) | Web searches (LinkedIn, a missing website): up to 8 a company |
| Verify emails | Syntax, mail servers, Reacher | 30 days (`contacts.email_checked_at`) | |
| Look up missing emails | Hunter, Tomba, Snov.io, People Data Labs (waterfall) | 30 days since the last lookup | Each provider once a person at most |
| Company profile | People Data Labs, kept as a `firmographics` public fact | 90 days (the fact's freshness, shared by every workspace) | 1 a company |
| Match other Directory records (Find) | Phone, LinkedIn, name and company, name and postcode keys | Always (local) | |
| Find the LinkedIn profile (Find) | Web search: a confident match (full name and company) is saved, a weaker one is a Possible LinkedIn for Accept / Reject | Every search kept 30 days, found or not, and reused even with Force (never paid twice) | 1 a person |
| Website, hiring and tech changes | The weekly site watch, for one company | 3 days (`signals_checked_at`) | |
| Registers and filings | SEC, Companies House, NPI, national registers, filed financials | 6 days (each detector's `company_intent_checks`) | |
| DNS, feeds, archive and code | DNS, feeds, Wayback, crt.sh, government awards, GitHub, Hacker News, team page, compliance | 6 days | |
| News | GDELT; the paid news search only with the tick | 1 day | 1 search a company |
| Certificate and hosting | Home page, TLS, HTTP redirect | 14 days (`company_infra.checked_at`) | |
| Reddit and LinkedIn mentions | Web search | 7 days | 4 searches a company |
| Website visits | Stored visits turned into signals again | Always (local) | |
| Rescore, then the AI explanation | Scores and opportunities for these companies; the cloud AI rewrites an opportunity's explanation only when the run found new evidence for it, within the weekly cap (`opportunity_weekly_cap`) | Always | |

A part still fresh is skipped and the summary says so ("Email verified 4 days ago, skipped"). "Force everything" runs them anyway. BetterContact and Hunter's verifier are not used by manual runs.

### The estimate and the budget

Opening the dialog queues a dry run on its own queue (it never waits behind a bulk run): what's fresh, and the paid calls the tick would add by provider, an upper bound. Against what each provider has left this month:

- Hunter (and any provider the relay's ledger knows): the team budget in the relay (`budget_status`); without it, the monthly cap minus this month's synced spend (`intel_provider_spend`).
- Tomba, Snov.io, People Data Labs: the monthly cap minus this month's spend.
- Web search: the workspace's monthly searches (`web_search_monthly_cap`; cached answers are free).

A run whose estimate doesn't fit is refused before anything is read, with a message naming each provider. A run that starts never makes more paid calls than it estimated (`CallAllowance`; a web search counts only when a provider is actually asked), and each paid call still reserves from the team budget and the provider's own cap as before.

### Who

Everyone on the team (Owner, Admin, Member) may run free sources in a workspace they can edit (`start_manual_run`, as `enqueue_job` checks). Only an Owner or Admin may include paid lookups: they are the people who may turn paid lookups and caps on (Leads › Settings, Admin › Data sources), so a Member can't spend the team's credits by another route. `start_manual_run` refuses a Member's tick, and the worker checks the requester's role again (a run queued around the check runs free sources only and says why). The person who started a run, or an Owner or Admin, may cancel it (`cancel_job_request`).

### Behaviour

- Chunks of 25 records, three at a time with one crawler per domain; progress about once a second with what is slow ("read the website is the slow part").
- Cancel stops before the next chunk and keeps what was done; a queued run ends at once.
- While this Mac's background work is paused in Admin › Devices (its own switch or the team's), the run waits and says why (`apps/worker/src/run-gate.ts`, set by the engine's local compute).
- Idempotent: a retry skips what's fresh now, and the summary so far is saved every 15 seconds.
- Results: per record, what was updated, what was skipped as fresh, what was left out as paid, and what failed and why; the first 1,000 records are kept on the request.
- Directory people: findings are change rows (`directory_changes`, synced to the team) folded into the merged records at once; nobody is added to leads. The summary says exactly what was stored ("LinkedIn saved", "Possible LinkedIn: review", "No LinkedIn found"; an email no server will confirm is "can't verify" and Find shows "Can't verify · checked 2 Dec"), with a cost line for what was paid and what it bought ("Paid: 1 web search: LinkedIn saved.", counts only). Every view showing the people updates when the run ends, with the dialog open or not (docs/action-results.md).

### Measured

500 companies (1,500 people), "all matching", free sources only, every network call stubbed, PGlite in Node (`tests/manual-runs-perf.test.ts`): Enrich 1.7 s (3.4 ms a company), the same run again with everything fresh 0.5 s, Check buying intent 0.4 s (0.8 ms a company); heap growth at most about 30 MB, result 190-280 KB. Real runs are bounded by the websites, mail servers and providers, not by climbOS.
## 11. Search

Plain language in the search boxes of Leads › Find (the Directory), Companies, People, Lists, Signals, Intent, Opportunities and Tenders, and in ⌘K (branch `feat/smart-search`, 2026-12-01; owner's decisions of 2026-12-01). What's typed becomes **editable filter chips** showing how climbOS read it; the results are exactly those filters, plus meaning-based matching for job titles and industries. Predictable and explainable: a chip is only ever a filter the page already has.

### How a query is read

1. **Rules, as you type** (`packages/leads/src/search/parse.ts`, `lexicon.ts`; browser-safe, about 0.1 ms a query). Patterns first: company size ("more than 50 employees", "50-200 staff", "500+", "small businesses", "mid-sized", "large companies"), revenue ("revenue over $10M", "$5M+ revenue"), founding years ("founded after 2015", "in the last 5 years"), dates for Signals ("this month", "last 90 days", snapped up to 7/30/90/180/365), scores ("score above 70", "intent over 60", "strength over 80"), "at <Company>" (capitalised words or a domain), "using/on/with <tool>" and lists of tools, "without/not using/no <tool>", email/phone/LinkedIn flags, intent tiers and trends, statuses, tender sources. Then the longest known phrases: seniorities and departments (with "decision makers", "leadership"), job-title acronyms (CEO, CTO, SDR…, kept as a Title chip; the Directory writes abbreviations out), the standard industries and every spelling of them (section 9's list plus words in seven other languages), countries in ten languages (the platform's own region names, so no list to keep), regions (DACH, Nordics, Benelux, EU, Europe, LATAM, Middle East), US states and Canadian and Australian provinces, ~190 business cities with their local spellings (München, Wien, Lisboa), ~200 technologies plus the workspace's own, signal kinds, and the workspace's topics.
2. **Context decides between readings.** "marketing managers" is a department, "marketing agencies" an industry; "at hospitals" is an industry; "Jordan" alone is asked (a name or a country?), "in Jordan" is the country; "New York" is asked (city or state); "startups" is asked (small or young?); everyday words ("saved", "hot", "lost") only mean a filter on a page that has it. A word that is a filter but not on this page leaves a note and stays a keyword.
3. **Confidence.** Each chip has one. At 0.8 and above it applies; between 0.5 and 0.8 it's **asked**: "Did you mean industry = Transportation, Logistics…, or records that mention logistics?", best guess first, one click each, and the words stay in the keyword search meanwhile. Below 0.5 the words are keywords.
4. **Meaning (the Mac).** e5 vectors of **distinct values**, never one per Directory person. A role in words ("people who run IT", "who's in charge of procurement") becomes the nearest job titles above a floor, one chip "Title like: IT leadership (14 titles)" that is an exact `in (...)` filter on titles (`person.titleValues` in the Directory search; People's `roles`), and can be opened to untick titles. It replaces the rules' reading (leadership levels and a department) only when at least two titles clear the floor. Words the rules didn't know ("Klempner", "restaurantes") are offered as titles or the nearest industry by meaning, and asked. Multilingual (e5 is).
5. **The small Qwen (the Mac, 16 GB and up; off by default, see the gate).** Only the words nothing else placed, with a JSON schema whose values are the page's own (it can't invent a seniority or an industry); the answer is checked again (a known value, words that are in the text, not already a chip). What it finds is **always asked, never applied**. It waits at most 2.5 s; a late answer lands in the cache for the next identical search.
6. **Caching.** Parses are cached by page, words and the workspace's vocabulary (the window's LRU of 500 and the engine's of 500), so typing back and forth costs nothing and the model is never asked twice.

### Each page's filters

| Page | Chips it takes | Where they go |
|---|---|---|
| Find (Directory) | title, title like, seniority, department, industry, country, state, city, company, technology, employees, revenue, founded, email, verified email, phone, LinkedIn | The Directory search body (`DirectorySearchFilters`); the text and its chips are kept with the filters (`sq`, `sc` in the address; saved searches keep them) |
| Companies, Lists | industry (as `category`), city, company and words (`q`), uses/doesn't use (`tech_any`, `tech_none`), signal, topic group, intent tier, score, email, verified email, enriched | The address. Lists: Enter opens Companies with them (Save as list keeps them) |
| People | title (`role`), title like (`roles`), level (`seniority`: owner, director, manager, staff), company and words, email, verified email | The address; `contact_search(…, f)` (migration `20261217100000`) |
| Signals | kind, topic, when (`since_days`), strength, status, company and words | The address |
| Intent | band, trend, topic, intent at least, company and words | The address |
| Opportunities | status, score, company and words | The address |
| Tenders | open only, status, source, words | The address |

On the address pages `sq` keeps the words as typed and `sk` the parameters the reading set, so a new reading clears only those and the page's other filters stay. A chip taken off stays off for that text; a chip the filters popover has since changed stops showing. Nothing is re-read when a search is opened from the address or a saved search.

### Value-vector stores

One folder per kind under `<data>/search/values/<kind>/` (titles, industries, signals, tenders): `vectors.i8` (rows of 384 int8 numbers, e5 "query:" vectors x127, like the topic groups) and `values.txt` (one value a line). The shell maps the vectors file rather than reading it (`src-tauri/src/models/values.rs`), so a big store costs page cache macOS can take back, not the app's memory; the nearest-value scan is `models.knn`'s query mode (`knn.rs search`: the SDOT kernel, four queries a row load, half the cores up to four). Commands: `models.values_append|search|has|stats|close`. A torn append is cut back on the next open.

Filled in the background (`apps/mac/src/engine/search/values.ts`, `ValueIndexer`): the standard industries and ~4,600 labelled titles first, then the Directory's distinct titles (most common first, paged through a Parquet file under the heavy-job cap, `search/directory-titles.ts`), the contacts' titles, signal and tender titles, again when the Directory's search table changes. Batches of 64 through the enrichment slot with a pause as long as the batch took (about half of a few cores), never while the models are paused (battery under 20%, memory pressure) or the step is off.

**Compatible with `feat/directory-ai-clean`'s value cache:** same model, text (`query: <value>`, trimmed) and int8 scale, so its cache can be appended here with `models.values_append`, or this store read in its place.

### ⌘K

One box over everything: the workspace search (`search_workspace`, now also signals, opportunities, tenders, lists and topics), the Directory's people by name, the Mac's meaning results (companies by what their websites say, from the topic groups' `company_embeddings`; signals and tenders by meaning; pages and settings by meaning), and the static pages, settings, actions and workspaces. Keyword hits show at once; meaning hits join a few hundred milliseconds later. All are ranked together (`palette.ts rankPalette`: reciprocal rank fusion, a boost for names that start with what was typed, meaning weighted by its score) and grouped (Companies, People, Directory, Signals, Opportunities, Tenders, Lists, …, Go to, Settings), the group with the best result first. A query that reads like a search for leads ("VPs of sales at logistics companies") offers **Search it in Find** with its chips.

### Settings

Admin › Settings › Local AI models: **Search by meaning** (`search`, on) and **Qwen for search words the rules can't place** (`search_qwen`, off: in the gate its questions were mostly wrong). Without the models (or on the web) the rules are the whole reading.

### Quality gate

`node packages/leads/quality/run.mjs --gate search --bin <climbos-models> [--tier 16gb|24gb] [--bench 2000000]` (`packages/leads/quality/search/gate.ts`). 156 labelled queries (`queries.json`: 86 Find, 25 Companies, 14 Signals, 8 People, 6 each Intent, Opportunities and Tenders, 5 Lists; English 127, German 9, French 7, Spanish 6, Dutch, Italian and Portuguese 2 each, Swedish 1), each with the chips a careful reader would apply and the readings that should be asked. The even half tuned the rules; the **odd half is held out**. Run on 2026-12-01 on the M5 Pro (48 GB) while other gates were loading it; results in `results-search.json`.

| | Held-out precision % | Held-out recall % | With one click % | Asked % | All 156: precision / recall % |
|---|---|---|---|---|---|
| Rules only (the web, a Mac without e5) | 93.4 | 94.5 | 95.2 | 9.0 | 94.5 / 96.9 |
| Rules and meaning (e5) | **99.4** | **96.4** | 97.6 | 12.8 | 99.7 / 98.3 |

Per chip, rules and meaning, all 156 (precision / recall %): seniority 100 / 98.5 (66 values), industry 100 / 96.4 (56; 98.2 with one click), city 100 / 97.6 (41), department 100 / 97 (33), country 100 / 100 (31), title 100 / 100 (17), signal kind 100 / 93.3 (15), technology 100 / 100 (13), employees, when, status, intent, company, title like, score, verified email, trend, source, revenue, founded, doesn't use, enriched, email, open only, phone all 100 / 100 (1 to 10 each), state 85.7 / 100 (6: "Victoria" read as the Australian state). Without meaning, seniority precision is 80%: a role in words falls back to "leadership" levels. Held-out misses: German compounds the rules can't split ("Vertriebsleiter", "Finanzierungsrunden"), "cybersecurity" (not a known spelling), "vets", and "Singapore" (asked city or country).

**Title expansion** (`titles.json`: 22 role phrases in English, German, French, Spanish and Italian against a pool of 4,677 titles, judged by a domain word and, for leadership phrases, a level word; strict: "Rechtsanwalt" counts wrong for "legal"):

| Text embedded, floor, band | Precision % | Titles per role | Roles with 2+ |
|---|---|---|---|
| As written, 0.86, none | 64.8 | 57.4 | 22/22 |
| As written, 0.90, none | 85.7 | 18.1 | 22/22 |
| As written, 0.92, none | 95.2 | 6.6 | 17/22 |
| "Head of X", 0.86, 0.05 | 91.3 | 15.1 | 21/22 |
| **"Head of X", 0.90, 0.05 (shipped)** | **95.6** | **10.3** | **21/22** |
| "Head of X", 0.90, 0.03 | 97.1 | 4.7 | 14/22 |

"Head of X": a leadership phrase ("IT leadership", from "people who run IT") is embedded as "Head of IT", which reads like the titles. Band: only titles within 0.05 of the best one.

**Qwen for leftover words** (only ever asks; schema of the page's own values, free-text fields left out because both models used them for any word): Qwen3-1.7B asked 4 questions on 17 calls, 1 right (25%); Qwen3-4B 6, 2 right (33%). Neither passes, so the switch is off; the rules and meaning stand alone.

### Speed and memory

| Step | Measured |
|---|---|
| Query to chips, rules (in the window) | p50 0.14 ms, p95 0.34 ms (first call per process builds the word lists, 20-70 ms; the engine warms them 3 s after start) |
| Keyword results | Unchanged and instant: the box still searches its words 300 ms after the last key; ⌘K's `search_workspace` over 2,000 companies and 4,000 people (PGlite, `tests/smart_search.test.ts`): median 12.9 ms, slowest 134 ms; meaning results follow about 200 ms later |
| Meaning (embed the phrase, scan the title store, 4,677 titles) | p50 7.2 ms, p95 55 ms; with the rules and the round trip, chips land well inside 300-500 ms after a pause |
| Qwen (if switched on) | 1.7B p50 285 ms, p95 9.4 s (the first call loads it); 4B p50 503 ms, p95 6.3 s: the 2.5 s cap keeps searches from waiting |
| Embedding throughput (background, batches of 64, with the appends) | 232-249 titles a second on the loaded M5 Pro: 2M distinct titles is about 2.5 hours at full speed, about 5 at the indexer's half duty |
| Value store at 2M distinct titles | 815 MB on disk (768 MB vectors, 47 MB text); built from vectors in 33 s; search p50 19-24 ms, p95 31-48 ms (four threads, k 60) |
| Memory at 2M | Searching, a fresh shell process: **14 MB footprint** (the vectors are mapped: 799 MB resident but clean, macOS takes it back first). Adding values: about 260 MB more while a pass runs (the hashes of every stored value, JSON buffers), let go after each pass (`models.values_close`). e5 itself is ~245 MB while loaded (stage 2b) |

### Files

`packages/leads/src/search/` (library and tests), `packages/leads/quality/search/` (gate and labels), `apps/mac/src-tauri/src/models/values.rs` and `knn.rs`, `apps/mac/src/engine/search/` (RPCs, stores, indexer, Directory titles), `apps/web/src/components/smart-search/`, `apps/web/src/lib/smart-search.ts`, `apps/web/src/app/app/[slug]/leads/smart-url-search.tsx`, `.../leads/directory/search/smart-bar.tsx`, `.../command-palette-dialog.tsx`, `supabase/migrations/20261217100000_smart_search.sql`, `tests/smart_search.test.ts`.

## 12. Company profiles and job-post needs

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
- after every successful enrichment (manual, bulk, import, automatic, and Enrich on lists), unless the profile is fresh (30 days, the same `PROFILE_VERSION`) or it is already waiting. These background runs are batched: a stale company joins the workspace's waiting run (payload `company_ids`, at most 100), so a bulk enrichment of 500 makes five requests and leaves the hourly job allowance (200) to people;
- from the weekly signal watch and Check buying intent (`makeWatchOne`), for companies whose profile has gone stale;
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

## 13. The business profile and relevance

Every suggestion climbOS makes reads the workspace's own business profile (Settings › Business profile), through one function: `profileTargets()` in `packages/leads/src/business-profile/targets.ts`. The worker reads it with `loadTargets()` (`apps/worker/src/business-profile.ts`); the web app and the desktop window with `loadProfileTargets()` (`apps/web/src/lib/business-profile-targets.ts`). Smart search's default chips should read the same (`targets.find`).

### The profile

Stored in `business_profiles.profile` (migration `20261218100000_business_profile_v2.sql`), saved field by field with `save_business_profile(ws, fields, edited, decisions)` (anyone who can edit; one transaction with any decisions on suggestions). The first profile's columns stay as they were.

| Part | Field | Used for |
|---|---|---|
| One-line description, description | `oneLiner`, `description` | How climbOS describes the team |
| Keywords | `keywords` | Tender, mention, news and job-post matching; signal relevance |
| What you sell | `workspace_offers` (name, problems, price band, industries, signals, buyer titles) | Opportunities, relevance |
| Who buys | `icp.industries`, `sizes` (employee bands), `revenue` (bands), `regions`, `countries`, `models`, `roles` (title, seniority, department), `techUses`, `techLacks` | The fit score, Find and Directory defaults, offers' empty parts |
| Pains you solve | `pains` | Relevance, opportunities, tenders, mentions, news, job posts |
| Buying triggers | `triggers` (signal kind and optional words) | Weight signal relevance |
| Competitors | `competitors` (plus the growth plan's competitor sites) | Mentions, competitor signals |
| Exclusions | `exclusions.industries`, `companies`, `regions`, `sizes` | A hard filter everywhere |
| Markets, languages | `markets`, `languages` | Places (markets), descriptions |

**Migration, nothing lost:** customers (split into words) and Leads › Settings' target categories became industries; locations and target locations split into countries and regions; the team-size range became employee bands; target tech became "they use"; the intent keywords stayed keywords. `legacyToV2()` is the same rule in TypeScript (`tests/profile-v2.test.ts` compares them).

**Fallbacks:** a part the profile leaves empty falls back to Leads › Settings' scoring targets, then the first profile's customers and locations, so nothing typed before is ignored.

### How each part is read

- **Fit** (`scoreLead`): industries match the company's category or enrichment industries, by words or the same standard industry ("SaaS" and "Software Development"); places word by word with country aliases (UK, England, Scotland…); sizes as a set of bands; a technology the buyers lack counts as a fit only when the company's site was read and doesn't show it (unread is not missing).
- **Exclusions** (`excludedBy` in `score.ts`, `exclusionOf`): a company by name or site; an industry by its own words, or every way of writing a standard industry when the exclusion is that industry's own name ("Moving company" doesn't exclude all logistics); a region word by word; a size band. Unknown facts never exclude. An excluded company scores 0 with the reason (`companies.profile_excluded`), its signals have relevance 0, it gets no intent, no opportunity score and no candidates (its untouched new ones are removed), and Find, the playbook's find leads and alerts leave it out.
- **Relevance** (`signalRelevance`): the best of the team's own offers' relevance, a pain or keyword the signal names (1), a competitor it names (0.9 for competitor and mention signals, else 0.6). A trigger it fulfils lifts it to at least 0.8 (with the trigger's words) or 0.6 (the kind alone), plus 0.2 when it also matches what the team sells; when the team chose triggers, other kinds count three quarters (engagement always counts in full). Capped at 1.
- **Opportunities:** offers as the profile fills them in (an offer with no industries, buyer titles or signals takes who buys and the triggers); with no offers, the pains make one ("What you solve", `offer_id` null).
- **Terms** for tenders, mentions, news and job boards (`loadIntentContext`): keywords, pains, offers and their problems, the intent keywords and the first profile's offerings.
- **Find:** the kind of business and place start from who buys, with the other industries and places one click away; results the exclusions cover are left out and counted.
- **Smart search defaults** (`profileSearchChips` in `business-profile/search-chips.ts`, `components/smart-search/profile-chips.tsx`): under every search box a "From your profile" row offers who buys as the page's own chips, read through smart search's rules so values are the codes and standard names the page filters by (Companies and Lists: the first industry and technologies they use; People: titles and seniority; Find: industries, countries as ISO codes, titles, seniority, department, technologies, staff range). Exclusions become "not" chips where the page has a "not" filter: Find's new Not industry and Not company (the Directory's exclude lists). One click adds a chip (Use all adds them all); added, they are ordinary chips. The Directory (Find) applies them all once when it opens with no filters; cleared chips stay cleared. Pages without such filters (Signals, Intent, Opportunities, Tenders) get none; there the profile already ranks what they show.
- **Directory countries:** the Directory filters on cleaned two-letter codes and drops anything else, so profile countries are mapped by smart search's country lexicon (`countryCode`: "Canada" CA, "UK"/"UK-wide" GB, "Deutschland" DE); `directoryBuyersQuery` uses the same.
- **Strategist and Growth plan** (`planProfileFields` in `business-profile/plan.ts`, `toBusinessProfile` in `lib/strategist.ts`, both site audits): offerings = the one-line description, customers = who buys in a sentence, locations = countries, regions and markets; each falls back to the first profile's text when v2 is empty.
- **Opportunities and who buys:** a candidate needs the buyers' industry, one of the profile's places and one of its sizes (owner, 2026-12-02). Unknown facts don't block; untouched new ones outside are removed. The switch "Opportunities match your buyers' industry, place and size" (`requireBuyerFit`) is on for every workspace, including profiles that never set it; a workspace can turn it off to need the industry only.

### Why suggested

One line built only from what matched (`packages/leads/src/business-profile/why.ts`), at most three parts, for example: "Matches your buyers: logistics, 51–200 staff, Canada · Hiring: operations (a trigger you chose) · Mentions "spreadsheets for routes" (a pain you solve)". Shown in Leads › Find results, Companies, Signals, Opportunities (list and detail), the company page and the Overview's top opportunities (`WhyLine`, `lib/why-suggested.ts`). An excluded company reads "Not suggested: Excluded industry: Casinos".

### AI suggestions for the profile

Settings › Business profile › Suggest from my website / Suggest again queues `profile_suggest` (`apps/worker/src/tasks/business-profile-suggest.ts`): the home page and up to five same-site pages about what the team does, who it serves and what it sells (robots.txt respected, its crawl delay or at least a second between pages, one page at a time), plus any pasted text (7,000 characters). Then, in order (`suggestProfile` in `suggest.ts`):

1. Rules (always): meta description, about-page lines, sizes and business models from wording, countries, "for/serving …" phrases, roles, "alternative to …" competitors, pain sentences, triggers, the page language, service-page headings as offers with any price.
2. GLiNER (Mac): industries, countries, regions, job titles, competitors, software, each with its sentence.
3. e5 (Mac): industries the rules can't name mapped to the nearest standard industry (cosine 0.84 or more).
4. The language model through the AI router (`runAiWith`, `packages/plan/src/ai/run.ts`), local AI feature `profile_suggest` (`suggestBusinessProfile` in `packages/runs/src/ai/profile-suggest.ts`): this Mac's model first when one has passed the feature's gate (`packages/plan/quality/cases.ts` has three cases; until the gate approves a model it stays cloud-backed), then the cloud chain as the logged fallback inside the spending limits (1 credit). The call refuses an answer that keeps no suggestion quoting its page, or drops more than it keeps, so the router falls back. Descriptions, keywords, who buys, pains, competitors, offers.
5. The team's own site is read by these rules and models; `fromCompanyProfile()` adapts the company-profile extractor (section 12, for lead companies) if it is ever used for the team's own site too. The two are separate: section 12 is what a lead company does, this section is what the team sells and who it sells to.

Every suggestion keeps its source (page address or "pasted") and the snippet; a model's suggestion is dropped unless its quote is on the cited page word for word and a list item's words are on that page, or it reads like an instruction. Suggestions already in the profile aren't shown. Each one is Accepted (a list item is added, a text replaces the text, an offer becomes an offer), Edited or Dismissed; Accept all adds every list item and offer but leaves a text the person wrote for its own Accept. Nothing changes the profile by itself; Suggest again replaces only pending suggestions. `fromCompanyProfile()` adapts `feat/ai-profiles`' extractor (its `truth.json` shape, evidence quotes) so it can join the rules for the team's own site when it lands.

### Re-ranking after a change

`save_business_profile()` (and a change to offers, intent keywords or scoring targets, by trigger) queues `profile_rerank` unless one is already waiting. The job (`apps/worker/src/tasks/business-profile-rerank.ts`) waits until the profile has been quiet for 8 seconds (at most a minute), waits while this Mac's background work is paused (Admin › Devices), then runs only the stages the change affects, by hashes stored after the last run (`rerankPlan`): fit (who buys, exclusions), relevance (offers, pains, keywords, triggers, competitors, exclusions; signals keep their topics), scores, opportunities. Only changed rows are written. The page shows a bar, the step and the slowest step so far.

### Every path, before and after (audit, 2026-12-01)

| Path | Read the profile before? | Now |
|---|---|---|
| Fit score (`score.ts`; enrichment, rescore, re-rank, topics, playbooks) | Partly: Leads › Settings' targets, else the first profile's customers and locations; no exclusions | Who buys (industries with standard names and enrichment industries, countries and regions with aliases, size bands as a set, technologies used and lacked), exclusions score 0 with the reason; old targets only for empty parts |
| Leads › Find (map search) | No: empty fields with generic placeholders; no ranking or filtering | Starts from who buys, with the other industries and places as one-click choices; excluded results left out and counted; a why line on each |
| Leads › Find › Directory (Mac) | No | Opens with who buys as filters (titles, seniority, department, industries, countries, technologies; exclusions as "not" filters) |
| Playbook "find leads" (`packages/runs` `leads.find`, plan facts) | Partly: lead targets, else customers | Kinds and places from who buys; excluded businesses left out and counted |
| Signal relevance (`mapTopics`) | Partly: offers only, else offerings and intent keywords; no triggers, pains or exclusions | `signalRelevance`: offers, pains, keywords, competitors, weighted by triggers; 0 for excluded companies |
| Intent and opportunity scores (`refreshScores`) | Through relevance only | Through relevance and fit; an excluded company gets no intent, no opportunity score |
| Opportunity candidates (`generateOpportunities`) | Offers only (none: problem topics) | Offers filled in from who buys and the triggers; the pains make an offer when there are none; none for excluded companies (untouched new ones removed) |
| Technology gaps (`tech-gaps.ts`) | Offers only | Offers as filled in, and the pains' offer; "technologies they lack" also count in fit |
| Tenders (`tender-watch`) | Offerings text and intent keywords | Keywords, pains, offers and their problems (`loadIntentContext`) |
| Mentions (`mention-watch`) | Offerings text, intent keywords, growth-plan competitor sites | The same terms, plus the profile's competitors (by name when there is no site) |
| News and job boards (`news-watch`, `job-board-watch`, `watch-signals`, `intent-watch`) | Offerings text and intent keywords | The same terms as tenders |
| Intent keywords and watch (`intent_settings`) | Keywords were the terms; watch is the team's on/off per kind | Keywords join the profile's keywords; a change re-ranks; watch unchanged |
| Overview's top opportunities | No explanation | Why line per opportunity |
| Companies, Signals, Opportunities lists and detail, company page | No | Why lines |
| Smart search defaults (every Leads search box, Find's Directory) | No: empty box | "From your profile" chips per page (who buys; exclusions as Not industry / Not company on Find); Find applies them when it opens empty |
| Monitoring rules, alerts | Monitoring scope is the team's (tracked, lists, all); alerts on any monitored company | Scope unchanged; excluded companies never alert (signal and score alerts skip `profile_excluded`) |
| Strategist and Growth plan (`packages/plan`, brief, both site audits) | First profile's text | v2 first (one-liner, who buys, places), the first profile's text as fallback |

### Quality gate

`packages/leads/src/business-profile/relevance-gate.test.ts` (fixtures in `relevance-gate.fixtures.ts`): eight fixture sellers (manufacturing, agency, clinic, logistics, SaaS, construction, hospitality, education), each with the free text it had before and a v2 profile; one pool of 1,080 companies (12 industries, each written six ways, 5 countries, 5 sizes), 1,600+ signals (each industry's need in three wordings, other industries' needs, and noise) and 30 tenders. Labels are each item's hidden truth, never its wording. R-precision: the share of the top k that are right, k = min(20, right answers in the pool). "Before" is how the paths read the first profile (and, for opportunities, offers made with "Add from your profile").

| Path | Before | After | Excluded items shown, before → after |
|---|---|---|---|
| Leads by fit | 45.5% | 96.7% | 5 → 0 |
| Signals by relevance | 55.0% | 100% | 12 → 0 |
| Opportunities by score | 8.5% | 94.6% (43.3% with the switch off: industry only) | 3 → 0 |
| Tenders by match | 29.2% | 41.7% | 0 → 0 |
| Find's default filters | 0% (none) | 100% | – |

Opportunities: by default a candidate needs the buyers' industry, place and size, 94.6%. With the switch off (industry only) a logistics firm in the wrong country with a dispatcher job still gets one, 43.3%. Tenders: three per seller and a short pain ("maintenance") also matches "grounds maintenance". Per seller: `PROFILE_GATE=<file> npx vitest run packages/leads/src/business-profile/relevance-gate.test.ts`.

### Performance

`PROFILE_PERF=<file> npx vitest run tests/profile-perf.test.ts` (5,000 fixture companies, 15,000 signals, PGlite, loaded M5 Pro, 2026-12-02): the first re-rank (all four stages) 6.8 s; a pains change (relevance, scores, opportunities; no fit) 4.5 s; a who-buys change (fit, scores, opportunities; no relevance) 9.7 s. Each page of 500 is its own transaction, so the event loop and the screens stay free. `profileTargets()` 0.05 ms a call; `signalRelevance()` 9 µs a signal. The why lines cost three small reads for the rows on screen (at most 100).

## 14. Job start date and geo location

Two Directory person fields the owner asked for on 2026-12-02 ("job start selector dropdown", "geo location selector dropdown"), end to end. Shared code: `packages/leads/src/directory-fields/` (export `@climbos/leads/directory-fields`), browser-safe, used by the import, the engine, Find, People, smart search and the assistant.

### Import: the field catalogue and suggestions

- **Targets** (`DIRECTORY_FIELDS` in `packages/leads/src/directory.ts`, labels and groups in `DIRECTORY_FIELD_CATALOGUE`): new **Job start date**, **Geo location**, **Latitude** and **Longitude** (a pair), and **Seniority** and **Department** columns, beside the existing ones. `mappingTargetOptions()` is the dropdown's list.
- **`suggestMapping(headers, sampleRows)`** returns `{ mapping, suggestions }`: per column the target, a confidence and why ("From the header", "From the header and the values (5 of 5 fit)", "From the values: 9 of 10 look like email"). Headers are matched exactly, then with a person prefix stripped (`person_location_city` -> City); a company prefix (`organization_`, `company_`) only ever matches company fields, so `organization_location_city` stays extra. Weaker clues inside longer headers (`*_geojson`, "start date", "seniority", "functions"). Then a value sniff (emails, LinkedIn links, coordinates, standard seniority and department values, dates when the header says start/since/joined, phones, domains); values alone stay below 0.8. Each field goes to one column, the surest first; half a latitude/longitude pair stays extra. Admin › Directory's import dialog reads it through `apps/web/src/app/admin/directory/mapping-adapter.ts`.
- **Seniority and department values** (`mapSeniorityValue`, `mapDepartmentValue`): standard keys and labels, a word list (Apollo's functions: `media_and_commmunication` -> Marketing, `business_development` -> Sales, `product_management` -> Product, `medical_health` -> Medical and health), then the Directory clean-up's title rules. A column's value wins over what the title suggests (`seniority_column`, `department_column` on the row; merge fields `seniority` and `department`; search falls back to the AI clean-up's reading of the title, then the title rules).

### Job start date

- **Parsing** (`parseJobStart`): `2017-06-01`, `2017-06`, `06/2017`, `Jun 2017`, `June 2017`, `2017`, `2017/6/1`, `6/1/2017` (month first unless the first number can't be a month), `1 June 2017`, ISO timestamps and Excel day numbers (42887 = 1 Jun 2017). Stored with its precision as an ISO date of reduced precision: day, month or year. Future dates (the earliest possible day after today) and dates before 1950 are refused, as are unreadable ones; the import counts them (`job_start_bad`, "left out N job start dates in the future, before 1950 or unreadable") and the ones written another way (`job_start`).
- **Filters** read a month as its 1st and a year as 1 January (`jobStartDay`; DuckDB `JOB_START_DAY` in `searchtable.ts`, Postgres `public.job_start_day()`).
- **Display** (`roleSinceText`): "In role since Jun 2017 (8 yrs)", "In role since 2017 (9 yrs)", "under a month"; a year-only start never claims months. Nothing at all when unknown. Find's rows (a quiet line under seniority), the person sheet (header line and a "Started in role" row with the full day), Leads › People's rows and the person page.
- **Which source wins:** a merge field (`job_start_date` in `MERGE_FIELDS`, with provenance): verified, then source trust, then newer. An edit is parsed the same way (`climbos_directory_edit`). Added people copy it to `contacts.job_start_date` (a trigger on `directory_reveals`), and later changes reach linked contacts (`SHARED_CONTACT_FIELDS`).

### Time in role

Presets: started in the last 3, 6 or 12 months, 1–3 years in role, 3+ years in role, or a custom range of start days (the app's date pickers). `timeInRoleRange()` turns them into start-day ranges on today (3m: today − 3 months … today; 1–3y: today − 36 months … today − 12 months; 3y+: up to today − 36 months). Find and the Directory search: `person.timeInRole`, facet `time_in_role` (one count per preset, overlapping, with the other filters applied), address `tir=3m` or `tir=2024-01-01..2024-06-30`, saved with saved searches. People: `contact_search(f.time_in_role)`, counts from `contact_filter_counts()`, the same address key.

### New in role (signal)

- **Kind** `new_in_role` (category leadership, base strength 0.75, label "New in role"; in `SIGNAL_KINDS`, `KIND_CATEGORY`, `TRIGGER_LABEL` "Someone new in a buying role", and the SQL lists). A contact with a company whose start (day or month precision; a year alone is too rough) is within 90 days gets one signal per start (trigger `contacts_new_in_role`, dedupe `role:<contact>:<start>`), dated from the start (`event_at`), titled "Started as Chief Technology Officer in Oct 2026", with `contact_id`.
- **Freshness** (`KIND_DECAY.new_in_role`): 100% to 30 days, 85% to 60, 60% to 90, 10% to 180, then nothing. It counts in Signal, Intent (by relevance), Timing and Opportunity like any other evidence.
- **Profile-driven:** `signalRelevance` reads the title from the signal and, when it fits a buyer role of the business profile (`buyerRoleMatch`, by function and seniority), lifts relevance to at least 0.85 with "a buyer you target (CTO)" in why suggested. A team that chose it as a trigger gets the trigger lift too.

### Geo location

- **Parsing** (`parseGeo`): a point (`40.71, -74.01` or `-74.01, 40.71`), an area's two corners (`-74.26,40.92; -73.70,40.50`, Apollo's `person_location_geojson`), GeoJSON (Point, Polygon, MultiPolygon, Feature: the box and the centroid), WKT `POINT(lng lat)`, or separate latitude and longitude columns. The order of two numbers is read by range, then by the row's country column (the country's box from the place list), then by the nearer known place; otherwise a point is lat,lng and corners lng,lat. Stored as `lat,lng` or `lat,lng;s,w,n,e`, **rounded to two decimals (about 1 km), never more precise**, and never shown raw. Unreadable values are counted (`geo_bad`).
- **Filling missing places** (`nearestPlace`, `GEO_FILL_KM` 30): a blank city and region come from the nearest listed place in the row's country, a blank country from the nearest place; their provenance is `geo:<source>` with trust 25 (`DEFAULT_TRUST.from_geo`), below a file's own columns (50), so a file's value always wins. A country from coordinates blocks like any other (EU, EEA, UK, Switzerland).
- **Distance filter:** "Within 25 / 50 / 100 km or mi of <place>": a city from the offline place list in the app's combobox, the unit by the Mac's region (miles in the US and UK, a km/mi switch), kept in the address (`near=lat,lng,km|unit,label`) and saved searches. The engine filters the search table's rounded `geo_lat`/`geo_lng`: a box first (split across the antimeridian), then the great-circle distance (`nearSql`); People uses `public.geo_within()`. People without a location aren't included.
- **Place list** (`directory-fields/places.ts`, data `places-geonames.ts`): **GeoNames cities15000** (31,809 places with 15,000 people or more, sections of cities and former places left out) and region names from `admin1CodesASCII`, CC BY 4.0, credited in NOTICE, **downloaded 2026-12-02**. Kept per place: name, ASCII name, initials when GeoNames lists them ("NYC", "SF", "KL"; airport codes left out), country, region (readable name; the Directory's code in the US, Canada and Australia), lat/lng to two decimals, population for ranking. Labels read "Austin, Texas", "Toronto, Ontario", "London, England, GB"; a filled city uses the Directory's spelling ("New York City" fills "New York"). Gzipped and base64'd into one module (808 kB; 1.28 MB of text, 606 kB gzipped) that is a **separate chunk loaded only when** the distance filter shows, a search says "near/within/around", the assistant names a place, or an import or the promotion reads coordinates (`await loadPlaces()`); the lookups answer nothing before. Loaded: 93–110 ms, about 4.5 MB of heap plus 3 MB of typed arrays (the list is kept in columns), nearest place 2.5 µs, a name search 3 ms; dropped after 10 minutes unused (the loaded module, about 7 MB, stays once used). **Updating:** download both files into a new empty folder outside the repository, unzip there, run `node scripts/geo-places.mjs <folder>/cities15000.txt <folder>/admin1CodesASCII.txt --date YYYY-MM-DD` from the repository root, delete the folder.

### Smart search

On Find and People only: "CTOs who started this year" -> Title CTO + Time in role "Started since 1 Jan 2026"; "new VPs of sales in the last 6 months" -> VP + Sales + "Last 6 months"; "who joined last year", "started in 2024", "newly appointed", "in role for more than 5 years"; "near Chicago" -> within 50 km (30 mi where miles are used); "within 50 miles of Austin". These patterns run before the date patterns (which would read "this year" as Signals' When). "new companies", "founded in 2015" and "New York" are unchanged; on Signals "new CEO" stays a leadership signal. Gate (`--gate search`, rules only): 11 new cases (Find, People and a founded control); time_in_role 100/100, near 100/100; overall rules all 94.8 / 97.1% (was 94.5 / 96.9%), held-out 93.9 / 95.0% (was 93.4 / 94.5%), 167 queries.

### Assistant

`search_directory` takes `time_in_role`, `started_from`/`started_to`, `near` (a city name from the place list), `within` and `unit`, and returns each person's "In role since …"; `smart_search` reads the same phrases. `explain_record` lists the company's people with their time in role and names those new in role in its summary (it also reads the real signal and opportunity columns now).

### Existing data: promoting kept columns

Files imported before these targets kept `job_start_date` and `person_location_geojson` as extras. A one-time background Directory job, `directory_promote_extras` (`promote.ts`, queued when climbOS opens a directory without `promote-extras.json`), finds such extra keys with the same suggestions, reads their values as an import would, adds them as supplementary source rows of the same dataset, row and token (source rows never change; places from coordinates with the `geo:` token), marks those people changed and re-merges them (incremental, or a full rebuild past 30% of the directory), with a live bar in Admin › Directory. Older Parquet files read the new columns as empty through schema stubs (`schema.ts`: an empty file with today's columns listed beside every read).

### Speed (1M rows, M5 Pro shared with other builds, load average 14–19; `bench-job-start.ts`)

| | Import | Engine peak RSS |
|---|---|---|
| main (cb26362a), the four columns kept as extras | 17.2, 17.8, 18.4, 19.5 s | 0.86–1.55 GB |
| this branch, kept as extras | 17.1, 19.0, 19.7, 19.8 s | 0.72–1.54 GB |
| this branch, mapped (dates, seniority, department, geo, places filled) | 16.3, 17.4, 17.6 s | 0.87–1.50 GB |

No slower within the noise (mapping them is the cheaper path: the extras JSON is smaller). With GeoNames (2026-12-02, the machine at load 23–29): import 22.2–30.6 s against 24.4–29.4 s with the starter list in alternating runs; searches no filter 44–46 ms, within 50 km of Chicago 44–54 ms, within 100 mi of Austin and 1–3 years 41–43 ms, nobody in range 6–7 ms (the starter list's alternate runs: Chicago 41–49 ms). `suggestMapping` on 14 columns and 5 rows: 1.4–1.6 ms. Searches on the 1M directory (median, facets including Time in role): no filter 33–39 ms, Time in role 12m 9–37 ms, within 50 km of Chicago 32–35 ms (113,637 people), within 100 mi of Austin and 1–3 years 35 ms, a radius with nobody 5–7 ms.
