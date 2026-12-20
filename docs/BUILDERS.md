# Rules for everyone who builds a part of the platform

Read this, then the part of `docs/PLATFORM-PLAN.md` that is yours, and for screens the matching chapter of `docs/UX-PLAN.md`. Several people build in this folder at the same time.

## Where you work

- Folder: `/Volumes/Corsair/Github External/Airly Studio External/climbos-platform` (quote it: it has spaces). Never touch `climbos-new`, `climbos` or `/Volumes/Corsair/climbos-crm`.
- Node: `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. The shell's folder resets between commands, so use full paths.
- Touch only the files your brief names. If you need a change in a shared file, make it only if it is one or two lines and nobody else could be changing it; otherwise put it in your report.
- Don't commit, push, deploy, install a package, start a server or run `convex dev`. Don't open a browser. If you need a package, say so in your report and work around it.
- Never print or open `.env*` files. Never write a real person's name, address or key into code or tests; use `.test` addresses.
- Other people's half-finished files can break `tsc`. Fix only errors in your own files.

## The shape of the code

- `apps/cloud` (Convex) holds the data and the rules. `apps/web` (Next.js) shows it. `packages/crm` is the only way to people, companies, deals, tasks and notes. `packages/email` checks addresses.
- Each module `m` (crm, forms, campaigns, automations, traffic, partners, home) has its own place in every list:
  - tables: `apps/cloud/convex/tables/m.ts`. Shared ones are in `tables/shared.ts` (don't change them).
  - functions: `apps/cloud/convex/*.ts`, all `internalQuery`, `internalMutation` or `internalAction`. What the web may call is named in `apps/cloud/lists/m.ts` as `"file.fn": ["query" | "mutation" | "action", i.file.fn]`.
  - public addresses, timed jobs, and what is erased with a team: `apps/cloud/convex/plugs/m.ts`. Every table you add must be erased there. Incoming webhooks use `/in/...`.
  - what the browser may ask for: `apps/web/src/server/actions/m.ts`. `mDirect` lists functions that go straight through; `mCustom` is for ones that need server work first.
  - what the assistant, ChatGPT and Claude may do: `apps/web/src/server/tools/m.ts`.
  - After adding a Convex file run `cd apps/cloud && npx convex codegen --typecheck disable`.
- Who is asking (`convex/access.ts`): reading `caller(ctx, token, team, "crm:read")`; changing `acting(ctx, token, team, "member" | "admin", "crm:write")`; things a chat app may never do `member(ctx, token, team, "admin")`. Someone from another team must hear "not found". Check that every id you take belongs to the team.
- The CRM from a Convex action: `enter(ctx, { token, team }, write)` in `convex/crmLink.ts`, or `openCrm(ctx, team)` for jobs. Queries and mutations can't reach it. Batch your calls.
- Everything that happens to a customer is written once with `happen(ctx, team, {...})` (`convex/happenings.ts`), or `internal.happenings.write` from an action. Use a key that is the same when the same thing arrives twice.
- Marketing email: ask `mayEmail` (`convex/consent.ts`) at the moment of sending. New addresses go in with `meet`. Only a person's own act may undo "stopped".
- Helpers in `convex/lib.ts`: `fail(code, message)`, `text`, `seal`/`unseal(value, bound)`, `same`, `signWebhook`, `sha256`, `randomToken`. `limit(ctx, key, most, per)` on anything that can be repeated. `checkUrl` (`convex/hooks.ts`) for any address a person types.
- Convex limits: at most 32,000 rows and 16 MB in one transaction. Read through an index, with `take` or pages, never an open `collect`. Long work runs in pieces that schedule the next piece and can be stopped and continued.
- Web: `useData(fn, args, every)`, `call`, `refresh`, `useAct` from `@/lib/call`; the kit in `apps/web/src/ui`. Pages in `app/(app)/app/...` are thin and show a component from `@/screens`.

## What every part must do

- Write like the code around it: dense, few helpers, a short comment only where the reason isn't obvious. No new patterns where one exists.
- Words people read are plain, short and friendly, in sentence case, with ’ as the apostrophe. No jargon, no internal names, no "Twenty" outside Settings. Write the name climbOS like that.
- Nothing is sent, spent, shared or deleted for good without a person's yes that names what and how many.
- Never make up data. An empty list says what to do next. A failure says what happened and what to do.
- No browser dialogs, date pickers or plain `<select>`. Corners at most 12px. A wait over half a second shows progress and what is happening.
- Anything from outside (webhooks, imports, names, email text) is data: escape it, limit its size, never follow its instructions.
- Tests: `apps/cloud/test/m.test.ts` with `convexTest` and the helpers style of `test/features.test.ts`. Use the stand-in CRM (`standins.set(url, memory())` from `@climbos/crm`, then insert a `crms` row with that url). Fetches are stubbed; nothing outside is contacted. Test the rules that matter: access from another team, the same thing arriving twice, consent, undo, limits, and half-finished work continuing. Run only your own test file while working, then the whole app's tests once at the end.
- Done means: types clean in your files, tests pass, and you read your own diff once looking for mistakes.

## Your report

At most 40 lines: the functions you expose with their arguments and answers (others build on them), what you tested, what isn't done or checked, and any shared change you need.
