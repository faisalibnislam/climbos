# climbOS on the web, accounts and credits

Decided with the owner on 2026-12-19.

## What the owner decided

| Topic | Decision |
|---|---|
| Web app | The product, at climbos.app. Only the Mac app has a local MCP server. |
| Sign-in | A code by email, then an authenticator app. No passwords. Everyone sets up the second step at sign-up and gets recovery codes. Sign-up is open. |
| Mac app | For climbOS admins only, and never mentioned on the website. Needs sign-in for everything, the local MCP server included. |
| Models | Admins choose one per job. Customers never see a model or its price, only credit. |
| Teams | Several people per team. Roles: Owner, Admin, Member. |
| Paying | climbOS credits by default, in packs from $5, sold through Polar. $1.00 of Claude usage costs $1.50. No free credit. |
| Custom Anthropic keys | Off. Only climbOS staff can allow one, per account or team, in Admin. |
| API and MCP | Other services can run tests and fetch white-label results. |
| White label | Logo, colors, company name, no mention of climbOS, and report links on the customer's own domain. |
| Release | 1.6.0 for Mac waits until sign-in works. |

## Parts

- `apps/cloud`: Convex. Accounts, teams, credits, runs, sync, API keys, shares. The only source of truth.
- `apps/runner`: a Node service on Fly. The Claude gateway, and the cloud visitors in Playwright WebKit, the closest to the Mac app's Safari engine.
- `packages/engine`: the test engine in TypeScript, with no I/O of its own. The same prompts, scoring, checks and report as ClimbOSKit.
- `apps/web`: Next.js on Vercel. Landing page, web app, Admin, shared reports, the public API and the remote MCP server.
- `apps/mac`: since 2026-12-20 a WebKit window around the web app. For a test on the Mac it starts the same runner as Fly, packed into the app. That helper holds only the lease of the test it plays.

### One engine

The engine exists once, in TypeScript. Prompts, the built-in visitors, tool schemas, model prices and scoring constants live in `packages/engine/shared`. Until 2026-12-20 the Mac had a second one in Swift.

The report comes from `packages/engine` too, for the web app, shared links, exports and the Mac app.

## Money

- All amounts are whole micro-dollars (1,000,000 = $1). No floating point in the ledger.
- The balance is in credit dollars, what the customer paid before tax. Charge = ceil(Claude cost x 3 / 2).
- `ledger` is append-only. Every entry has a unique `ref`, so a repeated webhook or settle changes nothing.
- Before each Claude call the gateway reserves the most that call can cost. It settles the real cost from the API's `usage` afterward. A reserve fails when balance minus holds is too low, and the run pauses and asks. The estimate is cautious: it counts every byte as a token. A crash leaves a hold that expires after 35 minutes and settles at zero, at our cost.
- Teams on a custom key are not charged. Their usage is still recorded, with charge 0.
- A $5 pack covers $3.33 of Claude usage. Polar takes 5% + $0.50, so about $0.92 is left, or $0.84 with a card from outside the US. Packs: $5, $10, $25, $50, $100. Larger packs lose less to fees.
- Refunds through Polar take the credit back. A balance can go below zero, and then nothing runs.

### Where requests to Claude go in

`POST /v1/messages` exists twice with the same rules (`apps/cloud/host/gate.ts`): in Convex (`convex/messages.ts`) and at the runner.

- The website's own calls (visitors, suggestions, questions, translations, the assistant) go to Convex, so none of them wakes Fly. So do the paid calls of a test on a Mac, in apps from this version on. Older Mac apps only know the runner's address.
- The runner still calls Claude itself for the tests it plays, and `convex/play.ts` for its own.
- Convex takes 16 MB. A larger request goes to the runner, which takes 32 MB.
- `CLAUDE_BY=runner` on Vercel sends everything back to the runner. It needs a redeploy, no new version.
- When whoever asked leaves, both stop Claude and charge what was written until then.

The largest requests, measured on 2026-12-27 by `apps/runner/test/request-sizes.test.ts` with pictures of a page that is one large photograph:

| Request | Size |
|---|---|
| Visit of 30 steps, laptop (208 KB a picture) | 8.4 MB |
| Visit of 30 steps, phone (153 KB a picture) | 6.2 MB |
| Second look at 10 findings with 3 screens each | 8.4 MB |
| Second look at 15 findings with 4 screens each | 16.7 MB, goes to the runner |
| Report on 50 visitors of 30 steps | 0.14 MB |
| Create 50 visitors from the most customer notes | 0.08 MB |
| A question to a visitor, a part of a translation | under 0.03 MB |

Only a test on a Mac sends pictures here. A sequence of emails and a comparison of websites can have about 60 steps, so they may go over 16 MB too and then finish at the runner. In a real local Convex backend a body of 15.9 MB passed within the 64 MB an action has, the first words of a small answer came about 30 ms after Claude's, and the other calls to Convex took 2 ms longer than before, because its HTTP address now loads Anthropic's library. Convex's own servers weren't tried.

## Security

- Email codes: 6 digits, 10 minutes, 5 tries, stored as an HMAC. Limits per address and per IP. The reply is the same whether or not the address has an account.
- Until the second step passes, a session can only finish that step. The check is in one function that every query, mutation and route uses.
- Authenticator codes can't be reused. Secrets are sealed with AES-256-GCM. Recovery codes are stored hashed and work once.
- Session tokens, API keys and OAuth tokens are random 256-bit values, stored as SHA-256 hashes. Web sessions are in HttpOnly, Secure, SameSite=Lax cookies; the Mac keeps its token in the keychain.
- Anthropic's platform key exists only in the runner's environment. Custom keys are sealed, never shown again and never sent to a browser or a Mac.
- The gateway isn't a general Claude proxy. A call needs an active run of that team, an allowed model, a known climbOS system prompt and a capped `max_tokens`.
- Cloud visitors open addresses strangers type. Every request, redirects and subresources included, goes through a proxy that resolves the name itself, refuses private, loopback, link-local and metadata addresses, and connects to the address it checked. The first address is checked before the browser gets it, because WebKit on a Mac sometimes goes around its proxy for loopback names. On Fly a firewall (`start.sh`) is the second wall. Each visitor gets a fresh browser context.
- The Mac app's rule holds: visitors never submit, pay, sign up or change an account.
- Every read and write checks team membership on the server. Tests try each function as another team.
- Webhooks from Polar are verified by signature and time. Ours are signed the same way (Standard Webhooks), and their addresses get the same private-network check.

## What differs on the web

- `localhost` and private addresses can't be tested from a server. The web app says so.
- Visits while signed in: the person signs in through a remote browser window, and climbOS keeps that site's cookies sealed for 90 days.
- PDFs are printed by the runner (`/pdf`), behind a secret of its own (`RENDER_SECRET`).

## Sync

The team is the unit. Runs, visitor sets, branding and test defaults belong to a team; the appearance setting stays on the device. A run has one writer at a time: the runner that holds its lease, in the cloud or on a Mac. Everything else is last write wins by server time. Screenshots upload once and download when needed.

## Public API

Base `https://climbos.app/api/v1`, `Authorization: Bearer cos_live_…`, per team, with the scopes `runs:read`, `runs:write` and `branding:read`.

| Route | Does |
|---|---|
| `POST /tests` | Starts a test. Takes `Idempotency-Key`. |
| `GET /tests`, `GET /tests/{id}`, `DELETE /tests/{id}` | Status and results, or deletes one |
| `POST /tests/{id}/pause`, `resume`, `finish`, `cancel` | Controls it |
| `GET /tests/{id}/report?format=html\|pdf` | The report, in the team's branding |
| `POST` or `DELETE /tests/{id}/share` | A link, on the team's domain when it has one |
| `GET /visitor-sets`, `/credit`, `/branding` | Visitor sets, credit left, branding |

Webhooks: `run.finished`, `run.paused`, `run.failed`. The remote MCP server at `/api/mcp` offers the same actions and signs in with OAuth (PKCE) or an API key.

## Order of work

1. Accounts, teams, two-step sign-in, ledger and gateway rules in `apps/cloud`.
2. `packages/engine` and `apps/runner`.
3. The web app, Admin and the new landing page.
4. Public API, MCP, shares, white label and custom domains.
5. Mac sign-in, gateway and sync. Version 1.6.0.
6. Signed-in visits on the web.

## What only the owner can do

- Open a Polar organization for Space Cherries LLC. Ask Polar to confirm that AI credits and simulated visitors are fine: its rules restrict some AI products and forbid "balances for customers" and cloaking services.
- Create an Anthropic key for production, with a monthly limit, and confirm that Anthropic's commercial terms cover this use.
- Approve the monthly cost of Fly, Convex, Vercel and Resend before anything is deployed.
