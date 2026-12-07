# climbOS relay

Cloudflare Worker for the Mac app's cloud fallback (docs/Plan.md 10.8a), which is always on:

- **Sync relay** (`src/index.ts`, `TeamLog` Durable Object, one per team): stores each team's change log, sealed with the team key on the Macs, and serves pushes and pulls, and `prune` (1.5.10: the Macs name changes they replaced with newer ones or dropped for an erasure, once the replacement is held here; the relay can't read bodies, so it can't decide this itself; a relay deployed before this answers 404 and the Macs keep their queue); also one-time pairing offers and the **sending lease** (only its holder sends scheduled work).
- **Team budget ledger** (`src/budget.ts`, in the team's `TeamLog`): one monthly cap per paid provider (Hunter, DataForSEO…) that any of the team's Macs can spend: `/v1/teams/<tag>/budget_reserve`, `budget_settle`, `budget_release`, `budget_caps`, `budget_status`. Caps come from the Macs' synced settings (newest wins); holds that run out count as spent until settled. Tests: `src/budget.test.ts`. See `docs/local-compute-plan.md` "Phase 1 as built".
- **Unsubscribe links** (`src/unsubscribe.ts`, in the team's `TeamLog`): `/o/<team tag>/u/<token>` shows the confirmation page (GET never unsubscribes) and queues the token on POST or RFC 8058 one-click; the sending Mac pulls `/v1/teams/<tag>/unsubs`, checks each signature and acknowledges with `unsubs_ack`. Only well-formed tokens, at most 20,000 waiting, kept 60 days; no address or IP. Tests: `src/unsubscribe.test.ts`. See `docs/outreach.md` "Managed sending".
- **Website events** (`src/site.ts`, `src/site-script.ts`, `SiteQueue` Durable Object, one per site key): serves the `climbos-site.js` script with each site's settings and queues consenting visitors' events from the team's own websites for the sending Mac, at most 30 days, deleted once pulled. Origin checks, size limit, rate limits per site and visitor, country only (never an IP). See `docs/site-intent.md` (what is collected, deploy steps). Tests: `src/site.test.ts` (node:sqlite) and `src/site-script.test.ts` (jsdom).
- **Cloud device** (`Dockerfile`, `fly.toml`, `engine-entrypoint.sh`): the Rust engine headless (`climbos-engine`) as a standby team member on one small Fly.io machine with PostgreSQL 19 on a volume. It takes the sending lease only when no Mac holds it and gives it back when a Mac asks again. Built (1.5 `cloud-engine` branch), not deployed yet: see `docs/cloud-engine.md`.

```bash
pnpm --filter @climbos/relay dev      # local relay on :8787 (no Cloudflare login needed); point the engine at it with CLIMBOS_RELAY_URL
pnpm --filter @climbos/relay deploy   # needs `wrangler login`; production URL https://sync.climbos.app needs climbos.app's DNS on Cloudflare
```

Cloud device, once Docker is available: build with `docker build -f apps/relay/Dockerfile -t climbos-cloud-device .` from the repo root, create its team bundle in Admin › Devices (Set up cloud sending), and store it as a secret for the container (`CLIMBOS_TEAM_JSON`). The owner enters secrets; nobody else.

## Request a demo (G38)

`POST /v1/demo-requests` takes climbos.app's demo form (src/demo.ts): CORS for climbos.app and `DEMO_ORIGINS` (comma-separated), a honeypot, a 3 s to 24 h time check, 5 an hour per address (hashed) and 60 an hour in all. Requests wait in the Durable Object of the team named by `INTAKE_TEAM` (its relay tag) until that team's Mac pulls (`/v1/teams/<tag>/demo_requests`) and acknowledges (`demo_requests_ack`) them. Without `INTAKE_TEAM` the form answers 503.
Cloud device: `docs/cloud-engine.md` has the deploy steps (create the Fly app and volume, set `CLIMBOS_TEAM_JSON` from Admin › Devices › Set up cloud sending, `fly deploy . -c apps/relay/fly.toml`). Fly builds the image remotely, so Docker isn't needed locally. The owner enters secrets; nobody else.
