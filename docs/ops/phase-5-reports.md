# Phase 5: deploying it and going back

Phase 5 adds five types of test (deck, proposal, one-pager, press release and job post), groups matched to a site's real traffic, and people who use a screen reader. No old data is moved. Run the Convex commands from `apps/cloud`. As in [phase 4](phase-4-reports.md), `--prod` acts on the live backend, so only the owner, or someone they asked, runs these.

## Deploy

1. Deploy only from a branch that contains `origin/main`, with the whole cloud suite passing there. Phase 4's own steps, including moving the reports, must be done first.
2. Write down what is live now, for going back: the web app's commit and the Fly release (`fly releases -a climbos-runner --image`).
3. Run `npx convex codegen`, because `_generated/api.d.ts` was edited by hand while this was built. Commit what it changes.
4. Deploy Convex. Open an old test, a share link and a comparison.
5. Deploy the runner on Fly, then check that its browser can open Office files:

   ```
   fly ssh console -a climbos-runner -C "pnpm -C /app/apps/runner check:office"
   ```

   It must say `office: 3 parts`. Until it does, every test of a PowerPoint or Word file stops on that machine, so don't go on to the web app.
6. Deploy the web app, then the Mac app.

This order is safe:

- An old runner asks `runs.claim` for the types it knows, so it never gets a document test.
- The web app is what lets people start one, and it comes last.
- A browser tab that was open before the deploy saves a group without `traffic`. Convex then keeps the group's traffic unless its people changed.
- The new web app can send `traffic: ""`, which the old Convex refuses. That is why Convex goes first.

## Going back

The order is always web app, runner, Convex. The web app and the runner can go back at any time, and Convex can stay on phase 5 when they do.

- The older web app shows a document test as a website test. The test itself isn't changed, and it reads right again once phase 5 is back.
- The older web app refuses to start a test with a group that holds people who use a screen reader, because it doesn't know that need.
- Once the web app is back, cancel every waiting and paused test before the runner goes back, and tell the people who started them. The older runner never takes the five new types, so those would wait forever. It does take tests with people who use a screen reader, and plays them as if they could see the page. Nothing lists those tests on their own, which is why all of them are cancelled.

Convex can go back only when none of its rows has a field the older code doesn't know:

1. Put the web app and the runner back as above, so nothing new is written.
2. Run `npx convex run reportCheck:all --prod > back.json` and look at `newer`. For going back to phase 4, `traffic` and `row` must both be 0. The other counts are fields phase 4 already stores.
   - `traffic` counts groups matched to real traffic.
   - `row` counts finished job post tests, and real results of job posts.
3. If either isn't 0, Convex refuses the older code. Leave Convex on phase 5 and fix the problem there.
4. If both are 0, deploy the old Convex code.
