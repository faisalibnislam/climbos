// profile_rerank: after the business profile changes, everything climbOS
// suggests is ranked again in the background (save_business_profile() queues
// it; one waits at a time). Debounced: it waits until the profile has been
// quiet for a few seconds, so a person typing triggers one run. Incremental:
// only the stages the change affects run (packages/leads/src/business-profile/
// rerank.ts compares hashes stored after the last run), and the relevance
// stage re-reads signals with their stored topics instead of mapping topics
// again. Respects the per-Mac pause (Admin › Devices › Background work): while
// paused it waits and says so. Progress: a percent across the stages, what is
// happening, and what is slow.

import { rerankPercent, rerankPlan, signalRelevance, RERANK_MAX_WAIT_MS, RERANK_QUIET_MS, RERANK_STAGE_LABEL, type ProfileTargets, type RerankStage } from "@climbos/leads/business-profile";
import { scoreStoredCompany, type StoredCompany } from "@climbos/leads";
import { termMatches } from "@climbos/leads/intent";
import { readLookalike } from "@climbos/leads/topics";
import type { Database } from "../db";
import { COMPANY_PROFILE_SQL, loadTargets } from "../business-profile";
import { runRequest, stopping, type JobContext, type Progress } from "./context";
import { generateOpportunities, loadTopics, refreshScores, type IntelDeps } from "./intel";
import { LOOKALIKE_SQL } from "./rescore";

export type RerankDeps = {
  db: Database;
  intel?: Omit<IntelDeps, "db">;
  /** True while this Mac's background work is paused (Admin › Devices); absent on the hosted worker. */
  paused?: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Rows per page (tests use small pages). */
  pageSize?: number;
};

const PAGE = 500;
const PAUSE_POLL_MS = 5_000;
const MAX_PAUSE_MS = 6 * 60 * 60_000;

type Row = StoredCompany & { id: string; lookalike_row?: unknown };
type Stat = { stage: RerankStage; rows: number; changed: number; ms: number };

const fmt = (n: number) => n.toLocaleString("en-GB");

export function makeProfileRerank(deps: RerankDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const size = deps.pageSize ?? PAGE;
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "profile_rerank", payload, ctx, async (request, progress) => {
      const ws = request.workspaceId;
      // 1. Debounce: wait for a quiet profile (at most RERANK_MAX_WAIT_MS).
      const start = now();
      for (;;) {
        const changed = await deps.db.asService(async (q) => (await q.query<{ at: string | null }>("select profile_changed_at::text as at from public.business_profiles where workspace_id = $1", [ws])).rows[0]?.at ?? null);
        const quietFor = changed ? now() - Date.parse(changed) : Number.POSITIVE_INFINITY;
        if (quietFor >= RERANK_QUIET_MS || now() - start >= RERANK_MAX_WAIT_MS || stopping(ctx)) break;
        progress.report({ stage: "Waiting for your edits to settle", detail: "Starts a few seconds after your last change", percent: 0 });
        await sleep(Math.min(1_000, RERANK_QUIET_MS - quietFor + 50));
      }
      const waitPause = pauseWaiter(deps, progress, sleep, now, ctx);

      const targets = await deps.db.asService((q) => loadTargets(q, ws));
      const stored = await deps.db.asService(async (q) => (await q.query<{ h: Record<string, string> | null }>("select rerank_hashes as h from public.business_profiles where workspace_id = $1", [ws])).rows[0]?.h ?? null);
      const plan = rerankPlan(targets, stored);
      const stats: Stat[] = [];
      const slowest = () => [...stats].sort((a, b) => b.ms - a.ms)[0];
      const report = (stage: RerankStage, share: number, detail: string) => {
        const slow = slowest();
        progress.report({ stage: RERANK_STAGE_LABEL[stage], detail: slow && slow.ms > 2_000 ? `${detail} · slowest so far: ${RERANK_STAGE_LABEL[slow.stage].toLowerCase()} (${fmt(slow.rows)}, ${(slow.ms / 1000).toFixed(1)} s)` : detail, percent: rerankPercent(plan, stage, share) });
      };
      if (!plan.length) {
        progress.report({ stage: "Nothing to re-rank", detail: "This change doesn't affect suggestions", percent: 100 });
        return { stages: [], note: "unchanged" };
      }

      let companyIds: string[] | null = null;
      for (const stage of plan) {
        if (stopping(ctx)) break;
        await waitPause();
        const t0 = now();
        if (stage === "fit") stats.push({ stage, ...(await rescoreFit(deps.db, ws, targets, size, (share, d) => report(stage, share, d), waitPause, ctx)), ms: 0 });
        else if (stage === "relevance") stats.push({ stage, ...(await rereadRelevance(deps.db, ws, targets, size, (share, d) => report(stage, share, d), waitPause, ctx)), ms: 0 });
        else {
          if (!deps.intel) continue;
          const intel: IntelDeps = { db: deps.db, ...deps.intel };
          companyIds ??= await deps.db.asService(async (q) =>
            (
              await q.query<{ id: string }>(
                `select c.id from public.companies c where c.workspace_id = $1
                   and (exists (select 1 from public.company_scores s where s.company_id = c.id)
                     or exists (select 1 from public.company_signals g where g.company_id = c.id and g.workspace_id = c.workspace_id and g.status = 'active'))
                 order by c.id`,
                [ws],
              )
            ).rows.map((r) => r.id),
          );
          const ids = companyIds;
          let done = 0;
          let changed = 0;
          for (let i = 0; i < ids.length; i += 2_000) {
            if (stopping(ctx)) break;
            await waitPause();
            const chunk = ids.slice(i, i + 2_000);
            if (stage === "scores") changed += (await refreshScores(intel, ws, { companyIds: chunk })).length;
            else {
              const r = await generateOpportunities(intel, ws, chunk);
              changed += r.created + r.updated;
            }
            done += chunk.length;
            report(stage, done / Math.max(1, ids.length), `${fmt(done)} of ${fmt(ids.length)} companies`);
          }
          stats.push({ stage, rows: ids.length, changed, ms: 0 });
        }
        stats[stats.length - 1]!.ms = now() - t0;
      }
      if (!stopping(ctx)) {
        await deps.db.asService((q) => q.query("update public.business_profiles set rerank_hashes = $2::jsonb where workspace_id = $1", [ws, JSON.stringify(targets.hashes)]));
      }
      progress.report({ stage: "Done", detail: stats.map((s) => `${RERANK_STAGE_LABEL[s.stage]}: ${fmt(s.changed)} changed`).join(" · "), percent: 100 });
      ctx.log.info("profile re-rank done", { workspace_id: ws, stages: stats });
      return { stages: stats };
    });
}

/** Waits while this Mac's background work is paused, saying so (and gives up after six hours). */
function pauseWaiter(deps: RerankDeps, progress: Progress, sleep: (ms: number) => Promise<void>, now: () => number, ctx: JobContext) {
  return async () => {
    if (!deps.paused) return;
    const since = now();
    while ((await deps.paused().catch(() => false)) && !stopping(ctx)) {
      if (now() - since > MAX_PAUSE_MS) throw new Error("Background work on this Mac stayed paused, so re-ranking stopped. It runs again after your next profile change.");
      progress.report({ stage: "Paused on this Mac", detail: "Background work is paused in Admin › Devices; re-ranking continues when it's resumed" });
      await sleep(PAUSE_POLL_MS);
    }
  };
}

/** Fit scores (who buys, exclusions) for every company, a page at a time; only changed scores are written. */
async function rescoreFit(db: Database, ws: string, targets: ProfileTargets, size: number, report: (share: number, detail: string) => void, waitPause: () => Promise<void>, ctx: JobContext) {
  const total = await db.asService(async (q) => (await q.query<{ n: number }>("select count(*)::int as n from public.companies where workspace_id = $1", [ws])).rows[0]?.n ?? 0);
  let after: string | null = null;
  let rows = 0;
  let changed = 0;
  for (;;) {
    if (stopping(ctx)) break;
    await waitPause();
    const page: { n: number; changed: number; last: string | null } = await db.asService(async (q) => {
      const { rows: list } = await q.query<Row & { fit_score: number | null; profile_excluded: string | null }>(
        `select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, c.fit_score, c.profile_excluded, ${COMPANY_PROFILE_SQL},
           coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status)) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
           ${LOOKALIKE_SQL}
         from public.companies c where c.workspace_id = $1 and ($2::uuid is null or c.id > $2::uuid) order by c.id limit $3`,
        [ws, after, size],
      );
      if (!list.length) return { n: 0, changed: 0, last: null };
      const scores = list
        .map((c) => ({ c, s: scoreStoredCompany({ ...c, lookalike: readLookalike(c.lookalike_row) }, targets.score) }))
        .filter(({ c, s }) => c.fit_score !== s.score || (c.profile_excluded ?? null) !== (s.excluded?.text ?? null))
        .map(({ c, s }) => ({ id: c.id, score: s.score, reasons: s.reasons, excluded: s.excluded?.text ?? null }));
      const n = scores.length ? Number((await q.query<{ n: number }>("select public.apply_fit_scores($1, $2::jsonb) as n", [ws, JSON.stringify(scores)])).rows[0]?.n ?? 0) : 0;
      return { n: list.length, changed: n, last: list[list.length - 1]!.id };
    });
    rows += page.n;
    changed += page.changed;
    report(total ? rows / total : 1, `${fmt(rows)} of ${fmt(total)} companies · ${fmt(changed)} changed`);
    if (page.n < size || !page.last) break;
    after = page.last;
  }
  return { rows, changed };
}

/** Each signal's relevance again (offers, pains, keywords, competitors, triggers, exclusions), with its stored topic. */
async function rereadRelevance(db: Database, ws: string, targets: ProfileTargets, size: number, report: (share: number, detail: string) => void, waitPause: () => Promise<void>, ctx: JobContext) {
  const [topics, total] = await db.asService(async (q) => [await loadTopics(q, ws), (await q.query<{ n: number }>("select count(*)::int as n from public.company_signals where workspace_id = $1 and relevance is not null", [ws])).rows[0]?.n ?? 0] as const);
  const byId = new Map(topics.map((t) => [t.id, t]));
  let after: string | null = null;
  let rows = 0;
  let changed = 0;
  for (;;) {
    if (stopping(ctx)) break;
    await waitPause();
    const page: { n: number; changed: number; last: string | null } = await db.asService(async (q) => {
      // Signals not mapped yet (relevance null) are left to the hourly mapping, which reads the profile too.
      const { rows: list } = await q.query<{ id: string; kind: string; title: string; reason: string | null; topic_id: string | null; relevance: number; excluded: string | null }>(
        `select s.id, s.kind, s.title, s.reason, s.topic_id, s.relevance, c.profile_excluded as excluded
         from public.company_signals s left join public.companies c on c.id = s.company_id
         where s.workspace_id = $1 and s.relevance is not null and ($2::uuid is null or s.id > $2::uuid) order by s.id limit $3`,
        [ws, after, size],
      );
      if (!list.length) return { n: 0, changed: 0, last: null };
      const updates = list
        .map((s) => {
          const text = [s.title, s.reason].filter(Boolean).join(". ");
          let relevance = s.excluded ? 0 : signalRelevance(targets, { id: s.id, kind: s.kind, text, topicId: s.topic_id }, byId).value;
          if (!s.excluded && !targets.offers.length && relevance < 1 && targets.terms.some((t) => termMatches(t, text))) relevance = 1;
          return { id: s.id, relevance, was: s.relevance };
        })
        .filter((u) => Math.abs(u.relevance - u.was) > 0.0005);
      if (updates.length) {
        await q.query(
          `update public.company_signals s set relevance = u.relevance from jsonb_to_recordset($2::jsonb) as u(id uuid, relevance real) where s.id = u.id and s.workspace_id = $1`,
          [ws, JSON.stringify(updates.map(({ id, relevance }) => ({ id, relevance })))],
        );
      }
      return { n: list.length, changed: updates.length, last: list[list.length - 1]!.id };
    });
    rows += page.n;
    changed += page.changed;
    report(total ? rows / total : 1, `${fmt(rows)} of ${fmt(total)} signals · ${fmt(changed)} changed`);
    if (page.n < size || !page.last) break;
    after = page.last;
  }
  return { rows, changed };
}
