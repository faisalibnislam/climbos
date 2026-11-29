# Climbos handoff

Read this first if you are picking the project up. Keep it current: after every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-11-29

## What this is

Climbos is an open-source growth and marketing stack for small businesses, run as a hosted service at climbos.app. The full plan, decisions and build order are in [docs/Plan.md](docs/Plan.md).

- Repository: https://github.com/faisalibnislam/climbos (public, AGPL-3.0-or-later)
- Stack: Next.js on Vercel, Supabase (Postgres, auth, storage), a Fly.io worker for background jobs and open-source tools, Google sign-in, Resend, AI through one provider layer
- This repository is public. Never commit secrets, customer data or private notes.

## Current state

Planning only. The repository holds the licence, README and plan. No application code yet.

Accounts and projects created:
- **Supabase:** organisation **Climbos** (Free plan), project **`climbos-dev`**, ref `ypoutybzrovnotpscrll`, region East US (North Virginia, `us-east-1`), created 2026-11-29. Row-level security is on by default for new tables and automatic API access for new tables is off. The database password is in the owner's password manager only; API keys stay in environment settings, never in this repo. Production will be a separate project on the Pro plan before launch.
- No Vercel or Fly.io project yet.

## Next steps

Plan and handoff updates may be pushed without asking (owner, 2026-11-29). Ask before pushing code.

1. The owner's decisions are all recorded in section 1 of `docs/Plan.md`. Section 9 lists what still needs an outside answer (Shopify billing, prices, Polar metering, trademark, switch-over); none blocks slice 0.
2. Slice 0, foundation: Next.js app, Supabase project with row-level security, Fly.io worker with Graphile Worker, Google sign-in, workspaces, public site with privacy policy and terms.
3. Submit the platform approvals in section 6 of the plan as soon as the public site is live.

## Change log

- 2026-11-29 — Created the Climbos Supabase organisation and the climbos-dev project in us-east-1 (a first attempt landed in Tokyo with default settings and was deleted while empty).
- 2026-11-29 — Checked Supabase prices and limits and recorded them in the plan.
- 2026-11-29 — Made lead enrichment a first-class service for all leads (company, role, verified email, technology) as a cheapest-first waterfall; owner says finding leads and enrichment are top priority.
- 2026-11-29 — Moved finding leads (slice 2) and creators and partners (slice 3) up to high priority; ads and social moved to slice 8. The outbound legal review is now on the critical path.
- 2026-11-29 — Reworked the build order into nine slices (0–8) that include the features added today.
- 2026-11-29 — Climbos will create and manage Meta and Google ads, with owner-approved spend and caps, not only analyse them.
- 2026-11-29 — Added gap features and their open-source projects: Puck landing pages, Satori/Fabric.js/Revideo creatives, Jitsu conversion sending, Schedule-X calendar, web-push notifications, Twilio and WhatsApp Cloud API, review requests, agency mode, goals; GlitchTip, OpenObserve, pgAudit, backups, Refine admin, Scalar and Svix for the public API.
- 2026-11-29 — Switched the backend from Convex to Supabase (Postgres, auth, storage, realtime) with Graphile Worker jobs on Fly.io; added Umami (tracker), Chronos (forecasting) and Mastra (optional agents).
- 2026-11-29 — Added Sim (Apache-2.0, without its ee folder) on Fly.io as the visual automation builder, with approvals kept in Climbos.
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
