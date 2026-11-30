# climbOS handoff

Read this first if you are picking the project up. Keep it current: after every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-11-30

## What this is

climbOS is an open-source growth and marketing stack for small businesses, run as a hosted service at climbos.app. The full plan, decisions and build order are in [docs/Plan.md](docs/Plan.md).

- Repository: https://github.com/faisalibnislam/climbos (public, AGPL-3.0-or-later)
- Stack: Next.js on Vercel, Supabase (Postgres, auth, storage), a Fly.io worker for background jobs and open-source tools, Google sign-in, Resend, AI through one provider layer
- This repository is public. Never commit secrets, customer data or private notes.

## Current state

**Live at https://climbos.app** (Vercel project `climbos`, pushes to `main` deploy production) on Supabase **climbos-prod** (`hseicaenjxcsitujchxv`). **climbos-dev** (`ypoutybzrovnotpscrll`) is for local work. Both databases have every migration through `20261130140000_directory.sql` (applied with `supabase db push`, `--include-all` when one sorts before an applied one). `pnpm -r typecheck`, `pnpm lint`, `pnpm vitest run` (138 files, 1,401 tests, including RLS and grant tests on PGlite, `tests/db.ts`) and `next build` all pass.

App (`apps/web`, Next.js 16 with cacheComponents): public site and pricing, Google sign-in, onboarding, workspace shell, Overview, growth plan (crawl + PageSpeed), Measure (Search Console and GA4), Money and Forecast (Shopify, WooCommerce, Stripe), Leads (OpenStreetMap search, enrichment, companies, people, lists, CSV import, pipeline board, outreach), Partners, Journeys, Experiments, content calendar and social posting, landing pages (Puck), ads (Meta/Google, owner-approved spend, caps, guard), AI strategist (credits), customer insights, notifications, Connected accounts page, public API + MCP + webhooks, staff admin console (`/admin`).

**Deployed 2026-11-30:** live progress bars, Ask climbOS, outreach sequences, duplicates and merge, hiring and change signals, Overture Maps places, web-search discovery and the climbOS Directory (web app on Vercel, worker v8 on Fly). See the 2026-11-30 change log entries.

Product rules (owner, 2026-11-29):
- **Invite-only, no public sign-up.** Visitors request a demo at `/demo`; staff approve requests (or allow emails) in the admin console under Demo requests. Workspace invitees can always sign in. The platform setting `signups_open` (false) opens it to everyone. Enforced by the Auth hook `public.hook_before_user_created` and by the sign-in callback (`my_access_allowed`). Billing (Polar) is skipped for now: staff set plans and credits in the admin console, and the billing page shows no checkout.
- Customers never configure anything technical. Connections are one-click only; technical settings are admin-only; sender name and address come from the business profile.
- **Cold outreach sends only from the customer's own Gmail or Outlook.** Managed (climbOS-pool) sending is off behind the platform setting `outreach_managed_enabled` (default false) until a lawyer reviews it. Don't switch it on without that review.

Security model (migration `20261129320000`): default privileges revoked; every function is regranted from an allowlist pinned in `tests/grants.test.ts`, so a new function granted to `authenticated` must be added there. Connection settings change only through `set_connection_settings`, and errors through `record_connection_error`. Consent is stored with evidence (`contact_consents`); `erase_contact`, retention pruning, and workspace and account deletion are in place.

Worker (`apps/worker`, Graphile Worker): named queues per task, claimed ad launches with holds, per-channel post claims, no blind email resends, capped media downloads, abort on shutdown. **Deployed on Fly** as `climbos-worker` (personal org, `iad`, one shared-cpu-1x machine): health check passes and scheduled tasks run. It needs `DATABASE_CA_CERT` set to Supabase's public root CA (`prod-ca-2021.crt`, "Supabase Root 2021 CA", from the database settings page), or Postgres refuses the self-signed chain. `CONNECTIONS_KEY` and `UNSUBSCRIBE_SECRET` were regenerated on 2026-11-29 and are identical in Vercel and Fly; nobody holds a copy, so rotate both together if ever needed. `WORKER_ENABLED=true` is set on Vercel production, so lead searches, audits, imports, store syncs and Livoform imports run there.

Accounts: Supabase organisation climbOS (Free plan). Google Cloud project `climbos` with the OAuth client "Climbos web (Supabase)". The owner keeps all passwords and secrets.

## Next steps

Plan and handoff updates may be pushed without asking; ask before pushing code (owner, 2026-11-29).

Owner to do:
0. Before the 200k-person Directory upload: Supabase Pro (the Free plan caps each upload at 50 MB; raise it in Storage settings, or split the CSV) and a review of the data's legal basis and licence. 200k people take about 170 MB.
0. Companies House key (admin console › API keys, `companies_house`) and `SEC_USER_AGENT` on the worker (`climbOS contact@…`) for the registry signals.
1. Provider apps and redirect URIs (production `https://climbos.app/api/connections/<provider>/callback`): Shopify app, Stripe App (OAuth), WooCommerce (no app needed), Gmail (Google client), Outlook (Microsoft Entra app), Bluesky OAuth key, Meta app with Marketing API review, Google Ads developer token, LinkedIn, X and Threads apps, Livoform OAuth client.
2. Polar is skipped for now. (Serper key added 2026-11-30.)
3. Legal: fill `[LEGAL ENTITY NAME]` and `[POSTAL ADDRESS]` on the privacy and terms pages; legal review before managed sending.

Still to build:
- Design pass phase 2: work packages WP1–WP5 in `docs/design-audit.md`, following `DESIGN.md`.
- Google Ads EU political-ads declaration; pruning stale `lead_import_batches`.
- Review contacts opted in by the old enquiry-only landing-page tick box (`consent_source like 'landing_page:%'`).
- Rerun the `/vercel-optimize` metrics audit once there is real traffic.
- Check every `// verify:` mark (Polar, Meta/Google Ads, social networks, Livoform) against live docs before turning each on.

## Change log

- 2026-11-30 — Design pass, phase 1 (docs only, branch `feat/design-pass`): `DESIGN.md` at the repo root is now the design contract (tokens, type scale, spacing, 12px radius scale, motion, components, the approval card, the outreach suite patterns, voice, accessibility). `docs/design-audit.md` lists 88 prioritised findings across every page, marks what the in-flight `feat/ui-controls`, `feat/settings` and `feat/make-it-happen` branches already cover, and splits phase 2 into five work packages (WP1 foundations first). Four owner decisions are listed at the end of the audit.

- 2026-11-30 — New Anthropic API key (its own workspace in the Anthropic console) added in the admin console; AI works on prod. Ask climbOS live test in "QA Leads Test": a sales-leads question gave 4 recommendations with steps and 2 follow-up questions in about 22 s (5 credits); answering them gave a refined answer that used the answers (1 credit); "Add to my plan" shows it under "From Ask climbOS" on the growth plan. Playbook wording now says Find searches maps and the web.

- 2026-11-30 — Serper key added in the admin console: Find now uses web search too (IT consulting in Dallas: 34 results from OpenStreetMap, Overture and the web). The replaced Anthropic key is the same non-API key as before, so Ask climbOS still fails; checked from the worker without printing the key.

- 2026-11-30 — Deployed everything below: prod migrations `20261130090000`–`20261130140000`, web app, worker. Worker image fix: `/app/.duckdb` is created and given to `node` before `USER node` (WORKDIR makes `/app` root-owned, so DuckDB couldn't install httpfs). Overture on the 512 MB worker: the probe peaked at 313 MB RSS while the worker ran beside it, no out-of-memory (DuckDB is capped at 192 MB, 2 threads), so 512 MB stays. Live check on climbos.app: Find with live progress (Boise accountants, 60 results in 9 s from OpenStreetMap and Overture; no web results until a Serper key is added), a 3-row Directory upload imported by the worker from Storage (UK row blocked, US rows searchable with masked emails, Add worked, dataset deleted after), duplicates, outreach, lists, pipeline and plan pages load. Ask climbOS failed on the invalid Anthropic key and refunded its credits (the QA workspace got 20 test credits). Find now keeps the bar moving while the place is geocoded and no longer says "plus the web" without a key.

- 2026-11-30 — Built locally, on `main`, not deployed:
  - **Progress everywhere** (`20261130090000`): jobs report `{stage, detail, percent, history}` to `job_requests.progress` (`progressReporter` in `apps/worker/src/tasks/context.ts`, throttled to about 0.8 s); `JobProgressPanel` follows them by Realtime and shows the stage, what's happening, a bar and the elapsed time. Inline waits (AI buttons, forms) use `PendingProgress`, an estimated bar. Wired into Find, enrichment (single and bulk "N of M"), imports, re-score, the site audit (page by page), store syncs, Livoform import, segments and AI buttons.
  - **Ask climbOS** (`/ask`, `packages/plan/src/advisor`): an owner describes a problem; the engine builds facts from the workspace, shortlists from 31 playbooks, and the model returns up to 5 recommendations and 2 follow-up questions, checked for invented numbers, unsafe actions and prompt echoes. Costs 5 credits (follow-up 1). Saved answers show on the growth plan.
  - **Sequences** (`20261130130000`): up to 5 outreach steps with waits; a reply, bounce or unsubscribe stops the rest; step stats.
  - **Duplicates** (`20261130120000`): `/leads/duplicates` finds look-alike companies (domain, then name similarity with pg_trgm) and people (email, name at the same company); merging keeps all activity.
  - **Signals** (`20261130110000`): a weekly `watch_signals` job checks each company's site for changes and its public job boards (Greenhouse, Lever, Ashby, Workable), plus registries (Wikidata, Companies House with a key, SEC EDGAR with `SEC_USER_AGENT`); cards show on the company page.
  - **Overture Maps places** (`20261130100000`, cache key v3): Find also asks Overture (CDLA-Permissive-2.0) through DuckDB on the worker, in parallel with OpenStreetMap, merged and de-duplicated; one source failing never fails the search.
  - **Web-search discovery** (`packages/leads/src/web-discovery.ts`): a third Find source for businesses the maps list poorly (software, agencies). One Serper/Brave search, keeping only companies' own sites (directories, social sites, listicles skipped). Map searches now report their stages too.
  - **climbOS Directory** (`20261130140000`): staff upload CSV datasets of people in Admin › Directory (streamed to the private `directory-imports` bucket, column mapping guessed, 2,000-row chunks, resumable); customers search them in Leads › Directory (masked emails) and add people as contacts with consent `none`. Anyone with an EU, EEA, UK or Swiss signal (country, phone code, email or website country domain) is blocked by a database constraint and never shown; people with no known country are shown. Erase by email, delete dataset, enrichment runs (email checks, LinkedIn lookups), unlimited adds by default (`directory_monthly_reveal_cap`). Checked on dev: admin page, upload to Storage, stop and delete, customer tab.

- 2026-11-29 — Live Leads test in a "QA Leads Test" workspace on climbos.app: Find (53 in Austin), add and repeat-skip, companies, enrichment with Reacher verification, bulk enrich, lists, People, person page, Pipeline drag, Outreach, CSV import and companies export all work. Fixed from the test: people export 500 (function rows ordered by an unselected id), "Add to list" right after "Enrich selected" (form reset unticked rows; the bulk bar now submits without resetting), plurals ("1 person", "1 row"), the finish message now says what was found, the import table clears after an import, and addresses behind mail security gateways (Mimecast, Proofpoint, …) show "Can't be checked" instead of "Not verified".

- 2026-11-29 — Email checks live: Reacher v0.11.11 (AGPL, same licence family as climbOS) runs as the private Fly app `climbos-reacher` (`apps/reacher/fly.toml`, shared-cpu-1x 256 MB, no public address, listens on `::` for Fly's IPv6 private network). The worker has `REACHER_URL=http://climbos-reacher.internal:8080` and `REACHER_SECRET` (= Reacher's `RCH__HEADER_SECRET`). Fly doesn't block outbound port 25; tested from the worker: a real mailbox came back "safe", a made-up one "invalid", catch-all domains "risky".

- 2026-11-29 — LinkedIn lookups by web search (`packages/leads/src/profile-search.ts`, migration `20261129380000`): during enrichment the worker searches `"Name" "Company" site:linkedin.com/in` through Serper (default) or Brave Search, keeps a result only when the title has the person's name and the result names the company, and fills empty LinkedIn fields (never replaces one). Also finds the company's LinkedIn page when the site doesn't link it. Links are marked "LinkedIn (likely)" / "Likely". Key: admin console › API keys (Serper or Brave Search); `SERPER_API_KEY`/`BRAVE_SEARCH_API_KEY` on the worker as a fallback. Allowance: platform setting `web_search_monthly_cap` (300 per workspace), 8 per company. Brave's terms only allow keeping results on its storage-rights plan, so Serper is preferred.

- 2026-11-29 — Leads fixed end to end. Map search: a country or state searches its largest cities (built-in list for the main countries), B2B kinds (software, fintech, agencies, consultancies, recruiters) map to office tags plus name hints, online-only kinds (e-commerce) explain themselves, empty results aren't cached (cache key v2, migration `20261129365000`). Website reader: uses the sitemap, reads terms/privacy/FAQ last, matches whole path segments (no more product pages as "team"). Enrichment: company email prefers on-domain role address, then free-mail, then on-domain personal; unmatched personal addresses become people named from the address; history counts the company email and phones; failed writes close the run; stuck runs expire after 30 minutes. UI: Enrich and Re-score follow their job and refresh; bulk bar shows the latest action; adding found companies reports counts and skips repeats without a domain (`20261129367000`). Deal activities survive company/person deletion, job notifications have titles and links, lists and exports page past 1,000 rows (`20261129366000`). Ask climbOS database and playbook library added (`20261129370000`, `packages/plan/src/advisor`), not in the UI yet.

- 2026-11-29 — Fixed the worker's `SUPABASE_SECRET_KEY` (journeys now run) and turned on `WORKER_ENABLED=true` on Vercel production.

- 2026-11-29 — Deployed the worker to Fly (`climbos-worker`, one machine in `iad`) with Supabase's root CA in `DATABASE_CA_CERT`; regenerated `CONNECTIONS_KEY` and `UNSUBSCRIBE_SECRET` in Vercel and Fly together (production had no sealed data yet) and redeployed the web app.

- 2026-11-29 — Resend: climbos.app verified in the main Resend account (DNS unchanged); `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` and `JOURNEYS_FROM_EMAIL=hello@climbos.app` set on Vercel production. Before User Created Auth hook switched on in climbos-prod and climbos-dev. `scripts/worker-secrets.sh` now asks for Vercel's sensitive values (Vercel never returns them) and finds vercel/node from nvm.

- 2026-11-29 — Invite-only: no public sign-up. Added `/demo` (Request a demo), the admin Demo requests page with allowed emails, the Before User Created Auth hook and a sign-in callback check (migrations `20261129360000`, `20261129361000`). Site buttons say Request a demo; billing hides checkout while Polar is skipped. Created the Fly app `climbos-worker` and `scripts/worker-secrets.sh`. Owner confirmed the climbos-prod ES256 JWT key is current.

- 2026-11-29 — Person page with "Erase this person" (owners and editors; optional do-not-contact), also on the company page; ⌘K and outreach links open the person page. Fixed the sidebar's last-seen write, which made its database client inside `after()` and failed on every app page.
- 2026-11-29 — Worker tasks `commerce_sync` (payload `{ connection_id, mode: "sync" | "segments" }`) and `livoform_import`; with `WORKER_ENABLED=true` the Money sync, "Build segments" and "Import new responses" enqueue them and the page follows the job (`useJobForm`). The work is shared, not copied: `@climbos/commerce/sync` (syncStore, openConnector, pullRecentOrders), `@climbos/insights` buildSnapshot, `@climbos/insights/livoform` (API client and import). The worker opens v2 (purpose-bound) secrets. "Build segments" now also renews Shopify tokens and reads Stripe App installs, like the Money sync. The worker needs `SHOPIFY_API_*`, `STRIPE_CLIENT_ID`/`STRIPE_SECRET_KEY` and `LIVOFORM_CLIENT_ID` (or https `APP_URL`) set as on the web app. No migration.
- 2026-11-29 — CSV import consent (migration `20261129350000_import_consent.sql`, applied to dev; prod pending the owner's OK): lead_imports stores the attestation (who, when, exact wording); consent a file states is kept only when the importer ticks the permission box (otherwise imported with no consent and counted); free-mail addresses import as consumers; consent evidence for imported people has source `csv_import:<import id>`.
- 2026-11-29 — Full-app review fixed and shipped: worker duplicate-send and safety fixes, AI safety and credits, database grants and compliance (consent evidence, erasure, retention, deletion), web security (redirects, SSRF, admin powers, rate limits, webhook replay), performance (one-call imports, smaller sign-in bundle, cached shell and landing pages) and customer UX (no technical setup, CRM editing, pipeline board, approvals previews, mobile). Migrations 300000-340000 applied to dev and prod. Owner decision: managed outreach off until legal review; own Gmail or Outlook only.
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
