# climbOS relay

Cloudflare Worker for the Mac app's cloud fallback (docs/Plan.md 10.8a), which is always on:

- **Sync relay** (`src/index.ts`, `TeamLog` Durable Object, one per team): stores each team's change log, sealed with the team key on the Macs, and serves pushes and pulls; also one-time pairing offers and the **sending lease** (only its holder sends scheduled work).
- **Cloud device** (`Dockerfile`): the engine headless as a standby team member that takes the sending lease when the chosen sending Mac is away. Not deployed yet: building the image needs Docker (or a CI build), and running it needs Cloudflare Containers.

```bash
pnpm --filter @climbos/relay dev      # local relay on :8787 (no Cloudflare login needed); point the engine at it with CLIMBOS_RELAY_URL
pnpm --filter @climbos/relay deploy   # needs `wrangler login`; production URL https://sync.climbos.app needs climbos.app's DNS on Cloudflare
```

Cloud device, once Docker is available: build with `docker build -f apps/relay/Dockerfile -t climbos-cloud-device .` from the repo root, create its team bundle in Admin › Devices (Set up cloud sending), and store it as a secret for the container (`CLIMBOS_TEAM_JSON`). The owner enters secrets; nobody else.
