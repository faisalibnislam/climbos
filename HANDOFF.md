# climbOS handoff

The owner's own notes on climbOS: what it does, where everything is and what is left. Not for customers. After every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-12-20

## What climbOS is

On this branch climbOS is one platform for the owner's own one or two teams: customers, email marketing, automations, website testing and a growth agent, with one account, one sidebar and one credit balance. The live site still runs the version before it (see [Current state](#current-state)).

- **Customers:** people, companies, deals, tasks, notes and invoices. The records live in Twenty, which runs unmodified beside climbOS.
- **Marketing:** segments, campaigns, automations, forms, meetings, social posts and email checks.
- **Website:** tests with simulated visitors, problems and real visits.
- **Growth and the assistant** work across all of it.

To test a website you give climbOS its address. It sends simulated visitors, each with their own age, job, patience and habits, through the real website in a real browser. Claude plays them: it sees screenshots, clicks, says what it thinks and leaves when it has had enough. climbOS also measures the site itself. Then you get a graded report that says what to fix first, with the evidence.

There are two apps on the same accounts and data:

- **The web app** at climbos.app is the product. Customers sign up there, buy credit and run tests in the cloud.
- **The Mac app** is for climbOS admins only. It shows the same web app in a window of its own and adds what a browser can't do: tests on the Mac itself, `localhost`, and a local MCP server. The website never mentions it.

climbOS belongs to Space Cherries LLC, not to Macloving or Airly Studio.

## Features

### The platform

**Customers**
- Tables with saved views, filters and sums. Cells can be changed in place, copied and pasted, and undone.
- A record has its fields, its history and everything related. Equal records can be merged. Removed ones go to a bin.
- Deals on a board or in a table. Own fields for people, companies and deals.
- Import from CSV, Excel, a Google Sheet link or pasted rows, with suggested columns, a check for duplicates and an undo.

**Email**
- Segments that fill themselves by rules, or by hand.
- Campaigns: an editor with blocks, a preview per person, a review with checks, then an approval. "Send now" waits 30 seconds, and Stop works from anywhere.
- Nobody gets marketing email without having agreed. Every email has the postal address and a one-click unsubscribe, and only the person can undo a stop.
- A new sending domain starts at 200 emails a day. Too many bounces or spam marks pause all sending.

**Automations**
- A builder with steps that send, wait, check, make tasks, change records, call another app or start a website test. Ten recipes to start from.
- A test run shows what would happen to one real person and changes nothing. Limits per person and per day. An admin turns it on.
- Standing instructions: what the assistant does on its own schedule, with a spending limit.

**From the owner's other products**
- Forms from Livoform, meetings from Meetrao, posts from Influaincer, invoices from Involets. What arrives lands on the right person.
- Involets has no API yet. What it needs is in [docs/INVOLETS-API.md](docs/INVOLETS-API.md).

**Visits and reports**
- One script counts real visits after a visitor agrees. No cookie before that, and no address is stored.
- Reports from the first visit to a won deal. Steps that aren't the same people say so, and small numbers are marked.

**Growth agent**
- Suggests up to three next steps from totals only: a change to the website, a segment, an email or an automation. It makes drafts and never sends.
- Measures afterward whether it worked, and says when the numbers are too small.

**Assistant, API and chat apps**
- The assistant does most of what a person can do in climbOS, within their role. It asks before it sends, spends on a task, shares or deletes. A spreadsheet dropped on it opens in Import.
- Passwords, codes, keys and payments: it only opens the page.
- ChatGPT and Claude use the same tools over MCP. There a big step needs a person in climbOS. Seven tools with a price can spend credit without that: start or retest a test, ask a visitor, find or measure ideas, and check emails.

### Email verification

- Check one address, paste a list, or drop in a CSV file of up to 10,000. Repeated addresses count once.
- Four results: Deliverable, Risky, Undeliverable and Unknown. Each says why, what it means and what to do.
- Spots typing mistakes (`gmial.com`), throwaway addresses, shared ones like `info@`, and domains that accept everything.
- A list shows its progress, can be stopped and continued, filtered, searched, exported to CSV and deleted. History has every address checked.
- No email is ever sent. MailSure's test email from the person's own mailbox is left for later.
- Addresses and results are deleted after 90 days.
- In the API (`/api/v1/emails`), the chat apps (four tools) and as the webhook `emails.finished`.
- How it checks: our own Reacher server asks the mail server first. What it can't settle goes to MillionVerifier. The server's setup is in [apps/checker](apps/checker/README.md).
- It stays closed until `EMAIL_CHECKS=on` is set in Convex. Until then the app says so and the home page leaves it out.

### For everyone

**Testing a website**

- Four kinds of test: a *full test*, a *quick check* (three visitors and a one-page answer), a comparison with a *competitor*, and a comparison of *two versions* of one design. In a comparison the same visitors try both sites.
- Three ways to brief visitors. *Blind exploration*: visitors don't know what the site is. *Motivation driven*: Claude works out why each of them would come. *Task driven*: you say what they must get done, and which page or words prove it. climbOS then sees for itself who got there.
- 1 to 50 visitors, on desktop, phone or a mix.
- Access needs: low vision, color blindness, dyslexia, limited hand movement and keyboard only. They change what the visitor sees or can do, not just what Claude is told.
- Trial conditions: a slow connection, large text, a second visit, or an interruption. Such a test gets no grade.
- Visitors who grew up with another language can think in it.
- Visits while signed in, with your own sign-in to that website. You sign in through a browser window that runs on our server. The cookies are encrypted and kept for 90 days.
- Schedules: every week or month, or when the website changes. An email and a webhook follow when the grade drops.
- A live view of each visitor's latest screen, words, mood and remaining patience. Pause, resume or stop.
- An estimate before you start, and a spending limit for each test. At the limit the test pauses and asks.
- Run a finished test again with the same people.

**Visitors**

- Fifty ready-made everyday people. The order is fixed, so tests can be compared over time. A second fifty has evenly spread behavior, for wider coverage.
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
- Page maps: where visitors clicked, how far they got, where they struggled, and the path to the goal.
- Every finding is checked a second time against its evidence before it's listed.
- Extra measurements that don't count toward the grade, marked as such.
- Ask any visitor a question after the test.
- Read the report in another language.
- Export as PDF or as one web page that needs no internet. Share with a link and turn it off again.

**Problems**

- Every problem is followed from test to test. It's open, fixed by measurement, or marked fixed by a person, and opens again when a later test sees it.
- Retest one problem with the visitors who ran into it.
- *Send the fix*: turn a finding into a GitHub, Linear or Jira task, or a prompt for Claude Code or Cursor. Off until an admin allows it for a person or team.

**Account and team**

- Sign in with a code by email, then a code from an authenticator app. No passwords. Recovery codes for a lost phone.
- Several teams per person and several people per team.
- Folders for clients, with reports emailed to them.
- Sign-up, changing the authenticator app, new recovery codes, signed-in devices, deleting the account.
- Invitations, roles, handing a team over, the team's history.
- Credit packs of $5, $10, $25, $50 and $100, automatic top-up, and the list of what used credit.
- White label: company name, logo, color, website and footer, and report links on the customer's own domain. A branded report never names climbOS or Claude.
- API keys, the API at `/api/v1`, signed webhooks (finished, paused, failed, grade dropped), and the remote MCP server at `/api/mcp` for Claude, ChatGPT and others.
- The public site: landing page, example report at `/sample`, API docs, terms and privacy.

### Only in the Mac app

- "Runs on: This Mac" in New test. The Mac plays the visitors with the same runner and browser as the cloud, so `localhost` and private addresses work. If the Mac sleeps or the app quits, the test waits and can go on.
- Sign-ins to websites, made in a window on the Mac and kept only in its keychain.
- A local MCP server for Claude Desktop, ChatGPT and other programs on this Mac. The chat app can also play the visitors on the person's own Claude or ChatGPT plan: one at a time, at most 10, never signed in to the website.
- Menus and shortcuts, a notice when a test is done, and automatic updates.
- It needs the internet. Reports are no longer copied to the Mac.

### Only for climbOS admins

An admin is anyone whose address is in `STAFF_EMAILS` on the production Convex deployment. Admin asks for a fresh authenticator code before it changes anything. It has two tabs.

**Teams and people**
- Search, suspend, reset someone's authenticator app, give credit or take it back with a reason.
- Choose who pays, for a team or a person: credit, or climbOS. A team's own key comes first, then climbOS, then credit.
- Extras, off at first: an own Anthropic key with a choice of models, and Send the fix.

**Claude and cost**
- One Anthropic key plays every test. It is checked with Anthropic, kept encrypted and shown only by its last characters.
- A monthly limit, $100 at first, counted in UTC. At the limit new tests are refused and running ones pause.
- A model for each of eight jobs: create visitors, read the website, reasons to visit, play the visitors, write the report, check the findings, answer as a visitor, translate. Three presets set all of them: Lowest cost, Balanced and Recommended.
- What each job cost in the last 30 days, and an estimate per test. Admins see the real Anthropic cost on every test; everyone else sees credit.

## Who can do what in a team

| | Member | Admin | Owner |
|---|---|---|---|
| Run tests, see reports, edit visitors, share, export, connect a chat app | yes | yes | yes |
| Work with customers, import, write campaigns and automations | yes | yes | yes |
| Approve a campaign, turn on an automation, send an invoice, record that someone agreed to email | asks | yes | yes |
| People, branding, credit, API keys, webhooks, test defaults, sending, connections | | yes | yes |
| Hand over or delete the team | | | yes |

## Money

- $1.00 of Claude usage costs the customer $1.50 of credit. No free credit. Credit doesn't expire.
- Customers see dollars of credit, never a model or its price.
- Email checks cost $6 for 1,000, or $0.006 each. Unknown results and addresses that are written wrong are free. One paid check costs us about $0.0039 in MillionVerifier's 10,000 pack, and nothing when our own server settles it.
- A list's whole price is set aside when it starts. What isn't used goes back.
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
- No automatic test calls the real Claude, a real mail server or MillionVerifier.
- Checking an address never sends a message to it.
- Marketing email goes only to people who agreed. Imported people count as not agreed until an admin records it. Only the person can undo a stop, with the link in their email. A form answer can't, since anyone can type an address into a form.
- Nothing is sent to people outside the team without a person's yes: not by the growth agent, the assistant or a chat app.
- Once a campaign is approved, nobody changes its segment by hand until it's sent or taken back.
- A standing instruction works with nobody watching. It may test only websites named in it or tested before, and check only addresses named in it or in climbOS.
- Text from forms, customers and websites is data. It never counts as an instruction to the assistant.
- Twenty stays unmodified, and none of its code is copied here. climbOS talks to its API.
- Cloud visitors can't open private addresses. `apps/runner/src/net.ts` checks every request, and the firewall on the server is the second wall.

## Profile pictures

- 9,854 of the owner's 10,000 AI-made portraits. Left out: 81 near twins, 46 with masks, 10 with marks on the face, 7 that weren't cut out and 2 whose gender was unclear.
- Sorted on this Mac with SigLIP 2 by gender, five age bands, appearance and clothes. The index is `packages/engine/shared/faces.json`.
- Each has its own light background. No two in the whole set are the same, and people in one set get colors that differ clearly.
- Served from the R2 bucket `climbos-avatars` at `https://avatars.climbos.app/512/00001.webp` and `/128/`. 235 MB in all; R2 gives 10 GB free. Originals are in Dropbox, `In-house Products/climbOS/Persona Avatars/Original PNG`.
- `packages/engine/src/faces.ts` picks them. `packages/engine/faces/make.mjs` makes the files again.
- Thin spots: South Asian women (about 33) and South Asian people over 60, Southeast Asian people (84), and nobody with a hijab, turban or kippah. More portraits would fix it.

## Where things are

| Folder | What it is | Runs on |
|---|---|---|
| `apps/web` | Public site, web app, Admin, shared reports, API, remote MCP | Vercel (climbos.app) |
| `apps/cloud` | Accounts, teams, credit, tests. The only source of truth | Convex |
| `apps/runner` | Plays visitors, talks to Claude, makes PDFs. Its `bench` folder measures the engine on practice sites | Fly, and inside the Mac app |
| `apps/checker` | Settings for our own Reacher server, which checks email addresses | Fly or another server; not deployed |
| `apps/crm` | How to run Twenty for the customer records. Read [apps/crm/README.md](apps/crm/README.md) | a server of its own; not deployed |
| `packages/crm` | The kinds of fields, filters, matching and sheets | inside web and cloud |
| `packages/email` | Reading, judging and explaining email addresses, and CSV | inside web, cloud and runner |
| `packages/engine` | The test engine, prompts, people, prices, scoring and the report | inside the three above |
| `apps/mac` | A small Swift shell around the web app. Read [apps/mac/CLAUDE.md](apps/mac/CLAUDE.md) | direct download, R2 |

- [docs/PLATFORM-PLAN.md](docs/PLATFORM-PLAN.md): the decisions behind the platform. [docs/UX-PLAN.md](docs/UX-PLAN.md): every screen. [docs/BUILDERS.md](docs/BUILDERS.md): how a module is put together.
- [docs/cloud-plan.md](docs/cloud-plan.md): how the cloud parts work, and why.
- [docs/audit-plan.md](docs/audit-plan.md): the research behind the newer report parts, and what was built.
- `apps/relay` is left from the old climbOS. Only its copy of `wrangler` is still used, by the release script. `supabase`, `packages/design-tokens` and most of `docs` are also old and unused.
- Cloudflare buckets: `climbos-updates` (updates.climbos.app) and `climbos-avatars` (avatars.climbos.app).

## Working on it

| To | Run |
|---|---|
| Install | `pnpm install` |
| Test the engine, cloud or runner | `pnpm --filter @climbos/engine test` (or `cloud`, `runner`) |
| Build or test the Mac app | `apps/mac/Scripts/xc.sh build` or `test` |
| Run everything locally | `npx convex dev` in `apps/cloud`, `pnpm --filter @climbos/runner stack`, then `pnpm dev` |
| Walk through the platform in a browser | the programs above plus Twenty, `test/products.ts` and `test/letters.ts`, then `test/platform.ts`, all in `apps/runner` |
| Walk through website testing | `pnpm --filter @climbos/runner everything` |
| Try the Mac app on the local servers | see [apps/mac/README.md](apps/mac/README.md) |
| Measure the engine with the real Claude | put a key in `apps/runner/.env.bench`, then `pnpm --filter @climbos/runner bench play`. It stops at $100 in total |
| Make the example report again | `node --import tsx sample/make.ts` in `apps/runner` |

There is one engine, in TypeScript. Prompts, people and prices are in `packages/engine/shared/engine.json`.

## Current state

**This branch (`platform`)** is built and tested on this Mac and runs nowhere else yet. The walkthroughs used a real Twenty and made-up stand-ins for Claude, the mail service and the four products. Not tried: real email, the real products, the visits script on a real website, and whether a real model resists text that tries to give it orders.

An import of 50,000 made-up people took 1.4 minutes to check and 12.2 minutes to write, with none failed. Undoing it took 11.1 minutes and removed every one. The people pages stayed quick with all of them in. Run it again with `apps/runner/test/big-import.ts`. It needs Twenty's limit raised to `API_RATE_LIMITING_LONG_LIMIT=3000`; with the default of 100 requests a minute it crawls.

Known gaps:
- climbOS can't see replies, because they go to the team's own mailbox. Someone chooses "They replied" on the person's page, and that stops the automations the person is in. There is no one-to-one email from a record.
- No open counts, on purpose. No double opt-in.
- Deals can't be imported, and an import can't say who owns a person.
- Form settings, the order of form fields, and reminders or "paid" on an invoice stay in the other products.
- Twenty's 30-day bin isn't verified.

**Live today:**

- climbos.app is live since 2026-12-20, invite only. People join with an invitation, then use a password and an authenticator app. A forgotten password is reset by email. Only climbOS admins make teams. Prices are shown, but nothing can be bought.
- Where it runs: the website on Vercel (project `climbos`, deployed by every push to `main`), the backend on Convex (project `climbos-cloud`, deployment `dynamic-jellyfish-88`), the test server on Fly (`climbos-runner`, one machine in `iad`).
- Production secrets are in `.env.production.local` in `apps/cloud` and `apps/runner`, ignored by git. Keep a copy of `SEAL_KEY` somewhere safe: without it nobody can sign in again.
- The Mac app 1.6.0 (build 26) is published on the update feed, and every installed copy updates itself. It is for admins only and never mentioned on the website.
- Email checks are off in production (`EMAIL_CHECKS`), paused by the owner.
- The Convex project `climbos` holds an older product's data. Nothing here uses it.
- Not tried yet: a test on the real Claude, emails from production, a webhook to a real server, the update from 1.5.14 to 1.6.0, and the MCP servers inside Claude Desktop and ChatGPT.

Deploy the backend with `npx convex deploy` (set `CONVEX_DEPLOYMENT=prod:dynamic-jellyfish-88`), the test server with `fly deploy -c apps/runner/fly.toml --ha=false` from the repository root, and the website by pushing `main`. Backend first when both change.

## Next steps

Only the owner can do 1 to 5. Number 6 puts this branch online.

1. Make a Resend key that may only send from climbos.app, and save it as `RESEND_API_KEY` in the Convex project `climbos-cloud`. No email goes out without it, so nobody can sign in for the first time.
2. Sign in at climbos.app with the admin address, then save the Anthropic key in Admin, Claude and cost.
3. Put an Anthropic key in `apps/runner/.env.bench` for the practice bench. The owner approved up to $100.
4. Have the terms and privacy texts reviewed.
5. Before selling credit: a Polar organization for Space Cherries LLC. Ask Polar first whether AI credit and simulated visitors are allowed.
6. To put the platform online, with the owner's yes for each: a server for Twenty (proposed: one Fly machine, about $28 a month, see [docs/crm-hosting.md](docs/crm-hosting.md)), then the backend, then the website, then the CRM's address and key in Settings. On the server, raise Twenty's request limit and turn off its built-in workflow that makes a company from every new person's email address. How to run Twenty is in [apps/crm/README.md](apps/crm/README.md). [docs/deploy.md](docs/deploy.md) is about the old product; don't follow it.
   - `CAMPAIGN_MAIL_KEY`: a Resend key with full access, since it adds sending domains. `CAMPAIGN_WEBHOOK_SECRET` and Resend's webhook pointed at `<CONVEX_SITE_URL>/in/resend`, with Resend's own open and click tracking off. `CAMPAIGN_DAY_LIMIT` is optional.
   - API keys from Livoform, Meetrao and Influaincer, and the API for Involets.
   - The privacy policy has to name customer records, marketing email and visits first.
   - To confirm: admins may record that imported people agreed to email.
   - A plan still waiting: [docs/LOCAL-AI-PLAN.md](docs/LOCAL-AI-PLAN.md) (models on the Mac).
7. Email verification needs a server that may use port 25 and a MillionVerifier account. Steps in [apps/checker/README.md](apps/checker/README.md).
8. Remove the old settings from the Vercel project, the old folders and the empty Convex projects, if the owner agrees.
9. Settle the license: the repository says AGPL-3.0, the apps say "All rights reserved".
10. Renew both Developer ID certificates before 2027-02-01.

## Change log

- 2026-12-20: Measured Twenty under load and compared hosting. The proposal is in [docs/crm-hosting.md](docs/crm-hosting.md); nothing is created yet.
- 2026-12-20: Imported people can go into a segment from the import's result, and the assistant can do it too. "They replied" on a person's page stops their automations. The letter in an automation shows how its fields read. The developer documentation covers known visitors. Twenty's request limit is now recognized, so an import waits and goes on. The walkthrough covers two windows editing the same email and the same automation.
- 2026-12-20: The platform, on the branch `platform`: customers, import, segments, campaigns, automations, forms, meetings, social, invoices, visits, reports, a wider growth agent and assistant, and the same tools over MCP. One sidebar replaces the dropdown between tools.
- 2026-12-20: climbos.app went live with the new product, invite only. One Claude key with a monthly limit, a choice of who pays, and a model for each of eight jobs. The server's firewall was fixed on its first real run: it had blocked IPv6 neighbour discovery. Mac 1.6.0 (26) was published.
- 2026-12-20: Email verification, the second tool, with the dropdown that switches tools. It's in the app, the API, the chat apps, the docs and the privacy policy.
- 2026-12-20: The Mac app became a small WebKit shell around the web app. The native screens and the Swift engine are gone, about 10,500 lines. Tests on a Mac use the cloud's runner, packed into the app.
- 2026-12-20: Page maps, checked findings, ungraded measurements, a second fifty people, trial conditions, the Problems page with retests, and the practice bench.
- 2026-12-20: Quick checks, schedules, comparisons, questions to visitors, folders, languages, automatic top-up and Send the fix.
- 2026-12-20: Profile pictures for every visitor, in both apps and all reports. New charts on the report's first page. Models per job, for admins only. The Mac app became admin-only. New handoff.
- 2026-12-19: The web version: accounts with two-step sign-in, teams, credit, cloud tests, white label, API, remote MCP, Admin, and a new website. The Mac app signs in and syncs.
- 2026-12-19: WebGrade became climbOS 1.6.0, a native Swift app. The old leads and outreach app, its servers and its data were removed. Its code ends at the tag `mac-v1.5.14`.
