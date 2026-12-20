# The CRM server

climbOS keeps people, companies, deals, tasks and notes in [Twenty](https://github.com/twentyhq/twenty), run unchanged on its own server. climbOS talks to it only through its API (`packages/crm`) and webhooks. Never copy Twenty's code into this repository: its licence (AGPL, with some commercial files) would apply to what we copy.

Checked with Twenty commit `e9f8331a`, Node 26.15.1, Postgres 17 and Redis 8. The server and its worker use about 1 GB of memory each.

## On this Mac

Keep Twenty in a folder without spaces in its path (its build fails otherwise). These settings go in `packages/twenty-server/.env`, besides the database, Redis and secret:

- `IS_MULTIWORKSPACE_ENABLED=true` and `IS_WORKSPACE_CREATION_LIMITED_TO_SERVER_ADMINS=false`, for more than one workspace
- `TELEMETRY_ENABLED=false`
- `API_RATE_LIMITING_LONG_LIMIT=3000`. Twenty allows 100 requests a minute for each key unless this says otherwise, and climbOS uses one key for the whole team. With 100, a few people clicking around wait for each other and an import of 50,000 people takes hours.

Start `node dist/main` and `node dist/queue-worker/queue-worker`, then make a workspace and an API key:

    node apps/crm/first.mjs http://localhost:3020

This also turns off the workflow "Create company when adding a new person" that every Twenty workspace starts with. It makes a company from each new person's email address, which climbOS doesn't know about and can't undo. An API key may not turn it off, so in a workspace you make by hand, open Workflows in Twenty and deactivate it before connecting climbOS.

The key is saved in `apps/crm/.env.local`, which git ignores. `pnpm --filter @climbos/crm test` then runs the same checks on the stand-in and on the real Twenty.

To connect a local climbOS, set `ALLOW_LOCAL_CRM=yes` in the local Convex deployment only, then use Settings, CRM.

## Without a licence key

Twenty allows five workspaces per server. climbOS needs one per team.
