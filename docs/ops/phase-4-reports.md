# Phase 4 on Convex: deploying it and going back

From phase 4 on, a test's report has a row of its own (`bodies`) instead of a place on the test (`runs.body`). Run everything from `apps/cloud`. `--prod` acts on the live backend, so only the owner, or someone they asked, runs these.

`npx convex run reportCheck:all --prod > before.json` checks every test and changes nothing. It prints counts, the ids of rows that are wrong and a SHA-256 of each finished report, never a report's text. Keep the files private and delete them afterwards.

| It says | Meaning |
|---|---|
| `runs`, `held`, `bodies` | Tests, tests that still hold their own report, and reports on a row of their own |
| `none`, `two`, `orphans` | Tests without a report, tests with more than one, and reports without a test. All three must be 0; `names` lists the first 100 |
| `ready` | `held`, `none`, `two` and `orphans` are all 0 |
| `newer` | Rows with something the older code refuses to store. For going back, all must be 0 |

## Deploy

1. Deploy only from a branch that contains `ef7b67c1`, with the whole cloud suite passing there.
2. Export the live data (`npx convex export --prod --path <private folder>`). It is customer data: keep it private and delete it once the deploy has held.
3. Deploy Convex. Open an old test, a share link and a comparison.
4. Run `npx convex run reportCheck:all --prod > before.json`. `none`, `two` and `orphans` must be 0. Stop here if they aren't.
5. Move the old reports: `npx convex run runs:apart '{"cursor":null}' --prod`. It goes on by itself, and the Convex log says `Done` at the end (300 tests of 300 KB took under 5 minutes on a local backend). Then run the same command once more.
6. Run the check again into `after.json`. `ready` must be true and `runs` the same, apart from tests started or erased meanwhile. Then compare the reports:

   ```
   for f in before after; do node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).hashes' $f.json > $f.txt; done; diff before.txt after.txt
   ```

   Only tests that ended or were erased between the two checks may differ. Any other line is a changed report: stop and compare it with the export.
7. Deploy the runner on Fly, then the web app, then the Mac app.

## Going back

Running `runs:apart` with `back` is not enough: Convex refuses the older code if any row has a field it doesn't know.

1. Put the old web app, Mac app and runner back first. Then stop the runner and let no test start.
2. Run the check. If anything under `newer` isn't 0, don't go back: fix the problem in the new code. It counts `panel` on tests, `engaged` in the counts of a test or a real result, `removedAt` on websites and `engagementRate` in real results.
3. Run `npx convex run runs:apart '{"cursor":null,"back":true}' --prod` and wait for `Done` in the Convex log. Repeat it until the check says `bodies` is 0 and `held` equals `runs`.
4. A test without a report is skipped, and the log says how many. Convex refuses the older code for such a row too, so `none` must be 0. Restore that report from the export, or let the owner decide what happens to the test.
5. Compare the hashes as in step 6 above.
6. Deploy the old Convex code, then start the runner.
