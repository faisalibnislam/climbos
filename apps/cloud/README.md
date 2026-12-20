# climbOS cloud

Accounts, teams, credit, tests and sync, on Convex. Every function is internal. The web server and the runner reach them through `POST /rpc/web` and `/rpc/runner`, each with its own secret; `table.ts` lists what each may call.

    npx convex dev                  # local
    npx tsc --noEmit -p convex
    pnpm test

| Variable | For |
|---|---|
| `SITE_URL` | The public address, `https://climbos.app` |
| `STAFF_EMAILS` | Who is a climbOS admin, separated by commas |
| `SEAL_KEY` | Encrypts authenticator secrets, custom keys and saved sign-ins. Losing it locks everyone out |
| `WEB_SECRET`, `RUNNER_SECRET` | Must match the web server's and the runner's |
| `RESEND_API_KEY`, `MAIL_FROM` | Sends the email codes. `MAIL=off` prints them to the log instead, for local work only |
| `POLAR_TOKEN`, `POLAR_PRODUCTS`, `POLAR_WEBHOOK_SECRET`, `POLAR_API` | Credit packs |
