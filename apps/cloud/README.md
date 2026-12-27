# climbOS cloud

Accounts, teams, credit, tests and sync, on Convex. Every function is internal. The web server and the runner reach them through `POST /rpc/web` and `/rpc/runner`, each with its own secret; `table.ts` lists what each may call.

`host/` is what plays a test around the engine: it pays for each request to Claude (`send.ts`), saves the test as it goes, keeps its lease and obeys its owner (`hosted.ts`). The runner and the Mac app's helper use it, and so does `convex/play.ts`, so nothing in it may need Node.

`POST /v1/messages` (`convex/messages.ts`) takes the website's requests to Claude and those of a test on a Mac. The person's token or the test's lease lets a request in and pays for it. Its rules are in `host/gate.ts`, for the runner's address too. Everything it imports is loaded with each call to the HTTP address, so it must not import the whole engine.

Two lines of tests wait in the cloud. What needs a browser is for the runner, which `wake.ts` wakes. What is read, watched, heard or looked at part by part is played by an action, `internal.play.look`, with what `host/here.ts` gives it. It plays for 18 minutes, then hands the test to the next action. `wake.tick` starts one for a test whose action died.

What people send of a work (its text, clips, stills, and what was written down of its sound) is deleted 30 days after the test ended, or when somebody presses Delete files (`convex/workFiles.ts`). The report keeps its quotes and the pictures it shows, which the engine lists when the test ends (`shownPictures`). A file another test still needs goes with that test's.

    npx convex dev                  # local
    npx tsc --noEmit -p convex
    pnpm test

| Variable | For |
|---|---|
| `SITE_URL` | The public address, `https://climbos.app` |
| `STAFF_EMAILS` | Who is a climbOS admin, separated by commas |
| `SEAL_KEY` | Encrypts authenticator secrets, custom keys and saved sign-ins. Losing it locks everyone out |
| `WEB_SECRET`, `RUNNER_SECRET` | Must match the web server's and the runner's |
| `RESEND_API_KEY`, `MAIL_FROM` | Sends the email codes. `MAIL=off` prints them to the log instead, for local work only |
| `POLAR_TOKEN`, `POLAR_PRODUCTS`, `POLAR_WEBHOOK_SECRET`, `POLAR_API` | Credit packs |
