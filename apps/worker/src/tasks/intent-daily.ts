// Buying intent, kept fresh:
//
// intent_engagement (hourly): records each workspace's new first-party
// engagement (clicks, visits, forms, survey answers, opens; replies are
// recorded at once by a trigger) with one SQL call per workspace that has
// anything new (public.intent_collect_engagement).
//
// intent_daily (daily): per workspace with signals, rescoring for decay and
// keeping today's scores (public.intent_daily), then learning weights from
// its won and lost deals (packages/leads/src/intent/learn.ts) once it has
// enough, and the extra steps passed in (the weekly AI "likely need" match
// and the notifications). One workspace failing never stops the others.

import { learnWeights, type ClosedDeal, type LearnOutcome, type PastSignal } from "@climbos/leads/intent";
import type { Database, Queryable } from "../db";
import { stopping, type JobContext } from "./context";

export type IntentStep = (q: Queryable, workspaceId: string, ctx: JobContext) => Promise<void>;

export type IntentDailyDeps = {
  db: Database;
  now?: () => Date;
  /** Extra per-workspace steps after scoring (AI match, notifications). Each runs in its own transaction. */
  steps?: { name: string; run: (workspaceId: string, ctx: JobContext) => Promise<void> }[];
};

export function makeIntentEngagement(deps: { db: Database }) {
  return async (_payload: unknown, ctx: JobContext) => {
    const workspaces = await deps.db.asService(async (q) => (await q.query<{ workspace_id: string }>("select workspace_id from public.intent_engagement_workspaces()")).rows);
    let added = 0;
    for (const { workspace_id } of workspaces) {
      if (stopping(ctx)) break;
      try {
        added += await deps.db.asService(async (q) => Number((await q.query<{ n: number }>("select public.intent_collect_engagement($1) as n", [workspace_id])).rows[0]?.n ?? 0));
      } catch (e) {
        ctx.log.warn("intent engagement failed", { workspace_id, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
      }
    }
    if (workspaces.length) ctx.log.info("intent engagement done", { workspaces: workspaces.length, added });
  };
}

/** Learns weights for one workspace from its closed deals and stores them (or why not yet). */
export async function learnForWorkspace(q: Queryable, workspaceId: string, now: Date): Promise<LearnOutcome> {
  const deals = (
    await q.query<{ company_id: string; won: boolean; closed_at: string }>(
      `select d.company_id, d.stage = 'won' as won, coalesce(d.closed_at, d.updated_at)::text as closed_at
       from public.deals d where d.workspace_id = $1 and d.company_id is not null and d.stage in ('won', 'lost')
       order by coalesce(d.closed_at, d.updated_at) desc limit 2000`,
      [workspaceId],
    )
  ).rows;
  const ids = [...new Set(deals.map((d) => d.company_id))];
  const signals = ids.length
    ? (
        await q.query<{ company_id: string; kind: string; at: string }>(
          "select company_id, kind, coalesce(event_at, detected_at)::text as at from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[])",
          [workspaceId, ids],
        )
      ).rows
    : [];
  const outcome = learnWeights(
    deals.map((d): ClosedDeal => ({ companyId: d.company_id, won: d.won, closedAt: d.closed_at })),
    signals.map((s): PastSignal => ({ companyId: s.company_id, kind: s.kind, at: s.at })),
    now,
  );
  const stored = outcome.ok ? outcome.learned : { weights: {}, deals: outcome.deals, reason: outcome.reason, at: now.toISOString() };
  await q.query(
    `insert into public.intent_settings (workspace_id, learned) values ($1, $2::jsonb)
     on conflict (workspace_id) do update set learned = excluded.learned`,
    [workspaceId, JSON.stringify(stored)],
  );
  return outcome;
}

export function makeIntentDaily(deps: IntentDailyDeps) {
  const now = deps.now ?? (() => new Date());
  return async (_payload: unknown, ctx: JobContext) => {
    const workspaces = await deps.db.asService(async (q) => (await q.query<{ workspace_id: string }>("select workspace_id from public.intent_workspaces()")).rows);
    const tally = { workspaces: workspaces.length, scored: 0, learned: 0, failed: 0 };
    for (const { workspace_id } of workspaces) {
      if (stopping(ctx)) break;
      try {
        await deps.db.asService(async (q) => {
          tally.scored += Number((await q.query<{ n: number }>("select public.intent_daily($1) as n", [workspace_id])).rows[0]?.n ?? 0);
          const learned = await learnForWorkspace(q, workspace_id, now());
          if (learned.ok) {
            tally.learned += 1;
            // The new weights apply at once.
            await q.query("select public.intent_recompute($1, null, null)", [workspace_id]);
          }
        });
      } catch (e) {
        tally.failed += 1;
        ctx.log.warn("intent daily failed", { workspace_id, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
        continue;
      }
      for (const step of deps.steps ?? []) {
        if (stopping(ctx)) break;
        try {
          await step.run(workspace_id, ctx);
        } catch (e) {
          ctx.log.warn(`intent ${step.name} failed`, { workspace_id, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
        }
      }
    }
    ctx.log.info("intent daily done", tally);
  };
}
