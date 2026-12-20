# climbOS handoff

The owner's own notes on climbOS: what it does, where everything is and what is left. Not for customers. After every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-12-20

## What climbOS is

You give climbOS a web address. It sends simulated visitors, each with their own age, job, patience and habits, through the real website in a real browser. Claude plays them: it sees screenshots, clicks, says what it thinks and leaves when it has had enough. climbOS also measures the site itself. Then you get a graded report that says what to fix first, with the evidence.

There are two apps on the same accounts and data:

- **The web app** at climbos.app is the product. Customers sign up there, buy credit and run tests in the cloud.
- **The Mac app** is for climbOS admins only. It plays visitors on the Mac itself, can test `localhost`, and has a local MCP server. The website never mentions it.

climbOS belongs to Space Cherries LLC, not to Macloving or Airly Studio.

## Features

### In both apps

**Testing a website**

- Three kinds of test. *Blind exploration*: visitors don't know what the site is. *Motivation driven*: Claude works out why each of them would come. *Task driven*: you say what they must get done.
- 1 to 50 visitors, on desktop, phone or a mix.
- Access needs: low vision, color blindness, dyslexia, limited hand movement and keyboard only. They change what the visitor sees or can do, not just what Claude is told.
- Visits while signed in, with your own sign-in to that website.
- A live view of each visitor's latest screen, words, mood and remaining patience. Pause, resume or stop.
- An estimate before you start, and a spending limit for each test. At the limit the test pauses and asks.
- Run a finished test again with the same people.

**Visitors**

- Fifty ready-made everyday people. The order is fixed, so tests can be compared over time.
- Claude writes people for an audience you describe.
- Your own sets, shared with the team. Every field can be edited: who they are, device, access need, habits and ten behavior sliders.
- Everyone has a profile picture that fits their age, gender, country and sometimes their job. "Another picture" swaps it. See [Profile pictures](#profile-pictures).

**The report**

- *Overview*: the verdict and grade, how many understood the site, gave up or would return, what to fix first by harm and effort, every visit as a line that follows the visitor's mood, why they left, mood on each page, ratings, and who noticed which feature.
- *Findings*: each problem with its severity, the fix, who hit it, their words and the screenshot.
- *Visitors*: a replay of every visit, step by step, and their answers afterward.
- *Groups*: results by age, device, technology skill, patience, level of English, country, access need, gender, income and job. Groups of one or two are marked as small.
- *Technical*: speed, accessibility, links and errors, phone layout, search basics and security. climbOS measures these without AI.
- *Compare*: what changed since the last test of the same site.
- Export as PDF or as one web page that needs no internet. Share with a link and turn it off again.

**Account and team**

- Sign in with a code by email, then a code from an authenticator app. No passwords. Recovery codes for a lost phone.
- Several teams per person and several people per team.
- Reports, screenshots and visitor sets are the same everywhere.

### Only in the web app

- Sign-up, changing the authenticator app, new recovery codes, signed-in devices, deleting the account.
- Invitations, roles, handing a team over, the team's history.
- Credit packs of $5, $10, $25, $50 and $100, and the list of what used credit.
- White label: company name, logo, color, website and footer, and report links on the customer's own domain. A branded report never names climbOS or Claude.
- API keys, the API at `/api/v1`, signed webhooks (finished, paused, failed), and the remote MCP server at `/api/mcp` for Claude, ChatGPT and others.
- Signing in to a website through a browser window that runs on our server. The cookies are encrypted and kept for 90 days.
- The public site: landing page, example report at `/sample`, API docs, terms and privacy.

### Only in the Mac app

- Visitors run on this Mac, in Safari's engine, so `localhost` and private addresses work.
- A local MCP server for Claude Desktop, ChatGPT and other programs on this Mac. The chat app can also play the visitors on the person's own Claude or ChatGPT plan: one at a time, at most 10, never signed in to the website.
- Keeps its own copy of every report and sends changes later when it was offline.
- Updates itself.

### Only for climbOS admins

An admin is anyone whose address is in `STAFF_EMAILS`. Admin is in both apps and asks for a fresh authenticator code before it changes anything.

- All teams and people: search, suspend, reset someone's authenticator app.
- Give credit or take it back, with a reason.
- Allow one person or one team their own Anthropic key and their own choice of models. Nobody else can see models or model prices.
- Choose the model for each job, for everyone: writing people, preparing a test, playing visitors, writing the report. It shows what each choice costs per test and lists every model with its price.

## Who can do what in a team

| | Member | Admin | Owner |
|---|---|---|---|
| Run tests, see reports, edit visitors, share, export, connect a chat app | yes | yes | yes |
| People, branding, credit, API keys, webhooks, test defaults | | yes | yes |
| Hand over or delete the team | | | yes |

## Money

- $1.00 of Claude usage costs the customer $1.50 of credit. No free credit. Credit doesn't expire.
- Customers see dollars of credit, never a model or its price.
- Before each call to Claude the system holds the most it could cost, then charges what it did cost. Holds end after 35 minutes.
- A $5 pack covers $3.33 of Claude usage. After Polar's fee (5% + 50¢) about 92¢ is left. Larger packs keep more.
- Teams on their own key pay Anthropic directly and use no credit.
- The models at the start: Haiku 5.5 writes people, Sonnet 5.5 prepares, Opus 5.5 plays visitors and writes the report.
- Limits per team: 2 tests at once, 20 waiting, 100 a day, 100 visitor sets.

## Rules that must not be weakened

- Visitors may fill in forms but never submit, pay, sign up or change an account. The code stops the final button, not the prompt.
- Gender, income and how someone looks never reach a visitor's prompt. Models fill them in with stereotypes.
- Patience is counted in code. Claude doesn't decide when it runs out.
- Reports say that simulated visitors don't predict sales, and that their pictures are made by AI.
- No automatic test calls the real Claude.
- Cloud visitors can't open private addresses. `apps/runner/src/net.ts` checks every request, and the firewall on the server is the second wall.

## Profile pictures

- 9,854 of the owner's 10,000 AI-made portraits. Left out: 81 near twins, 46 with masks, 10 with marks on the face, 7 that weren't cut out and 2 whose gender was unclear.
- Sorted on this Mac with SigLIP 2 by gender, five age bands, appearance and clothes. The index is `packages/engine/shared/faces.json`.
- Each has its own light background. No two in the whole set are the same, and people in one set get colors that differ clearly.
- Served from the R2 bucket `climbos-avatars` at `https://avatars.climbos.app/512/00001.webp` and `/128/`. 235 MB in all; R2 gives 10 GB free. Originals are in Dropbox, `In-house Products/climbOS/Persona Avatars/Original PNG`.
- `packages/engine/src/faces.ts` picks them for both apps. `packages/engine/faces/make.mjs` makes the files again.
- Thin spots: South Asian women (about 33) and South Asian people over 60, Southeast Asian people (84), and nobody with a hijab, turban or kippah. More portraits would fix it.

## Where things are

| Folder | What it is | Runs on |
|---|---|---|
| `apps/web` | Public site, web app, Admin, shared reports, API, remote MCP | Vercel (climbos.app) |
| `apps/cloud` | Accounts, teams, credit, tests, sync. The only source of truth | Convex |
| `apps/runner` | Plays visitors in the cloud, talks to Claude, makes PDFs | Fly |
| `packages/engine` | The test engine, scoring and the one report both apps show | inside the three above |
| `apps/mac` | The Mac app. Read [apps/mac/CLAUDE.md](apps/mac/CLAUDE.md) | direct download, R2 |

- [docs/cloud-plan.md](docs/cloud-plan.md): how the cloud parts work, and why.
- `apps/relay` is left from the old climbOS. Only its copy of `wrangler` is still used, by the release script. `apps/auth`, `apps/reacher`, `apps/worker`, `infra`, `supabase`, most of `packages` and most of `docs` are also old and unused.
- Cloudflare buckets: `climbos-updates` (updates.climbos.app) and `climbos-avatars` (avatars.climbos.app).

## Working on it

| To | Run |
|---|---|
| Install | `pnpm install` |
| Test the engine, cloud or runner | `pnpm --filter @climbos/engine test` (or `cloud`, `runner`) |
| Test the Mac engine | `swift test` in `apps/mac/Packages/ClimbOSKit` |
| Build or test the Mac app | `apps/mac/Scripts/xc.sh build` or `test` |
| Run everything locally | `npx convex dev` in `apps/cloud`, `pnpm --filter @climbos/runner stack`, then `pnpm dev` |
| Update the Mac app's report after an engine change | `pnpm --filter @climbos/engine run bundle` |
| Copy prompts, people and prices from Swift to TypeScript | `UPDATE_SHARED=1 swift test --filter SharedTests`, then bundle |
| Make the example report again | `node --import tsx sample/make.ts` in `apps/runner` |

The Swift code is the source for prompts, people, prices and scoring. The TypeScript engine is the source for the report and the pictures. Tests compare the two.

## Current state

- All of this is on the local branch `cloud`. Nothing is pushed, and no cloud part is deployed. climbos.app still shows the old site.
- The only thing live is the avatar bucket, uploaded on 2026-12-20.
- The Mac app 1.6.0 (build 25) is not published. The update feed still serves 1.5.14.
- Not tried yet: a test on the real Claude, buying credit through Polar, a webhook to a real server, the server's firewall and Docker image, the update from 1.5.14 to 1.6.0, and the MCP servers inside Claude Desktop and ChatGPT.

## Next steps

Only the owner can do 1 to 4.

1. Open a Polar organization for Space Cherries LLC. Ask Polar first whether AI credit and simulated visitors are allowed: its rules restrict some AI products and forbid "balances for customers".
2. Make an Anthropic key for production with a monthly limit.
3. Approve the monthly cost of Convex, Fly, Vercel and Resend. Then everything can be deployed and tried with the real Claude.
4. Have the terms and privacy texts reviewed.
5. Publish Mac 1.6.0 with the owner's OK: `apps/mac/Scripts/release.sh --publish`, merge into `main`, tag `mac-v1.6.0`, push. Pushing `main` also puts the new website live, so the cloud must be up first.
6. Remove the old folders, if the owner agrees, and the empty Convex projects `hallowed-walrus-849` and `polite-cobra-661`.
7. Settle the license: the repository says AGPL-3.0, the apps say "All rights reserved".
8. Renew both Developer ID certificates before 2027-02-01.

## Change log

- 2026-12-20: Profile pictures for every visitor, in both apps and all reports. New charts on the report's first page. Models per job, for admins only. The Mac app became admin-only. New handoff.
- 2026-12-19: The web version: accounts with two-step sign-in, teams, credit, cloud tests, white label, API, remote MCP, Admin, and a new website. The Mac app signs in and syncs.
- 2026-12-19: WebGrade became climbOS 1.6.0, a native Swift app. The old leads and outreach app, its servers and its data were removed. Its code ends at the tag `mac-v1.5.14`.
