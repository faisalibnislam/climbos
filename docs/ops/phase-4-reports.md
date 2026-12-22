# Phase 4 on Convex: deploying it and going back

From phase 4 on, a test's report has a row of its own (`bodies`) instead of a place on the test (`runs.body`). Run everything from `apps/cloud`. `--prod` acts on the live backend, so only the owner, or someone they asked, runs these. Every command below needs it: without `--prod` the same command asks a development backend and can come back with zeros that look fine. So each time, compare `runs` with the number of tests you expect.

`npx convex run reportCheck:all --prod > before.json` checks every test and changes nothing. It prints counts, the ids of rows that are wrong and a line with the id, status and SHA-256 of each test that isn't running, never a report's text. Keep the files private and delete them afterwards.

| It says | Meaning |
|---|---|
| `runs`, `held`, `bodies` | Tests, tests that still hold their own report, and reports on a row of their own |
| `none`, `two`, `orphans` | Tests without a report, tests with more than one, and reports without a test. All three must be 0; `names` lists the first 100 |
| `ready` | `held`, `none`, `two` and `orphans` are all 0 |
| `newer` | Rows with something the older code refuses to store. For going back, all but `mark` must be 0: `panel`, `engaged` and `who` on tests and real results, `removedAt` on websites, `traffic` on groups and `row` on tests and real results (both phase 5, see [phase-5-reports.md](phase-5-reports.md)), `engagementRate` in real results, and from phase 6 `campaign` on tests, `watch` on tests and schedules, `searches` on usage. `mark` on limits only matters for code older than `ef7b67c1`; the version live before this deploy already stores it |

## Deploy

1. Deploy only from a branch that contains `origin/main`, with the whole cloud suite passing there.
2. Export the live data (`npx convex export --prod --path <private folder>`). It is customer data: keep it private and delete it once the deploy has held.
3. Write down what is live now, for going back: the web app's commit (the production deployment in Vercel), the Fly release (`fly releases -a climbos-runner --image`) and the Mac version and build (`curl -s https://updates.climbos.app/appcast.xml`).
4. Deploy Convex. Open an old test, a share link and a comparison.
5. Run `npx convex run reportCheck:all --prod > before.json`. `runs` must be the number you expect, and `none`, `two` and `orphans` 0. Stop here if they aren't.
6. Move the old reports: `npx convex run runs:apart '{"cursor":null}' --prod`. It goes on by itself (300 tests of 300 KB took under 5 minutes on a local backend). At the end the Convex log says either `Done: every report was moved` or how many tests have no report, with their ids. Then run the same command once more.
7. Run `npx convex run reportCheck:all --prod > after.json`. `ready` must be true. Both files must have a `runs` count above 0, the same in both apart from tests started or erased meanwhile. Then compare the reports:

   ```
   for f in before after; do node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).hashes' $f.json > $f.txt; done; wc -l before.txt after.txt; diff before.txt after.txt
   ```

   An empty diff means something only if before.txt has about as many lines as there are tests. Only tests that were waiting, paused or running at either check, or erased between them, may differ. Any other line is a changed report: stop and compare it with the export.
8. Deploy the runner on Fly, then the web app, then the Mac app.

## Going back

Running `runs:apart` with `back` is not enough: Convex refuses the older code if any row has a field it doesn't know.

1. Put the old web app and the old runner back, from what you wrote down in step 3 above. Then stop the runner: `fly scale count 0 -a climbos-runner`.
   - climbOS has no switch that keeps people from starting a test. One started now waits in line, with its report in `bodies`. That is why step 3 below is repeated until Convex takes the old code.
   - Macs that already updated don't go back by themselves, because an update is never an older build. Release the old Mac code under a new, higher build number (ask the owner before publishing), and ask the team to quit climbOS on their Macs until it is installed. Until then those Macs play tests with the new code.
2. Run `npx convex run reportCheck:all --prod > back-before.json`. If anything under `newer` except `mark` isn't 0, or `two` isn't 0, don't go back: fix the problem in the new code. Also cancel waiting and paused tests of the types phase 4 added, since the old runner can't play them.
3. Run `npx convex run runs:apart '{"cursor":null,"back":true}' --prod` and wait for the `Done` line in the Convex log. Then run `npx convex run reportCheck:all --prod > back-after.json`: `bodies` must be 0 and `held` equal to `runs`. `ready` is false here, as it should be, since it means that every report is on a row of its own.
4. A test without a report is skipped, and the log names it. Convex refuses the older code for such a row too, so `none` must be 0. Restore that report from the export, or let the owner decide what happens to the test.
5. Compare back-before.json with back-after.json as in step 7 above.
6. Deploy the old Convex code. If Convex refuses it because a test has no `body`, someone started one meanwhile: repeat from step 3.
7. Start the runner: `fly scale count 1 -a climbos-runner --region iad`.
