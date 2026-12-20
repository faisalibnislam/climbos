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
| `REACHER_URL`, `REACHER_SECRET`, `MILLIONVERIFIER_KEY` | For email verification, all optional. See [apps/checker](../checker/README.md) |
| `RUNS_AT_ONCE`, `VISITORS_AT_ONCE`, `PORT` | Optional |

`src/net.ts` is the proxy that keeps visitors off private addresses. `start.sh` adds a firewall on the server. `ALLOW_PRIVATE=for-tests-only` turns the proxy's rule off and must never be set in production.
