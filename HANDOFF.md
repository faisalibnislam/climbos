# climbOS handoff

Read this first if you are picking the project up. Keep it current: after every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-11-29

## What this is

climbOS is an open-source growth and marketing stack for small businesses, run as a hosted service at climbos.app. The full plan, decisions and build order are in [docs/Plan.md](docs/Plan.md).

- Repository: https://github.com/faisalibnislam/climbos (public, AGPL-3.0-or-later)
- Stack: Next.js on Vercel, Supabase (Postgres, auth, storage), a Fly.io worker for background jobs and open-source tools, Google sign-in, Resend, AI through one provider layer
- This repository is public. Never commit secrets, customer data or private notes.

## Current state

Runs locally only (not deployed; code not pushed). `pnpm test` runs 317 tests, all passing, including row-level security tests on in-memory Postgres (PGlite with a Supabase shim, `tests/db.ts`; no Docker).

App (`apps/web`, Next.js 16 with cacheComponents):
- Public site, Google sign-in (Supabase Auth), onboarding, workspace shell with the new look (v1 lime `#C3EF88`, v1 logo, hover feedback everywhere).
- Overview, approvals inbox, team invites, business profile.
- **Growth plan (slice 1):** crawls the site (`@climbos/seo`), checks PageSpeed, builds a ranked plan with evidence (`@climbos/plan`). Verified on livoform.com (30 pages, score 98). PageSpeed numbers didn't show; probably needs `PAGESPEED_API_KEY` (not checked).
- **Leads (slice 2):** find local businesses from OpenStreetMap (`@climbos/leads`), add them as companies, enrich from their websites, people, pipeline, suppressions. Verified: "dentist, Leeds, UK" returns 60 businesses. Public Overpass servers take 20s+, so two mirrors are asked at once with a 45s limit; move this to the worker with a cache later.
- **Partners (slice 3):** partners, campaigns, deliverables (disclosure required before publishing), tracked links at `/l/[code]`, commissions.
- **Measure:** Google Search Console and Analytics connection (tokens sealed with AES-256-GCM, `CONNECTIONS_KEY`), daily facts. Verified: connected the owner's Google account, chose livoform.com and the Livoform property, synced 100 daily numbers. Redirect `http://localhost:3101/api/connections/google/callback` is on the Google client.
- **Staff admin console (`/admin`):** overview, users (suspend), workspaces (plan, free-until, credits, suspend), platform API keys (encrypted), settings, audit log, admins. The owner's account claimed the first owner seat on climbos-dev. Sidebar shows "Admin console" to staff and records last-seen.

- **Money:** connect Shopify, WooCommerce or Stripe (key checked, sealed), sync 12 months into daily facts, KPIs per metric pack, revenue chart, product insights. Not tried against a real store yet.
- **Forecast:** forecast with 80/95% bands, backtest score, scenario planner (needs 14+ days of data).
- **Journeys:** templates, step editor with preview, consent-checked enrollment, activation only through an approval, signed one-click unsubscribe at `/u/[token]`, Resend webhook. Sending is a dry run until `RESEND_API_KEY` and `JOURNEYS_FROM_EMAIL` are set; nothing runs the send runner yet. Known gap: `unsubscribe_contact` is callable by anon with any workspace/contact id pair (unsubscribe only); move it behind the service-role key.
- **Experiments:** GrowthBook stats port (`@climbos/experiments`), planner, results entry or CSV, verdicts that won't call winners early; starting needs an approval.
- **Worker (`apps/worker`):** Graphile Worker for lead search (7-day cache) and site audits via `enqueue_job`/`job_requests`; Dockerfile and `fly.toml` written, not built or deployed. The web app still runs these inline.
- **Content calendar:** month/week calendar, ideas from plan items, per-network editor with live checks (`@climbos/social`), scheduling only through an approval. Nothing posts yet (no runner; Bluesky publisher written).
- **Landing pages:** Puck 0.24.0 editor, eleven blocks, three templates, publish through an approval, public page at `/p/[workspace]/[page]`, lead form saving contacts with consent. Livoform embed URL is a placeholder.
- **Customer insights:** feedback import with sentiment (AFINN-165) and themes; RFM segments and cohorts from store orders.
- **Notifications:** bell with live count, notifications page, optional web push (needs VAPID keys), triggers for approvals, audits, jobs, form responses and feedback. With `WORKER_ENABLED=true` lead search and audits go to the worker.
- **CI:** `.github/workflows/ci.yml` (typecheck, lint, tests, gitleaks), not run yet because nothing is pushed.

Packages: seo, plan, leads, metrics, forecast, commerce, messaging, experiments.

Database: migrations `20261129000000` to `20261129130000` (foundation through notifications) are **all applied to `climbos-dev` by hand in the SQL editor** (no migration history table).

Accounts and projects:
- **Supabase:** organisation **climbOS** (Free plan), project **`climbos-dev`**, ref `ypoutybzrovnotpscrll`, East US. Google provider on. Database password and Google client secret are only in the owner's password manager.
- **Google Cloud** project `climbos`: consent screen "Climbos" (Testing; rename it to climbOS in Google Cloud), OAuth client "Climbos web (Supabase)" (`136091233275-8qujjo94…`) with the Supabase callback and the local Measure callback; Search Console, Analytics Data and Analytics Admin APIs on. Leave the legacy "climbOS" client alone.
- Owner is signed in to Vercel, Fly.io and Resend in the side browser; no projects created there yet.

## Next steps

Plan and handoff updates may be pushed without asking (owner, 2026-11-29). The owner asked on 2026-11-29 to push code and set up Vercel and Fly.

Round 3 (2026-11-29) added, all migrated to climbos-dev (000000-200000): lead depth (people, email checks, scoring, lists, CSV), ads (Meta/Google, owner-approved spend, caps, guard), social posting (Bluesky + OAuth for LinkedIn/X/Meta/Threads, publish runner), Polar billing, AI strategist (credits or own key), public API + MCP + webhooks, ops (GlitchTip/Sentry SDK, Uptime Kuma, /api/health, deploy runbook, policies, security headers), polish (⌘K search, mobile nav, grouped nav, /workspaces agency view, Livoform, sending domains), Google disconnect, final logos, and "climbOS" naming in all prose. Code is pushed to GitHub `main`.

Live: **climbos.app runs this app** (owner approved 2026-11-29; the old app was retired). Vercel project `climbos` (prj_EFrNvNdASbUb8ORfieUxarZbFEsM, team faisalibnislam) was the legacy app's project; it now builds `apps/web` from `faisalibnislam/climbos` on Node 22 in iad1. Env set: Supabase URL and publishable key, secret key, CONNECTIONS_KEY, UNSUBSCRIBE_SECRET, Google client id and secret, PageSpeed key, APP_URL. Legacy env vars (Convex, CLIMBOS_SERVER_SECRET, NEXT_PUBLIC_SITE_URL, NEXT_PUBLIC_AUTH_GOOGLE_ENABLED) are still on the project and unused. It now uses **climbos-prod** (ref `hseicaenjxcsitujchxv`, us-east-1, free plan) with all migrations applied through `supabase db push`; climbos-dev (`ypoutybzrovnotpscrll`) is for local development and also has full migration history now. Supabase Site URL is https://climbos.app with redirects for climbos.app, www and localhost; the Google OAuth client has the climbos.app Measure callback.

Owner to do:
1. Sign in on https://climbos.app to confirm Google sign-in works there.
2. Approve or reject the test journey "Review request" in Approvals; ignore the "CSP test page" draft landing page.
3. Accounts and approvals: Polar products, token and webhook; Resend domain and key; Anthropic key in the admin console (and grant credits); Meta Business Verification + Marketing API App Review; Google Ads developer token; developer apps for LinkedIn, X and Threads; Livoform OAuth client; rename the Google consent screen to "climbOS"; legal entity name and address on the privacy and terms pages.
4. Fly.io worker: `fly launch --no-deploy` from `apps/worker`, `fly secrets set DATABASE_URL=... SUPABASE_URL=... SUPABASE_SECRET_KEY=... CONNECTIONS_KEY=... UNSUBSCRIBE_SECRET=...` (values only you have), `fly deploy`, then set `WORKER_ENABLED=true` on Vercel.

Still to build:
- OAuth connect for Meta Ads and Google Ads (start routes are stubs), alt-text inputs and video for social, OpenOutreach bridge (stub), nightly backup job, migration history (`supabase migration repair`), deep links from ⌘K to deals/plan items, retry/cleanup jobs (stuck AI runs, old webhook deliveries), and the AI quality benchmark.
- Check every `// verify:` mark (Polar, BetterContact, Meta/Google Ads, social networks, Livoform) against live docs before turning each on.
- Two admin error messages in the already-applied admin migration still say "Climbos".

## Change log

- 2026-11-29 — Created climbos-prod, pushed all 25 migrations with the CLI (and repaired dev's history), set prod auth (site URL, redirects, Google), switched climbos.app to it. Owner decision: customers never configure anything technical; outreach = managed sending + optional one-click Gmail/Outlook; connections = one-click only; technical areas admin-only; sender name/address from the business profile.
- 2026-11-29 — climbos.app now serves the rebuilt app (Vercel production deploy); Supabase and Google redirect URLs updated.
- 2026-11-29 — Round 3: leads depth, ads, social posting, billing, AI strategist, public API/MCP, ops prep, polish, Google disconnect, final logos, climbOS naming; all migrations applied; code pushed; Vercel project created.
- 2026-11-29 — Added customer insights, content calendar, landing pages and notifications; moved the journey runner to `@climbos/journeys` on the worker; applied all migrations; verified Google Measure sync and PageSpeed.
- 2026-11-29 — Added Money, Forecast, Journeys, Experiments, the background worker and CI; applied the journeys, experiments and worker migrations to climbos-dev.
- 2026-11-29 — Built slices 1–3 (growth plan, leads, partners), Measure, the staff admin console and the metrics, forecast, commerce and messaging packages; applied all migrations to climbos-dev; fixed lead search timing out on slow public Overpass servers.
- 2026-11-29 — Slice 0 part 1: app scaffold, foundation schema with RLS tests, Google sign-in, onboarding, workspace app, new look; schema applied to climbos-dev.
- 2026-11-29 — Created the climbOS Supabase organisation and the climbos-dev project in us-east-1 (a first attempt landed in Tokyo with default settings and was deleted while empty).
- 2026-11-29 — Checked Supabase prices and limits and recorded them in the plan.
- 2026-11-29 — Made lead enrichment a first-class service for all leads (company, role, verified email, technology) as a cheapest-first waterfall; owner says finding leads and enrichment are top priority.
- 2026-11-29 — Moved finding leads (slice 2) and creators and partners (slice 3) up to high priority; ads and social moved to slice 8. The outbound legal review is now on the critical path.
- 2026-11-29 — Reworked the build order into nine slices (0–8) that include the features added today.
- 2026-11-29 — climbOS will create and manage Meta and Google ads, with owner-approved spend and caps, not only analyse them.
- 2026-11-29 — Added gap features and their open-source projects: Puck landing pages, Satori/Fabric.js/Revideo creatives, Jitsu conversion sending, Schedule-X calendar, web-push notifications, Twilio and WhatsApp Cloud API, review requests, agency mode, goals; GlitchTip, OpenObserve, pgAudit, backups, Refine admin, Scalar and Svix for the public API.
- 2026-11-29 — Switched the backend from Convex to Supabase (Postgres, auth, storage, realtime) with Graphile Worker jobs on Fly.io; added Umami (tracker), Chronos (forecasting) and Mastra (optional agents).
- 2026-11-29 — Added Sim (Apache-2.0, without its ee folder) on Fly.io as the visual automation builder, with approvals kept in climbOS.
- 2026-11-29 — Added CrawlSEO (port), Plausible (connection), Lucide and the MCP SDK (libraries) to the open-source plan, and noted why the Activepieces app isn't run.
- 2026-11-29 — Added Uptime Kuma on its own Fly.io machine to monitor climbos.app, the worker and key integrations.
- 2026-11-29 — Chose Fly.io for the worker server and kept Convex cloud as the backend.
- 2026-11-29 — Outbound prospecting runs on OpenOutreach on the worker server, with BetterContact enrichment and sending from the owner's mailbox; contact enrichment is now planned.
- 2026-11-29 — Dropped the rule that the worker server stores no customer data; added the safeguards that replace it.
- 2026-11-29 — Port InfluenceX (MIT) for module 6; Chatwoot, Twenty, Frappe CRM, Mautic, Listmonk and Matomo become connections for customers who already use them.
- 2026-11-29 — Decided to use open-source projects directly: a worker server for Crawl4AI, StatsForecast, MLForecast, Obsei and changedetection.io; ported code from OpenSEO, Postiz, Dub and GrowthBook; libraries such as Crawlee and the GrowthBook SDK.
- 2026-11-29 — Reviewed OpenSEO (MIT) and added which parts to port for the SEO module, with effort estimates.
- 2026-11-29 — Chose Livoform, connected through its OAuth API, as the forms and surveys provider.
- 2026-11-29 — Recorded the owner's decisions: Polar, plans with credits, module 12, CLA, shared-then-own sending domain, US/UK/Canada/Australia first, three business types first.
- 2026-11-29 — Added business profiles and metric packs, shared entities and competitors, the integration contract, a light sales pipeline, affiliates and partnerships, and service-business support to the plan.
- 2026-11-29 — Created the repository with the licence, README and plan.
