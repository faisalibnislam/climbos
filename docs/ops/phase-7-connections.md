# Phase 7: deploying it and going back

Phase 7 lets teams connect Gmail, Google Ads and Meta for climbOS to read. It goes live switched off, and no old data is moved. Run the Convex commands from `apps/cloud`; `--prod` acts on the live backend. Switching it on is the owner's part, in [connections.md](connections.md).

## Deploy

1. Deploy only from a branch that contains `origin/main`, with `pnpm check` passing there. Its last step asks the production cloud whether `CONNECT_FAKE` is set, so it needs the internet and a signed-in Convex.
2. Deploy Convex. Check at once that the live web app still opens reports and that a test still starts.
3. Deploy the web app by pushing `main`. The Mac app comes last.

The runner gets one small change: more ways to leave a newsletter are recognised (`packages/scenes`). Deploy it after Convex; the older one keeps working until then.

This order is safe:

- Convex gets three new tables and two new optional fields. No row it already holds is refused, and the older web app works with it.
- The newer web app asks Convex for things the older one doesn't have, so never put the web app first.
- Until the keys are in the cloud's settings and a switch is on, teams see nothing of it. Staff see the tab Connections in Admin.

## What phase 6 can't take

`npx convex run reportCheck:all --prod` counts it under `newer`:

| Count | What it is |
| --- | --- |
| `connect` | The switches. Pressing one writes the field, even to switch it off. Phase 6's schema refuses it. |
| `source` | Results added from a connected account. Phase 6's schema refuses them. |
| `connections` | Connected accounts, with their sealed tokens. Phase 6 doesn't refuse the rows, but has no code to end or delete them. |
| `connectStarts`, `origins` | Connections someone began, and which ad or email a test came from. Phase 6 never clears them. |

When all five are 0, Convex can go back without any of the steps below. The other counts under `newer` are from earlier phases, and phase 6 stores those.

## Going back

The web app can go back alone at any time, and that hides everything. Accounts stay connected in the cloud, so first switch all three off in Admin → Connections.

To take Convex back to phase 6 as well, keep this order:

1. Put the web app back to phase 6, so nobody presses a switch or adds a result meanwhile.
2. Leave the four `CONNECT_…` keys and `SEAL_KEY` in the cloud's settings. The tokens can't be opened without `SEAL_KEY`, and then Google and Meta can't be told.
3. Take it out:
   ```
   npx convex run connections:takeAllOut --prod
   ```
   It clears the switches first, so nothing can be connected or read from then on. It ends every account in every team, tells Google and Meta, and removes the rest in batches. It prints how much of each it removed. `connections` is how many accounts it ended, and `waiting` how many still wait for Google or Meta to be told.
4. Wait five minutes and run it again. It is safe to run as often as you like. Go on only when every number is 0, `waiting` included. A row that gets stuck is deleted within the hour.
5. Run `npx convex run reportCheck:all --prod`. The five counts above must be 0. If one isn't, someone used an open page meanwhile: go back to step 3.
6. Deploy Convex from phase 6, then check that reports open and a test starts.

What this does to people's data:

- Every team has to connect its accounts again if phase 7 returns.
- Tests filled from an account and results fetched from one stay. A result loses only the mark that says it was fetched.
- When Google or Meta didn't confirm that it ended the access, the team's history has a line `connections.revokeUnconfirmed`. The person can then remove climbOS at Google or Meta themselves.

Never delete rows from `connections` by hand in the dashboard. The access at Google or Meta would stay open, with nothing left to end it.
