# climbOS runner

A Node service for Fly. It takes waiting tests, plays the visitors in Playwright's WebKit, calls Claude, prints PDFs and shows the sign-in window. Claude's key exists only here.

    pnpm test
    pnpm stack                      # the runner with a stand-in for Claude, for local work
    node --import tsx sample/make.ts    # makes the example report again

| Variable | For |
|---|---|
| `CLOUD_URL`, `RUNNER_SECRET` | Reaching Convex |
| `RENDER_SECRET` | What the web server shows to get a PDF |
| `WEB_BOT_AUTH_KEY` | Signs the visits. Without it nothing is signed. See [docs/ops/web-bot-auth.md](../../docs/ops/web-bot-auth.md) |
| `ANTHROPIC_API_KEY` | climbOS's own key |
| `RUNS_AT_ONCE`, `VISITORS_AT_ONCE`, `PORT` | Optional |
| `ONE_PROCESS` | `1` plays every test and reads every page in the runner itself, as before 2026-12-30 |

`src/net.ts` is the proxy that keeps visitors off private addresses. `start.sh` adds a firewall on the server. `ALLOW_PRIVATE=for-tests-only` turns the proxy's rule off and must never be set in production.

`src/badge.ts` decides what the tested website is shown about who visits: the key its owner made for climbOS (Site access, `apps/cloud/convex/passes.ts`), or climbOS’s own signature (`src/sign.ts`). WebKit takes added headers along when a site redirects to another host, so the runner makes those requests itself, one address at a time (`carry` in `src/browser.ts`). They are held to the same limits as what it fetches from other sites (below), and the files of one page to 150 MB. A file that is over them is fetched by WebKit itself, without the badge.
`src/asker.ts` tells whose request it is. Only what the tested website asks for itself gets the badge, and never with more cookies than WebKit alone would send; another company’s frame inside the site asks through WebKit, as always. `test/asker.test.ts` holds 90 cases against WebKit’s own. One thing WebKit doesn’t tell: a page that asks its own server for something without its own cookies (`credentials: "omit"`) still sends them.
The browser can’t weigh or time what the runner hands it. So the runner counts the bytes as they came and the wait for the first one (`measure` in `src/browser.ts`), and how fast a page was drawn stays “not checked” on a site that is shown a badge.
Every process that makes visits makes its own signer from `WEB_BOT_AUTH_KEY` (`src/child.ts`). A browser is never started with it.

## Each test in a process of its own

`src/server.ts` takes tests from the cloud and answers requests. Every test plays in a process that `src/crew.ts` starts from `src/child.ts`, so a crash ends that test alone. Then its credit goes back (`runs.broke`), the error log hears of it, and what the test held is free again.
The line for memory, the turns on a website, the room for huge pictures and the pace stay with the runner. A test asks for them in messages (`src/apart.ts`). The test itself comes in a message too, never on the command line.
Such a process takes 205 MB before it plays and 245 to 270 MB while it does, measured on a Mac. The Mac app's helper plays one test at a time in one process, with `src/worker.ts` itself.
The pages that Marketing critics, briefs, Copy desk and Search check read are opened in such a process too, one for each read (`src/reads.ts`, `src/look.ts`). It starts in 0.6 seconds and is ended 5 seconds after its time. Of the runner’s secrets it knows only `WEB_BOT_AUTH_KEY`, which it signs its visits with; the keys a team has for its own websites come with its order. Two are open at once, and one for each team, which the web server names in `team`.
With `council: true`, `/look` also presses the page’s menu button, if there is one, and gives every picture its size and what stands on it (`src/menu.ts`, `src/things.ts`). With `prototype: true` and a `device` the address is a prototype’s share link: it is opened as the Prototype test opens it, on that device alone, and up to four more screens come along that the right arrow key or a press on a hotspot leads to (`src/prototype.ts`).

`POST /walk` sends one guide through a website on one device, for the Design council (`src/walk.ts`). It runs in such a process too, takes up to 12 steps and four minutes, and ends when the web server hangs up. The guide acts as a visitor does, under the same guard, and `src/press.ts` looks at each thing before it is pressed: nothing that pays, orders, books, votes, sends, signs up or in, deletes or leaves the website. `src/sends.ts` holds whatever the words on a button say: once something was pressed, only GET and HEAD get out, and what goes to a basket or a search. When Claude fails or the credit ends on the way, the steps until then come back with an `error` beside them. The runner asks for every page itself, so another website isn't asked for anything, also when a server sends the visit there. The guide's questions to Claude are asked by the runner, so its process never has the key. They are paid for as with `/v1/messages`: the web server sends the person's token and the line in Spending in `by`. Four walks run at once, one for each team on each device, in places of their own.

## Sites that aren't the team's own

A test with `polite` in its setup, which every competitor watch has, asks the site first. `src/polite.ts` reads each site's `robots.txt` once per test, with the rules in `apps/cloud/robots.ts`. Every page is asked about before it is opened, and so is every address a redirect leads to: WebKit follows redirects on its own, so the runner fetches the page itself and hands over one step at a time. No form is sent, and nothing a page's own script sends either: every request but GET, HEAD and OPTIONS is held back. What it fetches is limited for each browser (`src/portion.ts`): 20 MB for one document, 40 MB for a page with all that is inside it, 30 MB held at once and six documents at a time. A part there is no room for says that the study left it out. In place of a closed page or a form's answer, visitors get a short page that says so.

When the home page is closed, answers 401, 403 or 429, or is a robot check, the test ends with `REFUSES` before anyone is played. When `robots.txt` can't be read it ends with `UNSURE`, since that isn't a refusal. The claim sends `polite` in its `kinds`, so an older runner never gets such a test. A test that goes on after a restart asks again before anyone is played, and ends with the same two sentences. One `robots.txt` may take 15 seconds in all.

Any other test keeps to the guard's rules alone: a final button, a form with personal fields and any request holding what a visitor typed are stopped, and a search goes out. What a page's own script sends with nothing typed in it, such as a POST from a button outside a form, goes out as well.

## Video

A video under test is shown as still frames. `src/video.ts` takes them with WebKit's own player, in a browser opened for that one file, with no network, a limit on every step and no share in the visitors' browser. Nothing extra is installed for it.

Whether the Linux browser can read video shows only on the machine itself. After a deploy, run this and look for `video: 2 frames`. Anything else says `video: FAILED` and exits 1:

    fly ssh console -a climbos-runner -C "pnpm -C /app/apps/runner check:video"

What is said in a video is written out by [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on the same machine (`src/speech.ts`), and viewers who turn the sound on read it. No other service gets the sound, and the file is deleted straight after. Words the team typed come first, and then nothing is listened to. Without the program, as on a Mac, the test runs without the words. The Dockerfile builds version 1.9.6 from its source and adds the `ggml-base.bin` model from revision `5359861c739e955e79d9a303bcbc70fb988958b1` of `ggerganov/whisper.cpp` on Hugging Face. Both have their SHA-256 in the Dockerfile. For a newer version, change the tag, the folder names and the checksums together, and check the flags in `src/speech.ts` against `whisper-cli --help`. After a deploy, run this and look for `speech: heard`. Anything else says `speech: FAILED` and exits 1:

    fly ssh console -a climbos-runner -C "pnpm -C /app/apps/runner check:speech"

The made-up posts of a feed show photographs from `packages/scenes/photos`, 69 of them, made with ChatGPT for climbOS on 2026-12-22. No real people, places or brands are in them. `src/photos.ts` lends them to the feed, and `feed-bank.json` says which post has which.

A PowerPoint or Word file under test is a zip of XML from someone nobody knows. `src/office.ts` unpacks it inside a WebKit window of its own that reaches nothing but the file, part by part, with a limit on the size and the time of each. Macros, embedded files and links outside the file are never opened. People see its words and pictures without the design. After a deploy, run this too and look for `office: 3 parts`. Anything else says `office: FAILED` and exits 1:

    fly ssh console -a climbos-runner -C "pnpm -C /app/apps/runner check:office"

`test/fixtures/clip.mp4`, `test/fixtures/clip.mov` and `src/tiny-clip.ts` were made once with `test/fixtures/make-clips.sh`, which needs ffmpeg on the Mac that runs it. The runner and the Mac helper never use ffmpeg.

## The Mac helper's check

`helper.mjs --check` draws one page of every scene and prints a line for each part it needs, ending with `more: shelf series sheets`. `scripts/check.mjs` fails when a line is missing.

## Staging and the smoke test

Staging is a separate copy for checking a release before it goes live: the Convex project `climbos-staging`, the Fly app `climbos-runner-staging` (`fly.staging.toml`) and a Vercel Preview deployment at `staging.climbos.app`. It never holds production data and never sends email (`CLIMBOS_ENV=staging`, `MAIL=off` on its Convex deployment).

1. Copy `scripts/staging.env.example` to `.env.staging` at the repository root and fill in staging's values. Git ignores the file.
2. `scripts/staging.sh deploy` deploys the backend and the runner (then checks the runner and stops it), and the website from a clean copy of HEAD with staging's backend, runner and address pinned on the deployment. Then it points `staging.climbos.app` at it. It takes only staging's names and refuses anything else. Add `--dry-run` to see the steps first.
3. `scripts/staging.sh prepare-smoke` makes the smoke test's team and account on staging and writes its sign-in into `.env.staging` without printing it. `smoke:prepare` refuses on any deployment without `CLIMBOS_ENV=staging` and `MAIL=off`.
4. `fly scale count 1 -a climbos-runner-staging` (deploy leaves it stopped), then `pnpm --filter @climbos/runner smoke`. It signs in, runs a quick check on a made-up PDF, writes three people from made-up customer notes, deletes that group and prints "Smoke test passed". It uses real Claude, about $1 a run, so it isn't part of `pnpm check`.
5. `fly scale count 0 -a climbos-runner-staging` when you're done.
