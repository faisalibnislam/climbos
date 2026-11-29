# Deploying climbOS

The runbook for putting climbOS into production: the web app on Vercel, the
database and sign-in on Supabase, the worker, error tracking (GlitchTip) and
monitoring (Uptime Kuma) on Fly.io. Nothing here has been run yet; follow it
in order the first time and record what changed in `HANDOFF.md`.

Never paste secret values into this file, issues, commits or chat. Secret
values live in the owner's password manager, Vercel, Fly secrets and Supabase.

## 0. Overview

| Piece | Where | Name |
| --- | --- | --- |
| Web app and API | Vercel, project root `apps/web` | `climbos` → climbos.app |
| Database, auth, storage | Supabase (Pro organisation) | `climbos-prod` (production), `climbos-dev` (development) |
| Worker (Graphile Worker jobs, `/healthz`) | Fly.io | `climbos-worker` (`apps/worker/fly.toml`) |
| Error tracking | Fly.io | `climbos-glitchtip` (`infra/glitchtip/`) → errors.climbos.app |
| Uptime monitoring | Fly.io | `climbos-uptime` (`infra/uptime-kuma/`) |
| Email | Resend | shared sending domain `send.climbos.app` |
| Billing | Polar | sandbox first, then production |

Region: everything in or near US East (Supabase `us-east-1`, Vercel `iad1`,
Fly `iad`) to keep database round trips short.

## 1. Supabase

1. Create the production project `climbos-prod` in the climbOS organisation
   (Pro plan, `us-east-1`, Micro compute). Save the database password in the
   password manager. `climbos-dev` stays on Free for development.
2. Authentication > Providers > Google: on, with the Google client ID and secret
   (section 5).
3. Authentication > URL Configuration:
   - Site URL: `https://climbos.app`
   - Redirect URLs (add all):
     - `https://climbos.app/auth/callback`
     - `https://climbos.app/**`
     - `https://*-<vercel-team-slug>.vercel.app/**` (preview deployments)
     - `http://localhost:3101/**` (only on `climbos-dev`)
4. Database migrations (next section), then Project Settings > API Keys: copy
   the publishable key and create a secret key for the server.

### Migration history (Supabase CLI)

The migrations in `supabase/migrations` were applied to `climbos-dev` by hand in
the SQL editor, so the project has no migration history. Set it up once so
`supabase db push` works from now on:

```sh
# Install the CLI (pinned): brew install supabase/tap/supabase, or npx supabase@<version>
supabase login
supabase link --project-ref ypoutybzrovnotpscrll        # climbos-dev
supabase migration list                                  # Local vs Remote columns
# Mark each migration that is already applied by hand as applied,
# without running it again. Only list versions you know are applied:
supabase migration repair --status applied 20261129000000 20261129010000 20261129020000 \
  20261129030000 20261129040000 20261129050000 20261129060000 20261129070000 \
  20261129090000 20261129100000 20261129110000 20261129120000 20261129130000
supabase migration list                                  # applied ones now show on both sides
supabase db push --dry-run                               # shows what is still missing
supabase db push                                         # applies the rest (for example billing, api, polish)
```

Check each later migration (`20261129170000_billing`, `20261129190000_api`,
`20261129200000_polish`, and any newer) in the SQL editor before marking it
applied: repair it only if its tables already exist, otherwise let
`db push` run it.

For production, link `climbos-prod` and run `supabase db push` on the empty
project; it applies every migration in order and records the history. From
then on, schema changes go only through new migration files and
`supabase db push` (first to dev, then prod), never through the SQL editor.

## 2. Vercel

Create the project from the GitHub repository (after the code is pushed).

| Setting | Value |
| --- | --- |
| Framework preset | Next.js |
| Root Directory | `apps/web` |
| Include files outside the root directory | On (the workspace packages live in `packages/`) |
| Install command | default (Vercel detects pnpm from `pnpm-lock.yaml` and `packageManager`); if overridden: `pnpm install --frozen-lockfile` |
| Build command | default (`next build`) |
| Output directory | default |
| Node.js version | 22.x |
| Function region | Washington, D.C. (`iad1`) |
| Fluid compute | On |
| Plan | Pro (commercial use; the Money and Insights pages use `maxDuration = 300`, above Hobby's limit) |
| Deployment protection | Vercel Authentication on previews; production public |
| Skew protection | On |
| Domains | `climbos.app` (primary), `www.climbos.app` redirecting to it |

No `vercel.json` is needed: the settings above cover the monorepo, and each
long page already sets its own `maxDuration` (`/app/[slug]/plan`, `leads`,
`leads/companies`, `leads/companies/[id]`, `measure`: 60 s; `money`,
`insights`: 300 s). There is no Vercel cron: every scheduled job (journey
sending every minute, the job-request sweep, nightly cleanup) runs on the
worker's Graphile crontab (`apps/worker/src/crontab.ts`).

Security headers (CSP, HSTS, framing, referrer policy) come from
`apps/web/src/lib/security-headers.ts` through `next.config.ts`. They are
computed at build time from `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SENTRY_DSN`, so redeploy after changing either.

### Web environment variables

Set in Vercel > Settings > Environment Variables. "Secret" means mark it
Sensitive and never expose it to the browser. Production and Preview use
different Supabase projects (prod and dev) and different Polar servers.

| Name | Secret | Where it comes from | Notes |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | no | Supabase > Project Settings > API | `https://<ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | no | Supabase > API Keys (publishable) | Works only with row-level security |
| `SUPABASE_SECRET_KEY` | yes | Supabase > API Keys (secret, `sb_secret_…`) | Webhooks, send runner, admin, health check |
| `APP_URL` | no | `https://climbos.app` | Links in emails, unsubscribe, checkout return |
| `GOOGLE_CLIENT_ID` | no | Google Cloud > Credentials > OAuth client | Measure connection |
| `GOOGLE_CLIENT_SECRET` | yes | same | |
| `CONNECTIONS_KEY` | yes | `openssl rand -base64 32` | Encrypts stored connection tokens. Back it up; losing it means every connection must be redone |
| `PAGESPEED_API_KEY` | yes | Google Cloud > Credentials > API key, restricted to PageSpeed Insights API | Optional |
| `UNSUBSCRIBE_SECRET` | yes | `openssl rand -hex 32` | Same value on the worker |
| `RESEND_API_KEY` | yes | Resend > API Keys (sending access, `send.climbos.app`) | Without it journeys are a dry run |
| `JOURNEYS_FROM_EMAIL` | no | e.g. `journeys@send.climbos.app` | |
| `RESEND_WEBHOOK_SECRET` | yes | Resend > Webhooks (`whsec_…`) | Endpoint `https://climbos.app/api/webhooks/resend` |
| `WORKER_ENABLED` | no | `true` once the worker is deployed | Hands lead search and audits to the worker |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | no | `npx web-push generate-vapid-keys` | Optional (browser push) |
| `VAPID_PRIVATE_KEY` | yes | same | |
| `VAPID_SUBJECT` | no | `mailto:support@climbos.app` | |
| `POLAR_ACCESS_TOKEN` | yes | Polar > Settings > Developers (organisation token) | Sandbox token on Preview, production token on Production |
| `POLAR_SERVER` | no | `production` on Production, `sandbox` elsewhere | |
| `POLAR_WEBHOOK_SECRET` | yes | Polar > Webhooks | Endpoint `https://climbos.app/api/webhooks/polar` |
| `POLAR_PRODUCT_*` | no | Polar product ids | See `apps/web/.env.example` for the list |
| `AI_GATEWAY_API_KEY` | yes | Vercel > AI Gateway > API keys | Included AI; on Vercel, OIDC can replace it |
| `LIVOFORM_CLIENT_ID` | no | Livoform OAuth app | Optional |
| `LIVOFORM_CLIENT_SECRET` | yes | same | |
| `LIVOFORM_URL` | no | Livoform API base | Optional, defaults to `https://livoform.com` |
| `SENTRY_DSN` | no* | GlitchTip > project `web` > DSN | Server and edge errors. *Not a secret, but no need to show it |
| `NEXT_PUBLIC_SENTRY_DSN` | no | same DSN | Browser errors; also allowed in the CSP |
| `SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | no | optional | Default to `VERCEL_ENV` |

Vercel sets `VERCEL_ENV` and `NEXT_PUBLIC_VERCEL_ENV` itself (keep "Automatically
expose System Environment Variables" on).

## 3. Worker on Fly.io

From the repository root (the Docker build needs the whole workspace):

```sh
fly launch --no-deploy --copy-config --config apps/worker/fly.toml --name climbos-worker
fly secrets set --app climbos-worker \
  DATABASE_URL=... DATABASE_CA_CERT=... PAGESPEED_API_KEY=... \
  SUPABASE_URL=... SUPABASE_SECRET_KEY=... UNSUBSCRIBE_SECRET=... APP_URL=... \
  RESEND_API_KEY=... JOURNEYS_FROM_EMAIL=... SENTRY_DSN=...
fly deploy --config apps/worker/fly.toml
fly status --app climbos-worker
fly logs --app climbos-worker      # look for "worker running"
```

(Type the values in your own terminal; don't save the command with values in
shell history: prefix it with a space, or use `fly secrets import < file` from
a file you delete afterwards.)

### Worker environment variables

| Name | Secret | Where it comes from | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | Supabase > Connect > direct connection (port 5432) or session pooler | Session mode: Graphile Worker needs LISTEN/NOTIFY. Never the transaction pooler (6543) |
| `DATABASE_CA_CERT` | no | Supabase > Database settings > SSL certificate (PEM) | Optional, verifies the server |
| `PAGESPEED_API_KEY` | yes | as for the web app | Optional |
| `SUPABASE_URL` | no | `https://<ref>.supabase.co` | Journeys group: all four or none |
| `SUPABASE_SECRET_KEY` | yes | Supabase secret key | Journeys group |
| `UNSUBSCRIBE_SECRET` | yes | same value as the web app | Journeys group |
| `APP_URL` | no | `https://climbos.app` | Journeys group |
| `RESEND_API_KEY` | yes | Resend | Without it and `JOURNEYS_FROM_EMAIL`, a dry run |
| `JOURNEYS_FROM_EMAIL` | no | e.g. `journeys@send.climbos.app` | |
| `SENTRY_DSN` | no* | GlitchTip > project `worker` | Optional |
| `SENTRY_ENVIRONMENT` | no | `production` | Optional |
| `PORT`, `NODE_ENV`, `LOG_LEVEL`, `WORKER_CONCURRENCY` | no | set in `fly.toml` `[env]` | |
| `DATABASE_POOL_SIZE` | no | optional, default 8 | |

Fly sets `FLY_IMAGE_REF`, used as the release name in error reports.

The worker has no public address. Fly checks `/healthz` over its proxy, and
Uptime Kuma reaches `http://climbos-worker.internal:8080/healthz` on the
private network (the health server listens on `::`).

## 4. GlitchTip and Uptime Kuma

- GlitchTip: `infra/glitchtip/README.md` (app `climbos-glitchtip`, its own
  Postgres, DNS `errors.climbos.app`). Then put the `web` DSN in Vercel and the
  `worker` DSN in the worker's secrets.
- Uptime Kuma: `infra/uptime-kuma/fly.toml` (app `climbos-uptime`, volume
  `kuma_data`) and the monitor list in `infra/uptime-kuma/monitors.md`.

Error tracking stays off until a DSN is set. Before sending, the SDKs drop
cookies, headers, request bodies, query strings, email addresses and anything
under a secret-looking key; users are identified by id only.

## 5. Google Cloud (project `climbos`)

OAuth client "climbOS web (Supabase)". Authorised redirect URIs to add:

- `https://<climbos-prod-ref>.supabase.co/auth/v1/callback` (sign-in, production)
- `https://ypoutybzrovnotpscrll.supabase.co/auth/v1/callback` (sign-in, dev; already there)
- `https://climbos.app/api/connections/google/callback` (Measure, production)
- `http://localhost:3101/api/connections/google/callback` (Measure, dev; already there)

Authorised JavaScript origins: `https://climbos.app`.

Google doesn't accept wildcard redirect URIs, so connecting Google from a
Vercel preview URL won't work; sign-in on previews still works because it goes
through Supabase. If previews need Measure, give them a fixed domain such as
`staging.climbos.app` and add its callback.

OAuth consent screen: app name climbOS, home page `https://climbos.app`,
privacy policy `https://climbos.app/privacy`, terms `https://climbos.app/terms`,
authorised domain `climbos.app`, support email. Verification steps and scope
justifications: `docs/google-verification.md`.

## 6. Other providers

| Provider | Set up | URL to register |
| --- | --- | --- |
| Resend | Verify `send.climbos.app` (SPF, DKIM, DMARC); webhook for bounces and complaints | `https://climbos.app/api/webhooks/resend` |
| Polar | Products, then webhook | `https://climbos.app/api/webhooks/polar` |
| Livoform | OAuth app | `https://climbos.app/api/connections/livoform/callback` |

## 7. Backups

| Layer | What | Cost | Status |
| --- | --- | --- | --- |
| Supabase daily backups | Included with Pro, kept 7 days, restore from the dashboard | included | On with Pro |
| Supabase point-in-time recovery | Restore to any second in the last 7 days | about $100 a month | Add once paying customers rely on it (plan decision) |
| Nightly `pg_dump` to separate storage | A logical dump outside Supabase, kept 30 days | a few dollars | To build (below) |
| Fly volume snapshots | Uptime Kuma's volume (daily, Fly default) | included | Automatic |

The nightly dump is not built into the worker yet, because it needs more than
`DATABASE_URL`: a `pg_dump` binary matching the server's Postgres major
version in the image, write credentials for separate object storage, and a
public key to encrypt the dump. The planned approach:

1. A Tigris bucket on Fly (`fly storage create`, name `climbos-backups`, private)
   with a lifecycle rule deleting objects after 30 days. Tigris keeps the dumps
   off Supabase, so a Supabase account problem can't take both copies.
2. A scheduled Fly machine (`fly machine run --schedule daily`) from a small
   image with `postgresql-client` (same major version as Supabase, check with
   `select version()`), `age` and the AWS CLI. It runs
   `pg_dump --format=custom --no-owner "$DATABASE_URL" | age -r "$BACKUP_AGE_RECIPIENT" | aws s3 cp - s3://climbos-backups/climbos-$(date +%F).dump.age`.
3. Secrets on that machine: `DATABASE_URL` (a read-only role is enough),
   `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_ENDPOINT_URL_S3` from
   Tigris, and `BACKUP_AGE_RECIPIENT` (the public key; the private key stays
   offline in the password manager).
4. A heartbeat: Uptime Kuma "Push" monitor that the job calls after a
   successful upload, alerting if a day is missed.
5. A restore drill each quarter: download, `age -d`, `pg_restore` into a
   scratch Supabase project, run the RLS tests' smoke checks, write the date in
   `HANDOFF.md`.

## 8. First production deploy checklist

1. Supabase prod project, migrations pushed, Google provider and redirect URLs set.
2. Google OAuth client redirect URIs added; consent screen links filled.
3. Vercel project and environment variables; domain `climbos.app` attached.
4. Deploy; open `https://climbos.app/api/health` (expect `{"ok":true,"database":"ok"}`).
5. Sign in with Google on production; create a workspace.
6. Worker: launch, secrets, deploy; `fly logs` shows "worker running"; set
   `WORKER_ENABLED=true` in Vercel and redeploy.
7. GlitchTip, then DSNs in Vercel and the worker. Trigger a test error and
   check it arrives without cookies, emails or query strings.
8. Uptime Kuma and its monitors.
9. Resend domain and webhook; Polar products and webhook (sandbox first).
10. Record everything in `HANDOFF.md`.
