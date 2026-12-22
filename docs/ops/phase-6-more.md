# Phase 6: deploying it and going back

Phase 6 adds seven types of test, whole campaigns, competitor watch and translated pages. No old data is moved. Run the Convex commands from `apps/cloud`; `--prod` acts on the live backend.

## Deploy

1. Deploy only from a branch that contains `origin/main`, with the full check passing there.
2. Deploy Convex. Check at once that the live runner still answers and takes tests.
3. Deploy the runner on Fly, then run `check:video` and `check:office` on the machine.
4. Deploy the web app by pushing `main`. The Mac app comes last.

This order is safe:

- A runner says what it can play. An older one never gets the new types.
- The web app is what lets people start them. Until a runner that can play them has checked in, a start is refused before anyone pays.
- The older web app never sends the new fields. The older Convex refuses them, so never put the web app first.

## Going back

The order is web app, runner, Convex.

- The web app can go back at any time. It shows the new tests as website tests; the tests aren't changed.
- Before the runner goes back, cancel every waiting or paused test of the new types and turn off every competitor watch. A started test that no runner can play ends by itself after a day, with its credit returned.
- Leave Convex on phase 6. Once one test, campaign or watch of phase 6 exists, the older schema refuses the data. Fix problems there instead.
