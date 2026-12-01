# climbOS intelligence and opportunity engine

The owner's spec (2026-12-01): a B2B intelligence system for every industry, covering company and contact enrichment, technology, financials, buying intent, buying signals, AI-detected problems and opportunities, explainable scores, alerts and a unified evidence trail. This document turns that spec into a plan that fits climbOS as it is. Its sections:

1. The owner's decisions.
2. What climbOS already has.
3. The architecture.
4. The order of work.
5. Where each piece of data comes from.

## 1. Decisions (owner, 2026-12-01)

| Question | Answer |
|---|---|
| Who it's for | The owner's team only. Data stays per workspace, with Owner/Admin/Member roles as today. No multi-customer product, billing or tenant onboarding. |
| Data providers | Free and public sources first, plus cheap pay-per-use ones once the owner adds a key: DataForSEO, Hunter and Serper (Serper is already set up). No enterprise contracts: Apollo, People Data Labs, Similarweb, Semrush, Ahrefs, Bombora, 6sense, G2 Buyer Intent, Crunchbase. |
| First-party intent | Yes, with consent. A small script on the team's own websites sends visits to the Cloudflare relay (`sync.climbos.app`), and the Mac app collects them. A visitor is tied to a person or company only when they identify themselves (a form, a tracked email click). No reverse-IP identification. |
| AI | Local first, cloud for depth. Qwen on the Mac sorts and labels signals for free. A cloud model, through climbOS's existing AI runs, writes full opportunity explanations for the top companies, with a weekly cap like `intent_match` today. |
| Navigation | Folded into existing screens. Leads gets Signals, Intent and Opportunities views. A company page gets tabs (Overview, Company data, Contacts, Technologies, Financials, Digital presence, Intent, Signals, Opportunities, History). Overview gets the intelligence summary and charts. Data sources go in Admin. |
| What the team sells | Taken from the business profile (Strategist and the intent keywords for the offer), plus an editable list of offers and the problems each one solves. |
| Order | Opportunities and the four explainable scores first, then more signals, then first-party tracking, then the rest. |
| Alerts | In-app (bell), macOS notifications, and a daily email digest sent the way climbOS already sends notification emails. Each event alerts once. |
| Release | 1.1.00 ships together with the first intelligence phase. |
| Reddit, LinkedIn | Through Serper (Google search with `site:` queries): public posts, job posts and appointment news, as search-result titles, snippets and links. No Reddit API, no LinkedIn scraping, nothing behind a login. |

**Not applicable from the spec.** climbOS doesn't use Convex for data; Convex only runs Google sign-in. Data lives in Postgres (PGlite on the Mac) with migrations, plus the Parquet/DuckDB Directory. Everything below uses those.

## 2. What climbOS already has (the starting point)

| Spec area | Already in climbOS | Gap |
|---|---|---|
| Evidence and event store (G) | `company_signals`: kinds, strength, `event_at`, source, `source_url`, a one-line reason, `dedupe_key`; person-level engagement signals. `companies.facts`: each field stores value, source, date, url and confidence. | Verification status (verified, provider-reported, estimated, AI-inferred, outdated), first/last seen, status history, signal categories and a topic link. |
| Company enrichment (A1) | Website reading, Wikidata, Companies House, SEC EDGAR, GLEIF, OpenStreetMap, Overture, NPI, licences, Common Crawl, Wayback, crt.sh, DNS tools, the Directory's merged companies. | Legal/trading names, parents and subsidiaries, competitors, certifications, a hierarchical industry taxonomy. |
| Contacts (A2) | People found on company sites, GLiNER names and titles, email patterns and guesses, Reacher verification, phones (libphonenumber), roles. | Buying roles (decision maker, economic buyer and so on), department and seniority, timezone. Employment history and education need paid providers, so they stay "not available". |
| Technology (A3) | `tech.ts` and `tech-rules.ts`, DNS SPF/TXT tools, GitHub org. | First/last detected per technology, adoption, removal and replacement history, categories and vendors, evidence URL, gaps. |
| Financials (A4) | Form D funding, SEC EDGAR facts, government awards. | Reported figures from EDGAR XBRL and Companies House accounts, each labelled reported or estimated. |
| Digital presence (A5) | Site audit, CrUX, PageSpeed, Search Console sync (google-sync). | Traffic and keywords through DataForSEO (pay-per-use, once a key is added). |
| Intent (B) | `intent_settings` (weights per kind, watched kinds, offer keywords, learned weights), intent score on companies and contacts, intent detectors, engagement, `intent_match` (AI "Likely need"), intent notifications. | A topic taxonomy (hierarchical, custom), strength bands (Very High to Very Low), trends (rising, falling, new, renewed, spike), first-party site events. |
| Signals (C) | Hiring (job boards), page changes, registry changes, funding, leadership, expansion, news (RSS), tool change, advertising, Hacker News, GitHub, government awards. | Open tenders (SAM.gov, TED, Find a Tender, Contracts Finder), Reddit and LinkedIn mentions via Serper, tech change history, compliance, competitors, a fuller category taxonomy. |
| Opportunities (D) | `intent_match`: one "Likely need" line per hot company. | Opportunity records: problem, evidence links, solution, offer, decision-maker, next action, labels, status (save, dismiss, reviewed, assigned, notes), history. |
| Scores (E) | Fit score (`score.ts`, explainable), intent score. | A signal score, an opportunity score (configurable 30/30/25/15 weights), freshness decay profiles per signal type, a full explanation panel, safeguards for missing, duplicate and contradictory data. |
| Providers (F) | Free sources each with polite fetching, a source cache, pinned fetch and a registry; Serper, Reacher, DataForSEO slots. | One adapter interface with status, rate limit, retries, usage and attribution, shown in Admin › Data sources. |
| Automation and alerts (J) | Worker task list with cron (`watch-signals`, `intent-daily`, `rescore`, `bulk-enrich`), notifications and notification emails. | Monitoring rules (companies, industries, technologies, topics, keywords, frequency), alert types, de-duplication, macOS notifications, a daily digest. |

## 3. Architecture

- **One evidence store.** `company_signals` stays the single place every observation lands: enrichment changes, technology detections, intent events, buying signals and site visits. New columns: `category`, `topic_id`, `verification` (`verified | reported | estimated | inferred | unverified`), `first_seen_at`, `last_seen_at`, `status`, `confidence`, `relevance`. A status change writes a history row instead of overwriting. Duplicates are stopped by `dedupe_key`, with normalised URLs, domains and time windows.
- **Topics.** An `intent_topics` table (parent, kind = category / industry / competitor / product / service / problem, workspace-owned custom topics), seeded with a multi-industry starter set. Signals and site events link to topics.
- **Scores.** Four 0–100 scores per company, each stored with its explanation: contributing factors, positive and negative factors, missing data, freshness and confidence.
  - The fit score is today's, extended.
  - The intent and signal scores weight each item by a freshness decay profile per kind. The defaults are 100/85/65/40/20/5% across 0–7, 8–30, 31–60, 61–90, 91–180 and 180+ days.
  - Opportunity = 30% fit + 30% intent + 25% signal + 15% timing. Low confidence or missing data pulls the score down; contradictory evidence is flagged.
  - Weights and profiles live in `intent_settings`.
- **Opportunities.** Generated in two steps.
  - Rules and local Qwen group fresh evidence into candidate problems, each matched to the team's offers.
  - For the top candidates, a cloud AI run writes the explanation. Every claim must cite evidence ids; claims without evidence are dropped. Each item carries a label: Verified fact, Observed signal, AI-inferred problem, Potential opportunity or Recommended action.
  - Records keep status, assignee, notes and history.
  - Creating an outreach task never sends anything by itself.
- **Providers.** One adapter shape: `name`, `status`, `auth`, `rateLimit`, `retry`, `usage`, `map()` to evidence, and attribution. Keys stay in the Mac's Keychain-backed local keys, admin-only.
- **First-party tracking.**
  - A script under 3 KB with a consent banner.
  - The relay Worker accepts events for registered sites and queues them per workspace.
  - The Mac app pulls them and turns them into signals.
  - Nothing is identified without a form fill or a tracked click.
- **Performance** (see "Performance and memory" in mac-architecture-plan.md). Everything runs as background jobs with pagination and indexes. Pages load only what is visible. The memory and launch budgets in `perf-budgets.json` must still pass.

## 4. Order of work

1. **Scores and opportunities.** Evidence columns and history; topics; four scores with decay and explanations; offers from the business profile; opportunity generation (local plus cloud, capped); Leads › Opportunities, Signals and Intent views; company page tabs; Overview summary and charts from real records. **Built on branch `intel/step1` (2026-12-02, not merged): see "Step 1 as built" below.**
2. **More signals.**
   - Open tenders: SAM.gov (free key), TED (free), Find a Tender (UK, free), Contracts Finder (open notices).
   - Technology history: adopted, removed, replaced.
   - Reported financials from EDGAR XBRL and Companies House accounts.
   - Leadership changes.
   - Reddit and LinkedIn mentions through Serper.
   - Compliance and competitor signals.
   - Signal category taxonomy.
3. **First-party site intent.** Script, consent, relay ingestion, strength bands, trends. **Built on branch `intel/step3` (2026-12-01, not merged): see "Step 3 as built" below and `docs/site-intent.md`.**
4. **Alerts and monitoring.** Monitoring rules, alert types, in-app, macOS and daily digest, de-duplicated. **Built on branch `intel/step4` (2026-12-01, not merged): see "Steps 4 and 5 as built".**
5. **Providers and data sources.** Admin › Data sources with status and usage; DataForSEO and Hunter adapters once keys exist. **Built on `intel/step4` with step 4.**
6. **Quality pass.** Tests across industries, security checks, the performance budget, documentation (taxonomies, scoring method, configuration). **Done on branch `intel/qa` (2026-12-01, not merged): see "Step 6 as built" below and [intelligence-reference.md](intelligence-reference.md).**

Each step lands with tests and passes the release memory budget. 1.1.00 ships after step 1.

## Step 1 as built (branch `intel/step1`, 2026-12-02)

| Piece | Where | Status |
|---|---|---|
| Evidence columns (`category`, `topic_id`, `verification`, `first_seen_at`, `last_seen_at`, `status`, `confidence`, `relevance`), backfilled | migration `20261202100000_intelligence.sql`; `packages/leads/src/intel/taxonomy.ts` mirrors the SQL | Done. Categories come from the kind (`signal_category`); a kind it doesn't know is `other` until mapped there. The kind check constraint is untouched. |
| Dedupe | trigger `company_signals_evidence`; `insertSignals` keeps `on conflict do nothing` | Done: a repeat without a dedupe key (same kind and subject, same normalised link or same words, within 30 days; engagement excepted) only moves `last_seen_at`. Scores also count duplicate reports once. |
| Status history | `company_signal_history` (append only), `set_signal_status()` | Done. |
| Topics | `intent_topics`: 13 categories, 10 industries (manufacturing, retail, professional services, healthcare, finance, logistics, construction, hospitality, technology, education), 54 problems and services; workspace topics via `save_intent_topic()` | Done. Mapping: keyword rules, then e5 (Admin › Local AI models › "Signal topics by meaning"; default off since the leftovers' quality gate) only where the rules found just a category. |
| Four scores and timing, explanations, decay profiles, bands, trends | `packages/leads/src/intel/scores.ts`, `decay.ts`, `bands.ts`; `company_scores`, `company_score_history`; `intent_settings.score_weights`, `decay_profiles`, `bands` | Done. SQL `intent_recency` now uses the default profile (100/85/65/40/20/5). Owner and Admins only change weights, profiles and bands (a trigger on `intent_settings`, so the older `save_intent_settings` is covered too). |
| Recompute | `apps/worker/src/tasks/intel.ts`: hourly `intel_refresh` (new evidence only), the daily intent pass (decay and AI), and the `rescore_companies` job (Refresh now) | Done, incremental via `intel_due_companies()`. No new job kinds. |
| Offers | `workspace_offers`; editor on Settings › Business profile; "Add from your profile" reads What you sell and the intent keywords | Done. |
| Opportunities | candidates by rules (and Qwen, Admin › Local AI models › "Opportunity problems by Qwen", default off); decision-maker by buyer title and seniority; cloud `opportunity_explain` (1 credit, `opportunity_weekly_cap`, default 10); uncited statements dropped in code; labels set in code | Done. Supersedes intent_match's "Likely need" in the daily pass; old answers still show where no opportunity exists. Status, assignee, notes, history, tasks (never send), CSV export. |
| Screens | Leads › Opportunities (list and detail), Signals, Intent; company page tabs; Overview "Intelligence" card; Leads › Scoring "Opportunity scoring" and "Topics" | Done, each with its desktop twin. |

**Left from step 1:** ~~the Companies list's Hot/Warm/Cold pill~~ (done on `intel/step4`: the band pill with the evidence on hover, Hot/Warm/Cold only while a company has no intelligence score); ~~the quality of e5 topic placement and Qwen problems hasn't been through the quality gate~~ (done on `intel/leftovers`, see Leftovers as built); the step-2 kinds are now mapped (see Step 2 as built).

## Step 2 as built (branch `intel/step2`, 2026-12-01)

| Piece | Where | Status |
|---|---|---|
| Source adapter (name, auth, rate limit, retry, usage, cost, terms, attribution, date checked) | `packages/leads/src/intel-sources/adapter.ts` (`@climbos/leads/intel-sources`, server only); runs recorded in `intel_source_status` (last run, cursor, usage, requests today; Owner and Admins read) | Done for every new source. Admin › Data sources (step 5) can read it. |
| Open tenders | `intel-sources/tenders.ts`; daily `tender_watch` (queue `tenders`); tables `tenders`, `tender_matches` (status new/saved/dismissed, `set_tender_status()`); `tender_search()`; Leads › Tenders | Done. A notice is stored only when it mentions a workspace's offer terms (intent keywords and business profile offerings) or its buyer is a tracked company; the buyer company also gets a `tender` signal. Contact people are never stored. Tenders count fully until their deadline. |
| Technology history | `company_tools` + `category`, `vendor`, `evidence`, `evidence_url`, `confidence`, `detected_by`, generated `status` (active, unconfirmed, removed); new groups cms, payments, cdn, security, consent, support, other; ~95 more rules in `tech-rules.ts` with vendors; `detectTechEvidence()`; replaced-tool signals (`tool_change`, `change: "replaced"`, same group within 45 days); DNS tools get their own history | Done. "other" (frameworks, fonts, libraries) is history only, never a signal. Technologies tab reads the history. |
| Reported financials | `intel-sources/financials.ts`; `company_financials` (basis is always `reported`); weekly `financials` detector | Done. SEC: annual 10-K/20-F/40-F revenue, net income, total assets. Companies House: the latest accounts, downloaded only when the filing is new; iXBRL figures only (dimensionless contexts, ISO currency, tags that agree). Large companies usually file PDFs, so UK revenue is often not available; micro and small accounts give net assets, current assets, cash. Signals: revenue up 15%+ or down 10%+, profit or loss turning, net assets turning negative, only for filings under 400 days old. Financials tab reads the figures. |
| Leadership | `intel-sources/leadership.ts` (team page, weekly `team_page` detector), `directorResignations()` (Companies House), appointment news and LinkedIn appointment posts (`mention_watch`) | Done. Only roles are kept (names hashed with the domain); a departure needs two checks without the person; a page that loses most executives at once is a redesign, not news. |
| Reddit and LinkedIn mentions | `intel-sources/mentions.ts`; daily `mention_watch` (queue `mentions`); company signals (`mention`, `hiring`, `leadership`); workspace-level `market_mentions` (switching from a competitor, looking for a provider) | Done. Search results only (title, snippet, link, date); purpose `mentions` on the one search service, cached 6 days, metered against `lead_settings.mention_searches_daily_cap` (default 25) inside the monthly cap. Companies cut short by the cap come first the next day. |
| Compliance and competitors | `intel-sources/compliance.ts`; weekly `compliance` detector | Done. Certifications stated on the home page and up to two trust/security pages, `/.well-known/security.txt`, consent tools; the workspace's competitors (Grow's competitor sites) linked or named on their site, or a competitor's product in their stack. All "observed", not checked with the certifier. |
| Evidence model | migration `20261202302000_intel_step2_evidence.sql`; `taxonomy.ts`; `decay.ts` `KIND_DECAY`, `signalFreshness()` | Done. Categories: tender → procurement; financials, social (mention), compliance, competition (competitor). Verified: sam_gov, ted, find_a_tender, team_page; reported: serper_reddit, serper_linkedin. Built-in decay: financials and compliance slow, competitor slower than default, mention fast. |
| Switches | Admin › Settings › Sources: `source_tenders_sam_gov`, `source_tenders_ted`, `source_tenders_find_a_tender`, `source_tenders_contracts_finder`, `source_financials`, `source_team_pages`, `source_social_mentions`, `source_compliance` (default on); key slot `sam_gov` (Admin › API keys) | Done. |

Merging with other branches: the step 2 migrations extend every list (kind and detector checks, default strengths, detector kinds, save_intent_settings' known kinds, key slots, search purposes, tool groups) from its current definition. A later migration that rewrites `intent_default_strength()`, `intent_detector_kinds()` or `save_intent_settings()` with a fixed list must keep the step 2 kinds; `tests/intent.test.ts` and `tests/intel-step2.test.ts` check every kind has a default strength.

**Left from step 2:** ~~no UI for `market_mentions` or the daily mention cap; the SQL intent score decaying tenders by age~~ (all done on `intel/step4`: Leads › Signals › Mentions, the cap in Admin › Data sources, `intent_signal_freshness()`); SAM.gov is untested against a live answer (no key yet: the fixture is GSA's published example); Companies House filing history and document metadata fixtures are built from the API reference (no key); Serper answers in tests are constructed; Wappalyzer's subset still covers only its original eight groups.

## Step 3 as built (branch `intel/step3`, 2026-12-01)

Details, the privacy wording and the relay's deploy steps: `docs/site-intent.md`.

| Piece | Where | Status |
|---|---|---|
| Sites | `workspace_sites` (migration `20261203100000_site_intent.sql`): domains, public site key, consent mode (climbOS banner, or the site's consent tool calling `climbos.consent(true)`), strict mode (default on: nothing before consent), page rules, "add people from forms", retention 30-365 days. `save_workspace_site()` / `remove_workspace_site()`: Owner and Admins, audited | Done |
| Script | `apps/relay/src/site-script.ts`, served by the relay at `sync.climbos.app/site/<key>.js` with the site's settings (4.5 KB, under 3 KB gzipped). DNT and GPC switch it off; first-party id in localStorage after consent; page views, time on page, forms with an email, `data-climbos-cta` clicks, `climbos_cid` | Done |
| Relay | `apps/relay/src/site.ts`, `SiteQueue` Durable Object per site key: registered keys and their domains only, 16 KB / 20 events, rate limits per site and visitor, queue deleted once pulled, 30-day expiry, country only | Done, **not deployed** (owner deploys; steps in the doc) |
| Ingestion | `apps/worker/src/tasks/site-intent.ts` from the Mac's `site_events_pull` (every 5 minutes, sending Mac only) and `site_prune` (daily) in `apps/mac/src/engine/site/`. Incremental aggregates per visitor/day/page, sessions, daily stats; identification by form or click id with earlier visits attached; engagement signals (source `site`) per visitor, day and signal | Done. No new signal kinds and no new job kinds (cron tasks only) |
| Bands | Demo/quote/contact Very High; pricing, comparison, integrations, demo page, repeated evaluation High; case studies, docs, webinars, security, return visits, CTAs Medium; general content Low; a single generic visit Very Low; careers none. `intent_settings.site_bands`, `save_site_bands()` (Owner and Admins) | Done |
| Click ids | `siteClickId()` / `site_click_id()`: outreach adds `climbos_cid` to tracked links to the team's own site domains | Done |
| Screens | Admin › Websites (Mac app): setup, snippet, live status ("We received an event 12 s ago", polled only while visible), settings, signal strength. Leads › Intent "From your website"; company and person pages "Website visits" | Done, desktop twins (actions `DESKTOP_AS_IS`) |
| Privacy | Deleting or erasing a person deletes their website rows (also email-only matches); retention pruning; audit entries | Done |

**Left from step 3:** the relay isn't deployed; ~~Admin › Websites' engine endpoints aren't wired in the experimental window runtime~~ (done on `intel/leftovers`); not tried in a built app with a real site (the Worker was exercised with `wrangler dev --local` and curl, and the whole path in tests with the relay's queue code on node:sqlite); the `/t/c` click redirect itself still runs on the web app (checked on `intel/leftovers`: it has to stay on a public host, see `docs/site-intent.md`).

## Steps 4 and 5 as built (branch `intel/step4`, 2026-12-01)

| Piece | Where | Status |
|---|---|---|
| Monitoring rules | `intent_settings.monitor` (scope tracked/lists/all, chosen companies, industries, locations, technologies, topics, signal categories, competitors, frequency) beside the existing `watch` and `keywords`; `save_monitoring_rules()` and a guard trigger (Owner and Admins); `packages/leads/src/intel/monitor.ts`; Leads › Scoring › Monitoring and alerts | Done. `monitor_allows()`, `monitor_interval()` and `monitor_category_on()` are patched into `signal_watch_targets()` and `intent_watch_targets()` from their current definitions (so the site watch, the register/news detectors and the mention watch follow them); with no rules they behave as before. The watches now run daily and each company rests for its workspace's frequency (weekly by default). The mention watch uses only the chosen competitors. |
| Alerts | `intel_alerts` (unique per workspace and event key: `signal:<id>`, `intent:<company>:<streak start>`, `jump:<company>:<day>`, `tender:<id>`), `record_intel_alerts()`; `packages/leads/src/intel/alerts.ts`; hourly `intel_alerts` task (`apps/worker/src/tasks/alerts.ts`, after `intel_refresh`) | Done. Types: high-value signal, newly High/Very High intent (from score history), tender match, funding, leadership, relevant job post (relevance or keywords), technology replaced, expansion, opportunity-score jump (configurable, 20 points by default, once a week), and website intent (step 3's engagement signals with source `site` in the High or Very High band). Per-type on/off and minimum strength (`intent_settings.alert_rules`). Only monitored companies, watched categories and kinds that are on. |
| Channels | in-app: `notifications` rows `alert.<type>` (no notification category, so never emailed one by one); macOS: `apps/mac/src/engine/alert-notifier.ts` + shell command `notify` (`src-tauri/src/alerts.rs`); digest: hourly `alert_digest` task, Resend with `NOTIFICATIONS_FROM_EMAIL` and `APP_URL` as `notification-emails.ts` | Done. Each person picks channels in Settings › Notifications (`user_settings.alert_prefs`: in-app, Mac, digest, digest hour in their time zone, mute). macOS shows High and above, groups more than three into one, respects the Mac switch and mute, remembers what it showed per Mac (`climbos_local.settings`), and a click opens the alert's page. The digest is claimed per person and day (`alert_digests`), covers alerts since the last one, and is skipped when empty. |
| Admin › Data sources | `/admin/sources` (next to Websites); `apps/web/src/lib/data-sources.ts`; `admin_data_sources()`, `admin_set_mention_cap()` | Done. Every source's state (on, off, needs a key, last run failed), last run, requests and paid searches this month, provider spend, rate limits, terms and the date checked, switch and key slot (sealed on save; only the last four characters come back). Key slots `hunter` and `sec_user_agent` added (the SEC header can now be set from the Mac app; the environment still wins). Monthly caps and each workspace's daily mention cap. Members get "Admin is for Owners and Admins"; the database refuses them too. |
| DataForSEO | `packages/leads/src/intel-sources/dataforseo.ts`; weekly `digital_estimates` task; `company_digital_estimates` (basis always `estimated`); `intel_provider_spend` | Done, off until the `dataforseo` key is set. Traffic and keyword counts (Labs bulk traffic estimation), top 10 keywords (ranked keywords), backlinks, referring domains and rank (Backlinks summary; skipped if that API isn't on). Counts the cost DataForSEO reports per call and stops before `dataforseo_monthly_cap_usd` (default $10, $0.06 reserved per company). Digital presence tab shows them labelled "Estimated by DataForSEO". |
| Hunter | `packages/leads/src/intel-sources/hunter.ts`; a step of the email waterfall after Reacher, before BetterContact | Done, off until the `hunter` key is set. Only when nothing is verified yet; the answer is labelled provider-reported; people who opted out (451) are dropped; stops at `hunter_monthly_cap_credits` (default 50, the free plan) or when Hunter refuses. The verifier is built and tested but not wired in yet. |
| Leftovers | Mentions view (Leads › Signals `?view=mentions`, save/dismiss), Alerts view (`?view=alerts`), the band pill, `intent_signal_freshness()` (tenders until their deadline in the SQL score), a DNS-known tool no longer "started" when first seen on the site (`diffTools` `known`) | Done. |

Tests: `packages/leads/src/intel/alerts.test.ts`, `packages/leads/src/intel-sources/providers.test.ts` (fixtures hand-written from the docs, named `*-handwritten-from-docs`), `tests/intel-alerts.test.ts`, `apps/mac/src/engine/alert-notifier.test.ts`, `apps/web/src/app/app/[slug]/leads/intent/intent-band.test.tsx`, and a Rust unit test for the notification link check.

**Left:** live runs of DataForSEO and Hunter once keys exist; ~~Hunter's verifier in the waterfall; per-person alert type filters; a "Run now" for Data sources; the old Admin › Settings › Free data sources list~~ (all done on `intel/leftovers`, see below).

## Leftovers as built (branch `intel/leftovers`, 2026-12-01)

| Piece | Where | Status |
|---|---|---|
| Hunter's verifier | `packages/leads/src/waterfall.ts` step `hunter_verify` right after Reacher; `hunterSteps()` in `apps/worker/src/tasks/enrich-company.ts` | Done. Asked only about the address Reacher couldn't settle (catch-all or unknown); 0.5 credit within `hunter_monthly_cap_credits`; finder and verifier stop together once Hunter refuses; verdicts labelled provider-reported. Tested on hand-written-from-docs answers only (no key). |
| Data sources "Run now" | migration `20261204100000_intel_source_run_now.sql` (`intel_source_runs`, `admin_run_source()`, `admin_source_runs()`); `apps/worker/src/tasks/source-runs.ts` (`trackSourceRun`, `ctx.report`); `apps/web/src/app/admin/sources/run-now.tsx` | Done for the 17 sources with a scheduled task (tenders, mentions, DataForSEO, the weekly company checks per detector). Queues the task once on its own queue (one attempt); refuses a second run while one is queued or going (scheduled runs count), a switched-off source, a missing key, and enrichment-only sources (Hunter, phones, CrUX, Common Crawl). Every run, scheduled too, keeps its stage, detail and percent current; the page polls every 2 s only while one is going and the window is visible, with the progress bar, what is happening and why it is slow (each source says what slows it). A run that stops reporting for an hour shows as failed. No new job kinds. Desktop twin: `DESKTOP_AS_IS`. |
| One list of switches | `apps/web/src/app/admin/settings/page.tsx`, `DATA_SOURCE_SETTINGS` in `apps/web/src/lib/data-sources.ts` | Done. Settings › "Free data sources" is gone; a Data sources card links there and keeps Common Crawl's rank file. Settings hides every switch and cap Data sources edits; a test checks every switch the worker reads is on Data sources. Both pages wrote the same `platform_settings` keys, so nothing else needed moving. |
| Per-person alert types | migration `20261204101000_alert_type_prefs.sql` (`user_settings.alert_types_off`, `alert_type_on()`, `set_my_alert_type()`; `record_intel_alerts()` and `alert_digest_items()` patched from their definitions); Mac notifier; Settings › Notifications › Alert types | Done. Per type and channel (in the app, Mac, digest), within the workspace's types; stored as what was turned off, so nothing changes until someone unticks a box. Each box autosaves. |
| Websites in the window runtime | `apps/mac/src/engine/site/window-api.ts`, `window-main.ts` | Done. The engine answers `/__climbos/sites/` itself with the caller's role and the window's sending lease (read fresh per call); everything else goes to the window. |
| `/t/c` redirect | `docs/site-intent.md` | Left on the web app on purpose: the recipient opens it from their mail, and the Mac answers only 127.0.0.1. The Mac's outreach adds no tracking (it needs a public https address) and holds campaign sends until unsubscribe links have one. The relay could host both later. |
| Billing in the Mac app | `apps/web/src/lib/billing-hidden.ts` (`NEXT_PUBLIC_CLIMBOS_LOCAL` or the desktop bundle) | Done. No Billing entry or credit count in the account menu, no Billing tab or page, no Credits tile, no credit prices or balances on AI buttons, Ask, Business profile, scoring and intent settings, enrichment history, plan items and runs. Credits still gate AI runs (an empty balance says "allowance used up"). Web unchanged. |
| Quality gate for topics and problems | `packages/leads/quality/intel.ts` (`node packages/leads/quality/run.mjs --gate intel`), hand labels `intel-labels.json`, results `results-intel.json` | Done. 94 companies in 35 industries; their 273 real headlines (own news and blog posts) labelled by hand with the built-in topics that fit (77 have one). Problems use one fixture seller with six offers; a candidate is right when its offer fits a headline it cites (by kind or labelled topic). Defaults set by the numbers: "Signal topics by meaning" now **off**, "Opportunity problems by Qwen" stays **off**. |

Gate results (2026-12-01, `climbos-models` CLI, e5 threshold 0.84, margin 0.01):

| Step | Metric | Rules | Models (8gb) | Models (16gb) | Models (24gb) |
|---|---|---|---|---|---|
| Topics | placed under a specific topic | 83 | 84 | 84 | 84 |
| Topics | placement precision % | 24.1 | 23.8 | 23.8 | 23.8 |
| Topics | wrong placements | 63 | 64 | 64 | 64 |
| Topics | recall % (of labelled) | 26 | 26 | 26 | 26 |
| Topics | by e5 (right / all) | n/a | 0 / 1 | 0 / 1 | 0 / 1 |
| Problems | candidates (companies) | 44 (42) | 44 (42) | 301 (91) | 303 (94) |
| Problems | precision % | 63.6 | 63.6 | 17.6 | 20.5 |
| Problems | false opportunities (no offer) | 16 (0) | 16 (0) | 248 (2) | 241 (6) |
| Problems | recall % (company and offer) | 51.9 | 51.9 | 75.9 | 83.3 |
| Problems | Qwen's own: added (right) | n/a | no language model | 257 (25) | 259 (34) |
| Problems | Qwen ms per company | n/a | no language model | 3655 | 4618 |

What the numbers say: e5 placed one of the 169 headlines the rules left at a category, and that one wrongly; a sweep from 0.78 to 0.84 never placed more right than wrong. Qwen adds about 2.7 candidates a company, of which about 1 in 10 (1.7B) or 1 in 8 (4B) fits; recall rises but precision falls from 64% to 18-21%. The rules themselves place only 24% of headlines under the right specific topic (63 wrong: "launches" read as entering a new market, "data" as reporting gaps): worth a pass on the topic keywords before anything else.

**Left from the leftovers:** live Hunter verifier calls (no key yet); Run now and the alert-type matrix not clicked through in the Mac app; ~~the topic keyword rules' precision (above)~~ (1.1.02, below).

### Topic keyword rules, 1.1.02 (branch `fix/1.1.02`)

Rules (`packages/leads/src/intel/topics.ts`, `BUILT_IN_TOPIC_RULES`) and keywords (migration `20261207100000_topic_keywords.sql`, which the gate and the cross-industry tests read through `packages/leads/quality/shipped-topics.ts`):

- A phrase with a linking word ("launches in", "expands into", "named to", "joins as") matches in order, word by word; "launches in" no longer reads every launch as a new market. Two-word phrases need their words next to each other (at most one between), so "new work and market space" isn't a new market.
- Hyphenated words count as their parts ("cyber-attack"); a single digit stays in a phrase ("scope 3" was "scope"); one mention counts once ("cyber" inside "cyber attack").
- Per built-in topic: weak words that place only next to another of its phrases, the parent industry, or a signal of a listed category ("data", "analytics", "climate", "awarded", "hiring"); ruled-out phrases ("fossil fuels" for fleets, "machine learning" for training, "capital markets day" for finance); categories a topic never takes. Under an industry every single word is weak unless listed as strong ("grant" is a school's funding only when the text is about a school; "telematics" stands alone).
- A built-in industry needs two of its words or a phrase: one passing "bank" or "hotel" is rarely news about that industry.
- Awards, prizes and rankings place no built-in problem or service. One job post is hiring, not recruiting at volume.
- Keywords: multi-word phrases where single words misled, vocabulary the topics lacked (clinical and pharma words for healthcare, enforcement and rule-making for regulation, CO₂ and fossil fuels for emissions), a few French, German and Spanish words for the commonest topics. Taken out: "opening", "efficiency", "risk", "enters", "building", "patients" (scheduling).
- e5 now also refines signals the rules filed under a category by the category's own keywords (`mapTopics` and the gate).

Gate (`node packages/leads/quality/run.mjs --gate intel --tiers none`, rules only, 273 headlines, 77 labelled; companies sorted by slug, even ones tune the rules, odd ones held out; results `results-intel-rules.json`):

| Metric | Before (main) | After |
|---|---|---|
| Topics placed under a specific topic | 66 | 30 |
| Topic precision %, all | 25.8 | 93.3 |
| Topic recall %, all | 22.1 | 36.4 |
| Tuning half: precision / recall % | 23.5 / 19.5 | 95.8 / 56.1 |
| **Held-out half: precision / recall %** | **28.1 / 25.0** (9 right of 32 placed, 36 labelled) | **83.3 / 13.9** (5 of 6) |
| Problems: candidates (companies) | 41 (39) | 35 (31) |
| Problem precision %, all | 63.4 | 94.3 |
| Problem recall %, all | 48.1 | 61.1 |
| **Held-out half: problem precision / recall %** | **66.7 / 50** | **92.3 / 50** |

What it says: on the held-out half topic precision went from 28% to 83% and the opportunities that come from topics from 67% to 92% precise with the same recall, but held-out topic recall fell from 25% to 14% (the industry rule alone costs three right placements there; without it the held-out half reads 42% / 22%). Keyword rules tuned on about 40 labelled headlines don't generalize their recall: the tuning half gained what the held-out half didn't. Precision was chosen because a wrong topic makes a wrong opportunity, while an unplaced signal keeps its category and can still be refined by e5. Honest note on method: no held-out headline was read, but its totals were looked at after each round (about ten times, choosing between variants), and once its wrong placements' topics and matched phrases (not the headlines) were listed; that pass made "analytics", "climate" and "hiring" weak and dropped "data centre" from scaling. Numbers on the held-out half are therefore a little optimistic. More labelled headlines are the way to more recall.


## Step 6 as built (branch `intel/qa`, 2026-12-01)

| Piece | Where | Status |
|---|---|---|
| Security fixes | relay `renderScript` (banner text with `$` patterns broke the script), relay body read capped at 16 KB, source errors without query strings (the SAM.gov key could reach `last_error`), opportunity explanations leave out evidence that reads like an instruction, website forms never add an erased person back | Done, each with a test |
| Correctness fixes | alerts look back six hours before their cursor (late commits and synced rows were missed), the daily digest catches up later the same day, the contradiction safeguard reads "redundancies", "liquidation", "insolvency" and "dissolved" (bare stems never matched) and no longer job titles or closing dates | Done, each with a test |
| Isolation tests | `tests/intel-isolation.test.ts`: outsiders see and change nothing; Members can't change Owner and Admin settings; ids from one workspace do nothing in another; opportunities and alerts never start outreach | Done |
| Cross-industry fixtures | `packages/leads/src/intel/industries.test.ts`: ten industries plus German and Spanish pages through topics, scores and candidates. Topic phrases keep their qualifiers and stay close together; generic words place software problems only for technology signals | Done |
| Performance | The Mac engine analyzes changed tables (`apps/mac/src/engine/analyze.ts`: PGlite has no autovacuum, so nothing was ever analyzed); the screens' reads check membership once. At 5,000 companies and 20,000 signals: `intel_refresh` with nothing new 4.2 s → 37 ms, `intel_overview` 1.8 s → 38 ms. Probe: `CLIMBOS_INTEL_PERF=1 pnpm vitest run tests/intel-perf.test.ts` | Done |
| Reference | [intelligence-reference.md](intelligence-reference.md): taxonomies, scoring with a worked example, settings and who changes them, keys | Done |

## 5. Data sources

| Source | Supplies | Cost | Status |
|---|---|---|---|
| Company websites, job boards (Greenhouse, Lever, Ashby, others) | Facts, people, hiring, page changes, technologies | Free | In climbOS |
| Wikidata, Companies House, SEC EDGAR, GLEIF, OpenStreetMap, Overture, NPI, licences | Firmographics, registry changes, ownership | Free | In climbOS |
| SEC EDGAR XBRL company concepts (`data.sec.gov/api/xbrl/companyconcept`) | Reported revenue, net income, total assets | Free, no key; `SEC_USER_AGENT` with a contact | Step 2, built. Checked 2026-12-01: 10 requests a second in total, a User-Agent naming the app and a contact required; public information may be copied with the SEC cited. climbOS spaces requests 150 ms apart. |
| Companies House filing history and Document API (iXBRL accounts) | Accounts type and date; tagged figures in inline XBRL accounts | Free, needs the Companies House key (already an admin slot) | Step 2, built. Checked 2026-12-01: 600 requests per 5 minutes per key, then 429; no rules on reuse of register information; officer data is personal data (climbOS keeps no officer names in signals). Spaced 600 ms apart; a filing is downloaded once. |
| Form D, USAspending, Contracts Finder awards | Funding, contract awards | Free | In climbOS |
| SAM.gov Get Opportunities v2 (`api.sam.gov/opportunities/v2/search`) | Open US federal tenders (solicitations, combined, presolicitations, sources sought) | Free; SAM.gov public API key (admin slot `sam_gov`), off until set | Step 2, built. Checked 2026-12-01: GSA's table gives 10 requests a day for a non-federal account without a role, 1,000 with a role (429 when over); `limit` up to 1,000; the description is a separate call (not made). climbOS uses at most 3 requests a day. Not yet run against a live key. |
| TED Search API v3 (`api.ted.europa.eu/v3/notices/search`) | Open EU/EEA calls for competition | Free, no key | Step 2, built. Checked 2026-12-01: no key; at most 250 notices a page and limit x fields <= 10,000; iteration tokens for long results; no numeric request limit on the API docs (we send one a second); notices may be freely reused (TED legal notice), credited "TED, © European Union". Queried only for the workspaces' offer phrases. |
| Find a Tender OCDS (`find-tender.service.gov.uk/api/1.0/ocdsReleasePackages`) | Open UK tenders (above threshold) | Free, no key | Step 2, built. Checked 2026-12-01: up to 100 releases a page with a `links.next` cursor; on 429 or 503 wait for Retry-After; Open Government Licence v3.0 (personal data excluded; contact people never stored). |
| Contracts Finder v2 `search_notices` (open notices) | Open UK opportunities below the Find a Tender thresholds | Free, no key | Step 2, built. Checked 2026-12-01: no paging documented (one request of up to 500); 403 means too many requests (wait 5 minutes); OGL v3.0; crawling that impairs the service is prohibited. |
| RSS/Atom, Hacker News, GitHub, Wayback, crt.sh, Common Crawl, DNS | News, developer and technology signals, history | Free | In climbOS |
| CrUX, PageSpeed, Search Console | Real-user performance, own-site search data | Free | In climbOS |
| Serper (Google search) | Reddit and LinkedIn public mentions, LinkedIn job and appointment posts, appointment news | Pay-per-use, key set: 2,500 free queries, then $1.00 per 1,000 (50k pack) down to $0.30 | Step 2, built. Checked 2026-12-01: 50 to 300 queries a second by pack; terms forbid mirroring results as-is and getting around key limits, and say nothing on caching. climbOS keeps titles, snippets, links and dates only, caches 6 days, caps per workspace per day and month, never fetches LinkedIn or uses Reddit's API. |
| Company websites: team pages, trust and security pages, security.txt | Executives joining or leaving, certifications, consent tools, competitors | Free | Step 2, built (robots.txt and a second between pages, at most four pages a company a week). |
| DataForSEO Labs (`bulk_traffic_estimation/live`, `ranked_keywords/live`) and Backlinks (`summary/live`) | Traffic, keyword and backlink estimates (labelled estimated) | Pay as you go, $50 minimum top-up, funds don't expire. Labs about $0.012 a call + $0.00012 an item; Backlinks $0.024 a call + $0.000036 a row (pay as you go since 2026-07-01, no monthly commitment). About $0.05 a company. | Step 5, built (`intel/step4`), off until the key is set. Checked 2026-12-01: HTTP Basic auth, outcome in `status_code` (20000 OK), each answer reports its `cost`; 10,000 calls a minute and 30 at once; data may be shown to our own users inside the product, raw data not resold, no attribution required. Not run against a live key yet (fixtures hand-written from the docs). |
| Hunter (`/v2/email-finder`, `/v2/email-verifier`) | Email finding and verification (labelled provider-reported) | Free plan 50 credits a month; Starter $49 (2,000), Growth $149 (10,000). Finder 1 credit per email found (none when not found); verifier 0.5 (free when unknown or disposable). | Step 5, built (`intel/step4`), off until the key is set. Checked 2026-12-01: key in `X-API-KEY`; finder 15/s and 500/min, verifier 10/s and 300/min; 403 is the rate limit, 429 credits used up, 451 the person opted out (dropped); the customer is an independent controller under GDPR; no competing service; nothing said on caching. Which plans include API access wasn't confirmed. Not run against a live key yet. |
| Reacher (own) | Email verification | Own server | In climbOS |
| Apollo, PDL, Similarweb, Semrush, Ahrefs, BuiltWith, Crunchbase, Bombora, 6sense, G2 | Various | Contracts | Not planned (owner decision) |

Anything climbOS can't get shows as "not available". It is never estimated without a label and never invented.
