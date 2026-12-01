# climbOS plan

Status: written 2026-11-29; sections 1–9 describe the web app now live at climbos.app. **Since 2026-11-30 the direction is section 10: a local Mac app replaces it.** This is a fresh start: no code comes from the earlier closed prototype. Facts marked ✔ were checked on 2026-11-29 (npm or the provider's own pages); facts marked ? still need checking with the provider.

## 1. Decisions so far (owner)

| Question | Decision |
|---|---|
| Starting point | **From scratch**, in this repository, public from the first commit |
| Licence | **AGPL-3.0-or-later**, code public on GitHub |
| Who runs it | **Only us, at climbos.app.** No self-hosted release. |
| Hosting | **Vercel** (Next.js app and API) + **Supabase** cloud (Postgres database, auth, file storage, live updates), plus a **worker server on Fly.io** for background jobs and open-source tools (section 4.3). Decided 2026-11-29, replacing Convex: most of the projects we port or run already use Postgres. Supabase is Apache-2.0 and can be self-hosted later if cost or control requires it. |
| Open-source projects | **Use them directly wherever they fit**: as libraries, on the worker server, or by porting their code into climbOS with credit (section 4.3) |
| Sign-in | **Login with Google** |
| Email | **Resend** |
| AI | **Included by default, paid with credits; bring-your-own-key as an advanced option.** Any provider behind one layer. |
| Audience | **Many businesses**, any industry |
| First business types | **Ecommerce, local and service businesses, SaaS** (through Stripe). Others follow. |
| First countries | **US, UK, Canada, Australia.** English only. Built to UK privacy rules from the start so the EU can follow. |
| Billing | **Polar** (it is the legal seller and handles sales tax and VAT) |
| Pricing | **Monthly plans that include a credit allowance, plus credit top-ups.** Credits pay for AI and paid data. Calls on a customer's own AI key use no credits. |
| Customer email domain | **Both:** a shared climbOS sending domain to start, the customer's own verified domain as an upgrade |
| Modules | The 11 listed, plus **customer insights as module 12** |
| Contributors | **Contributor agreement (CLA)**, signed once on GitHub |
| Forms and surveys | **[Livoform](https://livoform.com)**, connected through its OAuth API (sister product, separate codebase). climbOS keeps one minimal built-in form (name, email, consent) so every workspace can capture leads without it. |

## 2. What the deeper review found

These are the points that change the plan. Each is explained further down.

1. **The 11 modules need one shared spine, or they become 11 separate products.** Every module should read and write the same five objects (section 3). This is the most important design decision.
2. **Bring-your-own-key is a poor default for small-business owners.** Getting an API key from an AI provider is beyond most of the audience, and since we host and bill anyway there's no need to push that on them. Decided 2026-11-29: AI is included and paid with credits by default, with bring-your-own-key as an advanced option.
3. **Resend bans cold outreach and scraped contact data** ✔. So leads found by module 1 can't be emailed through Resend, and one abusive customer could get the whole climbOS Resend account paused. Resend is used only for opted-in email; B2B outreach goes from the owner's own mailbox through OpenOutreach (module 1).
4. **climbOS is not a raw-event analytics product.** It stores **daily facts** (one row per workspace, metric, dimension, day), pulled from GA4, Shopify, ad platforms and Search Console, plus events from a small first-party tracker (ported from Umami) for conversions and tracked links. Postgres can query the raw events with SQL, but they are kept in a time-partitioned table with a retention limit and rolled up into daily facts, so the database stays small and fast. It does not try to be PostHog.
5. **Most small businesses don't have the traffic for classic A/B tests.** At a 2% conversion rate, detecting a 20% lift needs roughly 20,000 visitors per variant. The experiment engine therefore has to work as a *learning ledger* (hypothesis, bet, decision rule, outcome) that also supports email subject tests, ad creative tests and before/after comparisons, and says "not enough data" honestly.
6. **Creator discovery is mostly closed by the platforms.** Instagram gives data only for a handle you already know; TikTok's creator data is partner-only; YouTube is the one open search. Module 6 starts as creator *management* (vetting, briefs, tracking codes, payouts), with discovery limited to YouTube and web search.
7. **Competitor ad data is only officially available for ads shown in the EU or UK** ✔ (Meta Ad Library API). Google's Ads Transparency Center has no official API. Module 7 leads with the customer's own ad accounts (CAC, ROAS, profit after ads), and competitor ads are a regional extra.
8. **Platform approvals are the long poles, not code.** Google OAuth verification (about 6 weeks for sensitive scopes, 100-user cap until then ✔), Google Ads developer token, Meta app review and Shopify app review each take weeks and need a live site, privacy policy and demo video. They must be started in week 1.
9. **Shopify may force its own billing** ?. All public Shopify apps, listed or not, go through review ✔, and community reports say they must bill through Shopify. If confirmed, either Shopify customers pay through Shopify, or stores connect with a merchant-created access token. This needs a direct answer from Shopify before the ecommerce slice.
10. **A contributor agreement (CLA) is better than sign-off only.** With AGPL and a hosted business, a CLA keeps the owner able to relicense or dual-license later. Changes the earlier default.
11. **Don't build a visual workflow builder; run one.** A builder is a product on its own, so climbOS ships fixed, well-tested recipes first and then runs Sim (Apache-2.0) as the builder, with every live step still going through climbOS approvals.

## 3. The spine: five objects every module shares

| Object | What it is | Example |
|---|---|---|
| **Source** | A connection or crawl that brings data in, with its permissions and freshness | Search Console connection; a competitor URL watch |
| **Fact** | A dated, numeric or textual observation with its Source | "2026-11-28, organic clicks, /pricing, 41" |
| **Insight** | A finding computed by code or written by AI, bound to the Facts that support it | "Repeat purchase rate fell from 31% to 24% in 8 weeks" |
| **Action** | A proposed change with cost, expected effect, approval state and a receipt | "Send win-back email to 212 lapsed customers" |
| **Outcome** | What happened after an Action or Experiment, measured against its decision rule | "+18 orders vs holdout; keep" |

Rules that follow:
- Numbers are computed by deterministic code from Facts. AI chooses, explains and drafts, and every claim it makes must cite Fact IDs. Uncited claims are rejected before the owner sees them.
- Anything that leaves climbOS (an email, a post, an ad change, a store change) is an Action that needs the owner's approval. The receipt is written before the external call, and each call uses an idempotency key so a retry can't send twice.
- A single metric layer defines CAC, ROAS, contribution profit, repeat rate, LTV and conversion rate once. Dashboards, forecasts, experiments and the AI all use it. Profit, not revenue, is the default yardstick.

### 3.1 What the objects are about

- **Business profile.** Onboarding asks what the business is: its model, what it sells, who it sells to, where, through which channels, which tools it already uses, and its goal. The profile switches on the relevant modules and metric pack (3.2) and is the first thing the AI reads. It works from a pasted URL plus a few answers; nothing else is required to start.
- **Entities.** Facts are about things, and each thing exists once per workspace no matter how many Sources mention it: **Contact**, **Company**, **Offering** (a product or a service), **Competitor**, **Partner** (a creator, affiliate or referrer). Records are matched by email or domain, never duplicated, and keep a note of which Source supplied each field.
- **Competitors are shared.** The workspace has one competitor list, set at onboarding and editable. SEO, ads, pricing and the strategist all use the same list, so competitor monitoring is a cross-module service, not a separate module.

### 3.2 Business types and metric packs

climbOS must not assume a business sells physical products. Each business model gets a metric pack: the handful of numbers that define growth for it, where they come from, and what counts as a "sale".

| Model | Core numbers | Where the money data comes from | Order |
|---|---|---|---|
| Ecommerce | Orders, order value, repeat rate, contribution profit | Shopify, WooCommerce | First |
| Local and professional services, agencies | Leads, bookings, won deals, revenue per service, utilisation, reviews | Built-in pipeline (module 4), Stripe, calendar | First |
| SaaS and subscriptions | New subscriptions, recurring revenue, churn, expansion | Stripe | First |
| B2B with long sales cycles | Accounts, pipeline value, win rate, cycle length | Built-in pipeline, HubSpot later | Later |
| Retail, hospitality, education | Variants of the above (footfall, reservations, enrolments) | CSV import first | Later |

A business with no connected money source still gets a plan, with every figure marked as an estimate until real data arrives.

## 4. Stack

| Concern | Choice | Notes |
|---|---|---|
| App | Next.js 16 on Vercel, React 19, TypeScript, Tailwind 4, shadcn/ui | MIT ✔ |
| Database | Supabase Postgres with pgvector; Drizzle ORM (Apache-2.0 ✔) and Supabase migrations | Supabase is Apache-2.0 and self-hostable. `@supabase/supabase-js` and `@supabase/ssr` are MIT ✔. Prices checked 2026-11-29 ✔: Free (2 active projects, paused after a week idle, 500 MB database, no backups) for development; Pro from $25 a month per organisation with a Micro compute ($10, covered by the included credit), 8 GB disk, daily backups kept 7 days, 250 GB egress; point-in-time recovery is $100 a month per 7 days kept. Production starts on Pro with daily backups plus our nightly dump; point-in-time recovery is added once paying customers rely on it |
| Tenancy | Every table has a `workspace_id`; Postgres row-level security (RLS) policies restrict each user to their workspaces; server code that bypasses RLS (the worker) always filters by workspace | RLS tests on every table are release blockers |
| Auth | Supabase Auth with Google only | Sign-in asks only for name and email, so it needs no Google review. Data connections are separate consents. |
| Background jobs | **Graphile Worker** (MIT ✔) on the Fly.io worker: a job queue and scheduler inside Postgres, with retries, cron and idempotent job keys. Long, multi-step runs are chains of jobs with checkpoints saved in Postgres | Supabase Edge Functions are capped at 2 seconds of computing time per request ✔, so they are used only for small webhooks, if at all. pg-boss (MIT ✔) is the fallback choice |
| Live updates | Supabase Realtime for screens that change while open (run progress, approvals) | |
| File storage | Supabase Storage (reports, uploaded CSVs, images) | |
| Email | Resend (queued, idempotent sends, delivery webhooks into Postgres) | Opted-in email only |
| AI | Vercel AI SDK (`ai` 7, Apache-2.0 ✔); Mastra optional (section 4.3) | One provider layer for Claude, OpenAI, Gemini and others |
| Crawling | Crawlee's HTTP crawler in worker jobs for most pages; Crawl4AI on the worker for JavaScript-heavy sites | |
| SEO data | Search Console, PageSpeed/CrUX (free); DataForSEO (pay per call) | Metered per workspace |
| Forecasting | StatsForecast (and MLForecast later) plus Chronos for short histories, on the worker, with backtests | A simple TypeScript fallback if the worker is down |
| Worker server | **Fly.io** (decided 2026-11-29): always-on machines with encrypted volumes and snapshots, in the US, London, Toronto and Sydney regions as needed. Runs the Node job runner (Graphile Worker) and a private Python API: Crawl4AI, StatsForecast, MLForecast, Chronos, Obsei, changedetection.io; plus OpenOutreach, Sim and Uptime Kuma (section 4.3) | Only climbOS calls it, with a shared secret; jobs are idempotent. It may store customer data (decided 2026-11-29), so it gets the same protection as the database: data kept separate per workspace, encrypted disk and backups, deleted or exported along with the workspace, and listed as a data processor in the privacy policy |
| Billing | Polar: subscriptions, credit top-ups, webhooks into a credit ledger in Postgres | Behind a billing adapter. Usage metering details ? |
| Tests | Vitest (with a disposable local Supabase for database and RLS tests), Playwright | Tenancy, RLS and approval tests are release blockers |

Everything is multi-tenant from the first table: every row carries a workspace ID, every index starts with it, RLS enforces it for signed-in users, and the worker's queries are checked by tests to always filter by it.

### 4.1 Integration contract

Every integration is an adapter that declares what it can do. No module may assume two integrations offer the same things.

- States which Facts and Entities it supplies, which Actions it can perform, and which permissions it needs. The owner grants read and write separately.
- Official APIs and webhooks first, OAuth where offered, pasted restricted keys where not.
- Shows its sync status and last successful run. Retries with backoff and respects rate limits.
- Writes are idempotent, and every imported field records its Source.
- **CSV import exists for every data type**, so no business is blocked by a missing integration or a pending approval.

| Priority | Integrations |
|---|---|
| 1 | Search Console, GA4, Shopify, WooCommerce, Stripe, WordPress, Livoform, CSV |
| 2 | Google Ads, Meta Ads, Google Business Profile, YouTube, Instagram, Slack (alerts) |
| 3 | HubSpot, LinkedIn Ads, Xero and QuickBooks, Google Calendar and Calendly, Webflow |

### 4.2 Livoform (forms and surveys)

climbOS doesn't build a form builder. The owner clicks "Connect Livoform" and approves what climbOS may do through Livoform's OAuth (read forms, create drafts, publish and close, read and tag responses, read insights).

- **Creating forms is an Action.** The strategist proposes a lead form, quiz, booking or quote form, or survey. climbOS creates it in Livoform as a draft, and the owner approves publishing it.
- **Responses come in as Facts and Contacts**, with consent recorded, through Livoform's signed webhooks. Until climbOS can subscribe to webhooks through the API, it polls for new responses on a schedule.
- **Used by:** module 1 (lead capture and quizzes), 4 (leads into the pipeline, post-purchase surveys), 11 (form versions as experiments) and 12 (survey answers and Livoform's insights feed customer themes).
- **Without Livoform:** a minimal built-in form (name, email, consent) and CSV import.

### 4.3 Open-source projects and how each is used

Checked 2026-11-29 (licence, language, last activity on GitHub). The rule: use a project directly wherever it fits our platform, keep its licence and credit, and never copy code from a project's commercial ("ee" or "enterprise") folders, which are not open source.

**Run as-is on the worker server** (Python tools and whole applications that can't run on Vercel)

| Project | Licence | Used for |
|---|---|---|
| Crawl4AI | Apache-2.0 | Crawling JavaScript-heavy sites for SEO audits and competitor research (modules 1, 2, 8) |
| StatsForecast, MLForecast | Apache-2.0 | Revenue, demand and repeat-purchase forecasts with ranges (module 9) |
| Chronos (Amazon) | Apache-2.0 | Pretrained forecasting model that works from short histories, for businesses with little data; compared against StatsForecast by backtest (module 9) |
| Obsei | Apache-2.0 | Collecting public feedback: app-store reviews, Reddit and similar sources (modules 1, 12) |
| changedetection.io | Apache-2.0 | Watching competitor pages for price, promotion and content changes, through its API (modules 7, 8) |
| OpenOutreach (OpenOutFind + OpenOutSend) | Apache-2.0 | B2B lead finding, qualification with reasons, verified work emails through BetterContact, and sending and replies from the owner's mailbox (module 1) |
| Sim | Apache-2.0 outside `apps/sim/ee` | Visual automation and AI-agent builder with 280+ integrations (module 3). Runs on Fly.io with its own database (a separate Supabase project with pgvector, so Sim's tables never mix with climbOS's). Each climbOS workspace gets its own Sim workspace; owners sign in with the same Google account. climbOS's recipes ship as ready-made Sim workflows that owners can change. Any step that goes live (email, post, ad or store change) calls climbOS's approval API, so no workflow skips the owner's approval. Its `ee` folder (single sign-on, access control, audit logs, SCIM, data retention, workspace forking) is commercially licensed and is not used. |
| Reacher (`check-if-email-exists`) | MIT | Checking that a guessed work email exists before paying for a lookup (module 1) |
| Uptime Kuma | MIT | Monitoring climbos.app, the worker's services and key integrations (Supabase, Resend, DataForSEO, BetterContact); alerts the team by email and Slack, and can feed a public status page. Runs as its own small Fly.io machine, so an outage of the main worker is still detected. |

**Used as libraries inside climbOS**

| Project | Licence | Used for |
|---|---|---|
| Crawlee | Apache-2.0 | Fast HTTP crawling in worker jobs (module 2) |
| Lighthouse | Apache-2.0 | Run for us by Google's PageSpeed API and DataForSEO (module 2) |
| GrowthBook SDK (`@growthbook/growthbook`) | MIT | Assigning visitors to variants in on-site experiments (module 11) |
| Mastra (`@mastra/core`) | Apache-2.0 outside its `ee/` folders | Optional agent framework for the strategist's multi-step reasoning, if the AI SDK plus our job chains aren't enough (module 10). Preferred over LangGraph.js because it is built for TypeScript first |
| Graphile Worker | MIT | Background jobs and schedules inside Postgres (all modules) |
| Drizzle ORM | Apache-2.0 | Database schema and queries; OpenSEO uses it too, which eases porting |
| PostHog SDKs (`posthog-node`) | MIT | Optional connection for customers who already use PostHog (module 5) |
| Activepieces pieces (`@activepieces/piece-*`) | MIT | Candidate source of long-tail integrations; running pieces outside Activepieces isn't officially supported, so test first (module 3). The Activepieces app itself isn't run: offering its visual builder to many customers needs its multi-tenant and embedding features, which are in its commercial `ee` folders. Sim is the visual builder instead. |
| Twenty SDK (`twenty-sdk`) | MIT | Optional CRM connection (module 4) |
| Lucide (`lucide-react`) | ISC | Icons throughout the app |
| MCP TypeScript SDK (`@modelcontextprotocol/sdk`) | MIT | A climbOS MCP server, later, so owners can ask Claude, ChatGPT or other agents about their growth data and plans (read-only first; changes still go through approvals) |

**Code ported into climbOS** (keeping each file's copyright notice, listed in `NOTICE`)

| Project | Licence | What we take | What we can't take |
|---|---|---|---|
| OpenSEO | MIT | Audit checks, crawler helpers, DataForSEO client and costs, AI-visibility scoring, and its Postgres schema for these (section 5, module 2) | Its name and icon |
| Umami | MIT | Its small tracking script and event intake, as climbOS's first-party tracker for page views, conversions and tracked-link visits (module 5). Umami is TypeScript and Next.js on Postgres, like climbOS | Its name and branding |
| Postiz | AGPL-3.0 | Its 36 social network adapters (Facebook, Instagram, LinkedIn, X, TikTok, YouTube, Pinterest, Threads, Reddit, Google Business Profile and more) for social posting (module 4). We still need our own approved app with each network. | — |
| Dub | AGPL-3.0 outside its `(ee)` folders | Short links, QR codes and click analytics for tracked links (modules 4, 6) | Conversion tracking, Stripe and Shopify sale tracking, and its enterprise features: these are in Dub's commercial `(ee)` folders, so climbOS writes its own sale attribution, commissions and payouts |
| InfluenceX | MIT | Creator records, campaigns, the contract → content → payment workflow, ROI and cost-per-outcome reports, YouTube discovery with quota handling (module 6). Node, React and Postgres, so it ports to Supabase and Next.js. | Its cold-email outreach: it finds creator emails by scraping and Hunter.io and sends through Resend, which Resend's rules forbid. Creator outreach goes from the owner's own mailbox, or is sent by hand. Instagram and TikTok discovery use Apify scraping, which breaks those platforms' terms, so climbOS leaves it out. |
| CrawlSEO | MIT | Search Console sync, URL inspection and index status, Bing Webmaster Tools data, and Core Web Vitals through PageSpeed (module 2). It overlaps OpenSEO on crawling and DataForSEO, so only the parts OpenSEO lacks are taken. Young project (April 2026), so check its code quality before porting. | Its name and branding |
| GrowthBook stats engine | MIT outside its `enterprise` folders | The Bayesian and frequentist test maths, ported from Python to TypeScript or run on the worker server (module 11) | Its enterprise features |

**Connected to, for customers who already use them** (later integrations through each app's API; climbOS doesn't run them)

| Project | Licence | Connection |
|---|---|---|
| Chatwoot | MIT outside `enterprise/` | Support conversations into customer insights (module 12) |
| Twenty | AGPL-3.0 (some files commercial) | CRM sync through `twenty-sdk` (module 4) |
| Frappe CRM, ERPNext, Odoo | AGPL-3.0, GPL-3.0, LGPL-3.0 | CRM and sales data (modules 4, 8) |
| Mautic, Listmonk | GPL-3.0, AGPL-3.0 | Email lists and campaign results (module 4) |
| Matomo | GPL-3.0 | Web analytics, as an alternative to GA4 (module 5) |
| Plausible | AGPL-3.0 | Privacy-friendly web analytics through its Stats API, as another alternative to GA4 (module 5) |
| Umami | MIT | Web analytics through its API, for customers who already run Umami (module 5) |

We don't run or port these because each is a whole application with its own database, logins and servers, and climbOS only needs a small slice of what each does. All but Twenty are also in other languages (Ruby, PHP, Go, Python). Twenty is TypeScript, so parts of its interface could be ported later (outside its commercially licensed files).

**Read for ideas only**

SEOnaut (Go; OpenSEO's TypeScript checks cover the same ground), Unlighthouse (site-wide Lighthouse; it could run on the worker server later if PageSpeed's per-page checks aren't enough), Formbricks (Livoform is our forms provider).

**Core platform** (open source, used directly): Next.js, React and TypeScript (MIT, Apache-2.0), Tailwind CSS and shadcn/ui (MIT), Supabase (Apache-2.0) and its MIT client libraries, PostgreSQL with pgvector and pg_cron (PostgreSQL licence), Drizzle (Apache-2.0), Graphile Worker (MIT) and the Vercel AI SDK (Apache-2.0). We use Supabase cloud and could self-host it later.

**Not used**

Temporal, Kestra, Huginn (Graphile Worker on Postgres does this), Metabase (charts are built into climbOS), dlt, dbt (the metric layer replaces them), CrewAI, LangGraph.js (Mastra instead, if needed), LiteLLM (the Vercel AI SDK covers providers), Scrapy (Crawlee and Crawl4AI instead), Convex (replaced by Supabase on 2026-11-29), and other self-hosting infrastructure (Valkey, Redis, MinIO, SeaweedFS, Docker Compose, Caddy; Supabase provides the database and storage). climbOS does use Docker for the worker server image, and runs Uptime Kuma for monitoring (above).

### 4.4 Filling the gaps (added 2026-11-29)

Features the first plan left out, with the open-source projects that cover them. Licences checked on GitHub the same day.

**Product features**

| Feature | Open source used | How |
|---|---|---|
| Landing pages | **Puck** (MIT, React) | A visual page editor inside climbOS. Pages are hosted on climbos.app or a customer's subdomain, tracked by the Umami-based tracker, and published only after approval. GrapesJS (BSD-3) is the fallback. |
| Ad and social creatives, brand kit | **Satori** and resvg (MPL-2.0) for templated images; **Fabric.js** (MIT) for editing them; **Revideo** (MIT) for short template videos | The workspace stores a brand kit (logo, colours, fonts, voice). AI drafts text and images through the AI providers, paid with credits. Remotion is not used: its licence requires a paid company licence for most businesses. |
| Sending conversions to ad platforms | **Jitsu** (MIT, TypeScript): port its Meta Conversions API and Google Ads conversion destinations | Real orders and leads from climbOS go back to Meta and Google, server to server, with hashed customer details and consent respected (module 7) |
| Content calendar | **Schedule-X** (MIT) | One calendar for posts, emails, campaigns and experiments. FullCalendar's MIT core is the fallback (its premium plugins are commercial). |
| Notifications | **web-push** (MPL-2.0) plus Supabase Realtime | In-app inbox and browser or phone push for approvals waiting, alerts and finished runs; the app is installable as a web app. Novu was considered: its MIT core needs MongoDB, Redis and several services, which is too much to run for this. |
| SMS and WhatsApp | No open-source sender is suitable; Twilio for SMS and Meta's official WhatsApp Cloud API | Opted-in messages only: review requests, reminders, offers. Unofficial WhatsApp tools (Evolution API) and phone-based SMS gateways (textbee, httpSMS) are not used: they break WhatsApp's terms or don't scale. |
| Review requests and replies | Built in climbOS on Livoform, Resend, Twilio and the Google Business Profile API | Ask happy customers for a review after a sale or booking, route unhappy ones to the owner, and draft replies to new reviews for approval |
| Agency mode | Built in climbOS | Switch between client workspaces, an agency dashboard, and branded client reports |
| Goals and progress | Built in climbOS | The profile's goal becomes a target with weekly progress, linked to the plan's actions |

**Platform and operations**

| Need | Open source used | How |
|---|---|---|
| Error tracking | **GlitchTip** (MIT) on Fly.io, with the **Sentry SDKs** (MIT) | Sentry-compatible error and performance tracking for the app, the worker and Sim. The Sentry server itself is FSL, so it is not used. |
| Logs | **OpenObserve** (AGPL-3.0) on Fly.io | One searchable place for app, worker and job logs, cheap to store. SigNoz was considered (MIT core with commercial `ee`). |
| Audit log | **pgAudit** (PostgreSQL licence, a Supabase extension) plus climbOS's own audit table | Who changed settings, connections, roles, approvals and billing, shown to workspace owners. Supabase's supa_audit is archived, so it is not used. |
| Backups | Supabase point-in-time recovery, plus a nightly `pg_dump` job on the worker to separate object storage; Fly.io volume snapshots | A restore drill each quarter, written down in the runbook |
| Admin console | **Refine** (MIT, React, has a Supabase data provider) | Staff view for support, refunds, credit adjustments, abuse checks and workspace lookups, behind staff-only access |
| Usage and limits screen | Built on the credit ledger and Polar meters | Credits used, cost per run, and what the plan includes |
| Public API | **Scalar** (MIT) for the API reference; **Svix** (MIT) on Fly.io for outgoing webhooks | A documented REST API with scoped keys and rate limits, and signed, retried webhooks for customers' own systems |

## 5. Module by module

For each: where the data really comes from, what blocks it, what ships first, and what waits.

**1. Lead and audience discovery.** *Data:* the customer's own site and customers, public web pages, search results, OpenStreetMap, YouTube. *Blockers:* Resend's cold-email ban ✔; GDPR and PECR for personal contacts; LinkedIn forbids scraping. *First:* audience research (who buys, where they gather, what they ask), lead-capture forms and quizzes (through Livoform), and scored **company** lists with public contact routes. *Outbound (decided 2026-11-29):* B2B prospecting runs on **[OpenOutreach](https://github.com/eracle/OpenOutreach)** (Apache-2.0) on the worker server, one isolated copy per workspace. OpenOutFind turns the owner's description into searches, pulls business profiles from BetterContact (a licensed data provider that checks 20+ email sources in order), judges each person against the ideal customer with a written reason, and buys a verified work email only for strong fits; climbOS's own website finder and the Reacher verifier run first because they cost nothing. OpenOutSend sends from the owner's own mailbox over SMTP with an app password (stored encrypted), reads and answers replies, honours "stop", and caps and ramps daily volume. Qualified leads, reasons and reply status sync into the climbOS CRM. climbOS adds on top: the owner approves each batch before it sends; business contacts only; country rules (US opt-out; UK legitimate interest with a notice within a month; Canada and Australia only for conspicuously published addresses relevant to the person's role); a workspace-wide do-not-contact list; and the source and legal basis recorded on every contact. OpenOutSend's Resend transport is switched off, because Resend bans cold outreach. *Later:* Gmail and Outlook sign-in (OAuth) in place of app passwords, after Google's security review. *Enrichment (top priority, owner decision 2026-11-29):* enrichment is its own service, used for every lead, not only outbound ones. A new form response, CRM import, store customer or prospect is enriched automatically: company (website, industry, size, location, description), the person's role and seniority, a verified work email, and the company's technology (from its website, using webappanalyzer's open detection rules, GPL-3.0). It runs as a waterfall, cheapest first, stopping at the first verified answer: climbOS's own data and website crawl (Crawl4AI with AI extraction), the Reacher check, then BetterContact, with other providers (for example Prospeo or Dropcontact) addable later behind the same adapter, Clay-style. Each field records its source, date and cost; credits are charged only for paid hits; owners set a monthly enrichment cap; consumers are never enriched.

**2. SEO and organic traffic.** *Data:* our own crawl (no approval needed), Search Console, PageSpeed/CrUX, DataForSEO for keywords and rankings, AI models for AI-search visibility checks. *Blockers:* Search Console needs Google verification beyond 100 users. *First:* technical audit, keyword and content gaps, briefs, AI-visibility sampling. For local businesses: Google Business Profile completeness, review volume and local ranking checks. PageSpeed Insights runs Lighthouse for us, so no headless browser is needed. *Later:* publishing drafts to WordPress or Shopify through approvals. **This is the best first module**: it works from a pasted URL with no connections.

*Reusing OpenSEO (reviewed 2026-11-29).* [OpenSEO](https://github.com/every-app/open-seo) is MIT-licensed TypeScript on the same DataForSEO data, so its code can be ported with its copyright notice kept on each file and listed in `NOTICE`. Its name and icon are not reused. Its own stack (TanStack Start on Cloudflare Workers, Drizzle, Cloudflare Workflows and Durable Objects) doesn't carry over, but several layers are plain TypeScript:

| Piece | Plan | Rough effort |
|---|---|---|
| Site-audit checks (titles, meta, headings, canonicals, noindex, thin content, alt text, duplicates, redirect chains, broken links, orphans) | Port almost verbatim: pure functions over fetched HTML | 1 day |
| Crawler helpers (robots.txt, sitemaps, throttling, URL safety) | Port; rewrite the crawl as chunked Graphile Worker jobs | 3–4 days |
| DataForSEO client and per-endpoint cost table | Adapt: swap its fetch and auth, replace its billing with our credit ledger | 2–3 days |
| Backlinks | Port | Half a day |
| AI visibility scoring (mentions, citations, first-mention position, share of voice) | Port the scoring; collect answers through DataForSEO's AI endpoints | 3 days |
| Rank tracking | Port the DataForSEO task logic; rewrite scheduling | 3 days |
| Search Console queries | Adapt; our own Google OAuth and token storage | 2 days |
| Competitor and keyword gaps | Our own comparison code on its DataForSEO Labs calls | 2 days |
| Keyword research | Reference only | 2 days |

climbOS adds what OpenSEO doesn't have: content briefs and drafts (OpenSEO leaves these to AI prompts), checks it skips (hreflang errors, structured-data validation), and linking search traffic to leads, orders and profit. Total for SEO parity on the core workflows: roughly 4 weeks instead of 8–10 from nothing.

**3. Marketing and workflow automation.** *Data:* internal. *First:* a small set of fixed recipes (weekly report, new-review alert, competitor change alert, lapsed-customer win-back) built as Graphile Worker jobs with approval gates. *Then:* **Sim** (decided 2026-11-29) as the visual builder, so owners can change recipes or build their own across 280+ integrations; every live action still goes through climbOS approvals.

**4. Customer acquisition and retention.** *Data:* store customers and orders, sign-up forms, Resend delivery events. *Blockers:* each customer should verify their own sending domain (DNS work, hard for non-technical owners); Resend's plans cap domains at 10 on Pro and 1,000 on Scale ✔; a shared sending domain is easier but shares reputation. *Decided:* new customers start on a shared climbOS sending domain, with their business name and reply-to address and a low daily cap; verifying their own domain lifts the cap. Consent rules follow the strictest of the first four countries (Canada and Australia both require consent before marketing email), which matches the opted-in-only rule. *First:* welcome, abandoned cart, replenishment and win-back journeys to opted-in contacts, with unsubscribe, suppression and automatic pausing on high bounce or complaint rates. Marketing email runs on a separate Resend account from system email. A **light sales pipeline** (lead → qualified → booked or quoted → won or lost, with value) is part of the first release, because for service, agency and B2B businesses it is the only record of a sale. *Later:* social posting (each network needs its own app review), HubSpot sync.

**5. Analytics and conversion optimisation.** *Data:* GA4, Shopify or WooCommerce, ad platforms, Search Console, a small first-party tracker. *First:* the daily fact store, the metric layer, a profit funnel, landing-page conversion audits. *Limits to state plainly:* attribution is from UTM links and order data; no cross-device tracking.

**6. Creators, affiliates and partnerships.** *Data:* YouTube Data API (open), Instagram data for known handles, tracked links and discount codes. *First:* partner records (creators, affiliates, referrers), vetting from public stats, briefs, deal and deliverable tracking, our own tracked links (Dub's open-source link code) and codes, a commission and payout ledger (written by us, since Dub's conversion and payout code is commercial), disclosure checks, return per partner. *Later:* wider discovery if a data partner is added.

**7. Paid advertising intelligence.** *Data:* Google Ads API and Meta Marketing API for the customer's own accounts; Meta Ad Library API for competitor ads in the EU and UK ✔. *Blockers:* Google Ads developer token; Meta app review and business verification. *First:* spend joined to orders for CAC, ROAS and contribution profit, creative fatigue signals, budget suggestions as Actions. *Then, running ads (decided 2026-11-29):* climbOS creates and manages Meta (Facebook and Instagram) and Google ads from the plan: it drafts a campaign from a template (for example Meta Advantage+ or Google Search and Performance Max) with audience, creatives from the brand kit, daily budget and end date, and the owner approves the exact spend before anything goes live. After launch it can pause, resume, change budgets and swap creatives, each as an approved Action, with guardrails the owner sets: a hard daily and total spend cap per workspace, automatic pause when cost per result crosses a limit, and no change that raises spend without approval. climbOS never pays for ads itself: spend goes on the customer's own ad account and card. Uses the Meta Marketing API (called directly, or through Meta's own SDK under its Platform License) and `google-ads-api` (MIT) for the Google Ads API. *Blockers:* Meta's advanced access for ad management (app review and business verification) and a Google Ads developer token with standard access, both started in week 1. *Later:* competitor ad library where the API allows; LinkedIn and TikTok ads.

**8. Product and service intelligence.** *Data:* Shopify Admin API, WooCommerce REST API, Stripe; competitor product pages (many Shopify stores publish a product feed). *Blockers:* Shopify review and the billing question ?; product cost data is often missing, so the owner may need to enter it. *First:* best sellers, margin by product, bought-together pairs, returns, bundle and upsell suggestions, competitor price and promotion alerts. For service businesses and SaaS: revenue and margin per service or plan, pricing comparison against competitors, utilisation, and which offerings to push or retire, from Stripe, the pipeline and (later) accounting tools.

**9. Forecasting and business planning.** *Data:* the fact store. *First:* a deterministic scenario planner (budget, conversion, order value, repeat rate → revenue and profit), then revenue and demand forecasts with ranges and published backtest error. *Honest limit:* small businesses have thin data, so ranges will be wide.

**10. Advanced AI Growth Strategist.** *Data:* everything above. *First:* a plan from a pasted URL (works with module 2 alone), growing as Sources connect. Every recommendation states effort, cost, expected impact as a range, and confidence, and names the Facts behind it. It is a planner that produces Actions, not a chat window. *Quality control:* a benchmark of test businesses with a scoring rubric, run on every prompt or model change, started in the first slice rather than later. This is the product; the other modules feed it.

**11. Growth Experimentation Engine.** See finding 5. *First:* the learning ledger, sample-size calculator, decision rules fixed before launch, email and creative tests. A library of experiment templates per business type, ranked by impact, confidence and effort. Results, including failures, feed back into the strategist. *Later:* on-site A/B tests with a script, for customers with enough traffic.

**12. Customer insights.** *Data:* reviews (Google Business Profile needs an access request ?), store review apps, surveys built in Livoform and sent through Resend, support email. *First:* themes with counts and quotes linked to their source, feeding modules 4, 8 and 10.

**Not planned.** A self-hosted release of climbOS; an ERP or accounting system (connect to them instead); session replay; a general web analytics product; multi-agent frameworks. Each is either a product on its own or doesn't fit one hosted platform.

## 6. Approvals to start in week 1

| Approval | Needed for | Typical wait |
|---|---|---|
| Google OAuth verification (Search Console, Analytics, Ads scopes) | Modules 2, 5, 7 | About 6 weeks ✔; 100 test users meanwhile |
| Google Ads developer token | Module 7 | Days to weeks ? |
| Meta app review + business verification | Modules 4, 7 | Weeks ? |
| Shopify partner app review, protected customer data | Modules 4, 8, 9 | Weeks ? |
| Resend domain setup, separate accounts for system and marketing email | Module 4 | Days |
| DataForSEO account | Module 2 | Same day |

All of them need climbos.app live with a privacy policy, terms and a working demo, so the public site and sign-in come first.

## 7. Build order

Each slice is a complete loop for a real user, not a layer.

| Slice | What a user can do at the end | Modules and features |
|---|---|---|
| 0. Foundation | Sign in with Google, create a workspace, answer the business-profile questions, invite teammates (owner, editor, viewer). Public site, pricing, privacy policy and terms live. Approvals inbox, credit ledger and Polar billing, notifications, audit log. Behind the scenes: error tracking, logs, monitoring, backups and a basic admin console. All platform approvals submitted. | spine, platform |
| 1. Paste your URL | Paste a website and get an SEO and AI-search audit, a competitor snapshot and a ranked growth plan with evidence. Set a goal. Approve tasks. | 2, 10, goals |
| 2. Find leads | Run the CRM and pipeline; capture leads with Livoform forms; research audiences; describe your ideal customer and get qualified B2B prospects with reasons and verified work emails; send approved outreach from your own mailbox, with replies and "stop" handled. | 1 (outbound, forms, audience research), 4 (CRM, pipeline) |
| 3. Creators and partners | Find and vet creators, run campaigns with briefs and deliverables, track results with links and codes, and manage affiliate and referral commissions and payouts. | 6, tracked links |
| 4. Measure | Connect Search Console and GA4, add the climbOS tracker, see daily numbers and the shared metrics, get a weekly report by email, and turn on the first automation recipes. See credit usage. | 5, 3 (recipes), usage screen |
| 5. Money | Connect Shopify, WooCommerce or Stripe, or import a CSV. See profit by product, service or plan, competitor price alerts, forecasts and the scenario planner. | 8, 9 |
| 6. Convert | Publish landing pages, send review requests and draft review replies, and message opted-in contacts by SMS and WhatsApp. | landing pages, 4 (reviews, SMS) |
| 7. Retain and learn | Send approved email journeys, plan everything on the content calendar with the brand kit, run experiments with the learning ledger, and see customer insight themes. | 4 (journeys), 11, 12, calendar, brand kit |
| 8. Ads and social | Connect ad accounts, see CAC, ROAS and profit after ads, send real sales back to Meta and Google, launch and manage campaigns within spend caps, and post to social networks. | 7, 4 (social), creatives |
| 9. Power users | Build custom automations in Sim, run several client workspaces in agency mode, use the public API and webhooks, and ask climbOS questions from Claude or ChatGPT. | 3 (Sim), agency mode, API, MCP |

Slice 1 is chosen because it needs no platform approval, delivers something useful in minutes, and forces the spine and the AI benchmark to exist early. Finding leads and creators come next (owner decision, 2026-11-29): they are a main selling point and need no Meta or Google approval, only the legal review of outbound, which must be finished before slice 2 launches. Ads and social come late because they wait on the longest approvals (Meta ad management, Google Ads, each social network).

## 8. Risks

| Risk | Mitigation |
|---|---|
| Breadth: 12 modules, small team | Slices; nothing starts until the slice before it is in real use |
| Platform approval refused or slow | Start in week 1; every module has a fallback that works without the connection (manual CSV import) |
| One customer's spam gets our email account suspended | Separate Resend accounts; consent attestation on import; auto-pause thresholds; no cold email |
| AI plan quality | Benchmark from slice 1; claims must cite Facts; numbers come from code |
| AI cost with included credits | Per-call metering into a credit ledger; cheap models for extraction, strong models for strategy; hard caps per workspace; own-key calls skip credits but are still metered |
| Database growth | Raw tracker events in a time-partitioned table with a retention limit; daily roll-ups; indexes starting with workspace ID; watch Supabase usage |
| A missing row-level security policy leaks one workspace's data to another | RLS on every table, enforced by a test that fails if any table lacks it; worker queries tested to always filter by workspace |
| Worker server holds customer data | Per-workspace separation tested like the database's row-level security; encrypted backups with a restore drill; workspace deletion and export cover the worker; security updates on a schedule |
| Sim is a second interface | Same Google sign-in, climbOS styling where Sim allows it, links both ways; approvals stay in climbOS |
| Public code shows attackers the rules | Security policy, tenancy tests, secret scanning, no customer data or secrets in the repo |
| Someone else hosts our AGPL code | AGPL forces them to publish changes; the name is protected by a trademark policy; CLA keeps licensing options open |

## 9. Still open

Every question from the first review is now decided (section 1). What remains needs an outside answer or real numbers:

1. **Shopify billing** ?. Must a public Shopify app charge through Shopify? If yes, Shopify stores either pay through Shopify instead of Polar, or connect with a store-created access token. Ask Shopify before slice 3.
2. **Prices and credit rates.** Set once slice 1 gives real AI and data costs per plan.
3. **Polar usage metering** ?. Confirm it can sell credit packs and report balances the way the ledger needs.
4. **Livoform webhook subscriptions.** Livoform needs an API endpoint that lets a connected app register its own webhook, so the owner doesn't have to paste a climbOS URL into Livoform. Polling covers the gap. Also open: whether climbOS plans include a Livoform plan.
5. **Legal review of outbound.** Someone with data-protection expertise checks the UK and Canada rules for B2B outreach. It is now on the critical path: it must be finished before slice 2 launches.
6. **Trademark policy** for the climbOS name and logo.
7. **Switch-over** of climbos.app from the earlier prototype, including what its users are told.

## 10. Proposed: local-first Mac app on Cloudflare (2026-11-30)

Status: **decided (owner, 2026-11-30): climbOS goes fully local.** The Mac app becomes the product and reaches feature parity with the web app (10.16); after that, new features and updates go only into the Mac app, and climbos.app becomes a landing page with Request a demo. Sections 1–9 describe the web app as it stands, which is frozen to fixes only. The idea: climbOS becomes a Mac app that stores, calculates and runs its jobs on the user's own Mac, and Supabase, Fly.io and most of Vercel are replaced by a small Cloudflare backend for the things that must stay online. Workspaces have several team members, so sync between Macs is core, not optional.

### 10.0 Internal use only (owner, 2026-11-30)

The Mac app is **for our own team only, with no external customers.** That overrides earlier parts of section 10 written for paying customers, and removes a lot:

| Drops out | Why |
|---|---|
| Credits, plans, Polar, the credit ledger, the AI proxy | We pay our own providers. AI and data keys are shared with the team through the workspace (encrypted, 10.6) and stored in each Mac's Keychain; the Mac calls providers directly. |
| "The desktop app is untrusted" (10.2, rule 1) | Teammates are trusted. Roles and approvals are still checked in the Durable Object as a safety net, but there's no defence against a modified app. The product rule stays: nothing goes live without an owner's approval. |
| Our own sign-in code | **Cloudflare Access** (free for up to 50 users ?) sits in front of every Worker; teammates sign in with Google, and the Worker trusts Access's token. |
| Directory masking, reveal credits and paging caps (10.7) | Teammates may see the whole directory. See 10.7 for the simpler design. |
| Demo requests, invite-only sign-up, public pricing, the admin console's customer tools | No outside users. The marketing site can stay up or go. |
| Platform app reviews (Shopify, Meta, Google) | Our own stores and ad accounts: a Shopify custom app in each store, the Meta app in development mode with us as admins, and the Google OAuth app set to **Internal** if all teammates are on our Google Workspace domain ?, which needs no verification. (In Google's "testing" mode, refresh tokens expire after 7 days ?, so Internal is the one to use.) |
| Multi-tenant hardening | Still one workspace per business (Livoform, Macloving, Folevi, Involets …), each its own Durable Object, but no tenant-isolation release blockers beyond that. |

What stays the same: local-first SQLite on each Mac, the workspace Durable Object for team sync, the sync indicator, Mac-first work, the webhook inbox, links, tracker and published pages on Cloudflare, forced updates, quit behaviour and loading screens. Data-protection law still applies to the contacts we hold and to outreach (10.7), because we are the controller.

### 10.1 Shape

| Where | What it does |
|---|---|
| **Each team member's Mac** | Full local copy of the workspace in SQLite: instant reads, works offline. Edits apply locally at once and queue for sync. Does all the work listed in 10.1a. Python tools and headless Chromium ship inside the app as sidecars. Keys for bring-your-own-key providers and the owner's own connections live in the macOS Keychain. |
| **Cloudflare Durable Object, one per workspace** | The source of truth. Holds the workspace's ordered change log in its built-in SQLite. Macs connect over a WebSocket; each change is checked (permissions, credits, rules), applied, then broadcast to the rest of the team. A Mac that was offline gets what it missed when it reconnects. Hands out jobs (10.2, rule 3). |
| **Cloudflare Workers** | Only the cloud jobs in 10.1b. They receive, store and forward; they do not compute. |
| **Cloudflare R2** | Files (reports, uploaded CSVs, images), published landing pages as static files, and nightly workspace snapshots for backup and fast first sync. |

### 10.1a Mac first: what runs on the Mac (owner, 2026-11-30)

Offload as much as possible to the Mac. The test for keeping something in the cloud: it needs **a public URL, a secret we own, a clock that never sleeps, or a check the user can't fake.** Everything else runs locally:

- **Research and data:** crawling and site audits, PageSpeed calls, web search, company and people lookups (OpenStreetMap, Overture via local DuckDB, GLEIF, SEC, NPI, Companies House), enrichment, email verification, duplicate matching and merge, lead scoring, CSV import and export.
- **Numbers:** the metric layer, daily-fact roll-ups (including roll-ups of raw tracker and webhook events pulled from the cloud), forecasts and backtests, scenario planner, experiment statistics, profit by product, credit estimates before a run.
- **AI work:** building prompts, choosing models, parsing and checking answers (Fact-ID citations), the strategist, Ask climbOS, drafting posts, emails and replies. Only the model call itself passes through the credit proxy; bring-your-own-key calls go straight from the Mac.
- **Connections:** pulling from Search Console, GA4, Shopify, WooCommerce, Stripe, ad accounts and Livoform runs on the Mac with OAuth tokens kept in the Keychain. Store syncs, social posting and outreach sending happen from an online Mac.
- **Content:** landing pages are built and rendered on the Mac and published to R2 as static files; images, video (ffmpeg) and PDFs are made locally; reports are generated locally.
- **Search inside the app:** full-text search (SQLite FTS) and vector search (sqlite-vec) over the local copy.

### 10.1b What stays in the cloud

| Cloud job | Why it can't be on the Mac | How little it does |
|---|---|---|
| Workspace Durable Object | Teammates need one order of changes, and permissions, approvals and credits must be checked where the user can't tamper | Checks and stores changes; leases jobs; no heavy computing |
| Sign-in | A check the user can't fake | Verifies the Google ID token and issues a short session token |
| AI and paid-data proxy (included credits) | Our keys must stay secret | Adds our key, meters the call into the ledger, forwards; prompt and parsing stay on the Mac |
| Webhook inbox (Shopify, Polar, Resend, Meta) | Needs a public URL that answers while Macs sleep | Verifies the signature, stores the raw event, replies 200; a Mac processes it |
| Short links, tracker, published pages | Opened by strangers on the internet | Redirect, record the hit, serve the static file from R2 |
| Opted-in email through Resend | Our Resend key and sending reputation | Sends messages the Mac has already composed and the owner approved |
| Time-bound fallback | A clock that never sleeps | By default scheduled sends and posts wait for an online Mac. A workspace can switch on "send even when every Mac is asleep", which stores the needed connection tokens in the cloud, encrypted; only then does cloud cron send prepared items |

Sync model: superseded by 10.8 (every device merges; local network first, Cloudflare as relay). Original text: the server decides (as in Linear and Replicache), not every device merging on its own. Clients send changes; the Durable Object accepts or rejects them and fixes their order. Collaborative text that two people may edit at once (a post or email draft) uses Yjs inside one field.

### 10.2 Rules this forces

1. **The desktop app is untrusted.** Anyone can modify an app on their own Mac. Everything section 3 says deterministic code owns (money, permissions, approvals, external writes, idempotency keys, receipts) runs in the Durable Object or a Worker, never only in the app.
2. **Included AI goes through the Worker proxy**, which meters each call into the credit ledger. Bring-your-own-key calls may go straight from the Mac and use no credits.
3. **Jobs are claimed, not just run.** With several teammates online, the Durable Object leases each job (a crawl, a forecast) to one Mac, takes it back if that Mac goes quiet, and syncs the results to everyone. If no Mac is online, jobs wait.
4. **Time-bound work runs on whichever Mac is online**, and the app says so ("3 scheduled posts wait for a Mac to come online"). Only workspaces that turn on the cloud fallback (10.1b) get sends while every Mac sleeps.
5. **Forced updates instead of old-version support** (owner decision, 2026-11-30). The backend publishes a minimum app version; older apps are refused by the Durable Object and show only "Update climbOS to continue". There is no window where old clients are accepted, so the change format and database schema move together: when a release changes the schema, the Durable Object migrates the workspace and each updated app rebuilds its local copy from a fresh snapshot.
6. **We are still a data processor.** Cloudflare holds every workspace's data, as Supabase would. No end-to-end encryption (the cloud must read data to run webhooks and scheduled sends); encryption at rest, per-workspace export and deletion, listed in the privacy policy.

### 10.3 What it replaces

| Today (sections 1 and 4) | Proposed |
|---|---|
| Supabase Postgres + RLS | SQLite on each Mac + SQLite inside each workspace's Durable Object. One Durable Object per workspace isolates tenants by design; RLS tests become permission tests on the change handler. |
| Supabase Auth (Google) | Google sign-in handled by a Worker that issues our own tokens (`jose`), or Better Auth (MIT) on Workers + D1 |
| Supabase Realtime | The workspace WebSocket |
| Supabase Storage | R2 |
| Fly.io worker + Graphile Worker | Jobs run on team members' Macs, leased by the Durable Object; Cloudflare cron for scheduled work |
| Vercel (app and API) | Mac app; Workers for public pages, links, tracker and webhooks; the marketing site can stay on Vercel or move to Cloudflare |

Expected cost (see 10.18 for the full estimate): Workers paid plan $5 a month plus Durable Object requests and storage and R2 storage; about $7–22 a month, against roughly $30–60 a month for Supabase Pro and Fly today. The larger cost is engineering time, not hosting.

### 10.4 App and distribution

- Shell: **Tauri 2** (recommended), with **Electron as the fallback** if Tauri's sidecar handling becomes a problem. A SwiftUI app would be a full rewrite. Why Tauri: it uses macOS's own WebKit instead of shipping a second copy of Chromium, so the app is smaller and uses less memory, and the UI only has to work in Safari's engine because the app is Mac-only.
- Processes:
  - **UI:** the existing React components and design system in Tauri's web view. Next.js server components, server actions and API routes don't run in a desktop app, so the UI moves to plain React (Vite + a client router), and every server call becomes a call to the engine.
  - **Engine:** one Node process (the TypeScript packages we already have) that owns the local SQLite, the sync client, the job runner and the connectors. The UI talks to it over a local channel.
  - **Python tools, headless Chromium and DuckDB:** separate helper processes started only when a job needs them (10.4a).
- The marketing site, pricing and `/demo` stay a website.

### 10.4b What runs while the app is open

Memory figures are estimates to check in the benchmark ?.

| Process | When it runs | Estimated memory |
|---|---|---|
| climbOS app (Tauri shell) | Always while open | 20–40 MB |
| WebKit processes for the UI (macOS starts these for the web view) | While a window is open | 80–150 MB |
| Engine (Node): SQLite with full-text and vector search, sync connection, job runner, connectors, scheduler | Always while open | 60–120 MB |
| Python helper: Crawl4AI, StatsForecast, MLForecast, Chronos, Obsei | Only during crawl, forecast or text-analysis jobs; stops after a few idle minutes | 150 MB; about 1 GB while Chronos is loaded |
| Headless Chromium | Only while crawling JavaScript-heavy sites or taking screenshots | 200–500 MB |
| DuckDB (Overture place search) | Only during that search, as a short-lived child process | Capped at about 200 MB |
| ffmpeg | Only while a video or audio job runs | Varies by the file |

SQLite, full-text and vector search are libraries inside the engine, not separate servers. Nothing else runs: no Postgres, Redis or Docker, and no web server on an open local port, because the UI talks to the engine over a private channel.

### 10.4c Launch and loading screens (owner, 2026-11-30)

- **Open fast from the local copy.** The window appears at once with the sidebar and the last screen the user had open, filled from local SQLite. Syncing happens afterwards and shows only in the sync indicator, so the network never blocks opening. Target ?: usable in under 2 seconds on an Apple silicon Mac.
- **Launch screen only when needed.** If the engine isn't ready within about 400 ms, a climbOS launch screen shows the step in words with a progress bar: "Starting climbOS", "Opening your workspace", "Updating your workspace to the new version" (after a forced update, 10.2 rule 5). If a step takes over 10 seconds, it says what it's waiting on and offers Retry or "Open offline".
- **First sign-in on a Mac** downloads the workspace snapshot from R2: a full screen with "Downloading your workspace · 42 of 120 MB", time remaining, and the option to start using screens that are already loaded.
- **Inside the app:** screens waiting on the engine show skeletons in the shape of the real content, never a blank page or a lone spinner. Jobs that need a helper show its start as the first step of their progress ("Starting the crawler…"), using the same progress panel as today's `JobProgressPanel`.
- **Never a frozen window.** All engine work happens off the UI; if the engine stops responding, the app says so and offers to restart it without losing pending changes.

### 10.4a Memory and quitting (owner, 2026-11-30)

- **Quit means everything stops.** Quitting climbOS (⌘Q, the menu bar item's Quit, or logging out) stops the engine and every helper process: Python, Chromium, DuckDB, the sync connection and the menu bar item. The engine starts each helper in its own process group and stops the whole group, so nothing is left running and no memory stays in use after quitting. On next launch the app checks for leftover helper processes from a crash and stops them.
- **Before stopping**, the engine saves pending changes and job checkpoints to SQLite and hands its job leases back to the workspace Durable Object, so a teammate's Mac can carry on at once instead of waiting for the lease to time out.
- **Helpers start on demand and stop when idle**, even while the app is open: the Python tools after a few minutes with no job, Chromium when its crawl ends. An idle app is just the UI and the engine.
- **Closing the window is not quitting.** With the last window closed, climbOS keeps running in the menu bar only while jobs are active, then quits on its own. A setting, "Keep climbOS running in the menu bar", keeps it open for teammates' jobs and scheduled sends (10.2, rule 4).
- Memory targets for the benchmark ?: idle under 250 MB in total; each helper reports its memory in the details panel (10.5) so heavy jobs are visible.
- **Direct download only, updated with Sparkle** (owner, 2026-11-30), like our other Mac apps: Developer ID Application signing (team 7K32QQ2FX8), hardened runtime, notarized and stapled DMG (`notarytool` profile `airly-notary`), and an EdDSA-signed Sparkle appcast. **Our own update feed, silent updates** (owner, 2026-11-30, replacing the brief Macloving plan): the feed is `https://updates.climbos.app/appcast.xml`, a Cloudflare R2 bucket (`climbos-updates`) on a custom domain (no egress fees), with immutable `climbOS-<version>-<build>.dmg` files and the appcast served `no-cache`. Sparkle checks every 4 hours without a first-launch prompt, downloads by itself and installs on quit or relaunch; "Check for Updates…" still shows its window, and "Get Beta Updates" adds the beta channel. Sparkle 2.10.0 is vendored and driven from a small Swift bridge compiled by `build.rs` (`apps/mac/src-tauri/native/Updates.swift`), not Tauri's own updater; the feed and update settings are in `src-tauri/Info.plist`. Release builds ship their own Node 24 as a Tauri sidecar. `apps/mac/scripts/release.mjs` builds, signs, notarizes, Sparkle-signs, writes the appcast (build number = live feed's latest + 1, last 10 releases) and with `--publish` uploads the DMG and then the appcast with wrangler (`apps/mac/updates/README.md`). Forced updates (10.2, rule 5) use Sparkle's critical updates and minimum autoupdate version, and the engine also refuses to sync below the minimum version. Bundle ID follows the house rule `app.climbos.<AppName>` ?.
- No Mac App Store build: the app is internal only (10.0), and the App Store sandbox blocks spawned Python processes and headless Chromium. The Developer ID certificate expires 2027-02-01 and must be renewed in January 2027.
- Mac-only at first. Because the sync protocol is plain WebSocket plus SQLite, a **web app** (SQLite in WebAssembly) for Windows and phone users can follow later from the same React code.

### 10.5 Sync indicator (owner, 2026-11-30)

Always visible: in the sidebar footer, and as a macOS menu bar item while the app runs without a window (10.4a). The status is always written out, never shown by colour alone.

| State | What it says | Actions |
|---|---|---|
| Synced | "Synced · 2 min ago" | Open details |
| Syncing | "Syncing 14 of 52 changes" or "Uploading report.pdf · 3.1 of 8 MB", with a progress bar | Pause |
| Offline | "Offline · 6 changes saved on this Mac" | Retry now |
| Retrying | "Can't reach climbOS · retrying in 20 s" (attempt count in details) | Retry now |
| Needs attention | "1 change wasn't accepted": the item, the reason from the server ("Only owners can approve spend") | Open the item, Edit and retry, Discard |
| Update required | "Update climbOS to keep syncing" (10.2, rule 5) | Update |
| Signed out | "Sign in again to sync" | Sign in |

**Details panel** (opens from the indicator): changes to send and to receive, each with a count and progress; file transfers, each with its own bar and retry; jobs on this Mac (for example "Site audit · page 34 of 80", "Forecast · 60%") with cancel; jobs waiting for a Mac; which teammates are online; last successful sync time and the last error in plain words.

Rules:
- **"Synced" only when the server has acknowledged every local change** and this Mac has everything the server has. Never optimistic.
- **Retry is automatic** with growing waits (1 s, 2 s, 4 s … capped at 60 s, with jitter), restarts at once when the network or the Mac wakes, and **Retry now** skips the wait. Failed file transfers resume where they stopped and retry on their own.
- **Nothing pending is ever dropped.** The outgoing queue is stored in local SQLite, survives quitting, crashes and restarts, and carries idempotency keys so a retried change is applied once.
- A change the server refuses stays visible under "Needs attention" until the user edits or discards it; it is never rolled back silently.
- Quitting with unsent changes is fine (they send on next launch); the app mentions it in a climbOS dialog only when a teammate is waiting on one of them, such as an approval request.
- The same states drive a small badge on items in lists: "Saved on this Mac" until the server accepts the change.

### 10.6 Risks and open questions

| Item | Note |
|---|---|
| Sync engine is the biggest build | Evaluate **LiveStore** ? (open source, event-sourced SQLite, reported to have a Cloudflare Durable Object sync backend) before writing our own. Zero, PowerSync and ElectricSQL assume a Postgres server, which brings the middleman back. Building our own is several weeks of focused work. |
| Durable Object size per workspace ? | Check the current storage limit per Durable Object; keep raw tracker events rolled up into daily facts (section 2, point 4) so workspaces stay small. |
| Jobs stall when every Mac is asleep | Acceptable for crawls and forecasts; time-bound work waits too unless the workspace turns on the cloud fallback (10.1b). The indicator shows what is waiting. |
| Connection tokens on Macs | Each workspace's OAuth tokens (Shopify, Google, Gmail) must reach whichever teammate's Mac runs a job. Share them through the workspace Durable Object encrypted to each member's device key ?, or have one "connection owner" Mac per connection. Decide before slice 5. |
| Rate limits across Macs | Several Macs calling the same provider for one workspace can trip its limits; the job lease carries the workspace's rate budget. |
| Mac-only shrinks the market | Web client later (10.4). |
| Migration from the current build | The UI can stay; the data layer (Supabase queries, RLS, Graphile jobs) is replaced. Decide whether to switch before or after slice 2. |

### 10.7 The contact directory at 100 million records (owner, 2026-11-30)

*Updated by 10.17: the database is now planned at 300 million contacts, with merged records, shared edits and lookup indexes.*

The owner plans a directory of over 100 million contacts. That can't follow the local-first design: it would be about 50–100 GB with indexes, too big to copy to every Mac, too big for one Durable Object (storage limit per object about 10 GB ?) or one D1 database (10 GB ?), and copying it to customers' Macs would hand them the whole dataset, including emails they haven't paid to reveal. So climbOS keeps **two kinds of data**:

| | Workspace data | Directory |
|---|---|---|
| What | The customer's own contacts, companies, lists, pipeline, campaigns, approvals | The shared 100M+ contact and company directory every workspace searches |
| Size | Thousands to about a million rows per workspace | 100M+ rows, shared |
| Where | Local SQLite on each Mac, synced through the workspace Durable Object (10.1) | Server-side only, never synced to a Mac |
| How it's used | Read and edited locally | Searched through a Worker; results come back masked (no email or phone); **Add** copies the chosen records into the workspace, spends credits and reveals the fields |

Directory design (internal use, 10.0):
- **Master copy: Parquet files on R2**, partitioned by country and region, sorted by industry and company domain, so a filtered search reads only a small part. About 15–30 GB compressed ?; R2 storage is $0.015 per GB-month with no egress fees ?, so under $1 a month to store.
- **Searched on the Mac.** Since only teammates use it, there is nothing to hide and no server is needed: the engine runs DuckDB on the Mac and reads the Parquet files straight from R2 (read-only R2 credentials, shared like other team keys). A filtered search fetches only the partitions and columns it needs.
- **Optional full local copy** for speed: a Mac with the disk space can download the whole directory (about 15–30 GB) and search it from its own SSD; the engine keeps it in step with new versions on R2. The sync indicator shows the download.
- **Text search** (names, titles, company names) uses a search index built when the directory is loaded and stored on R2 next to the Parquet files ?; structured filters (place, industry, size, title level) cover most searches.
- **Add** copies chosen records into the workspace, where they sync to the team like any other contact. No masking or credits.
- **Updates:** each directory load is a new version on R2; records already added keep their source and version, and "Refresh" re-checks them against the latest version.
- **Loading the data** (cleaning, matching, building Parquet and the index) runs on one Mac with DuckDB and uploads the result to R2.
- **Benchmark before committing** ?: 100M rows, filtered search under 2 seconds at p95, reading from R2 over a normal office connection and from a local copy. If R2 reads are too slow, the local copy becomes the default.
- The earlier customer-facing design (DuckDB in a Cloudflare Container or a ClickHouse server behind a Worker with masking and caps) is only needed if outside customers ever return.

Rules for personal data at this scale:
- A **global suppression list** (opt-outs, erasure requests, bounced and complained addresses) is checked on every search, every Add and every send, and its updates sync to every Mac, which removes or blocks suppressed records already copied into workspaces.
- Every record keeps its source and licence; the directory only holds data whose legal basis and licence have been reviewed (the HANDOFF already flags this for the 200k upload). UK and EU people stay blocked until that review says otherwise.
- An erasure request deletes the record from the directory and, through sync, from every workspace copy.

### 10.8 Local network sync first, Cloudflare when needed (owner, 2026-11-30)

Teammates' Macs sync **directly with each other** whenever they can reach each other, and use Cloudflare only when they can't. This changes the sync model in 10.1 from "the server decides the order" to **"every device merges"**, which is safe here because only trusted teammates use it (10.0).

- **Merge-based changes.** Every change carries a hybrid logical clock timestamp and the device that made it; fields merge last-writer-wins, lists and sets merge as sets, and collaborative text uses Yjs. Any two devices can swap changes in any order and end up identical, so it doesn't matter which route a change took. Candidates to evaluate ?: cr-sqlite (CRDT tables in SQLite; check it is still maintained), Automerge, or our own change log on these rules. LiveStore (10.6) assumes one ordering server and fits less well now.
- **On the same network:** Macs find each other with Bonjour and connect directly over an encrypted channel, authenticated with per-device keys enrolled in the workspace. Changes, files, snapshots and the directory's local copy (10.7) move over the local network at full speed, with no internet needed. macOS asks once for local network permission; the app declares its Bonjour service and the reason.
- **Not on the same network:** the workspace Durable Object acts as a **relay and mailbox**: it holds changes for teammates who are offline and passes them on when they connect. It is also the always-on copy for backups and for a new Mac's first sync. Direct internet peer-to-peer (WebRTC through NAT, or Tailscale) is possible later ? but not needed to start.
- **What still needs Cloudflare:** anything that must happen exactly once. Job claims (10.2, rule 3), approvals that trigger external writes, send and post receipts with idempotency keys, and spend changes are claimed through the Durable Object. These all touch the internet anyway (sending an email, crawling a site), so needing Cloudflare for the claim costs nothing extra. Webhooks, links, the tracker, published pages and R2 stay as in 10.1b.
- **Sync indicator (10.5)** shows the route: "Synced with Sara's Mac · local network" or "Synced · via climbOS cloud", and in the details panel which teammates are reachable directly.
- **What it saves:** speed in the office, work that carries on when the internet is down, and less data through Cloudflare (large files and directory copies go over the local network). Hosting cost was already small, so cost is not the main gain.

### 10.8a How it was built (2026-11-30)

Owner decision while building: the Mac app reuses the web app unchanged instead of rewriting screens, and uses **PGlite** (Postgres in the engine) rather than SQLite, so all 76 migrations, database functions and row-level security run as they are. A small local stand-in answers Supabase's REST, auth and storage calls on 127.0.0.1. 10.9's SQLite choice is replaced by this; DuckDB/Parquet stays for the large directory. Sync captures row changes with triggers (hybrid logical clocks, last writer wins per row) and runs over the local network first; the Cloudflare relay follows once DNS is moved.

**Cloud fallback, always (owner, 2026-11-30).** Sync always runs through the Cloudflare relay as well as the local network (`apps/relay`: a Worker with one Durable Object per team storing the change log; bodies are sealed with the team key, so the relay sees only origin and clock values; auth is a token derived from the team key, recorded on the team's first push). Scheduled outside-world work never waits for a Mac: a cloud device (the same engine headless in a Cloudflare Container, a member of the team holding its key) takes over sending when the sending Mac is offline, with exactly-once claims through the relay. This replaces 10.1b's per-workspace opt-in.

### 10.9 Databases (2026-11-30)

| Data | Engine | Why |
|---|---|---|
| Workspace data on each Mac | **SQLite** (WAL mode, FTS5, sqlite-vec) | Runs inside the engine, no server process; fastest for one Mac; same SQL as the Durable Object side; best fit for merge-based sync (10.8) |
| Directory (100M+), registries, analytics scans | **DuckDB + Parquet** | Columnar scans over tens of GB; reads only the columns and partitions a query needs |
| Queues, cache, locks | SQLite tables + engine memory | No separate service |

Not chosen: **Redis** (everything in RAM, so 100M contacts would need tens of GB; no relational queries; an always-on server), **Postgres** on each Mac (a server process using memory even when idle; major-version upgrades on every Mac; weak merge-sync tooling; RLS isn't needed internally). **PGlite** keeps more of today's SQL but is slower with large tables and can't use SQLite sync tools. Drizzle supports SQLite, so the schema moves mechanically; RLS policies, SQL functions and triggers become engine code.

### 10.10 Local AI (2026-11-30)

The team's Macs range from an M1 Pro with 16 GB to an M5 with 48 GB or more. The engine detects each Mac's chip and memory and picks what it can run. Models load as a helper process on demand and unload when idle (10.4a); no Ollama-style daemon that keeps running after quit. Runtimes: **MLX** (fastest on Apple silicon) or **llama.cpp**, bundled. Apple's **Foundation Models** framework (on-device model built into macOS 26, free, needs Apple Intelligence) runs through a small Swift helper.

| Mac memory | Runs locally | Example model class (choose by benchmark at build time ?) |
|---|---|---|
| Any (16 GB+) | Embeddings, Apple Foundation Models, OCR (Apple Vision), speech-to-text (Apple Speech or Whisper on MLX) | Small embedding model (about 0.5–1 GB) |
| 16 GB | One small text model, 4-bit | 4–8B parameters (about 3–5 GB) |
| 32 GB | One mid model | 14B dense or a 30B mixture-of-experts with about 3B active (about 17 GB) |
| 48 GB+ | Mid to large model, and **serves the team over the local network** (10.8) | 30B-class comfortably; 70B-class on 64 GB+ |

A small Mac sends local-AI jobs to the big Mac over the local network before it falls back to the cloud.

**What runs locally:** embeddings for all search and duplicate matching; classifying and tagging leads, pages, reviews and replies; extracting fields from crawled pages (emails, phones, people, services, tech); summarising pages and threads; reply intent ("interested", "stop", "out of office"); first drafts that a cloud model then polishes when quality needs it.

**What stays on cloud models:** the strategist, Ask climbOS, final customer-facing copy, anything whose claims must cite Facts, and any task where a local model fails the quality gate below.

**Quality gate (so nothing gets worse):**
- Every AI task has a golden set of real examples graded against the current cloud output. A task moves to a local model only when the local model matches it on that set; the benchmark is rerun when a model changes.
- At run time, a local answer that fails validation (schema, Fact citations, confidence below the task's threshold) is retried automatically on a cloud model. The escalation rate is tracked per task.
- A **"best quality"** switch per task or per run skips local models.
- Before building a multi-model cascade, compare against the strongest cloud model at a lower effort setting; one model is simpler and shares one prompt cache.

**Bulk jobs are a speed question, not only cost.** Claude Haiku 5.5 costs $0.10 per million input tokens and $0.50 per million output tokens ✔ (Anthropic list price, 2026-11). Classifying 1M records at about 500 tokens in and 50 out is about $75, or about $37 through the Batch API. A local model does it for free but may take days on one Mac. So: local models for continuous, everyday volume; Batch API on a cheap cloud model for one-off bulk runs over millions of records, when a deadline matters.

### 10.11 Enrichment on the Mac (2026-11-30)

Yes, enrichment runs locally, in this order, stopping as soon as a field is found ("waterfall"):

1. **Already known?** Match against workspace records and the directory (embeddings + rules) before any lookup.
2. **Free and local:** crawl the company's site (contact and about pages, team pages, structured data); parse emails, phones and addresses with rules (libpostal for addresses); detect the tech stack from page fingerprints (open-source webappanalyzer); DNS, MX, SPF and DMARC lookups; RDAP domain data; local AI extraction for what rules miss.
3. **Free bulk datasets kept on the Mac** instead of per-call APIs: SEC EDGAR bulk files, the GLEIF golden copy, the NPI monthly file, Companies House bulk data, Overture and OpenStreetMap extracts, all as Parquet refreshed on a schedule ?. No API calls, no rate limits, faster.
4. **Paid, only when needed and only for records about to be used:** email verification and paid lookups run when a contact enters a sequence or a list marked for outreach, not at import ("lazy enrichment").

Email verification: DNS, MX and catch-all checks run locally. Direct mailbox (SMTP) probing is **not** done from office or home connections: port 25 is often blocked, and probing can get the office IP blacklisted. Final verification uses a paid verifier, called lazily as above.

### 10.12 Cost rules (2026-11-30)

No feature is dropped to save money; each rule is a way to pay less for the same result.

**Never pay twice**
- Every paid result (search results, SEO data, enrichment, verifications, AI answers to identical inputs) is cached by a hash of its input, with a time-to-live per source, and shared with the team through sync. The cache is checked before every paid call.
- Duplicates are merged before enrichment, so one company is enriched once.

**Pay less per call**
- Anthropic **prompt caching** on every repeated prefix (system prompts, business profile, tool lists): cache reads cost about a tenth of normal input ✔. Prompts are built with stable content first so the cache actually hits.
- **Batch API (50% off ✔)** for anything that can wait: overnight scoring, weekly reports, bulk classification.
- Per-route model and effort choice (Opus 5.5 at $4/$20 per million tokens, Sonnet 5.5 at $2/$10, Haiku 5.5 at $0.10/$0.50 ✔), tuned against the golden sets, not by guess.
- DataForSEO's cheaper queued mode instead of live calls where a delay is fine ?.
- Bulk datasets instead of per-call APIs (10.11, step 3).

**Use free compute**
- Crawling, AI, forecasting and enrichment use the team's Macs (10.1a, 10.10).
- Heavy jobs go to idle Macs that are plugged in, preferring the biggest Mac on the local network; they pause on battery or in Low Power Mode and run at background priority so the UI stays smooth.

**Keep Cloudflare small**
- Durable Objects use WebSocket hibernation, so idle connections cost no duration time ?.
- Changes are batched into fewer messages; snapshots are compressed (zstd); old snapshots move to R2 Infrequent Access ?.
- Large files and directory copies go over the local network (10.8).

**See every cost**
- Every paid call is logged with its provider, cost, task and workspace in a cost ledger (the old credit ledger, repurposed). The app shows spend by provider and task, with budgets and alerts per provider per month.

### 10.13 Scale on the Mac (2026-11-30)

- **Disk:** each Mac keeps only the workspaces its user opens; raw events are rolled up into daily facts and pruned; the full directory copy is optional (10.7). The app warns before free disk space runs low.
- **Big jobs** are split into resumable chunks with checkpoints, so a crawl of 50,000 pages or enrichment of 1M records survives quitting, sleep and handover to another Mac.
- **Rate limits** are shared budgets per provider per workspace, carried by the job lease (10.6), so several Macs never trip a provider's limit together.
- **Benchmarks before launch ?:** 1M contacts in one workspace (list, filter, search under 200 ms), a first sync of a 1 GB workspace, 100M-row directory search (10.7), and local AI throughput on the smallest and largest Macs.

### 10.14 Importing large contact files and SQL data (owner, 2026-11-30)

Imports of any size work on every Mac, including the 16 GB M1 Pro, because nothing is loaded into memory at once. Large imports go to the **directory** (10.7, DuckDB and Parquet), not to workspace SQLite; the user then adds the records they want into a workspace. Small imports (under about 100,000 rows ?) can go straight into a workspace.

**Sources supported**

| Source | How it's read |
|---|---|
| CSV and TSV of any size (tested target: 20 GB) | DuckDB's streaming, parallel CSV reader |
| Excel (.xlsx), JSON, NDJSON, Parquet | Excel through climbOS's own streaming .xlsx reader (DuckDB's Excel extension downloads at run time); JSON, NDJSON and Parquet through DuckDB's built-in readers |
| SQLite database files (`.db`, `.sqlite`) | DuckDB attaches the file read-only and reads tables directly |
| Live SQL databases: Postgres, MySQL, MariaDB | The `pg` and `mysql2` drivers (DuckDB's scanners are run-time downloads), read-only sessions and transactions, passwords in the Keychain; tables (by primary key, resumable) or one custom SELECT |
| SQL Server and others | Through an ODBC driver ?, or an export to CSV or Parquet |
| SQL dump files: `pg_dump` plain format (`COPY` and `INSERT`), MySQL and MariaDB `mysqldump` | A streaming parser in the engine turns `CREATE TABLE`, `COPY` blocks and `INSERT` rows into records without running the SQL; the user picks which tables to import |
| `pg_dump` custom, directory or tar format | `pg_restore`, when it's on the Mac (not bundled), converts it to plain format as a stream; otherwise the user is asked to install PostgreSQL's tools or export plain format |

Dump files are parsed, never executed, so a dump can't run commands or change anything on the Mac.

**Import flow**

1. **Pick the file or connection.** Files are read where they are (an external drive is fine), with no copy first.
2. **Preview.** The app detects delimiter, encoding, header row and, for SQL sources, the tables and columns with row counts, then shows sample rows.
3. **Map fields.** Local AI suggests the mapping (email, name, title, company, domain, phone, address, country, consent and source fields); the user confirms. Mappings are saved and reused for the next file from the same source.
4. **Check space.** Free disk space is checked first: about a quarter to a half of the source size for compressed Parquet plus a few GB of temporary space ?.
5. **Convert.** DuckDB streams the data with a memory cap (about 3 GB on a 16 GB Mac, more on bigger Macs) and spills to disk when needed. It normalises emails, phones (libphonenumber), domains and names; removes duplicates within the file and against the directory; checks the global suppression list; partitions by country and region; and writes rejected rows to a rejects file with the reason for each.
6. **Version and share.** The result becomes a new directory version, uploaded to R2 in resumable chunks and copied to teammates over the local network (10.8).

**While it runs**
- Progress shows GB or rows read, rows per second, accepted, duplicate and rejected counts, and time remaining, in the job panel and the sync indicator details (10.5).
- It runs at background priority, so the app stays usable, and pauses on battery (10.12).
- Checkpoints make it resumable after quitting, sleep or a crash (10.13).
- Time for 20 GB: roughly 10–40 minutes on an M5, longer on an M1 Pro ?; measured in the benchmark.

**Messy data:** mixed encodings (UTF-8, Windows-1252), byte-order marks, quoted line breaks, ragged rows, invalid emails and duplicate headers either go through reader options or into the rejects file, so an import never stops halfway.

**Rules:** every imported record keeps its source file or database, import date and licence; the legal-basis and licence review (10.7) applies before use, and UK and EU people stay blocked until it clears them.

### 10.15 Block-based file sync (owner, 2026-11-30)

Large files never sync whole after the first time. Like Dropbox, the app splits files into blocks and sends only blocks that are new. Two layers, because table data and ordinary files change in different ways:

**1. Tables (the directory and imported datasets): DuckLake** ?, an open table format from the DuckDB project (MIT). Data stays in Parquet files on R2; a small catalog records which files make up each version.
- An import or update **adds new Parquet files** for the new rows and records deletions separately; existing files are never rewritten, so a 50,000-row update to a 100M-row directory uploads megabytes, not GB.
- Every version is a snapshot: teammates fetch only files they don't have, and older versions can be read or rolled back.
- Background **compaction** merges small files when the Mac is idle and plugged in; only the merged files are new.
- The catalog is a SQLite file, synced like workspace data.
- Alternative if DuckLake isn't ready: **Apache Iceberg** (Apache-2.0), which DuckDB can also read and write ?.

Plain block-splitting doesn't suit Parquet: compression changes the bytes of the whole file even when few rows change, so table changes are handled by adding files, not by diffing them.

**2. Everything else** (uploaded CSVs and SQL dumps kept as originals, reports, images, video, workspace snapshots): a **content-addressed block store**, the method used by restic, Borg and Kopia.
- Files are split with **content-defined chunking (FastCDC)** into blocks averaging about 1–4 MB ?; block borders follow the content, so inserting data in the middle of a file changes only the blocks around it.
- Each block is named by its **BLAKE3** hash. A file version is a small manifest listing its blocks in order. Before uploading, the Mac asks which hashes R2 already has and sends only the missing ones. The same block is stored once, however many files or versions use it.
- Small blocks are packed into larger pack files to keep R2 request counts low ?.
- Blocks upload and download **in parallel and resume block by block**; a failed block is retried on its own (10.5).
- On the same network, Macs fetch blocks **from each other first** (10.8) and from R2 only when no teammate has them.
- Workspace snapshots (for a new Mac's first sync) go through the same store, so each nightly snapshot uploads only the SQLite pages that changed.
- **Garbage collection** deletes blocks no manifest has referenced for 30 days ?.

**Code and libraries:** chunking, hashing and transfer run in Rust inside the Tauri shell, using the `fastcdc` and `blake3` crates ?. Restic (BSD-2-Clause) and Kopia (Apache-2.0) are the design references for the manifest, pack and garbage-collection formats; rclone (MIT) covers R2 transfers during development and testing. Credited in NOTICE.

**Sync indicator:** shows blocks and bytes still to send or fetch, for example "Uploading leads-2026.csv · 1.2 of 20 GB · 214 of 5,120 blocks", and how much was skipped because teammates or R2 already had it ("18.4 GB already synced").

### 10.16 Feature parity with the web app, then Mac only (owner, 2026-11-30)

**Rules**
- The Mac app must do everything the web app does before the switch. Nothing is dropped; where something works differently on the Mac, the table below says how.
- **The web app is frozen** from now on: bug and security fixes only. Branches already in progress (`feat/intent`, the area passes) finish and merge so the parity list is complete, but no new web features start.
- **New features and updates go only into the Mac app.** Until its shell exists, new feature logic is written in the shared packages (below) so it carries over unchanged.
- **After the switch, climbos.app is a landing page with Request a demo** (plus privacy and terms). Sign-in, the app, the admin console, the public API and connection callbacks are removed from the website.

**What carries over as is.** The 15 packages in `packages/` (ads, commerce, experiments, forecast, insights, journeys, leads, messaging, metrics, outreach, plan, runs, seo, social, webhooks) are plain TypeScript; only 7 of their files touch the database (in journeys, leads and runs). They move into the engine nearly unchanged. The work is in three places: the web UI (Next.js server components and actions become React screens calling the engine), the worker tasks (Graphile jobs become engine jobs), and the 76 Supabase migrations (tables become SQLite; SQL functions, triggers and RLS become engine code and Durable Object checks).

**Parity checklist** (from the web app's pages, API routes and worker tasks on 2026-11-30)

| Web app area | Mac app | Runs where |
|---|---|---|
| Sign-in, workspaces, onboarding, business profile | Cloudflare Access sign-in (10.0); onboarding and business profile screens | Mac; Access |
| Overview, growth plan and plan items, site audit (crawl, PageSpeed) | Same screens; audits run locally | Mac |
| Ask climbOS, AI strategist | Same; AI routing per 10.10 | Mac + cloud models |
| Make it happen: 31 playbooks, run screen, approvals, undo, weekly repeats (`packages/runs`) | Same; approvals and exactly-once steps claimed through the Durable Object (10.8) | Mac + DO |
| Approvals inbox, notifications, notification emails | Same; macOS notifications replace web push; emails through Resend | Mac + Worker |
| Measure: Search Console, GA4 | Same; pulls run on the Mac, tokens in the Keychain | Mac |
| Money and Forecast: Shopify, WooCommerce, Stripe, forecasts | Same; store syncs and forecasts on the Mac; store webhooks land in the Worker inbox | Mac + Worker |
| Leads: Find (OpenStreetMap, Overture, web search, registries: GLEIF, SEC Form D, NPI, city licences, Companies House), enrichment and bulk enrichment, companies, contacts, lists, duplicates and merge, pipeline, lead settings, re-score | Same; registries become local bulk datasets (10.11); enrichment waterfall | Mac |
| Leads import (CSV) | Any size and SQL sources (10.14) | Mac |
| Directory (search, Add, admin upload) | Directory on DuckLake (10.7, 10.15) | Mac + R2 |
| Buying-intent signals, hiring and change signals, watches (`intent-*`, `watch-signals`) | Same; daily runs on an online Mac | Mac |
| Outreach: campaigns, people, sequence, schedule, settings, Unibox, mailboxes, deliverability, warm-up (staff switch, off) | Same; Gmail and Outlook through their APIs from the Mac; scheduled sends wait for an online Mac unless the cloud fallback is on (10.1b) | Mac (+ cloud fallback) |
| Email verification (`apps/reacher`, Reacher on Fly) | Needs a server with port 25, which a Mac on an office connection can't safely provide (10.11). **Decided 2026-11-30:** one small Reacher machine on Fly that sleeps when idle and wakes on request, reached over HTTPS with a header secret saved in Admin › API keys | Server (Fly, sleeps when idle) |
| OpenOutreach sync | Same, from the Mac | Mac |
| Partners (creators, affiliates) | Same | Mac |
| Journeys (opted-in email journeys) | Same; journey ticks on an online Mac, sends through Resend via the Worker | Mac + Worker |
| Experiments | Same; statistics local | Mac |
| Content calendar, social posting and connections | Same; posting from an online Mac, or the cloud fallback for scheduled posts | Mac (+ fallback) |
| Landing pages (Puck editor), submissions, public pages `/p/…` | Editor on the Mac; pages published as static files to R2 and served by a Worker; form submissions land in the Worker and sync in | Mac + Worker + R2 |
| Ads: accounts, campaigns, spend caps, guard (Meta, Google) | Same; spend changes claimed through the Durable Object | Mac + DO |
| Customer insights | Same; text analysis local | Mac |
| Settings: profile, business, team, connections, notifications, security, danger zone | Same; billing settings removed (10.0) | Mac |
| Connection sign-ins (Google, Google Ads, Meta, Shopify, Stripe, WooCommerce, Livoform, Bluesky, mailboxes, social networks) | Desktop OAuth with a loopback or `climbos://` redirect where the provider allows it; otherwise a Worker callback that hands the code to the app ? | Mac (+ Worker) |
| Webhooks in (Shopify, Stripe, Resend, Polar) | Worker inbox (10.1b); Polar removed with billing | Worker |
| Webhooks out (`deliver-webhooks`) | Same, from the engine | Mac |
| Public API (`/api/v1`) and MCP (`/api/mcp`) | **Local MCP server** in the engine, so Claude on the same Mac can use climbOS; the HTTP API is kept for internal scripts only if still needed ? | Mac |
| Search (`/api/search`) | Local full-text and vector search (10.9) | Mac |
| Staff admin console: users, admins, workspaces, keys, settings, status, audit, outreach engine, directory | One **Admin** area in the Mac app for owners: team members, shared keys, platform switches, audit log, directory loads. Billing, plans and credits are removed (10.0) | Mac |
| Demo requests | Request a demo stays on climbos.app; a Worker stores each request and emails the team; requests appear in the Mac app's Admin area | Worker + Mac |
| Maintenance, cleanup, retention pruning | Engine jobs; rolled-up raw events (10.13) | Mac |
| Dev pages (`/dev/ui`, `/dev/intent`) | A developer screen in debug builds | Mac |

**Switch-over**
1. Build the shell, engine, sync and Admin area; port packages, then screens area by area in sidebar order, ticking off this checklist.
2. Export each production workspace from Supabase into its SQLite file and Durable Object; files from Supabase Storage go into the block store (10.15). Run the old and new side by side for a week and compare counts.
3. Switch: climbos.app becomes the landing page; shut down the Fly worker (and Reacher, unless kept), downgrade or delete the Supabase projects after a final backup kept in R2.

**Open:** whether the public pricing page stays (prices are already hidden), and the email-verification server above.

### 10.17 The contact database at 300 million (owner, 2026-11-30)

**What it holds:** about 300 million contacts with email, company, address, website, phone, notes, position, and extras: company facts (industry, employee count, revenue, founded year), social profiles (LinkedIn, X, Facebook, Instagram) and person details (seniority, department, location, other emails and phones). Contacts are from the **US, Canada, Australia, and the UK and EU**. It grows through a few big loads plus occasional imports (10.14), and through enrichment write-back (below). The team is 2–5 people with **two or more Macs** that can hold a full copy.

**Owner decisions (2026-11-30)**

| Question | Decision |
|---|---|
| Where it lives | Full copy on the big Macs and on R2. Every Mac has a setting, **"Keep everything on this Mac"**, which downloads the full copy for offline use and keeps it in sync. Other Macs query a big Mac over the local network, or R2 when away. |
| Edits | **Shared edits.** Notes and fixes on a record sync to the whole team; originals are never rewritten. |
| Duplicates | **One merged record** per person and per company, built from every source row, showing the best value for each field and where it came from. |
| Workspace contacts | **Stay linked** to the merged record: fixes and enrichment flow both ways; workspace-only data (pipeline stage, outreach history, consent for that workspace) stays in the workspace. |
| Enrichment findings | **Saved automatically** to the shared record with source, date and confidence; earlier values kept in history. |
| Match keys | Email, website and domain, company name + address, phone, person name + company, LinkedIn and other social profiles, and any other identifier found (normalised and indexed as it's added). |
| Search speed | **A few seconds** is fine for searches across all 300M; enrichment lookups must be fast in bulk. |

**Layers (all DuckLake tables on R2, 10.15)**
1. **Source rows:** every imported row as it arrived, with file, row number, import date and licence. Never changed.
2. **Change rows:** every shared edit, note and enrichment finding, appended with who or what made it, source, date and confidence. Never changed; this is the history.
3. **Merged people and companies:** one record each, rebuilt from 1 and 2 by field rules: a verified value beats an unverified one, then the more trusted source (a per-source ranking the owner can adjust), then the newer value. Each field shows its source. Rebuilt incrementally: an import or a batch of changes recomputes only the records it touches.
4. **Key indexes:** one table per match key (email, domain, phone in E.164, normalised social profile URLs, name + company, name + postcode), each sorted by key and split into about 4,000 buckets by a hash of the key ?. A lookup reads one small bucket file, and bulk enrichment joins thousands of keys at once. Small Macs fetch only the buckets they need from a big Mac or R2, and cache them.
5. **Fuzzy matching** for company name + address and person name + company: candidate records come from blocking keys (postcode or city plus name tokens), then are scored with rules and, on big Macs, local embeddings (10.10). Matches below a confidence threshold are not merged automatically; they go to the existing Duplicates review.

**Size and machines (estimates ?):** source rows about 40–80 GB compressed, merged records and indexes about 30–60 GB more, so a full copy needs roughly **150–200 GB free disk** with working space. Big Macs serve lookups and searches to teammates over the local network (10.8); the engine on each big Mac caps memory for this as for any job (10.4a).

**How it is used**
- **Lead generation (Find):** search results from maps, web and registries are matched against the database first; known people and companies show their merged data at once and new ones are added as source rows.
- **Enrichment:** the waterfall (10.11) starts with a lookup on every key the record has. Only fields still missing go on to free sources and then paid ones, and everything found is written back (above), so the team never pays twice for the same person.
- **Searches across the whole database** filter on the merged tables, partitioned by country and region, in a few seconds on a big Mac, longer over the network or R2.

**Personal data at this scale**
- Contacts from four legal regimes means the legal review (10.7) must cover UK GDPR and the EU GDPR (lawful basis and the duty to tell people when their data was obtained from someone else), Canada's CASL and PIPEDA, Australia's Spam Act and Privacy Act, and US CAN-SPAM and state privacy laws. **UK and EU records stay blocked for outreach until it clears them**, and the same applies to any country the review flags.
- The global suppression list (10.7) applies to the merged records and every linked workspace contact; an erasure request removes the person from source rows, merged records, indexes and every workspace (DuckLake deletes plus compaction, so the data is physically removed, not only hidden ?).
- Every field keeps its source and licence, so data can be removed by source if a licence ends.

**Benchmarks before building on it ?:** lookups of 10,000 mixed keys in one batch on a big Mac, a small Mac over the local network and from R2; a merged-record rebuild after a 10M-row import; a filtered search over all 300M; a full first download to a new big Mac.

### 10.18 Cloudflare cost estimate (2026-11-30)

Prices ✔ from Cloudflare's pricing pages on 2026-11-30 (R2, Durable Objects, Workers, D1, Containers). This also confirms the per-Durable-Object storage limit of 10 GB ✔ (10.7) and R2 Standard storage at $0.015 per GB-month with free egress ✔.

| Item | Price | Included | Our use (2–5 people, 300M contacts) | Estimated monthly cost |
|---|---|---|---|---|
| Workers Paid plan | $5 per month minimum | 10M requests, 30M CPU ms; Durable Object, Queue and Container allowances below | Webhook inbox, links, tracker, published pages, update feed, relay | **$5** |
| R2 Standard storage | $0.015 per GB-month | 10 GB | Directory source rows, merged records and indexes about 70–140 GB; DuckLake history, workspace snapshots and the block store 30–100 GB | **$1.50–3.50** |
| R2 Infrequent Access | $0.01 per GB-month, $0.01 per GB read, 30-day minimum | none | Original import files (CSV, SQL dumps) and old snapshots, maybe 50–250 GB | **$0.50–2.50** |
| R2 writes (Class A) | $4.50 per million | 1M | Uploads in large parts and packed blocks: tens of thousands a month | **$0** |
| R2 reads (Class B) | $0.36 per million | 10M | Small Macs and away-from-office searches reading Parquet ranges: roughly 5–30M a month | **$0–7** |
| Durable Objects requests | $0.15 per million | 1M | One object per workspace; incoming WebSocket messages count 20 to 1, so about 2M sync messages a month bill as 100k | **$0** |
| Durable Objects duration | $12.50 per million GB-s | 400k GB-s | WebSocket hibernation: idle objects aren't billed | **$0** |
| Durable Objects SQLite storage | $0.20 per GB-month | 5 GB | Workspace data, 5–25 GB across workspaces | **$0–4** |
| Durable Objects rows read / written | $0.001 / $1.00 per million | 25 billion / 50M | Well inside the allowance | **$0** |
| Queues (webhook inbox) | $0.40 per million operations | 1M | Under 1M | **$0** |
| D1 (demo requests, small tables) | $0.75 per GB-month after 5 GB | 5 GB | Tiny | **$0** |
| Cloudflare Access | free plan for small teams ? | | 2–5 users | **$0 ?** |
| Sparkle updates | R2 storage; downloads have no egress fee | | A few GB of DMG versions | **under $0.10** |
| Containers | not used | | The directory is searched on the Macs (10.7) | **$0** |
| **Total** | | | | **about $7–22 a month; typically about $10** |

What would raise it: keeping every original import file and every old DuckLake version (each extra 100 GB is about $1.50 a month on Standard or $1 on Infrequent Access), or heavy searching of the full database from R2 instead of from a big Mac (each extra 10M reads is $3.60). Compaction, garbage collection (10.15) and searching on the big Macs keep both low.

For comparison, the current web stack is Supabase Pro ($25 a month per organisation, before compute and storage add-ons), the Fly worker and Reacher machines, and Vercel. Domain registration, Resend, AI and data providers are separate from Cloudflare in either setup.

### 10.19 Same interface as the web app, Windows later (owner, 2026-11-30)

- **The interface is exactly the web app's**: same layout, sidebar, components, design tokens and wording (DESIGN.md). No macOS-native look: a standard window frame, no translucent sidebar or macOS-only controls. The web app's components move into a shared `packages/ui` that the Mac app uses, so screens are ported, not redrawn.
- **A Windows version comes later**, so everything is built to run on both:
  - Tauri 2 runs on Windows (WebView2), and the UI is plain React.
  - The engine is Node; the shell's process handling is per platform (process groups on macOS, `taskkill /T` on Windows), and the data folder comes from the platform (`~/Library/Application Support/app.climbos.climbOS`, `%APPDATA%\app.climbos.climbOS`).
  - Secrets use the operating system's store (Keychain on macOS, Credential Manager on Windows) through one interface.
  - Local network discovery uses mDNS, which both support (Bonjour on macOS).
  - Local AI uses llama.cpp on both; MLX and Apple's on-device model are Mac-only extras.
  - Updates: Sparkle on macOS; on Windows the Tauri updater or WinSparkle, signed, from the same `updates.climbos.app`.
  - Wording that says "this Mac" becomes "this computer" where both apply.

### 10.20 Data management for Owners and Admins (owner, 2026-11-30)

One **Data** area in Admin (Owner and Admin; Members search but don't manage). Every action over 0.5 s shows a progress bar with details; long actions are resumable jobs.

1. **Overview**: totals (people, companies, imports, disk), last import / sync / backup, data health (work email %, verified %, stale 24+ months, duplicates to review, rejected, suppressed), running data jobs.
2. **Imports**: one row per import (type, file name and path, size, fingerprint, who, when, duration; read / added / updated / duplicate / rejected / blocked / suppressed; clean-up rule counts; source and licence notes). Actions: re-import (same or newer file, applying only what changed), re-clean with current rules, download rejects, rename and notes, delete with an impact preview ("12,431 only here will go; 3,002 stay because other imports have them") as a job into a **30-day trash** with restore. Database connections: test, refresh now, scheduled refresh, last run.
3. **Browse and edit**: spreadsheet view with the Apollo filters over merged records, original rows per import, rejects and suppressed; inline edits saved as change rows (history, synced); field history with provenance and one-click revert; bulk set field / delete / suppress / export / merge; split a wrong merge.
4. **Clean-up**: rules on/off with counts and a preview before re-running on existing data; review lists (possible duplicates, suspected fake, team inboxes, stale, bounced, conflicts where sources disagree → pick the winner); mapping editors (titles, industries, cities), find-and-replace, source trust ranking.
5. **Privacy and compliance**: suppression list (add, import, export), erasure-request log with proof across all layers, licence per source with an end date (reminder or automatic removal), retention rules, region blocking settings, audit log of data actions.
6. **Backup, export, restore**: nightly snapshots (R2 once the relay is live; local until then), restore one import or the whole directory to an earlier version, filtered exports to CSV or Parquet (logged).
7. **Storage**: disk per layer, which Macs keep the full directory offline and their last sync, compaction and index rebuild jobs.

Permissions: Owner and Admin can do all of it except wiping the whole directory and emptying the trash early (Owner only). Build order: 1 + most of 5–7 first (on what's merged), then 2–4 on the merged-records layer, then R2 backups when the relay is live.

## Sources checked

- Cloudflare pricing (checked 2026-11-30): https://developers.cloudflare.com/r2/pricing/ , https://developers.cloudflare.com/durable-objects/platform/pricing/ , https://developers.cloudflare.com/durable-objects/platform/limits/ , https://developers.cloudflare.com/workers/platform/pricing/ , https://developers.cloudflare.com/d1/platform/pricing/ , https://developers.cloudflare.com/containers/pricing/
- Resend acceptable use policy: https://resend.com/legal/acceptable-use
- Resend domains per plan: https://resend.com/docs/knowledge-base/how-to-add-more-domains
- Supabase Edge Functions limits: https://supabase.com/docs/guides/functions/limits
- Supabase licence (Apache-2.0): https://github.com/supabase/supabase
- Graphile Worker: https://github.com/graphile/worker
- Meta Ad Library API: https://developers.facebook.com/docs/graph-api/reference/ads_archive/
- Google OAuth verification: https://support.google.com/cloud/answer/13463817
- Shopify app types: https://help.shopify.com/en/manual/apps/about-apps
- Shopify unlisted app billing (community thread, unconfirmed): https://community.shopify.dev/t/unlisted-public-app-is-shopify-billing-api-mandatory-or-can-we-use-stripe/32021

### 10.21 Stay local: hosting compared (owner, 2026-12-01)

The owner asked whether to move everything to the cloud instead of the Mac app, and chose to **stay local**. Monthly hosting estimates, for 2–5 people and the 300M-contact directory (prices from the providers' pages on 2026-12-01; Supabase compute sizes between Small and 2XL and Fly machine prices not rechecked):

| | Local Mac app | Supabase (as the web app runs today) | Railway | Cloudflare + PlanetScale Postgres |
|---|---|---|---|---|
| Directory as Parquet + DuckDB | about $10–25 (Cloudflare relay and R2, Reacher on Fly) | about $100–250 (Pro, Vercel, Fly worker, a Fly machine for DuckDB) | about $80–180 (Postgres, two services, an 8–16 GB DuckDB service, volume) | about $30–100 (Workers, R2, Postgres, containers) |
| Directory inside Postgres | n/a | about $500–1,000+ (2XL–4XL compute, about 300 GB disk) | about $400–500 | not sensible |
| Code changes | none | none | replace Supabase auth, storage and its REST API (762 calls) | same as Railway |

Cloudflare has no Postgres of its own (D1 and Durable Objects are SQLite, which would mean rewriting 81 migrations, 174 functions and 178 policies); PlanetScale Postgres can be created and billed through Cloudflare since June 2026. Reacher stays on Fly in every option (Cloudflare blocks outbound port 25). In any cloud the directory should stay as files searched by DuckDB, never in Postgres.

### 10.22 One app, no Node, no Next.js (owner, 2026-12-01)

After 1.0.00: Tauri (Rust) + TypeScript in the window. Node, the Next.js server, playwright/Chrome, bonjour-service and Sparkle go; `packages/`, the Postgres schema and the interface stay. Custom Rust only for DuckDB (directory, imports) and mDNS. Stages, measurements, risks and the Windows build: [mac-architecture-plan.md](mac-architecture-plan.md).
