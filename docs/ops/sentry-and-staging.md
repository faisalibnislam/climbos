# Sentry and staging: what happens once the owner approves

Both are built and switched off. Nothing here has been created: no Sentry account, no staging Convex project, no staging Fly app. Ask the owner before creating any of it. The plan behind them is [docs/superpowers/plans/2026-12-21-test-types-1b-improvements.md](../superpowers/plans/2026-12-21-test-types-1b-improvements.md) (tasks 2 and 3).

## Error tracking (Sentry)

The owner does these once they approve Sentry.

1. Create a Sentry account on the free Developer plan, with **US** data storage. Create the organisation `climbos` and one project `climbos` with platform **JavaScript** (Next.js is fine too).
2. In the project settings:
   - Security & Privacy: turn on **Data Scrubber**, **Use Default Scrubbers** and **Prevent Storing of IP Addresses**.
   - Inbound Filters: set a rate limit if you want one.
3. Copy the project's DSN from Settings → Client Keys. It is not a secret, but keep it out of chat logs.
4. Vercel, **Production** environment only. Add `SENTRY_DSN=<dsn>`, `NEXT_PUBLIC_SENTRY_DSN=<the same dsn>` and `CLIMBOS_ENV=production`. For readable browser stack traces, also add `SENTRY_AUTH_TOKEN`: an org auth token with `project:releases` and `org:read`. Then redeploy, because `NEXT_PUBLIC_…` is read at build time.
5. Fly: `fly secrets set SENTRY_DSN=<dsn> -a climbos-runner`. This restarts the runner.
6. Mac app, for the next release: in `apps/mac/Config/Shared.xcconfig`, add `CLIMBOS_ERRORS_DSN[config=Release] = https:/$()/<rest of the dsn>` and leave the plain `CLIMBOS_ERRORS_DSN =` line empty. That way only Release builds send errors, and the Swift test, which checks that Debug builds have no DSN, keeps passing. xcconfig reads `//` as the start of a comment, and `/$()/` expands to `//`. Then build and release as usual.
7. Staging, if wanted: set the same variables on Vercel Preview and the staging Fly app with `CLIMBOS_ENV=staging`, so its errors are tagged separately.
8. Record in HANDOFF.md which names were set and where (names only, never values).

Checks after it is switched on: one test error from the web shows up in Sentry tagged `app: web`, and the browser's network tab shows it going to `/api/errors`, not to sentry.io. A runner error shows up tagged `app: runner` with a `run` tag.


## A staging copy

The person doing the deploy runs these once the owner approves.

Run these from the repo root with `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. Generate every secret fresh for staging and never copy production's.

1. Convex project `climbos-staging`. Create it in the Convex dashboard (or `cd apps/cloud && npx convex dev --configure new` with the project name `climbos-staging`, then put `.env.local` back to the dev deployment). Under its production deployment, Settings → Deploy keys, make a production deploy key. Then:
   ```
   cd apps/cloud
   export CONVEX_DEPLOY_KEY='prod:<name>|…'          # staging's key, never dynamic-jellyfish-88
   c() { env -u CONVEX_DEPLOYMENT npx convex "$@"; }
   c env set CLIMBOS_ENV staging
   c env set MAIL off
   c env set SEAL_KEY "$(openssl rand -base64 32)"
   c env set WEB_SECRET "$(openssl rand -hex 32)"
   c env set RUNNER_SECRET "$(openssl rand -hex 32)"
   c env set RENDER_SECRET "$(openssl rand -hex 32)"
   c env set SITE_URL https://staging.climbos.app
   c env set STAFF_EMAILS <owner's address>
   ```
   Keep `WEB_SECRET`, `RUNNER_SECRET` and `RENDER_SECRET` handy for steps 2 and 3 (`c env get NAME`). If production's Convex env has other names the backend needs, copy the names with staging's own values (`npx convex env list` on production shows the names).
2. Fly app `climbos-runner-staging`:
   ```
   fly apps create climbos-runner-staging
   fly secrets set -a climbos-runner-staging --stage CLOUD_URL=https://<name>.convex.site RUNNER_SECRET=<staging's> RENDER_SECRET=<staging's>
   ```
3. Vercel Preview env vars and the domain (project `climbos`, linked at the repo root):
   ```
   printf %s 'https://<name>.convex.site' | vercel env add CLOUD_URL preview
   printf %s '<staging WEB_SECRET>'      | vercel env add WEB_SECRET preview
   printf %s 'https://climbos-runner-staging.fly.dev' | vercel env add RUNNER_URL preview
   printf %s '<staging RENDER_SECRET>'   | vercel env add RENDER_SECRET preview
   printf %s 'https://staging.climbos.app' | vercel env add SITE_URL preview
   vercel domains add staging.climbos.app climbos
   ```
   If Deployment Protection covers Preview: either exclude the alias, or create a Protection Bypass for Automation secret and put it in `.env.staging` as `STAGING_BYPASS`.
4. `.env.staging`:
   ```
   cp scripts/staging.env.example .env.staging   # fill STAGING_HOST, CONVEX_DEPLOY_KEY, STAGING_CLOUD_URL, STAGING_RUNNER_URL
   scripts/staging.sh deploy --dry-run
   scripts/staging.sh deploy
   ```
5. The Anthropic key with a $5 month limit. The owner signs in at https://staging.climbos.app/sign-in?new=1 with the staff address ("I was invited. Set my password"). The code is in staging's outbox:
   ```
   (cd apps/cloud && env -u CONVEX_DEPLOYMENT CONVEX_DEPLOY_KEY='prod:<name>|…' npx convex data outbox --order desc --limit 3)
   ```
   Then Admin → Claude and cost: save the key, month limit $5.
6. The first smoke run:
   ```
   scripts/staging.sh prepare-smoke
   fly scale count 1 -a climbos-runner-staging
   pnpm --filter @climbos/runner smoke          # expected last line: Smoke test passed
   fly scale count 0 -a climbos-runner-staging
   ```

### Monthly cost

- Fly `climbos-runner-staging` (shared-cpu-2x, 2 GB, iad): about $12 to $15 a month if a machine runs all month. Scaled to 0 between runs it costs cents per run, plus a few cents a month for the stored image.
- Claude: about $1 per smoke run (3 readers on a quick check plus 3 written people), capped by the $5 month limit saved in staging's Admin.
- Convex `climbos-staging`: $0 on the free plan, or included in the team's current plan.
- Vercel Preview deployments and the `staging.climbos.app` subdomain: $0 on the existing plan.

So: about $1 to $5 a month when the runner is scaled to 0 between runs, or up to about $20 if it is left running.
