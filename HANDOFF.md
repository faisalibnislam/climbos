# climbOS handoff

The owner's own notes on climbOS: what it does, where everything is and what is left. Not for customers. After every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-12-23

## What climbOS is

climbOS tests websites with simulated visitors. It is the only thing it does: customer records, email marketing, automations and email verification were archived on 2026-12-20 (see [Archive](#archive)).

You give climbOS a web address. It sends simulated visitors, each with their own age, job, patience and habits, through the real website in a real browser. Claude plays them: it sees screenshots, clicks, says what it thinks and leaves when it has had enough. climbOS also measures the site itself. Then you get a graded report that says what to fix first, with the evidence.

There are two apps on the same accounts and data:

- **The web app** at climbos.app is the product. Customers sign up there, buy credit and run tests in the cloud.
- **The Mac app** is for climbOS admins only. It shows the same web app in a window of its own and adds what a browser can't do: tests on the Mac itself, `localhost`, and a local MCP server. The website never mentions it.

climbOS belongs to Space Cherries LLC, not to Macloving or Airly Studio.

## Features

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

**Email tests**

- Newsletter and cold email tests. Give climbOS the email as an .eml or .html file, pasted text or HTML, or a "view in browser" link. People read it in an unbranded inbox with 8 other made-up emails. climbOS counts who opened it, replied, marked it spam, deleted it, unsubscribed and clicked each link.
- Sending checks: SPF, DKIM, DMARC and MX. Content checks: subject, spam words, links, unsubscribe, address and tracking.
- The email's HTML is cleaned before people see it. It sits in a box the scene owns, so the email can't cover the inbox controls, and scenes are served with a policy that blocks the page's own scripts, plug-ins and base links.
- *Confirm findings*: a second group of 3 people checks what the first group found ("seen twice"). Findings get tags, the cost is shown, and This Mac needs `confirm: true` from the Mac app.
- *Fix and test again*: climbOS writes two new subject lines and tests up to three versions with the same readers and the same inbox. Each side's limit is the larger of its share of the original limit and its estimate × 1.25. The total is shown first.
- 8 templates for newsletters and cold emails.
- The built-in people have work and media profiles, so email tests can use them.

**Search ad tests**

- Type the search term, 3 to 15 headlines, 2 to 4 descriptions, the address and optional links. People meet the ad on an unbranded results page with three rival ads and eight other results. Claude writes those once per test in one small paid call; a built-in page takes over if that fails and for every chat-app test.
- Each person sees three headlines (two on a phone) and the ad in first, second or third place, spread evenly. They aren't told an ad is being tested until the visit is over.
- The report counts clicks on the ad, on rivals and on other results, and shows how each headline did. People who never noticed the ad don't count toward clarity or trust. With too few of them there is no grade, and the report says so first.
- 19 free checks on lengths, repeats, policy words and the landing page.
- *Then test the landing page*: the people who clicked go on to the page the ad opens, knowing the words they clicked on. One page shows the whole journey. It runs on climbOS servers only.
- *Fix and test again*: two new sets of headlines, tested against the original with the same people, rivals and places. Clicks decide, and a small gap is called too close.
- 4 templates.

**Social ads, posts, banners, profiles and prototypes**

- *Social ad* and *social post*: people scroll an unbranded feed (photo, video, work, short text or general) and meet yours among made-up posts from other people and businesses, which answer every tap the same way. Pictures, up to 10 of them side by side, or a video of up to 60 seconds. A video is read as still pictures with its captions. The test server writes out what is said in it, for viewers who turn the sound on. The other posts show photographs.
- The report counts who noticed it, opened the text, liked, commented, shared, hid it or tapped through, and shows the comments they wrote.
- *Banners*: up to 5 standard sizes on a made-up article, beside other ads. Each size is counted out of the people who could see it.
- *Profile*: the page, its description, link and posts. *Prototype*: 2 to 30 screens, a PDF, or a design tool's public share link. Visitors never sign in, comment or ask for access; a link that needs it stops before anyone is paid for.
- Free checks for each type on lengths, sizes, hashtags, claims and readability.
- Several versions at once, up to three. The same people meet each version in the same place, and what they did decides. A small gap is called too close.
- *Fix and test again* writes two new texts for a post or an ad.

**Panels**

- A website can have one panel: the same people come back to later tests and remember the earlier ones in a line each. *Since last time* shows what changed for each person. A test with a trial condition isn't compared.

**Real results**

- After a test, type in what really happened: open, reply, click-through or conversion rate, or which version won. climbOS shows what its simulated people did beside it, and how often both pointed the same way, per type of test, from 5 results. It never calls this a forecast. Tests finished before 2026-12-22 have no stored share. Landing pages tested after an ad aren't counted.

**More types of test (phase 6)**

- *Email sequence*: 3 to 7 emails as .eml or .html files, one day at a time in the same inbox. Each person stops getting them once they unsubscribe. The report has a row per email: shown, opened, left the list. A person can take 63 steps in all.
- *Product email*: a welcome, receipt, password reset, trial ending, shipping or other email. People are told what they just did, unless you choose "Something else".
- *Video title and thumbnail* and *App listing*: yours among made-up neighbors on a video screen or in an app store. A listing can be read from its store page. The neighbors have drawn pictures, so yours is the only real one; the report says this makes opening look better than it would be.
- *AI answer*: each buyer asks Claude a question of their own, with web search. The report counts who was named and who was named first, among your brand and the competitors you list. The brand's name is never part of the question. A failed answer is asked once more, then that person is left out.
- *Brand voice*: at least two pieces of your writing, read side by side. The report says which one sounded least like the rest, and finds the words you never use. Readers aren't told that voice is being compared.
- *Support replies*: customers read the reply to a question like theirs. Names, numbers and addresses are taken out before anyone reads them.
- *Whole campaign*: the same people from the ad to its page to the emails. Only those who click see the page, and only those who sign up get the emails. One page shows where people were lost.
- *This page is a translation*: read by people whose first language it is, who quote lines that sound translated.
- *Watch a competitor* (Schedules): one small test of their public site each month. climbOS follows the site's rules for automated visitors, leaves if it is refused, sends nothing to the site and keeps its problems out of your own lists.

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
- The public site: home, what you can test (an overview and five pages), who it’s for (three pages), how it works, the people, pricing, questions, about, four guides, the example report at `/sample`, API docs, terms and privacy.

### Only in the Mac app

- "Runs on: This Mac" in New test. The Mac plays the visitors with the same runner and browser as the cloud, so `localhost` and private addresses work. If the Mac sleeps or the app quits, the test waits and can go on.
- Sign-ins to websites, made in a window on the Mac and kept only in its keychain.
- Local MCP: a chat app on this Mac (Claude Desktop, ChatGPT, Claude Code) does climbOS's AI work on the person's own plan, with no credit and no API cost. It plays whole tests (up to 50 visitors per group, audience tests too, one visitor at a time) and does the jobs too: Create visitors, Ask a visitor, Ask everyone, matching audiences and the assistant (search runs on the backend but has no button yet). Start it in the chat app ("test example.com") or in climbOS with "AI: <chat app>", then paste the one line climbOS shows. The chat app picks work up with `next_job` and answers with `submit_job`; every answer is checked against the same schema as the API path and a wrong one is refused with a reason it can fix. If the chat app stops, the test or job waits ("Waiting for Claude Desktop") and never switches to the paid API. Spending shows each job at $0 "On <chat app>"; reports say "Made with <chat app>" (not in branded output). Settings > API and apps connects Claude Desktop, Claude Code and ChatGPT (through Codex's `~/.codex/config.toml`) in one click, including each Claude profile under `~/Library/Application Support/ClaudeProfiles`, always as `climbos-local` so it isn't confused with the climbos.app connector. It shows which chat app called last and when, and Test connection checks the helper, this copy of climbOS, the account switches and a real `check_connection` call from the chat app, with no test and no credit. A chat test's page says whether the chat app is calling, what it is answering and since when; after 45 seconds without a call it says the chat app isn't connected and how to fix it. On by default only for the platform owner and their teams; Admin turns it on per team or person. Nothing of it shows in a browser.
- Mac app access: staff always; others only when Admin turns on the Mac app for their team or for them. Signing in to the Mac app checks it.
- Menus and shortcuts, a notice when a test is done, and automatic updates.
- It needs the internet. Reports are no longer copied to the Mac.

### Only for climbOS admins

An admin is anyone whose address is in `STAFF_EMAILS` on the production Convex deployment. Admin asks for a fresh authenticator code before it changes anything. It is its own console at `/app/admin`: always dark, whatever the person's theme, with its own top bar instead of the app's sidebar, and a Back to climbOS button. It has three tabs.

**Teams and people**
- Search, suspend, reset someone's authenticator app, give credit or take it back with a reason.
- Choose who pays, for a team or a person: credit, or climbOS. A team's own key comes first, then climbOS, then credit.
- Extras, off at first: an own Anthropic key with a choice of models, and Send the fix.
- Mac app (team menu > Mac app and chat apps): switches for the Mac app and local MCP per team, and per person (On, Off or the team setting). Turning the Mac app off for someone signs out their Mac app.

**Invites**
- Invite anyone by email, to a team that exists (as a member or admin) or to a new team made for them. They own a new team once they join, and the admin who made it leaves it. Optional starting credit, up to $1,000.
- Open invitations across all teams, with Send again (restarts the 14 days) and Cancel. Team admins can still invite from their own team's settings.

**Claude and cost**
- One Anthropic key plays every test. It is checked with Anthropic, kept encrypted and shown only by its last characters.
- A monthly limit, $100 at first, counted in UTC. At the limit new tests are refused and running ones pause.
- A model for each of eight jobs: create visitors, read the website, reasons to visit, play the visitors, write the report, check the findings, answer as a visitor, translate. Three presets set all of them: Lowest cost, Balanced and Recommended.
- What each job cost in the last 30 days, and an estimate per test. Admins see the real Anthropic cost on every test; everyone else sees credit.

## User hierarchy

climbOS itself:

| | Platform owner | climbOS staff |
|---|---|---|
| Anthropic key, monthly limit, models and prices, live view, who pays, extras like own key | yes | sees, can't change |
| Give or take credit | up to $1,000 at once | up to $100 at once (`STAFF_GRANT_MOST`) |
| Invite, reset authenticators, suspend or restore people | yes | yes, but not the platform owner's account |
| Delete any team | yes | |
| Open a team's reports | only as a member of it | only as a member of it |
| Who is staff | sets `STAFF_EMAILS` | |

The platform owner is the address in `OWNER_EMAILS` (comma separated), or the first address in `STAFF_EMAILS` when `OWNER_EMAILS` isn't set. Code: `isPlatformOwner` and `platformOwner()` in `apps/cloud/convex/access.ts`.

In a team:

| | Viewer | Member | Admin | Owner |
|---|---|---|---|---|
| Read and share reports, export, change own picture | yes | yes | yes | yes |
| Start tests, quick checks, comparisons, schedules, retests; create visitors; ask visitors; translate; assistant (spends credit) | | yes | yes | yes |
| Invite and remove people, roles below admin, branding, connections, API keys, anyone's picture, let a test spend past its limit | | | yes | yes |
| Make or change admins, buy credit, automatic top-up, hand over, delete the team | | | | yes |

The backend enforces all of it: `member()` turns viewers away unless a function passes `"viewer"`, and `caller()` lets viewers read but not write. Profile pictures are 256-pixel WebP squares in Convex storage (`users.picture`), served by `/api/pictures/<user>` only to teammates and staff.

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
- No automatic test calls the real Claude or a real mail server.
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
| `packages/engine` | The test engine, prompts, people, prices, scoring and the report | inside the three above |
| `apps/mac` | A small Swift shell around the web app. Read [apps/mac/CLAUDE.md](apps/mac/CLAUDE.md) | direct download, R2 |

- [docs/cloud-plan.md](docs/cloud-plan.md): how the cloud parts work, and why.
- [docs/audit-plan.md](docs/audit-plan.md): the research behind the newer report parts, and what was built.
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
| Draw the site’s hillsides and the pictures in the emails again | `node --import tsx sample/terraces.ts` in `apps/runner` |
| Make the site’s share pictures again | start the website, then `node --import tsx sample/og-pages.ts <its address>` in `apps/runner` |

There is one engine, in TypeScript. Prompts, people and prices are in `packages/engine/shared/engine.json`.

## Current state

- Live since 2026-12-23 at d52bd497 (website only; to go back, redeploy 63a86c00): the function-first step for every page (see the change log) and the six fixes from the walk through the live app. After the deploy: Home, a real report, a website, People and New test opened signed in, without errors; public pages, sign-in redirects and the error log are clean.
- Live since 2026-12-23 at 63a86c00 (Convex, then the website; to go back, redeploy 7dbefac1): the Hillside redesign of the app, web and Mac alike. Design and its ease-of-use rules: `docs/hillside/design.md`. The sidebar stays, with New test and the open problems in it (`screens/shell.tsx`, `sidebar-projects.tsx`), and the app opens on the websites (`screens/websites-hill.tsx`, since replaced by `home.tsx`), New test is three steps at `/app/new` (old `/app?…` links redirect), and running tests, results, one step (`?at=0` to `5`) and a website's grades stand on a hill (`ui/hill.tsx`, `lib/climb.ts`, `lib/website-hill.ts`). Shared links, PDFs and exports are unchanged. The Mac app needed no new version; it shows the website. Checked: all web and cloud tests, a production build in WebKit (`scripts/web-check.mjs`), axe in light and dark at 1440 and 390 px. After the deploy: public pages, sign-in redirects and the error log are clean. Not checked: a signed-in page on the live site, a real test with real credit, the installed Mac app, a real iPhone, VoiceOver.
- Mac 1.7.6 (build 35) is published since 2026-12-23, tag `mac-v1.7.6`. It carries the audit’s test fixes, the guard’s words in all 28 languages and the feed photographs. Checked: the full pre-release check, notarization, the live download and its update signature. Not tried: updating an installed 1.7.5 by itself, and a real test in 1.7.6.
- Live since 2026-12-23 at 48f6b753 (Convex, then the website; Fly didn’t change, because the website draws the PDFs’ pages itself): the hillside sign-in page, invitation requests, the redesigned report, and the blog with its resources. A real invitation request came through: stored, emailed to the owner and shown in Admin → Invites. Not tried live: opening a real report in the app after the deploy.
- Invitation requests: the form (`apps/web/src/site/request.tsx`, and the "invite" step of `/sign-in?new=1`) writes to the `requests` table (`apps/cloud/convex/requests.ts`). The platform owner gets an email five minutes later, and Admin → Invites lists them. Inviting someone removes their request; the rest go after a year.
- Reports (`packages/engine/src/look.ts` and `report.ts`): one look for the app, client links, saved files and the website’s example. The hillside, its grain and the contents that follow the reader are plain SVG and CSS, because shared reports run no scripts. A team’s color recolors the hillside. `/sample` is a page of the site now; `apps/runner/sample/make.ts` writes its data to `apps/web/src/site/sample-report.json`.
- Blog: posts are Markdown in `apps/web/content/blog`, planned in `docs/blog/plan.md` and written to `docs/blog/brief.md`. After an edit run `node apps/web/content/check.mjs` and `node apps/web/content/build.mjs` (a test fails without it). Pictures: `apps/runner/sample/covers.ts` puts an object from `sample/objects` on a hillside per post. Comparisons, checklists and the glossary are in `apps/web/content` too; the free tools’ sums are in `apps/web/src/site/blog/sums.ts`.
- The audit, the usability changes and the emails about tests are live since 2026-12-23 at a5603907: Convex, then Fly (version 19 or later, all three self-checks passed on the server), then the website. What was found is in [docs/audit-2026-12-23.md](docs/audit-2026-12-23.md) and [docs/ux-report-2026-12-23.md](docs/ux-report-2026-12-23.md). The main flows were tried in a browser with a stand-in for Claude. Not tried yet: a test on the real Claude, a real email about a finished test, and signing in on the live site after the deploy. To go back: the website to 74e1a630, Fly to version 18; leave Convex, its older schema refuses `runs.told` and `users.readyOff` once they are used.
- Live since 2026-12-23 at 997f7b34 (Convex and the website; Fly didn’t change): the new public site, the designed emails, and open sign-up behind a switch in Admin, which is off. With the switch off the site says "invite only" and leads to the example report; with it on it says "Sign up". The site looks at the switch every five minutes.
- Live since 2026-12-23 at 3d23897b (Convex and the website; Fly didn’t change): the new public site, the designed emails, and open sign-up behind a switch in Admin, which is off. With the switch off the site says "invite only" and leads to the example report; with it on it says "Sign up". The site looks at the switch every five minutes.
- The site’s pages are listed once, in `apps/web/src/site/pages.ts`: menus, footer, titles, sitemap and share pictures all follow it. The site has no screenshots: every screen is coded in `apps/web/src/site/mock` (the made-up shop, inbox, feed and so on, sized in the unit `--u`), and the home page’s sections are in `apps/web/src/site/home`. Its look is the app’s own (12 px panels, 8 px buttons, soft lines and shadows) on grainy, terraced hillsides built from the rounded steps in the logo. `apps/runner/sample/terraces.ts` draws every hillside, the grain and the strips in the emails; the home page’s hillside and where each visitor stands on it are in `apps/web/src/site/home/climb.ts`. The menus’ drawings are in `apps/web/src/site/mini.tsx`. Product photos and the four guide pictures were made with ChatGPT and are in `apps/web/public/site/pictures`. What moves is in `home/home.css` (everything tied to the scroll is CSS scroll timelines, so browsers without them simply show it still), `home/hero.tsx` (the visitors’ climb and the leaning hills) and `home/play.tsx` (the lens, the last button, the price picker). Nothing moves by itself with reduced motion on. Don’t bring back ink grids, circles in a bar, triangles, hard shadows or cut-out people: those are Jasper’s. `apps/web/src/site/site.test.ts` checks lengths, links, forbidden words and that the list of tests matches the app’s.
- Every email has a design since 2026-12-23 (`apps/cloud/convex/letters.ts`), live since the same day. The words and the plain-text versions didn’t change. Reports for an agency’s clients carry the agency’s name and color and never ours. The strips of shapes come from climbos.app/email.
- climbos.app is live since 2026-12-20, invite only. People join with an invitation, then use a password and an authenticator app. A forgotten password is reset by email. Only climbOS admins make teams. Prices are shown, but nothing can be bought.
- Where it runs: the website on Vercel (project `climbos`, deployed by every push to `main`), the backend on Convex (project `climbos-cloud`, deployment `dynamic-jellyfish-88`), the test server on Fly (`climbos-runner`, one machine in `iad`, off while there is nothing to do, so "stopped" there is normal).
- Production secrets are in `.env.production.local` in `apps/cloud` and `apps/runner`, ignored by git. Keep a copy of `SEAL_KEY` somewhere safe: without it nobody can sign in again.
- Everyone has an assistant: a button at the bottom right of every app page opens a chat. It runs on Claude Haiku, on the team's credit (a cent or so a message). It reads tests, groups, folders and problems, opens pages and makes folders by itself; starting a test, writing visitors, asking a visitor, retesting, sharing, deleting and inviting show a card to approve first. It asks short questions with clickable answers when something is unclear. Chats are kept per person and team, 50 at most, and go when the person leaves the team. Code: `apps/web/src/server/assistant.ts`, `apps/web/src/screens/assistant.tsx`, `apps/cloud/convex/chats.ts`.
- Visitor groups can be made, renamed, described (200 characters, or written by Claude) and switched on the Visitors page. Fourteen built-in groups: Everyday people, Everyday people 2, and twelve groups of Americans (`packages/engine/shared/us.json`, 4 of 50, 4 of 20, 4 of 10).
- The Mac app 1.6.2 (build 28) is published on the update feed (since 2026-12-21; Google sign-in, with 1.6.1's crash on closing the Google window fixed), and every installed copy updates itself. It is for admins only and never mentioned on the website.
- Phase 1 of the test types (page, PDF and picture tests, better people) is live since 2026-12-21: Convex production, the Fly runner and Vercel at 32088d2a. Mac 1.7.1 (build 30) is built and published.
- Phase 1.5 (improvements) is live. Mac 1.7.2 (build 31) is published.
- Phase 2 (email tests) went live on 2026-12-22. Convex `dynamic-jellyfish-88` is deployed at 6e8ebd4b. The Fly runner is deployed and healthy; its image now includes `packages/email`. Vercel is deployed from `main` at 6e8ebd4b. Mac 1.7.3 (build 32) is being released; it plays email tests and the second group. Not tried yet: a real paid email test in production. The plan's by-hand step was skipped, so the owner can try one with their own newsletter.
- Phase 3 (search ads, ad to landing page, real results) went live on 2026-12-22 from `main` at 41f27f08, after the full check passed. Not tried yet: a real paid search ad test.
- Phases 4 (social ads, posts, banners, profiles, design prototypes, panels) and 5 (decks, proposals, one-pagers, press releases, job posts, groups from real traffic, screen reader people, the accessibility report) went live on 2026-12-22: Convex at b8be4989, Vercel from `main` at 8fbe67e1. Each test's report now has a row of its own; `npx convex run reportCheck:all` found every report intact. How to go back: [docs/ops/phase-5-reports.md](docs/ops/phase-5-reports.md). Not tried yet: a real upload on the live site, slides saved by PowerPoint itself, a real traffic file, a real paid test of these types.
- The guard that stops visitors from ordering got three rounds of fixes with phases 4 and 5. The Fly runner has all three.
- Phase 6 (email sequences, product emails, videos, app listings, AI answers, brand voice, support replies, whole campaigns, competitor watch, translated pages) went live on 2026-12-22. How to go back: [docs/ops/phase-6-more.md](docs/ops/phase-6-more.md). Not tried yet: a real paid test of these types, web search for AI answers, a real store page.
- Phase 7 (connecting Gmail, Google Ads and Meta, read only) went live on 2026-12-22, switched off: no keys are in the cloud, so teams see nothing of it. Admin → Connections says which keys are missing. The owner's steps are in [docs/ops/connections.md](docs/ops/connections.md), deploying and going back in [docs/ops/phase-7-connections.md](docs/ops/phase-7-connections.md). Not tried yet: a real Google or Meta account.
- Mac 1.7.5 (build 34) was published on 2026-12-22. It carries phases 6 and 7. Its window for connecting an account was tried on a real screen with pretend accounts: allowing and cancelling both work. Closing the window by hand and a second click while it is open are covered by tests only.
- Error tracking (Sentry) and a staging copy are built but off until the owner approves them. The owner's steps are in [docs/ops/sentry-and-staging.md](docs/ops/sentry-and-staging.md); the plan is [docs/superpowers/plans/2026-12-21-test-types-1b-improvements.md](docs/superpowers/plans/2026-12-21-test-types-1b-improvements.md).
- The Convex project `climbos` holds an older product's data. Nothing here uses it.
- The version with website testing only went live on 2026-12-20: backend, test server and website. All tests, the browser walkthrough (26 steps) and the production build passed first. The live pages answer, and nobody has signed in yet.
- Not tried yet: a test on the real Claude, emails from production, a webhook to a real server, the update from 1.5.14 to 1.6.0, and the MCP servers inside Claude Desktop and ChatGPT.
- Local MCP fix (branch `fix-mcp`, 2026-12-21, not released): the owner's first chat test never moved because the Claude Code they used only had the climbos.app connector, named `climbos`, which has no `next_job`. The fix needs a Mac release (1.7.1) and a website deploy; nothing in Convex changed. After the release, Settings > API and apps > Connect, restart the chat app, then Test connection. See `fix-mcp-report.md` next to the worktree for what Connect writes on the owner's Mac.

Deploy the backend with `npx convex deploy` (set `CONVEX_DEPLOYMENT=prod:dynamic-jellyfish-88`), the test server with `fly deploy -c apps/runner/fly.toml --ha=false` from the repository root, and the website by pushing `main`. Backend first when both change.

## Archive

Taken out on 2026-12-20 so that climbOS launches with website testing only. All of it is in the private GitHub repository and none of it runs anywhere.

| What | Where |
|---|---|
| The platform: customers, import, campaigns, automations, forms, meetings, social, invoices, real visits, growth agent, assistant | branch `archive/platform`. Its own HANDOFF.md says how to start it |
| A first draft of the assistant and growth agent | branch `archive/assistant-draft` |
| Email verification | tag `archive-email-verification`, also part of `archive/platform` |
| The leads and outreach app, its relay server and its documents | tag `mac-v1.5.14` |

To bring email verification back, revert the commit that removed it.

## Next steps

From the audit of 2026-12-23:
- Run one small test on the live site and check that its email arrives and looks right in Gmail and Outlook.
- Before open sign-up: choose a bot check. Limits for each network and day are in place, but nothing tells a person from a script.
- Speed: a first visit still downloads about 500 KB of compressed code, mostly the built-in people and faces in the engine. Turning on Sentry as it is would add about 160 KB.
- Work out New test's estimate on the server, so model names and Anthropic's prices leave the browser's code. No screen shows them today.
- The public homepage is sent uncached (`x-vercel-cache: MISS`).
- The guard's words in languages other than English weren't checked by native speakers.

Before opening sign-up to everyone (each needs the owner):
- climbos.app has no mail server (no MX record), so mail to hello@, legal@ and privacy@climbos.app can’t arrive. The site shows these addresses.
- Have the terms and privacy texts reviewed, and set up Polar. Without credit on sale, someone who signs up can’t run a test unless an admin gives them credit.

Test types (spec: [docs/superpowers/specs/2026-12-21-more-test-types-design.md](docs/superpowers/specs/2026-12-21-more-test-types-design.md)):
- Phases 1 to 7 are live. To use phase 7, the owner makes the Google and Meta apps and puts their keys in the cloud ([docs/ops/connections.md](docs/ops/connections.md)). Before Meta is switched on for others, check that a visitor's post on a Page isn't listed.
- Try with the real Claude: an AI answer test of 3 people on the owner's own brand. If it ends with `SEARCH_OFF`, turn on web search in the Claude Console. Then a listing read from a real store page.
- Guard, on purpose: "Submit your order number" stays stopped on a clickable div, since the same words could send a cancellation or a return.
- The runner image has not been built with Docker (not installed on the build Mac). Fly built it fine, but a local build is still worth doing once.

Known small issues (none block use; most were fixed 2026-12-22, see the change log):
- Email checks: empty `a`, `mx` and `exists` lookups in SPF aren't counted as empty, since they are never resolved.
- Starting from a link: a DNS lookup itself can't be cancelled, but a stopped start no longer waits for it.
- Search ads: the built-in results page is in English only (the report says so); the other businesses' names and addresses were not checked against real ones.
- Speech in a video is written out only on the test server, not when a Mac plays the test. Whisper's small model mishears a word now and then ("tap" as "tab"); the team can type the words instead. The video shelf of a YouTube test still shows drawings as its other thumbnails.
- Phase 6: a link first opened with a day's ninth step isn't counted (`packages/engine/src/visitor.ts`, `more.ts`, `inboxActs` in `inbox.ts`). The writing call before an unplayed test is refunded only when it is certain which test it was for; a start that sent the call's id would settle it.
- Files left behind: `assets.sweepFiles` looks each day at files that turned a week old in the last seven days. Older ones need one run by hand with `{from: 0}`; it deletes for good, so ask the owner first.
- Phase 7: names in the Google and Meta consoles marked "not confirmed" in the guide weren't seen; whether a new Meta app accepts the scopes without `config_id`, and Google Ads works without a developer token, shows only on a real try. If the first live Meta import answers 400, remove `creative.thumbnail_width(1080)` and its height from the request first. Two refused actions at the same moment can each renew the access; both work, and a lock would be riskier. Words for leaving a newsletter in other languages weren't checked by native speakers.
- Ask the owner before creating the Sentry account or the staging projects.

Owner decisions of 2026-12-21, in build order:
1. **Live test screen.** Full width, header lined up with the content. A large stage follows one active visitor: latest screenshot, an animated pointer and click ripple at the click point, every thought in full, and a step feed. A roster of all visitors' avatars and statuses sits beside it; click one to watch them, otherwise it moves to the next active visitor. Extras: live counters (pages, clicks, left, still going), first impressions so far, and a timeline of the test's phases with a time estimate. An Admin setting turns the detailed view on for everyone, only climbOS staff, or nobody (others get the simple grid).
2. **Projects.** A project is one website. The sidebar lists projects with the site's favicon, plus a small grade badge (a spinner ring while it runs; the first letter if there's no favicon). Sort (latest, name, grade, most problems), pin, drag to reorder, group into collapsible folders, archive. A Projects page with a card or table per site: favicon, latest grade and trend, open problems, last tested, next schedule; search, filters and bulk move/archive/delete.
3. **Smart search.** Claude Haiku (not Gemini) turns a question such as "sites that failed Technical" into filters and terms. Convex search and filters find candidates across reports, findings, visitors' visits and technical checks; Haiku ranks the best. Charged as credit, shown in Spending as "Searched: …". Every result links to the exact report, finding or visitor.
4. **Profile pictures.** Built 2026-12-21, live. Anyone uploads their own picture (Settings > Account); a team's Owner and Admins can upload or change any member's picture (Settings > Team). Shown wherever a person appears: sidebar, Spending, team list, assistant.
5. **User hierarchy.** Built 2026-12-21, live (see [User hierarchy](#user-hierarchy)). Platform owner (only the product owner: keys, limits, prices, who is staff) above climbOS staff (support work only). Teams: Owner (buys credit, hands over, deletes) > Admin (members, roles below Admin, branding, pictures, approves spending; spends but never buys) > Member > Viewer (new, read-only: sees and shares reports). Staff open a team's reports only when the team invites them.
6. **Comments on reports.** Built 2026-12-21, live. Threads on each finding, on a visitor's step (a point in the replay or screenshot), one general thread per report, and on any highlighted text. @mentions (email + bell), resolve/reopen, assign to a teammate with done/not done, and a bell in the sidebar for replies and mentions. Everyone in the team comments, Viewers too.

7. **Several audiences per website.** Built 2026-12-21, live (see the change log). Not yet tried with finished tests in a browser.
8. **Technical, sharing and alerts (roadmap Part 2).** Built 2026-12-21 on branch `roadmap/tech`, live (see the change log). Needs the backend, then the test server on Fly, then the website. Not yet tried in a browser against a real backend.

Only the owner can do 1 to 4. The Resend key is in place since 2026-12-21.

1. Sign in at climbos.app with the admin address, then save the Anthropic key in Admin, Claude and cost. The owner will try the first real test on the live site later; there is no separate trial run first.
2. Put an Anthropic key in `apps/runner/.env.bench` for the practice bench. The owner approved up to $100.
3. Have the terms and privacy texts reviewed.
4. Before selling credit: a Polar organization for Space Cherries LLC. Ask Polar first whether AI credit and simulated visitors are allowed.
5. A plan waiting for the owner: [docs/LOCAL-AI-PLAN.md](docs/LOCAL-AI-PLAN.md) (models on the Mac).
6. Settle the license: the repository says AGPL-3.0, the apps say "All rights reserved".
7. Renew both Developer ID certificates before 2027-02-01.

## Change log

- 2026-12-23: Function first on the other pages (live at d52bd497). A report opens with its grade, headline and three fixes to copy (`ResultTop`), then a hill with three steps by how visits ended (`ResultHill`, `ledges` in `lib/climb.ts`). A website’s page has one row with grade and change (`website-top.tsx`), then its problems with the same buttons as Home (`problem-item.tsx`). People and New test have plain headers. Report addresses `?at=3` to `5` now open the whole report. Checked: 1,610 web tests, production build in WebKit, axe in light and dark at 1440 and 390 px. Not checked: the installed Mac app, a real iPhone, VoiceOver.
- 2026-12-23: New Home, “What needs you” (live at d52bd497): stuck and running tests, dropped grades and the worst open problems, five at most, with Copy the fix, Mark as fixed and Undo on the page (`screens/home.tsx`, rules in `lib/needs.ts`). Home and Websites are separate rows in the sidebar. The hill there is a strip of about 110 px instead of 65% of the page. Plan and what comes next: `docs/hillside/function-first.md`.
- 2026-12-23: The app moved onto the hillside (branch `hillside`): New test in three steps, live climb, result with people to pick, one step up close, who got further after a fix, grades as steps, People and Problems reordered around one next step. Text and controls are one size larger in the app; the site keeps its sizes.
- 2026-12-23: Fixed on the same branch: opening New test from a link (`?watch`, `?repeat`, `?versions`) kept that link's choices in the server's shared draft, so they could show up in someone else's first page.
- 2026-12-23: Mac 1.7.6 (build 35) published, tag `mac-v1.7.6`. No Swift code changed; the packed test helper is new. `codesign --verify --strict` complains about Finder information on the app inside the disk image, as it did for 1.7.5: dmgbuild hides the “.app” ending. macOS accepts it.
- 2026-12-23: A blog with 50 posts, six checklists, four free tools, a glossary of 42 terms and five comparisons, under Resources in the menu and the footer. Every quoted number was looked up again at its source by a script, and by hand where a source blocked it.
- 2026-12-23: Reports open with a hillside where each visitor stands as far as they got, have contents that follow the reader, and use cards throughout. The example report has the site’s menu and footer. The tests that pin a report’s exact bytes were pinned again on purpose.
- 2026-12-23: People can request an invitation on the site and the sign-in page. Admin → Invites shows the requests, and the platform owner gets an email.
- 2026-12-23: The sign-in page has a hillside on the left that whoever signs in climbs, step by step.
- 2026-12-23: An email when a test is ready, or paused and needs someone (live the same day). `apps/cloud/convex/ready.ts`, called where a test's status changes in `runs.ts`.
  - It goes to the person who started the test, with the grade, the headline and a link. A comparison, an ad with its page, a campaign or a test with several audiences sends one email, once every part has ended.
  - A pause is told when the reason is the spending limit, credit, climbOS's monthly limit or a busy Claude, never when a person paused it.
  - Nobody gets one who left the team, is suspended or switched it off (Settings > Account > Emails, "Your tests", on at first: `users.readyOff`). `runs.told` keeps it to one.
  - Scheduled tests send no "ready" email, since they repeat; they still write when the grade falls, and now when they pause. Watches keep their own notes. A test that fails or is stopped sends nothing.
  - An email reads at most 300 KB of tests, counted in what a claim may read. A comparison on a Mac that went away for a day sends nothing.
- 2026-12-23: Audit, usability and speed, live the same day. The full list with commits is in docs/audit-2026-12-23.md.
  - Guard (`packages/engine/shared/engine.json`, `apps/runner/src/browser.ts`): it knows paying, ordering, sending, account and delete words in all 28 languages visitors speak (a test fails when a language is added without words). For 5 seconds after a signed-in press, a POST sent by script is held back unless it clearly is a search, filter, login, basket or read.
  - Runner: "Finish now" survives a restart (`ending` in the test's body). A busy Claude is retried for 4 minutes, then the test pauses with `BUSY_PAUSE` as its stage and the page says so. Unreadable answers are asked again. Dead browsers are replaced in tests, PDF export and sign-in windows. Requests together may hold 200 MB, a test's pictures 40 MB.
  - Cloud: large teams and many large schedules are handled in turns under Convex's read limit; staff access ends as soon as an address leaves `STAFF_EMAILS`; proposals run once; a member's connected app can't delete others' tests; limits for new accounts (10 invitations a day, 20 sign-ups a day for each network); top-up ends when a team changes hands. `schedules.list` returns `most`.
  - Web: New test asks for the test type and the address first, and the rest is under "More options" (address box at 353 px instead of 1,130 on a desktop). The email box on sign-in keeps the cursor. Lists refresh every 6 s while a test runs or waits, otherwise every 30 s. Contrast, headings, keyboard use and wording were fixed across the app.
  - `ws` and `hono` updated; `pnpm audit` reports nothing.
- 2026-12-23: The six test tiles on the home page and /test play by themselves until somebody picks one. Every button on the public site shares one style (`btn` in `apps/web/src/site/look.ts`: 15 px, 44 px high).
- 2026-12-23: The top of the home page is about 35% shorter (text beside the hillside), the navigation bar hangs from the top of the window, labels on the hillside have solid chips, the grain is softer behind text, and the site’s copy went through the humanizer. Terms and privacy were left as they are.
- 2026-12-23: The home page moves and answers: visitors climb the hillside and stop where they gave up, hills move in depth, a lens compares what you see with what somebody else sees, the last button can be pressed, and the price picker brings people up the hill. 60 frames a second in Chrome and WebKit, also on a phone slowed down four times.
- 2026-12-23: The site’s and emails’ graphics are our own now: grainy terraces from the logo, the app’s corners, buttons and lines, a floating navigation bar with illustrated mega menus, and a home page hillside where each visitor stands on the step they gave up on.
- 2026-12-23: The public site has a new look, live the same day: custom-coded screens in place of every screenshot, a logo and product photos for the made-up shop, a new home page, new share pictures and a rebuilt example report. All of climbOS’s emails are designed. Checked: links, phone and desktop layout, axe on every page, production build, all emails at both widths. Not checked: the emails in real mail apps such as Outlook and Gmail.
- 2026-12-23: The public site is new (branch `marketing-site`, not live). Twenty-three pages, each with its own title, description, share picture and facts for search engines. The pictures are screens climbOS draws for its visitors, with their words pinned to the exact spot (`apps/runner/sample/scenes.ts`, `apps/web/src/site/thoughts.tsx`); the shop and the words are made up, and the page says so. Buttons follow the sign-up switch (`models.setSignUp`, `auth.openings`). Checked in both states: links, phone and desktop layout, axe on every page, production build.
- 2026-12-22: Feed photographs and speech in videos (commit 14a1ecf3). The 96 made-up posts of a social test show 69 photographs made with ChatGPT (`packages/scenes/photos`, `apps/runner/src/photos.ts`) in place of drawings, which stay as the fallback. The test server writes out what is said in an uploaded video with whisper.cpp 1.9.6 and its base model (`apps/runner/src/speech.ts`), viewers with the sound on read it, and the Checks tab quotes it. Words typed by the team win. Whisper adds about 150 MB to the image. Live since 2026-12-22 on Fly and climbos.app; on the server `check:speech` heard 11 seconds of sound in 5.8 s and `check:video` passed. The Mac app 1.7.5 keeps the drawings until its next release.
- 2026-12-22: The test server sleeps when idle (live since 2026-12-22, commit d06f2a40). After 5 minutes without a test, a sign-in window or a request (`SLEEP_AFTER` in `apps/runner/fly.toml`, `apps/runner/src/rest.ts`) it exits with code 0 and Fly leaves it off until a request comes in. `apps/cloud/convex/wake.ts` calls `/wake` when a cloud test starts or resumes, and a job every minute does the same while one waits or was lost, once an hour for tests that wait over 30 minutes, and before a day of silence, since `canBePlayed` refuses some test types after that. `RUNNER_URL` is set in Convex production; without it waiting tests are never picked up. Checked on Fly: it slept after 5 minutes, stayed off through the every-minute job, and answered the cloud's call about 5 seconds after it. To keep the server always on, take out `SLEEP_AFTER`. After each Fly deploy, open `/health` once so that it wakes and says what it can play.
- 2026-12-22: Small known issues fixed (live since 2026-12-22, commit d06f2a40). Email: hidden-text, address, SPF, DKIM, DMARC `sp=` and `.jp` checks; commented styles, percentage widths, names for picture-only links. Inbox: readable international addresses unless they could imitate another; "Unsubscribe" beside the sender when only the header has it. Prompts: product names after a greeting go whole; "Ask this person" knows what a returning person remembers. Runner: the second group's visits are saved as they go (`run.confirm.visits`) and the live page shows them on their own; two refused orders are both told. Cloud: no uploaded pictures on word-only tests, versions of an email share one file type, refunds of a second unplayed ending and of the writing call, a cancelled watch test frees its month, sites with many schedules can be deleted, a daily job removes stored files nothing names (five new indexes). Web: large emails are read in a worker, audiences share the limit by size, `landing_page` in the API, MCP and assistant, amounts never shown above the limit, "Test again" keeps the landing page, tab marks are measured. Deploy order: Convex, Fly, website.
- 2026-12-22: A quick deck or proposal test asks at $8 instead of $4 (the owner's decision); other quick checks stay at $4, and a team's own lower limit still wins. One rule, `quickLimit` in `apps/web/src/lib/doc-words.ts`, for the form, the server and the assistant, whose card used to name the full test's limit for quick checks.
- 2026-12-22: Mac 1.7.5 (build 34) published, tag `mac-v1.7.5`.
- 2026-12-22: Phase 7 deployed from `test-types-7`, switched off. Settings → Connections (the address stays `/settings/accounts`), Admin → Connections (switches, keys, redirect addresses), tables `connections`, `connectStarts` and `origins`, `source` on outcomes. Imports: Gmail drafts, sent and received emails; Google Ads and Meta ads; Page posts. Real results are fetched per report and replace the last fetched number, never a typed one. Tokens are sealed and bound to team, provider and account. `pnpm check` now asks production whether pretend accounts are off, so it needs the internet and a signed-in Convex.
- 2026-12-22: Phase 6 deployed from `test-types-6-report`. New types `sequence`, `productEmail`, `youtube`, `appListing`, `aiAnswer`, `brandVoice` and `support`, the campaign relation, `watch` on schedules and `translated` on page and website tests. Runners say `more` when they can play them, and starts nobody can play are refused before anyone pays. A started test that no runner can play for a day ends with a refund. New test opens at the list of test types; it used to jump to the website field.
- 2026-12-22: Six built-in people describe their habits in plainer words. Website tests made from today aren’t strictly comparable, person by person, with earlier ones. Only the habits (`temperament` in `packages/engine/shared/engine.json`) of Margaret O’Connell, Gustavo Lima, Hannah Fischer, Zanele Dlamini, Katarzyna Nowak and George Papadopoulos changed. The website mark is made from the first built-in person, who isn't one of them, so it stays `1b556a5b8b6d6533` and can't tell the old tests from the new ones.
- 2026-12-22: Phases 4 and 5 deployed, and Mac 1.7.4 (build 33). The first Vercel build failed: `docChecks.ts` used `(?-i:…)`, which Node 22 can't read. It was rewritten, and `packages/engine/src/older.test.ts` keeps such code out of the engine and the web app. Guard round 3: a router that only notes its place no longer counts as a stopped order; "Submit your order" and "€20.00 Pay now" are stopped on clickable divs, "Confirm payment method" isn't.
- 2026-12-22: Phase 3 (search ads) deployed from `test-types-3`. New type `searchAd` (engine `ad.ts`, `adChecks.ts`, `journey.ts`, `signals.ts`; scene `results.ts`), relation `adToPage` (cloud `journeys.ts`: the page side waits for the ad side and gets only its clickers), `outcomes` by type with stored shares, `runs.ready`, `keepPage` and `release` so a start is never paid for twice. `runs.claim` reads the line of tests within one budget and never passes Convex's read limit; it could before, which would have stopped every test. Emails: a report's "opened the email at step N" now names the right step, slides say "readers", comparisons go by opens, and Fix and test again can't start twice. The live screen uses each type's own words. New test keeps a draft per type and says why Start is off. Decisions are in docs/plans/2026-12-22-build-rulings.md. Order: Convex, Fly, Vercel, Mac.
- 2026-12-22: Phase 2 (email tests) deployed. It adds newsletter and cold email tests (.eml, .html, pasted text or HTML, or a "view in browser" link), an inbox scene with 8 other emails, SPF, DKIM, DMARC, MX and content checks, email cleaning inside a scene-owned box, confirmed findings (a second group of 3, tags, cost), fix and test again (two new subject lines, up to three versions with the same readers and inbox), 8 templates, and work and media profiles for the built-in people. Plan: [docs/superpowers/plans/2026-12-22-test-types-2-email.md](docs/superpowers/plans/2026-12-22-test-types-2-email.md). Deploy order: Convex (new optional `runs.second`), then Fly, then Vercel (from `main` at 6e8ebd4b), then Mac 1.7.3 (build 32, commit cb057c9c). A real paid email test in production has not been run.
- 2026-12-22: Phase 2 (email tests) fix wave on `test-types-2`; it shipped with phase 2 (see the entry above). The runner image now copies `packages/email` (it crashed on boot without it); `apps/runner/test/docker.test.ts` follows the runner's workspace dependencies down and checks each one is copied and let through. Fix and test again gives each side its share of the limit or what it is expected to cost plus a quarter, and the dialog shows the total first; started options are forgotten, and Cancel comes back after 10 s if the comparison's page doesn't open. Confirm findings on This Mac only when the Mac app says `confirm: true` (Mac Unreleased), and is refused when fewer than 3 unused people are left. A finished report keeps only the second group's short step fields; the worker cuts any body over the cloud's 700,000 limit (`apps/runner/src/body.ts`, `@climbos/cloud/sizes`). Lists and API v1 count the first group (new optional `runs.second`). SPF with an include that didn't answer says it couldn't be fully checked. Unsubscribe links need a whole part of the address or words about the emails. A link and its pictures share one 30-second wait, and the page is kept as UTF-8 when its charset was only in the HTTP header. Cold emails with Re:/Fwd: warn only when there is no In-Reply-To or References. Scenes carry `script-src 'none'; object-src 'none'; base-uri 'none'`. Email files are known by type as well as name. Finish before or during the second group's reasons to read pays for none.
- 2026-12-22: Test types phase 1.5 finished on `test-types-1`, deployed 2026-12-22. Final fixes: the "Check with people" list shows each finding's detail with the reason under it; "Why it ranks here" says when a hit visit was out of character and no longer says "None of them left over a problem." next to "couldn't go on"; "people" wording in the assistant and Spending; `pnpm check` builds the web app without a Sentry token; Mac version 1.7.2 (build 31) with release notes. Added docs/ops/sentry-and-staging.md. Not run yet: the deploy.
- 2026-12-21: Test types phase 1 deployed to production: Convex, Fly runner, Vercel at 32088d2a. Mac 1.7.1 (build 30) published.
- 2026-12-21: Local MCP fixes (branch `fix-mcp`). Why the owner's chat test sat on "Reading the website": Claude Code in the UpMerch profile had only the climbos.app connector (`climbos`, no `next_job`), the old Settings command `claude mcp add climbos` used the same name, a project-only scope and the wrong config folder for profiles, ChatGPT's instructions pointed at a setting ChatGPT doesn't have, and the test page showed the engine's stage while it waited for a chat app that never called. Now: `App/ChatApps.swift` connects every chat app settings file on the Mac as `climbos-local` (backup first, other servers kept, climbOS's own old `climbos` entry renamed); new MCP tool `check_connection`; the helper reports what a chat test waits for (`{do: "status"}`); the Mac app tracks each chat app's calls and answers `chatStatus`, `chatTargets`, `openChat`, `checkChat`; the test page shows `ChatLink` and Settings shows `ChatApps` with Test connection (`apps/web/src/screens/chat-app.tsx`, `apps/web/src/lib/chat-link.ts`). The paste line names `climbos-local`. Tests: web `lib/chat-link.test.ts`, runner chat test (status before and after the first call), Mac `everyChatAppOnThisMacIsListedAndConnected`, `theHelperCheckFindsWhatItOffers`. Not seen in the Mac app's window yet. Review fixes the same day: the test header says "Waiting for <app>" (no moving bar) while a question waits; only the chosen chat app's calls count; Open finds the RepliClaude launcher of the profile that has climbOS (`App/ChatOpeners.swift`); Claude Code connects through `claude mcp add --scope user` per profile when the CLI is found; Settings re-reads the files every 10 s and on focus and says when that Claude is open; copies are 0600, distinct, newest 3 kept; `App/TOML.swift` handles inline, dotted and multi-line forms.
- 2026-12-21: Folders removed at the owner's request. One "Projects" row in the sidebar opens the Projects page, with the project list (pinned, then the rest) under it. Gone with folders: the Folders page, moving projects to folders, the folder choice in New test, reports and schedules, client emails after scheduled tests, client pages (/p/), and the folder tools in the assistant, MCP and API. The tables (folders, clients, portals) and the optional folder fields stay, so nothing stored was deleted; /stop links in emails already sent still work.
- 2026-12-21: Deployed 8c2c9db2 to production (Convex, Fly runner, Vercel): roadmap, audiences fixes, team picture, Mac native feel, full local MCP. Mac 1.7.0 (build 29) built, notarized, stapled and published to updates.climbos.app on 2026-12-21 (owner approved).
- 2026-12-21: Local MCP review fixes on `cloud`. A chat test or chat audience test now starts and is taken only from a session the Mac app signed in (`mayPlayOnMac` takes the token; browser sessions, API keys and connected apps get "forbidden"). Answers to a chat job are held before they're worked through (`localMcp.hold`, `chatJobs.answering`, 5-minute hold that ends by itself), so the same answer sent twice, by two chat apps, or by a teammate never writes twice; if keeping the work fails the question stays open. Answers over 200,000 characters are refused. `next` no longer hands a job another chat app holds to a second app until the 30-minute claim ends. Cancelling a matching job lets go of the audience test's claim, so "Try again" works. Search has the "Done by" choice in the Mac app (remembered per Mac, waits until it knows before searching, job progress, paste line, Cancel; results render like a paid search, filters included). A retest of a report a chat app made defaults to that chat app ($0, played in the Mac app); credit only when chosen, and the server refuses a retest of a chat-made report with neither (the assistant and the API pass `credit`, their approval/docs already say it costs credit). Admin's per-person list shows 100 at a time with "Show more people", up to 1,000. "Connect to Claude Desktop" writes through a symlinked settings file and refuses an odd `mcpServers`. Tests: cloud `local-mcp.test.ts` "review fixes", web `chat-jobs.test.ts`, `tests.test.ts` retest, Mac `connectingClaudeDesktopKeepsItsOtherSettings`. Left: the Mac session is still marked "mac" from the user agent at sign-in (only people with Mac app access get one, and it unlocks no paid work); a chat matching job that outlasts the study's 10-minute matching claim could race a paid pass started by a teammate.
- 2026-12-21: Review fixes on `cloud`. A study's comment threads belong to the study: when the test they sit on is deleted or erased they move (with comments and bell items) to its next remaining test, duplicates on one spot merge, and they go only when the study ends (convex/studyEnd.ts `keepStudyTalk`, new index `threads.by_study_spot`). `comments.read` with ids no longer marks every search/problem item read. Ask everyone holds a round before Claude is asked (`askRounds` table, `afterwards.holdRound`/`releaseRound`; retries keep only missing answers, the 20-round cap holds with two at once). Competitor sides 2–3, retests and version tests no longer count as grade drops, check history or kept-search matches. The client page lists the newest shared reports however many tests a folder has (`runs.by_folder` is now folder + date). Team purge also erases notes, projects, chats, saved sign-ins, idempotency keys and the team picture. A shared link that hides parts no longer serves their screenshots (web `server/share-images.ts`). Teams channels accept Power Automate Workflows addresses (*.logic.azure.com, *.environment.api.powerplatform.com) and post them an Adaptive Card. The runner's longer crawl reads no extra pages when robots.txt gives a server error or no answer, compares full origins, skips pages that redirect off-site and gives each page its own time limit. Also in this commit, from the main session: team profile picture (Settings) and a more native-feeling Mac app (no text selection outside reports). Deploy the backend first, then the website and runner.
- 2026-12-21: Full local MCP in the Mac app (branch `roadmap/local-mcp`). A chat app on the Mac does all AI work on the person's own plan: tests (50 visitors, audiences), Create visitors, Ask a visitor, Ask everyone, search, audience matching, the assistant. New `chatJobs` table and `localMcp.*` functions (queue, claim with a 30-minute lease, cancel, Admin switches); `teams.localMcp/macApp`, `members.localMcp/macApp`, `users.chatSeen`, `runs.chat` (all optional). Jobs replay the API path's own code (engine `chat-jobs.ts`: `replay`, `jobQuestion`, `replyFor`), so prompts and schemas are the same and climbOS never calls Claude for them; credit `reserve` refuses chat runs. A chat test whose app goes quiet for 10 minutes is handed back and waits; `next_job` resumes it. MCP tools `next_job`, `submit_job`; `start_test` takes `visitor_sets` and up to 50 visitors. Mac app: passes both tools to the page, opens itself for them, "Connect to Claude Desktop" writes `mcpServers.climbos` into Claude Desktop's config, names apps Claude Desktop / Claude Code / ChatGPT. Separate commit: the window no longer behaves like a browser (no link previews, pinch zoom, swipe back/forward, link drag-out, Reload/Back/Inspect in the context menu; window colour behind the page). Needs a new Mac release and a Convex + web deploy. Tests: `apps/cloud/test/local-mcp.test.ts`, `packages/engine/test/chat-jobs.test.ts`, `apps/web/src/server/chat-jobs.test.ts`, runner "a chat app that goes quiet…", Mac `connectingClaudeDesktopKeepsItsOtherSettings`. Not yet tried with a real chat app. Cancelling a matching job leaves the audience test's matching claimed until "Try again".
- 2026-12-21: Overview, Compare and team insights (Part 2 of docs/plans/2026-12-21-audiences-and-report-roadmap.md, branch roadmap/insights). Overview: "In five lines" (grade and weakest part, top three problems, best thing, what to do first, what visitors did; also on the combined report, its shared page and every shared/PDF report), "What moved the grade" (each part's share and lost points, linked to its problems), drop-off reasons between stages of the path to a goal, an Attention view on page maps (clicks and pauses gathered, numbered), grade over time with the team's marked changes, and "Against your other sites" (web app only). Compare: pick any finished test of the same site, "What changed in between" from notes, "New this time"; competitor tests take up to three competitors (runs sides 0 to 3, `runs.create` `more`, the comparison page and export show all), and a project's "Compare a preview" opens New test as two versions (`/app?versions=<live>&with=<preview>`). Projects has a Dashboard tab (tiles, grades that moved, every site with grade, change, trend, problems, last and next test). A Monday 08:00 UTC email (crons "weekly digest", convex/digest.ts) lists moved grades (more than 5 points), new and fixed problems; quiet weeks send nothing; Settings > Account > Emails turns it off. New: `notes` table, `users.digestOff`, convex/insights.ts. Only the backend and website need deploying (backend first); the runner is unchanged. Not yet seen in a browser with real data: the React parts were type-checked and built, the engine's charts were checked as rendered pages.
- 2026-12-21: Technical, sharing and alerts (Part 2 of docs/plans/2026-12-21-audiences-and-report-roadmap.md), branch `roadmap/tech`.
  - Technical tab: a fix list where each failed check has a plain hint, the elements it found (CSS selector with a Copy button, the HTML snippet, a suggested change), a speed table per page (load, LCP on desktop and phone), and check history (each check's result across the site's last 12 tests, dots link to each report). The engine's audit script now records selectors and snippets for missing alt text, unnamed buttons, unlabelled fields, low contrast and small targets (`packages/engine/shared/engine.json`, `src/hints.ts`).
  - Speed numbers come from PerformanceObserver on every page, desktop and phone. LCP and CLS are shown but not graded (weight 0). The cloud browser is WebKit, which doesn't report layout shift, so CLS is always empty there and the column hides itself.
  - More pages: New test > advanced has "Pages to check" (5, 10, 25 or 50). Above 5 the runner reads robots.txt, stays on the same address, caps the crawl at 6 minutes, runs phone checks on the first 10 pages and keeps 3,000 characters of text per page past the fifth. Claude still reads only the first 5 pages' text, so cost doesn't grow.
  - Sharing: the Share sheet chooses which parts the link shows (`shares.parts`); "How this was made" is always in. Export > "Slides or chosen parts…" makes a 16:9 deck (`packages/engine/src/slides.ts`) as HTML or PDF, or the report with chosen parts. A branded deck never says climbOS or Claude. The runner's PDF now honours the page's own size (`preferCSSPageSize`).
  - Client pages: each folder can turn on one private link (`/p/<token>`, also on a team's own address) that lists the folder's finished reports that have a share link, with branding and without cost. Turning it off kills the link; turning it on again makes a new one.
  - Kept searches: on a search's answer, "Keep this search". When any test finishes, the free candidate search runs again on that test only; new matches ring the bell and, if asked, send an email. `/app/search?saved=<id>` lists the matches without Claude. Nothing here spends credit.
  - Comments on the combined report of an audience test: threads on merged findings and on the whole report, stored on the first remaining audience's test but kept apart from that test's own threads (`threads.study`). Deleting that audience's report deletes them. Mentions link to the combined report.
  - Slack and Teams: Settings > API and apps > "Slack and Teams" (owner and admins). Incoming-webhook addresses only on hooks.slack.com or *.webhook.office.com over https, sealed like other secrets. Posts when a site's grade drops by the chosen points against its previous test for the same audience, and on @mentions. A test message button and the last result per channel.
  - Schema (optional fields and new tables only): `shares.parts`, `threads.study` with index `by_study`, `notifications` kind `search` plus `search` and `count`, `thread` now optional; new tables `portals`, `savedSearches`, `channels`. Team deletion removes the new tables' rows; leaving a team removes that person's kept searches.
  - Checked: all typechecks, cloud tests (88, new file `apps/cloud/test/sharing-alerts.test.ts`), engine tests (50), web tests and production build, runner browser test for selectors, speed and an 8-page crawl. No test calls Slack, Teams, Claude or a mail server. Not checked: real Slack or Teams posts, the new screens in a browser with a live backend, a 50-page crawl on Fly.
- 2026-12-21: Findings, Visitors and Groups from Part 2 of docs/plans/2026-12-21-audiences-and-report-roadmap.md. Findings can be listed worst first or grouped by page, area or severity, or shown on an impact vs effort board (reach of 20% or more against small effort; quadrants named in words). Each finding says when it was first seen, in how many tests, and whether it came back, and has an owner and a due date (members and above set them; the owner's bell rings, "gave you a problem to fix"). The Problems page shows owners and due dates (overdue in amber) and filters by owner. A CSV button exports every finding with reach, severity, fix, page, status, owner, due date and link. A retest's Overview shows the screen where the problem was seen and the same visitor's screen on that page now, side by side. Visitors has filters (device, reason to leave, feeling, access need, task result) and five views: Replays (each visitor can be played as a video on a canvas, with a gliding pointer and their words, and downloaded as WebM, or MP4 in Safari, made in the browser), Hardest moments (up to 15, two per visitor, auto-played unless the device asks for less motion), Quotes (search, kind, copy one or all), Ask everyone (one question to every visitor who finished, 6 at a time, one Spending line "Asked N visitors: …", at most 20 per report, viewers read only; gender and income never reach the prompt), and Cards (printable, or downloaded as a web page; Print is hidden in the Mac app). Groups adds two traits at once, high against low on any of the ten traits with a split slider, and who struggled most (problem exits by trait side, "too few to say" under 5 a side, "a clear gap" only past a two-proportion z of 1.96, no causal claims, gender and income left out). The combined audience report uses the same Visitors views except Ask everyone. Schema (all optional, safe to deploy): problems.owner, problems.due, problems.ownedBy; questions.batch; notifications.thread is now optional, with kind "problem" and notifications.problem (the problem key). New functions: problems.assign, afterwards.answeredMany (backend), visitor.askAll (web). Code: packages/engine/src/breakdown.ts, apps/web/src/lib/findings.ts and visitor-cards.ts, apps/web/src/server/ask-all.ts, apps/web/src/screens/report-findings-extra.tsx, finding-owner.tsx, groups-extra.tsx, visitors-extra.tsx and visitor-player.tsx. Tests: packages/engine/test/breakdown.test.ts (7), apps/cloud/test/people.test.ts (3), apps/web/src/server/ask-all.test.ts (3), apps/web/src/lib/findings.test.ts (3) and visitor-cards.test.ts (2). Seen in a browser against a local in-memory backend with 20 visitors (no screenshots there, so videos showed "No screenshot"); a video download produced a 250 KB WebM. Not tried: Ask everyone against the real Claude, the combined audience report's Visitors tab, the Mac app. Not deployed: backend first, then the website.

- 2026-12-21: Several audiences per website (Part 1 of docs/plans/2026-12-21-audiences-and-report-roadmap.md). In New test, "Who visits" now takes several groups (a tick list, up to 6). Two or more start an audience test: one linked test per group, a per-audience visitor count in an Adjust sheet, one estimate for all, and the spending limit split evenly. Quick checks and comparisons stay on one group. Every test now records its audience. The combined report lives at /app/studies/<id>. An audience bar (All audiences, then each audience in its own colour) sits on it and on each audience's own report. Overview has the combined grade with a weighting switch (equal, or by visitors; saved for members), grade bars, where audiences agree, where they differ (only with at least 5 finished visitors each and more than 5 points apart, marked "likely real" when the gap is past 1.96 standard errors, otherwise "could be chance"), an audience-by-measure table and leave reasons per audience. Findings merges problems by problem key; once every audience has finished, one Haiku pass matches the rest. A member's visit to the combined report starts it, it is stored on the study, and Spending shows it as "Matched findings across audiences". Findings also shows reach per audience and has filters. Visitors has audience chips, Groups can compare by Audience, Technical comes from the first audience, and Compare matches each audience with itself in the site's previous audience test. While tests run, each audience has a progress line linking to its live test. The project page has an Audiences section (latest grade and trend per audience, add, remove, "Test all audiences"). The sidebar grade uses the combined grade when the newest test was part of one. Schedules can run all audiences. Spending shows an audience test as one line, "Tested <site> with N audiences", which opens into each audience and its steps. The combined report can be shared by link and exported as PDF or web page (text only, no screenshots). New: `studies` table; optional `runs.study`, `runs.audience` (index by_study), `projects.audiences`, `schedules.audiences`, `shares.study`. Code: apps/cloud/convex/studies.ts and audiences.ts, apps/web/src/server/match.ts and study-html.ts, apps/web/src/lib/study.ts, apps/web/src/screens/study.tsx. Tests: apps/cloud/test/audiences.test.ts (9) and apps/web/src/server/match.test.ts (4). Not deployed: backend first, then the website.

- 2026-12-21: Comments on reports (convex/comments.ts, screens/comments.tsx). A Comments button in the report header opens a right-hand panel (filter by kind, Open / Resolved / All). Threads sit on a problem, a visitor's step (marks over the step slider, counts in the visitor list), the whole report, or any highlighted text (select text, press Comment; open quotes are marked with the browser's highlight layer). @mentions email and ring the bell; replies ring the thread's people; threads can be resolved, reopened and given to a teammate with done or not done. Everyone in the team comments, Viewers too; writers edit their own, owners and admins delete any. Notifications sit in the sidebar footer. Shared links show no comments. New tables: threads, comments, notifications (erased with the report). Also: a schedule whose maker became a Viewer turns off with a reason instead of starting; a member who turns it on again takes it over.

- 2026-12-21: Projects and smart search. The sidebar lists projects (one per website) instead of reports: favicon (via /api/favicon, Google's icon service, letter on a tint when there is none), a grade badge or a turning ring while a test runs, sort (your order, latest, name, grade, most problems), pin, drag to reorder, folders that fold (drop a site on a folder to file it), archive. /app/projects lists every site with trend, open problems, last tested and next schedule, with search, folder and grade filters and bulk move, archive and delete; /app/projects/<site> lists its tests and starts a new one with the address filled in. New `projects` table (pinned, order, folder, archivedAt) and a `by_team_host` index on runs; filing a site files its tests and schedules too. Enter in the sidebar search (or Ask) opens /app/search: Haiku turns the question into filters (search.plan), the backend reads at most 120 recent reports and 300 visits (search.candidates), Haiku picks up to 12 with a reason (search.rank). Both calls are one "Searched: …" line in Spending, type Searches. Not deployed; not tried with real Claude.

- 2026-12-21: Profile pictures and the user hierarchy. Anyone sets their own picture in Settings > Account; owners and admins change anyone's from the Team list. Pictures show in the sidebar (the team square shows its logo when it has one), the Team list and Admin. New Viewer role: reads and shares reports, can't start or spend anything (buttons hidden with a note, refused by the backend). Admins can't buy credit, set top-up, make admins or remove admins; only owners and admins let a test spend past its limit. Platform owner above staff: only they change keys, limits, models, live view and who pays, give more than $100 at once or delete a team (new Admin > team menu). Schema: `viewer` role and optional `users.picture`. New tests in `apps/cloud/test/cloud.test.ts` ("who can do what"). Not deployed; set `OWNER_EMAILS` in Convex if the platform owner isn't the first address in `STAFF_EMAILS`. Spending rows don't show pictures yet.

- 2026-12-21: Live test screen built (screens/live.tsx): full width, phase timeline with time left, live counters, a stage following one visitor (screenshot, gliding pointer with ripple, full thoughts, step feed), roster, first impressions. Admin > Claude and cost has a "Live test view" switch (everyone, staff, nobody; settings.liveView; runs.get returns detail). Not yet seen with a real running test, not deployed.

- 2026-12-21: Spending list on the Credit/Cost page: one row per action (tests, Create visitors, descriptions, questions, translations, assistant messages) plus credit added, with dates, who did it, filters, this/last month totals and CSV. Staff and own-key teams see Anthropic's cost; everyone else sees credit. Each Claude call now records its action and person (usage.act/label/kind/by, sent by the web app as the x-climbos-act header through the runner). Report tabs share one width so they no longer jump. Not deployed yet: backend, runner (fly) and web all need deploying, backend first.

- 2026-12-21: Every page is a centred column with its title lined up above it (PageHeader and Scroll share a width). New test has choice cards, a larger website field, 5/10/15/25/50 or a custom number of visitors, and a summary panel with the estimate and Start on wide windows. Motivation driven is the first and default mode (also for the API and assistant). Any visitor group can be deleted; a deleted built-in group is hidden for the team (visitorSets.hidden). "Write visitors" is now "Create visitors" and can make a new group when the current one is full. Admin leaves room for the Mac window buttons and fits on phones; each Admin tab has a title. Empty states are wider.

- 2026-12-21: Mac 1.6.2 (28) published: fixes the crash when the Google sign-in window closed.

- 2026-12-21: Mac 1.6.1 (27) published: Google sign-in in the app.

- 2026-12-21: An assistant in the web app (Haiku, team credit, asks before anything that costs, sends or deletes). Admin is a dark console of its own with an Invites tab: invite to an existing team or a new one they will own, with optional starting credit, and a list of open invitations. Visitor groups can be made, renamed, described and switched, and twelve groups of Americans are built in. Empty pages are centred. The visitor count offers 5, 10, 15, 25, 50 or any number. New test shows an overview of the chosen group with a link to it. Google sign-in works in the Mac app from 1.6.1: the app opens Google in a system sign-in window and trades a two-minute ticket, sealed for that app, for its session.

- 2026-12-21: Cleanup. The Vercel project keeps only the 7 settings the website reads (CLOUD_URL, WEB_SECRET, RUNNER_URL, RENDER_SECRET, SITE_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET); 24 old Supabase and leads-app settings were deleted. The two empty Convex projects named climbos-auth were deleted. The local Twenty folders are gone.
- 2026-12-21: Google sign-in uses the OAuth client "climbOS web sign-in" in the Google Cloud project climbOS Desktop (the old client had been deleted). Its ID and secret are in Vercel.
- 2026-12-21: Sign-in with Google, in browsers only (Google refuses sign-in inside the Mac app's window). It replaces the password step only: the address must have an invitation or an account, and the authenticator code still follows. The web server trades Google's code itself (PKCE and state), so the secret stays in Vercel. Needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in Vercel and the redirect address `https://climbos.app/auth/google/callback` on that Google client; without them the button doesn't show.
- 2026-12-21: No trial run before launch. The owner will do the first real sign-in and website test on the live site later.
- 2026-12-20: climbOS is website testing only, and that version is live. GitHub's automatic checks work again: they get their browsers and placeholder settings, and no longer test the retired app. Email verification, the dropdown between tools, the old relay and the old documents were removed, and the platform was archived. The Mac release script now takes `wrangler` from the repository root.
- 2026-12-20: climbos.app went live with the new product, invite only. One Claude key with a monthly limit, a choice of who pays, and a model for each of eight jobs. The server's firewall was fixed on its first real run: it had blocked IPv6 neighbour discovery. Mac 1.6.0 (26) was published.
- 2026-12-20: Email verification, the second tool, with the dropdown that switches tools. It's in the app, the API, the chat apps, the docs and the privacy policy.
- 2026-12-20: The Mac app became a small WebKit shell around the web app. The native screens and the Swift engine are gone, about 10,500 lines. Tests on a Mac use the cloud's runner, packed into the app.
- 2026-12-20: Page maps, checked findings, ungraded measurements, a second fifty people, trial conditions, the Problems page with retests, and the practice bench.
- 2026-12-20: Quick checks, schedules, comparisons, questions to visitors, folders, languages, automatic top-up and Send the fix.
- 2026-12-20: Profile pictures for every visitor, in both apps and all reports. New charts on the report's first page. Models per job, for admins only. The Mac app became admin-only. New handoff.
- 2026-12-19: The web version: accounts with two-step sign-in, teams, credit, cloud tests, white label, API, remote MCP, Admin, and a new website. The Mac app signs in and syncs.
- 2026-12-19: WebGrade became climbOS 1.6.0, a native Swift app. The old leads and outreach app, its servers and its data were removed. Its code ends at the tag `mac-v1.5.14`.
