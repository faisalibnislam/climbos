# climbOS handoff

Read this first if you are picking the project up. Keep it current: after every change, update "Current state", "Next steps" and "Change log", and commit it.

Last updated: 2026-12-19

## What climbOS is

A Mac app that sends simulated visitors to a website and gives back a graded report. Claude plays each visitor, on the person's own Anthropic API key or through ChatGPT or Claude Desktop. By Space Cherries LLC.

Until 1.5.14, climbOS was a leads and outreach app. On 2026-12-19 the owner replaced it with WebGrade, a native Swift app, and had the old app's servers and data deleted. The old code and its handoff are in this repository's history, up to the tag `mac-v1.5.14`.

## Where things are

- `apps/mac`: the app. Read [apps/mac/CLAUDE.md](apps/mac/CLAUDE.md) for its layout and the owner's decisions, and [apps/mac/README.md](apps/mac/README.md) to build, test and release it.
- `apps/web`: climbos.app, on Vercel. Pushing `main` deploys it.
- `apps/relay`, `apps/auth`, `apps/reacher`, `apps/worker`, `infra`, `supabase` and most of `packages`: left over from the old climbOS. Nothing uses them, except that the release script uses `apps/relay`'s copy of wrangler.
- Updates: the R2 bucket `climbos-updates` behind updates.climbos.app. Bundle ID, signing team and update key are the same as before, so 1.5.14 updates to 1.6.0 in place.

## Current state

- The app work is on the local branch `swift-app`, not merged and not pushed.
- 1.6.0 (build 25) is not published. The live feed still serves 1.5.14.
- The signed and notarized package is in `apps/mac/release/1.6.0-25` on the owner's Mac (git-ignored). Checked there on 2026-12-19: 50 automatic tests, the clean-up with stand-in leftovers at all eight old paths, and one visitor played from start to report on example.com through the MCP server. Not tried: a test on a real Anthropic key, the update from an installed 1.5.14, and the server inside Claude Desktop or ChatGPT.
- Shut down on 2026-12-19: the Cloudflare relay, the Supabase projects, the data in both Convex deployments and the old files on R2.
- climbos.app still describes the old climbOS. Its Request a demo button is gone.

## Next steps

1. Rewrite climbos.app for website testing.
2. Try a real test with an Anthropic key, and the MCP server in Claude Desktop.
3. Publish 1.6.0 with the owner's OK: `apps/mac/Scripts/release.sh --publish`, then merge `swift-app` into `main`, tag `mac-v1.6.0` and push.
4. Remove the leftover backend folders, if the owner agrees.
5. Settle the license: the repository says AGPL-3.0, the app says "All rights reserved".
6. Renew both Developer ID certificates before 2027-02-01.

## Change log

- 2026-12-19: WebGrade became climbOS 1.6.0: new name, bundle ID and icon, the climbOS look rebuilt in SwiftUI, Sparkle updates, a one-time clean-up of the old app's data, and a new release script. The Tauri app was removed.
