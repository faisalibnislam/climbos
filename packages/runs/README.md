# @climbos/runs: Make it happen

"Make it happen" turns an Ask climbOS recommendation into work climbOS does.
Each playbook (`packages/plan/src/advisor/playbooks.ts`) maps to a **recipe**: an
ordered list of typed **actions**. Recipes and actions are code. The model only
fills a recipe's parameters, and the recipe's own zod schema validates and clamps
them.

## How a run works

1. **Plan** (web, `apps/web/src/app/run-actions.ts` → `makeItHappen`). The recipe's
   `defaults()` reads the business profile, lead targets and the workspace's data
   (`PlanData`). If the recipe has a `planner`, the model fills its fields (one
   `playbook_plan` AI run, 1 credit). `inputs()` lists what the owner sees and can
   change; `estimateRun()` gives each step's preview line, credits and time.
2. **Inputs**. The run screen (`/app/<slug>/runs/<id>`) renders every input
   generically: choice, multi (with "+ add"), text, number, budget, date, rows
   (one decision per deal or client), file (a CSV through the import flow) and
   connection (one-click Gmail/Outlook). Guessed values are marked for the owner
   to confirm.
3. **Start**. `start_playbook_run()` reserves the estimated credits and queues a
   `playbook_run` job. The worker (`apps/worker/src/tasks/playbook-run.ts`) runs
   the steps with database-backed services (`apps/worker/src/playbook-services.ts`),
   saving the state after each step and recording everything it makes.
4. **Pause, result, undo, repeat**. A step can ask the owner something mid-run
   (`ctx.ask`); the run pauses and carries on with the answer. Anything that sends
   messages or spends money waits in Approvals. Unused credits come back. "Undo
   this run" removes what it made (`undo_playbook_run()`), and "Do this every week"
   repeats it (`playbook_schedules`).

## Adding a playbook

1. **Find or add actions** in `src/actions/<module>.ts`. An action is:

   ```ts
   export const publish = defineAction({
     key: "pages.publish",                 // "<module>.<verb>", never renamed
     title: "Publish a landing page",
     params: z.object({ from: line(40, "draft"), budget: count(0, 50_000, 0) }),
     estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 5, text: "Publish the page after you approve it", approval: true }),
     async run(p, ctx) {
       const prev = outputOf<{ pageId: string }>(ctx, p.from);   // an earlier step's output
       ctx.progress("asking for approval", 50);                   // live progress
       const page = await ctx.services.pages.requestPublish(prev.pageId);
       await ctx.record({ kind: "page", ref: page.id, label: page.title, link: `pages/${page.id}` }); // for the result and undo
       return { output: { pageId: page.id }, summary: "Sent the page to Approvals." };
     },
   });
   ```

   - Use the helpers in `src/schemas.ts` (`count`, `line`, `phrases`, `ids`, `url`,
     `day`, `decisions`): they clamp instead of failing. Put new limits in `src/limits.ts`.
   - Anything that sends or spends must end in an existing approval request
     (`request_outreach_approval`, `request_page_publish`, `request_ad_campaign_launch`,
     …), never send directly. Outreach stays on the owner's own Gmail or Outlook.
   - Record every object as it is made (`ctx.record`). Mark things that can't be
     undone with `reversible: false`. New item kinds need a branch in
     `undo_playbook_run()` and a label in `src/display.ts`.
   - For changes on a site climbOS can't edit, return a fix brief:
     `return { output, summary, briefs: [{ title, summary, items: [{ what, where, why, snippet }] }] }`
     (or use the `site.fix_brief` action). The result page shows it with "Email it".
   - For budgets, declare an input `{ kind: "budget", currency: "USD" }`; the value is
     whole cents. Launches still go through Approvals and the ad caps.
   - AI inside a step goes through a service (like `services.drafts`) that the worker
     implements with `runAiWith` and `start_playbook_ai_run`, so it is paid from the
     reservation. Add a feature to `ai_feature_cost()` and `apps/web/src/lib/ai-features.ts`.
   - If the action needs new database work, add it to `RunServices` in
     `src/types.ts`, implement it in `apps/worker/src/playbook-services.ts` (as the
     run's owner, through existing SQL functions where they exist) and in the fake
     in `src/testing.ts`.
   - Add the action's list to `src/actions/index.ts` (one line per module file).

2. **Write the recipe** in `src/recipes/<module>.ts` with `defineRecipe`: `params`
   (a zod object of clamping helpers), `defaults(ctx)`, optional `refresh`,
   optional `planner` (schema, instructions, `apply`), `inputs(params, facts,
   guessed)`, `steps(params)`, and `repeatable` + `weekly(params)` if a weekly
   repeat makes sense.

3. **Register it**: one line in `src/recipes/index.ts` (`...pagesRecipes`). The
   registry checks the key is a real playbook. Until then the playbook runs as a
   guided checklist (`src/recipes/fallback.ts`).

4. **Test it**: params and estimates in `src/actions.test.ts`, the recipe end to end
   with the fakes in `src/recipes.test.ts`, and, for new database work, a PGlite
   test like `tests/playbook-worker.test.ts`.

## Files

- `src/types.ts`: runs, inputs, actions, recipes, services.
- `src/engine.ts`: `estimateRun`, `executeRun` (resumable), `storedEstimate`.
- `src/plan.ts`: `planRun`, `replanRun`, `describeRun`.
- `src/state.ts`: the run state machine (mirrored by the SQL functions).
- `src/inputs.ts`: reading the run screen's form and what's missing.
- `src/display.ts`: plan-item states and wording (safe in the browser).
- `src/ai/`: the planner's model call and personal-email drafting with checks.
- `src/actions/`, `src/recipes/`: the catalog and the recipes, one file per module.
- `src/testing.ts`: an in-memory workspace for tests.

Database: `supabase/migrations/20261130180000_make_it_happen.sql`.
