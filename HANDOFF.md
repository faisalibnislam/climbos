# Climbos handoff

Read this first if you are picking the project up. Keep it current: after every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-11-29

## What this is

Climbos is an open-source growth and marketing stack for small businesses, run as a hosted service at climbos.app. The full plan, decisions and build order are in [docs/Plan.md](docs/Plan.md).

- Repository: https://github.com/faisalibnislam/climbos (public, AGPL-3.0-or-later)
- Stack: Next.js on Vercel, Supabase (Postgres, auth, storage), a Fly.io worker for background jobs and open-source tools, Google sign-in, Resend, AI through one provider layer
- This repository is public. Never commit secrets, customer data or private notes.

## Current state

Slice 0 (foundation) is partly built and runs locally (not deployed, not pushed):
- `apps/web`: Next.js 16 app. Public site (home, pricing, draft privacy and terms), Google sign-in through Supabase Auth, onboarding (creates a workspace and business profile), and the workspace app: overview, approvals inbox (approve/reject via `decide_approval`), team (invite links via `create_invite`/`accept_invite`; email sending not yet on), business profile.
- Look: near-monochrome UI on three grey levels with hairline borders, v1's lime `#C3EF88` as the only call-to-action colour, v1's logo mark (`public/brand`), quick hover feedback everywhere. Based on the owner's inspiration images (Dropbox `climbOS/UI Inspiration`).
- `supabase/migrations/20261129000000_foundation.sql`: profiles, workspaces, members and roles, invites, business profiles, approvals, credit ledger, notifications, audit log; row-level security on every table; explicit grants only. **Applied to `climbos-dev` by hand in the SQL editor on 2026-11-29** (no migration history table yet; use the Supabase CLI for the next migration).
- Tests: `pnpm test` runs 20 tests, including row-level security tests against an in-memory Postgres (PGlite) with a Supabase shim (`tests/db.ts`). No Docker needed.
- Local run: `pnpm install`, copy `apps/web/.env.example` to `.env.local` with the `climbos-dev` URL and publishable key, `pnpm dev`. Supabase allows `http://localhost:*/**` as a sign-in return address.

Accounts and projects:
- **Supabase:** organisation **Climbos** (Free plan), project **`climbos-dev`**, ref `ypoutybzrovnotpscrll`, East US (`us-east-1`). Google provider enabled. Database password and Google client secret are only in the owner's password manager.
- **Google Cloud** project `climbos`: consent screen "Climbos" (Testing mode, owner is the test user), OAuth client "Climbos web (Supabase)" with redirect `https://ypoutybzrovnotpscrll.supabase.co/auth/v1/callback`. The older "ClimbOS" client belongs to the legacy app; leave it.
- Owner is signed in to Vercel, Fly.io and Resend in the side browser; no projects created there yet.

## Next steps

Plan and handoff updates may be pushed without asking (owner, 2026-11-29). Ask before pushing code.

1. Push the code (needs the owner's OK), then create the Vercel project from this repo (owner approved) and add its preview URL to Supabase's allowed redirect URLs.
2. Rest of slice 0: Fly.io worker with Graphile Worker, CI (typecheck, lint, tests, gitleaks), Polar billing and the credit ledger top-up, Resend for invites and notifications, GlitchTip error tracking, nightly backup job.
3. Submit platform approvals (Google verification, Google Ads token, Meta, Shopify) once the public site is live.

## Change log

- 2026-11-29 — Slice 0 part 1: app scaffold, foundation schema with RLS tests, Google sign-in, onboarding, workspace app, new look; schema applied to climbos-dev.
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
