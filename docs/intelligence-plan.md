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
3. **First-party site intent.** Script, consent, relay ingestion, strength bands, trends.
4. **Alerts and monitoring.** Monitoring rules, alert types, in-app, macOS and daily digest, de-duplicated.
5. **Providers and data sources.** Admin › Data sources with status and usage; DataForSEO and Hunter adapters once keys exist.
6. **Quality pass.** Tests across industries, security checks, the performance budget, documentation (taxonomies, scoring method, configuration).

Each step lands with tests and passes the release memory budget. 1.1.00 ships after step 1.

## Step 1 as built (branch `intel/step1`, 2026-12-02)

| Piece | Where | Status |
|---|---|---|
| Evidence columns (`category`, `topic_id`, `verification`, `first_seen_at`, `last_seen_at`, `status`, `confidence`, `relevance`), backfilled | migration `20261202100000_intelligence.sql`; `packages/leads/src/intel/taxonomy.ts` mirrors the SQL | Done. Categories come from the kind (`signal_category`); a kind it doesn't know is `other` until mapped there. The kind check constraint is untouched. |
| Dedupe | trigger `company_signals_evidence`; `insertSignals` keeps `on conflict do nothing` | Done: a repeat without a dedupe key (same kind and subject, same normalised link or same words, within 30 days; engagement excepted) only moves `last_seen_at`. Scores also count duplicate reports once. |
| Status history | `company_signal_history` (append only), `set_signal_status()` | Done. |
| Topics | `intent_topics`: 13 categories, 10 industries (manufacturing, retail, professional services, healthcare, finance, logistics, construction, hospitality, technology, education), 54 problems and services; workspace topics via `save_intent_topic()` | Done. Mapping: keyword rules, then e5 (Admin › Local AI models › "Signal topics by meaning", default on) only where the rules found just a category. |
| Four scores and timing, explanations, decay profiles, bands, trends | `packages/leads/src/intel/scores.ts`, `decay.ts`, `bands.ts`; `company_scores`, `company_score_history`; `intent_settings.score_weights`, `decay_profiles`, `bands` | Done. SQL `intent_recency` now uses the default profile (100/85/65/40/20/5). Owner and Admins only change weights, profiles and bands (a trigger on `intent_settings`, so the older `save_intent_settings` is covered too). |
| Recompute | `apps/worker/src/tasks/intel.ts`: hourly `intel_refresh` (new evidence only), the daily intent pass (decay and AI), and the `rescore_companies` job (Refresh now) | Done, incremental via `intel_due_companies()`. No new job kinds. |
| Offers | `workspace_offers`; editor on Settings › Business profile; "Add from your profile" reads What you sell and the intent keywords | Done. |
| Opportunities | candidates by rules (and Qwen, Admin › Local AI models › "Opportunity problems by Qwen", default off); decision-maker by buyer title and seniority; cloud `opportunity_explain` (1 credit, `opportunity_weekly_cap`, default 10); uncited statements dropped in code; labels set in code | Done. Supersedes intent_match's "Likely need" in the daily pass; old answers still show where no opportunity exists. Status, assignee, notes, history, tasks (never send), CSV export. |
| Screens | Leads › Opportunities (list and detail), Signals, Intent; company page tabs; Overview "Intelligence" card; Leads › Scoring "Opportunity scoring" and "Topics" | Done, each with its desktop twin. |

**Left from step 1:** the Companies list's Hot/Warm/Cold pill is still the SQL intent score (now with the default decay), not the new relevance-weighted intent band; the quality of e5 topic placement and Qwen problems hasn't been through the quality gate (`packages/leads/quality/`); the step-2 branch's new kinds land in category `other` until `signal_category()` and `categoryOf()` map them.

## 5. Data sources

| Source | Supplies | Cost | Status |
|---|---|---|---|
| Company websites, job boards (Greenhouse, Lever, Ashby, others) | Facts, people, hiring, page changes, technologies | Free | In climbOS |
| Wikidata, Companies House, SEC EDGAR, GLEIF, OpenStreetMap, Overture, NPI, licences | Firmographics, registry changes, ownership | Free | In climbOS |
| EDGAR XBRL, Companies House accounts | Reported financials | Free | Step 2 |
| Form D, USAspending, Contracts Finder awards | Funding, contract awards | Free | In climbOS |
| SAM.gov, TED, Find a Tender, Contracts Finder notices | Open tenders and RFPs | Free (SAM.gov needs a free key) | Step 2 |
| RSS/Atom, Hacker News, GitHub, Wayback, crt.sh, Common Crawl, DNS | News, developer and technology signals, history | Free | In climbOS |
| CrUX, PageSpeed, Search Console | Real-user performance, own-site search data | Free | In climbOS |
| Serper (Google search) | Reddit and LinkedIn public mentions, news | Pay-per-use, key set | Step 2 |
| DataForSEO | Traffic, keywords, backlinks estimates (labelled estimated) | Pay-per-use, needs key | Step 5 |
| Hunter | Email finding and verification | Free tier, then paid; needs key | Step 5 |
| Reacher (own) | Email verification | Own server | In climbOS |
| Apollo, PDL, Similarweb, Semrush, Ahrefs, BuiltWith, Crunchbase, Bombora, 6sense, G2 | Various | Contracts | Not planned (owner decision) |

Anything climbOS can't get shows as "not available". It is never estimated without a label and never invented.
