# GlitchTip on Fly.io

GlitchTip (MIT) receives error reports from the climbOS web app (browser and
server) and the worker through the Sentry SDKs. The Sentry server itself is
not used (FSL licence). Prepared, not deployed.

## What it needs

| Item | Where | Notes |
| --- | --- | --- |
| Fly app `climbos-glitchtip` | Fly.io | `infra/glitchtip/fly.toml` |
| Postgres 14+ database | A separate Supabase project (`climbos-glitchtip`, Micro) or Fly Managed Postgres | Keep error data out of the climbOS database. Use the direct or session-pooler connection string |
| `SECRET_KEY` | `openssl rand -hex 32` | Fly secret |
| `DATABASE_URL` | The database above | Fly secret |
| `EMAIL_URL` | Resend SMTP: `smtp+tls://resend:<RESEND_API_KEY>@smtp.resend.com:587` | Fly secret; used for alerts and invites |
| DNS `errors.climbos.app` | CNAME to `climbos-glitchtip.fly.dev`, then `fly certs add errors.climbos.app` | Must match `GLITCHTIP_DOMAIN` |

## Steps

```sh
fly launch --no-deploy --copy-config --config infra/glitchtip/fly.toml --name climbos-glitchtip
fly secrets set --app climbos-glitchtip SECRET_KEY=... DATABASE_URL=... EMAIL_URL=...
fly deploy --config infra/glitchtip/fly.toml
fly certs add errors.climbos.app --app climbos-glitchtip
```

Migrations run on start. Then:

1. Create the owner account. Registration is off in `fly.toml`, so either set
   `ENABLE_USER_REGISTRATION=true` for the first deploy and turn it off again,
   or run `fly ssh console --app climbos-glitchtip -C "./manage.py createsuperuser"`.
2. Create the organisation **climbOS** and three projects: `web` (Next.js),
   `worker` (Node) and later `sim`.
3. Copy each project's DSN:
   - `web` DSN goes in Vercel as both `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN`.
     The browser DSN is public by design; it can only send events.
   - `worker` DSN: `fly secrets set --app climbos-worker SENTRY_DSN=...`.
4. Add an alert (email, later Slack) for new issues in each project.
5. Set data scrubbing on in each project's settings as a second line; the SDK
   set-up in climbOS already strips cookies, headers, bodies, query strings and
   email addresses before sending (`apps/web/src/lib/error-tracking.ts`,
   `apps/worker/src/errors.ts`).

## Upkeep

- Upgrades: change the image tag in `fly.toml`, read the GlitchTip release
  notes (major versions come about once a year), `fly deploy`.
- Retention is 30 days (`GLITCHTIP_MAX_EVENT_LIFE_DAYS`).
- Uptime Kuma watches `https://errors.climbos.app/` (see `infra/uptime-kuma/monitors.md`).
- Source maps are not uploaded yet. To add them later, wrap `next.config.ts`
  with `withSentryConfig` from `@sentry/nextjs/config`, pointed at GlitchTip
  with a GlitchTip auth token as `SENTRY_AUTH_TOKEN` in Vercel.
