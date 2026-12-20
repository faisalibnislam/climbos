# climbOS handoff

The owner's own notes on climbOS: what it does, where everything is and what is left. Not for customers. After every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-12-20

## What climbOS is

climbOS is a set of tools that share one account, team and credit. A dropdown under the logo switches between them, and each has its own sidebar. There are two so far, and more are planned:

- **Website audit**, the first one, described next.
- **Email verification**, based on the owner's Mac app MailSure. See [Email verification](#email-verification).

For an audit you give climbOS a web address. It sends simulated visitors, each with their own age, job, patience and habits, through the real website in a real browser. Claude plays them: it sees screenshots, clicks, says what it thinks and leaves when it has had enough. climbOS also measures the site itself. Then you get a graded report that says what to fix first, with the evidence.

There are two apps on the same accounts and data:

- **The web app** at climbos.app is the product. Customers sign up there, buy credit and run tests in the cloud.
- **The Mac app** is for climbOS admins only. It shows the same web app in a window of its own and adds what a browser can't do: tests on the Mac itself, `localhost`, and a local MCP server. The website never mentions it.

climbOS belongs to Space Cherries LLC, not to Macloving or Airly Studio.

## Features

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

An admin is anyone whose address is in `STAFF_EMAILS`. Admin asks for a fresh authenticator code before it changes anything.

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
| `packages/email` | Reading, judging and explaining email addresses, and CSV | inside web, cloud and runner |
| `packages/engine` | The test engine, prompts, people, prices, scoring and the report | inside the three above |
| `apps/mac` | A small Swift shell around the web app. Read [apps/mac/CLAUDE.md](apps/mac/CLAUDE.md) | direct download, R2 |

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
| Try the Mac app on the local servers | see [apps/mac/README.md](apps/mac/README.md) |
| Measure the engine with the real Claude | put a key in `apps/runner/.env.bench`, then `pnpm --filter @climbos/runner bench play`. It stops at $100 in total |
| Make the example report again | `node --import tsx sample/make.ts` in `apps/runner` |

There is one engine, in TypeScript. Prompts, people and prices are in `packages/engine/shared/engine.json`.

## Current state

- All of this is on the local branch `cloud`. Nothing is pushed, and no cloud part is deployed. climbos.app still shows the old site.
- The only thing live is the avatar bucket, uploaded on 2026-12-20.
- The Mac app 1.6.0 (build 25) is not published. The update feed still serves 1.5.14. Publishing waits until sign-in works on climbos.app, because the app is empty without it.
- The practice bench is ready but hasn't run: it needs an Anthropic key. Until then nobody knows how many real problems the engine finds.
- Email verification is built and tested against stand-ins for Reacher and MillionVerifier. It has never asked a real mail server. MillionVerifier's documentation names only one of its result words for certain, so an unfamiliar word counts as Unknown. Check that with a real key before opening it.
- Not tried yet: a test on the real Claude, buying credit through Polar, a webhook to a real server, the server's firewall and Docker image, the update from 1.5.14 to 1.6.0, and the MCP servers inside Claude Desktop and ChatGPT.

## Next steps

Only the owner can do 1 to 6.

1. Put an Anthropic key in `apps/runner/.env.bench` for the bench. The owner approved up to $100.
2. Open a Polar organization for Space Cherries LLC. Ask Polar first whether AI credit and simulated visitors are allowed: its rules restrict some AI products and forbid "balances for customers".
3. Make an Anthropic key for production with a monthly limit.
4. Approve the monthly cost of Convex, Fly, Vercel and Resend. Then everything can be deployed and tried with the real Claude.
5. Have the terms and privacy texts reviewed.
6. For email verification: a server that may use port 25, probably with a SOCKS5 proxy, and a MillionVerifier account. Read its terms first: they must allow use inside a paid product. Steps in [apps/checker/README.md](apps/checker/README.md).
7. Publish Mac 1.6.0 with the owner's OK: `apps/mac/Scripts/release.sh --publish`, merge into `main`, tag `mac-v1.6.0`, push. Pushing `main` also puts the new website live, so the cloud must be up first.
8. Remove the old folders, if the owner agrees, and the empty Convex projects `hallowed-walrus-849` and `polite-cobra-661`.
9. Settle the license: the repository says AGPL-3.0, the apps say "All rights reserved".
10. Renew both Developer ID certificates before 2027-02-01.

## Change log

- 2026-12-20: Email verification, the second tool, with the dropdown that switches tools. It's in the app, the API, the chat apps, the docs and the privacy policy.
- 2026-12-20: The Mac app became a small WebKit shell around the web app. The native screens and the Swift engine are gone, about 10,500 lines. Tests on a Mac use the cloud's runner, packed into the app.
- 2026-12-20: Page maps, checked findings, ungraded measurements, a second fifty people, trial conditions, the Problems page with retests, and the practice bench.
- 2026-12-20: Quick checks, schedules, comparisons, questions to visitors, folders, languages, automatic top-up and Send the fix.
- 2026-12-20: Profile pictures for every visitor, in both apps and all reports. New charts on the report's first page. Models per job, for admins only. The Mac app became admin-only. New handoff.
- 2026-12-19: The web version: accounts with two-step sign-in, teams, credit, cloud tests, white label, API, remote MCP, Admin, and a new website. The Mac app signs in and syncs.
- 2026-12-19: WebGrade became climbOS 1.6.0, a native Swift app. The old leads and outreach app, its servers and its data were removed. Its code ends at the tag `mac-v1.5.14`.
