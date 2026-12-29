# climbos.app

The public site, the web app, Admin, shared reports, the API at `/api/v1` and the MCP server at `/api/mcp`. Next.js on Vercel; pushing `main` deploys it.

    pnpm dev
    npx tsc --noEmit

| Variable | For |
|---|---|
| `CLOUD_URL`, `WEB_SECRET` | Reaching Convex, and Claude through it |
| `RUNNER_URL`, `RENDER_SECRET` | PDFs, the sign-in window, and requests to Claude over 16 MB |
| `WEB_BOT_AUTH_DIRECTORY` | The public keys of signed visits, as `apps/runner/ops/web-bot-auth.ts` writes them |
| `CLAUDE_BY` | `runner` sends every request to Claude through the runner again. Leave it out otherwise |
| `SITE_URL` | The public address |
| `VERCEL_TOKEN`, `VERCEL_PROJECT`, `VERCEL_TEAM` | Customers' own domains for reports |

The website never mentions the Mac app, and customers never see a model or its price.
