// playbook_run: runs a "Make it happen" plan (packages/runs) step by step.
// Payload (on the job request): { run_id }.
//
// The run is claimed (queued -> running), its params are validated and
// clamped by the recipe again, and the engine carries on from the stored
// cursor. Everything the run makes is recorded at once in playbook_run_items.
// The run ends paused for the owner, done or failed (finish_playbook_run
// settles the reserved credits). On a worker shutdown it goes back to the
// queue and carries on from the step it was on.
//
// playbook_schedules (cron): starts weekly repeats that are due and fails
// runs that stopped reporting.

import { executeRun, recipeFor, type NewItem, type RunServices } from "@climbos/runs";
import { isUuid, type Database } from "../db";
import type { Log } from "../log";
import { makeRunDrafter, makeRunTitleWriter, makeRunWriter, type WorkerAiOptions } from "../ai";
import { playbookServices, type PlaybookServiceDeps, type RunIdentity } from "../playbook-services";
import { PermanentError, runRequest, type JobContext } from "./context";

export type PlaybookRunDeps = {
  db: Database;
  /** Builds the run's services; tests inject fakes. Defaults to the database-backed ones. */
  services?: (run: RunIdentity) => RunServices;
  serviceDeps?: Omit<PlaybookServiceDeps, "db" | "drafts">;
  ai?: Omit<WorkerAiOptions, "db">;
};

type RunRow = {
  id: string;
  workspace_id: string;
  slug: string;
  playbook_key: string;
  params: unknown;
  state: Record<string, unknown> | null;
  recommendation_id: string | null;
  schedule_id: string | null;
  started_by: string | null;
};

export function makePlaybookRun(deps: PlaybookRunDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "playbook_run", payload, ctx, async (request, progress) => {
      const runId = request.payload.run_id;
      if (!isUuid(runId)) throw new PermanentError("run_id is required.");
      const ws = request.workspaceId;
      const row = await deps.db.asService(async (q) =>
        (
          await q.query<RunRow>(
            `update public.playbook_runs p set status = 'running', updated_at = now()
             from public.workspaces w
             where p.id = $1 and p.workspace_id = $2 and w.id = p.workspace_id and p.status = 'queued' and not p.checklist
             returning p.id, p.workspace_id, w.slug, p.playbook_key, p.params, p.state, p.recommendation_id, p.schedule_id, p.started_by`,
            [runId, ws],
          )
        ).rows[0],
      );
      if (!row) {
        ctx.log.warn("playbook run not queued; skipping", { run_id: runId });
        return { run_id: runId, skipped: true };
      }
      const finish = (status: "done" | "needs_input" | "failed", state: unknown, error: string | null = null) =>
        deps.db.asService((q) => q.query("select public.finish_playbook_run($1, $2, $3::jsonb, $4)", [row.id, status, state === null ? null : JSON.stringify(state), error]));

      const recipe = recipeFor(row.playbook_key);
      if (!recipe || recipe.checklist || !row.started_by) {
        await finish("failed", null, recipe ? "This run has no one to run it as." : "climbOS can't run this playbook yet.");
        return { run_id: row.id, status: "failed" };
      }
      const identity: RunIdentity = { workspaceId: ws, userId: row.started_by, runId: row.id, requestId: request.id };
      const services =
        deps.services?.(identity) ??
        playbookServices(
          {
            db: deps.db,
            leads: deps.serviceDeps!.leads,
            enrich: deps.serviceDeps!.enrich,
            appUrl: deps.serviceDeps!.appUrl,
            ...(deps.serviceDeps!.pages ? { pages: deps.serviceDeps!.pages } : {}),
            drafts: makeRunDrafter({ db: deps.db, ...deps.ai, runId: row.id, workspaceId: ws, log: (m, d) => ctx.log.warn(m, { detail: d }) }),
            site: { titles: makeRunTitleWriter({ db: deps.db, ...deps.ai, runId: row.id, workspaceId: ws, log: (m, d) => ctx.log.warn(m, { detail: d }) }), ...deps.serviceDeps!.site },
            copy: makeRunWriter({ db: deps.db, ...deps.ai, runId: row.id, workspaceId: ws, log: (m, d) => ctx.log.warn(m, { detail: d }) }),
          },
          identity,
        );
      const store = {
        save: async (state: unknown) => {
          await deps.db.asService((q) => q.query("update public.playbook_runs set state = $3::jsonb, updated_at = now() where id = $1 and workspace_id = $2", [row.id, ws, JSON.stringify(state)]));
        },
        record: async (item: NewItem) => {
          await deps.db.asService((q) =>
            q.query(
              `insert into public.playbook_run_items (workspace_id, run_id, kind, ref, label, link, undo, reversible)
               values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
              [ws, row.id, item.kind, item.ref.slice(0, 100), item.label.slice(0, 300) || item.kind, item.link ?? null, JSON.stringify(item.undo ?? {}), item.reversible !== false],
            ),
          );
        },
      };
      const stored = row.state && Array.isArray((row.state as { steps?: unknown }).steps) ? row.state : null;
      try {
        const result = await executeRun(
          recipe,
          row.params,
          { id: row.id, workspaceId: ws, slug: row.slug, startedBy: row.started_by, recommendationId: row.recommendation_id, scheduled: !!row.schedule_id },
          stored,
          { services, store, progress: (stage, detail, percent) => progress.report({ stage, ...(detail ? { detail } : {}), ...(percent !== undefined ? { percent } : {}) }), ...(ctx.signal ? { signal: ctx.signal } : {}) },
        );
        if (result.status === "stopped") {
          await deps.db.asService(async (q) => {
            await q.query("update public.playbook_runs set status = 'queued', updated_at = now() where id = $1 and status = 'running'", [row.id]);
            await q.query("select public.enqueue_playbook_job($1)", [row.id]);
          });
          return { run_id: row.id, status: "queued" };
        }
        await finish(result.status, result.state, result.status === "failed" ? result.error : null);
        ctx.log.info("playbook run step finished", { run_id: row.id, status: result.status, playbook: row.playbook_key });
        return { run_id: row.id, status: result.status };
      } catch (e) {
        // Anything the engine didn't catch (the database, a bad recipe): the run fails, its credits come back.
        const message = e instanceof Error ? e.message : "The run failed.";
        await finish("failed", null, message.slice(0, 500)).catch(() => undefined);
        throw new PermanentError(message);
      }
    });
}

export const STUCK_RUN_HOURS = 2;

/** Starts due weekly repeats and fails runs that stopped reporting. */
export function makePlaybookSchedules(deps: { db: Database; log?: Log }) {
  return async (_payload: unknown, ctx: JobContext) => {
    const started = await deps.db.asService(async (q) => Number((await q.query<{ n: number }>("select public.start_scheduled_playbook_runs(20) as n")).rows[0]?.n ?? 0));
    const stuck = await deps.db.asService(async (q) =>
      (await q.query<{ id: string }>(`select id from public.playbook_runs where status = 'running' and updated_at < now() - make_interval(hours => $1) limit 50`, [STUCK_RUN_HOURS])).rows,
    );
    for (const r of stuck) {
      await deps.db.asService((q) => q.query("select public.finish_playbook_run($1, 'failed', null, $2)", [r.id, "The run stopped responding. Try again to carry on from where it stopped."]));
    }
    if (started || stuck.length) ctx.log.info("playbook schedules", { started, stuck: stuck.length });
  };
}
