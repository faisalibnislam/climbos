# climbOS runner

A Node service for Fly. It takes waiting tests, plays the visitors in Playwright's WebKit, calls Claude, prints PDFs and shows the sign-in window. Claude's key exists only here.

    pnpm test
    pnpm stack                      # the runner with a stand-in for Claude, for local work
    node --import tsx sample/make.ts    # makes the example report again

| Variable | For |
|---|---|
| `CLOUD_URL`, `RUNNER_SECRET` | Reaching Convex |
| `RENDER_SECRET` | What the web server shows to get a PDF |
| `ANTHROPIC_API_KEY` | climbOS's own key |
| `RUNS_AT_ONCE`, `VISITORS_AT_ONCE`, `PORT` | Optional |

`src/net.ts` is the proxy that keeps visitors off private addresses. `start.sh` adds a firewall on the server. `ALLOW_PRIVATE=for-tests-only` turns the proxy's rule off and must never be set in production.

## Video

A video under test is shown as still frames. `src/video.ts` takes them with WebKit's own player, in a browser opened for that one file, with no network, a limit on every step and no share in the visitors' browser. Nothing extra is installed for it.

Whether the Linux browser can read video shows only on the machine itself. After a deploy, run this and look for `video: 2 frames`. Anything else says `video: FAILED` and exits 1:

    fly ssh console -a climbos-runner -C "pnpm -C /app/apps/runner check:video"

A PowerPoint or Word file under test is a zip of XML from someone nobody knows. `src/office.ts` unpacks it inside a WebKit window of its own that reaches nothing but the file, part by part, with a limit on the size and the time of each. Macros, embedded files and links outside the file are never opened. People see its words and pictures without the design. After a deploy, run this too and look for `office: 3 parts`. Anything else says `office: FAILED` and exits 1:

    fly ssh console -a climbos-runner -C "pnpm -C /app/apps/runner check:office"

`test/fixtures/clip.mp4`, `test/fixtures/clip.mov` and `src/tiny-clip.ts` were made once with `test/fixtures/make-clips.sh`, which needs ffmpeg on the Mac that runs it. The runner and the Mac helper never use ffmpeg.

## Staging and the smoke test

Staging is a separate copy for checking a release before it goes live: the Convex project `climbos-staging`, the Fly app `climbos-runner-staging` (`fly.staging.toml`) and a Vercel Preview deployment at `staging.climbos.app`. It never holds production data and never sends email (`CLIMBOS_ENV=staging`, `MAIL=off` on its Convex deployment).

1. Copy `scripts/staging.env.example` to `.env.staging` at the repository root and fill in staging's values. Git ignores the file.
2. `scripts/staging.sh deploy` deploys the backend and the runner (then checks the runner and stops it), and the website from a clean copy of HEAD with staging's backend, runner and address pinned on the deployment. Then it points `staging.climbos.app` at it. It takes only staging's names and refuses anything else. Add `--dry-run` to see the steps first.
3. `scripts/staging.sh prepare-smoke` makes the smoke test's team and account on staging and writes its sign-in into `.env.staging` without printing it. `smoke:prepare` refuses on any deployment without `CLIMBOS_ENV=staging` and `MAIL=off`.
4. `fly scale count 1 -a climbos-runner-staging` (deploy leaves it stopped), then `pnpm --filter @climbos/runner smoke`. It signs in, runs a quick check on a made-up PDF, writes three people from made-up customer notes, deletes that group and prints "Smoke test passed". It uses real Claude, about $1 a run, so it isn't part of `pnpm check`.
5. `fly scale count 0 -a climbos-runner-staging` when you're done.
