// The outreach engine's Graphile tasks (apps/worker/src/outreach/*).
//
// Cron (crontab.ts):        outreach_tick (every minute), outreach_health (every 30
//                           minutes), outreach_warmup_tick (every 5), outreach_seeds
//                           (seed warm-up and placement checks, every 2), outreach_dmarc
//                           (hourly), outreach_domains_daily (once a day).
// Queued by the tick:       outreach_send, outreach_sync, outreach_warmup_send, each on
//                           the mailbox's own queue outreach_mb:<id> (one job at a time
//                           per mailbox, at most one waiting of each).
// Job requests (enqueue_job): outreach_domain_check, outreach_placement_test,
//                           outreach_personalise.

import { isUuid, type Database } from "../db";
import { makeOutreachAi } from "../ai";
import { engineDepsFromEnv, type EngineDeps } from "../outreach/deps";
import { checkPlacementTests, checkWorkspaceDomains, ingestDmarc, nodeResolver, sendPlacementTest, type DeliverabilityDeps } from "../outreach/deliverability";
import { runManagedCheck, runManagedHealth } from "../outreach/managed";
import { runOutreachHealth, runOutreachTick, sendNext } from "../outreach/engine";
import { syncMailbox } from "../outreach/inbound";
import { checkSeedWarmup, runWarmupTick, sendWarmup } from "../outreach/warmup";
import { PermanentError, runRequest, type JobContext } from "./context";

export type OutreachTaskDeps = Omit<DeliverabilityDeps, "db">;

/** Reacher, DNS and the shared AI runner from the environment. */
export function outreachDepsFromEnv(db: Database, env: NodeJS.ProcessEnv = process.env): OutreachTaskDeps {
  return { ...engineDepsFromEnv(env, db), ai: makeOutreachAi({ db, env }) };
}

const mailboxOf = (payload: unknown) => {
  const id = (payload as { mailbox_id?: unknown } | null)?.mailbox_id;
  return isUuid(id) ? id : null;
};

export function makeOutreachTasks(db: Database, base: OutreachTaskDeps) {
  const deps = (ctx: JobContext): DeliverabilityDeps => ({ ...base, db, log: ctx.log, signal: ctx.signal });
  return {
    outreach_tick: async (_p: unknown, ctx: JobContext) => {
      const s = await runOutreachTick(deps(ctx));
      if (s.queuedSends || s.unconfirmed) ctx.log.info("outreach tick", s);
    },
    outreach_send: async (p: unknown, ctx: JobContext) => {
      const id = mailboxOf(p);
      if (!id) return;
      const out = await sendNext(deps(ctx), id);
      if (out.kind === "sent") ctx.log.info("outreach email sent", { mailbox_id: id, what: out.what });
    },
    outreach_sync: async (p: unknown, ctx: JobContext) => {
      const id = mailboxOf(p);
      if (!id) return;
      const s = await syncMailbox(deps(ctx), id);
      if (s.replies || s.bounces) ctx.log.info("outreach sync", { mailbox_id: id, ...s });
    },
    outreach_health: async (_p: unknown, ctx: JobContext) => {
      const s = await runOutreachHealth(deps(ctx));
      if (s.paused || s.winners) ctx.log.info("outreach health", s);
      // climbOS's pool mailboxes: warm-up stages, pauses, and what the admin checklist shows.
      const m = await runManagedHealth(deps(ctx));
      if (m.advanced || m.paused) ctx.log.info("managed sending health", m);
    },
    // Admin › Managed sending's "Check now" (admin_outreach_check_now): sign-ins and DNS, nothing sent.
    outreach_managed_check: async (_p: unknown, ctx: JobContext) => {
      const s = await runManagedCheck({ ...deps(ctx), resolver: base.resolver ?? nodeResolver });
      ctx.log.info("managed sending check", s);
    },
    outreach_warmup_tick: async (_p: unknown, ctx: JobContext) => {
      await runWarmupTick(deps(ctx));
    },
    outreach_warmup_send: async (p: unknown, ctx: JobContext) => {
      const o = (p ?? {}) as { mailbox_id?: unknown; reply_of?: unknown };
      await sendWarmup(deps(ctx), { ...(isUuid(o.mailbox_id) ? { mailbox_id: o.mailbox_id } : {}), ...(isUuid(o.reply_of) ? { reply_of: o.reply_of } : {}) });
    },
    outreach_seeds: async (_p: unknown, ctx: JobContext) => {
      await checkSeedWarmup(deps(ctx));
      await checkPlacementTests(deps(ctx));
    },
    outreach_dmarc: async (_p: unknown, ctx: JobContext) => {
      const n = await ingestDmarc(deps(ctx));
      if (n) ctx.log.info("dmarc reports filed", { n });
    },
    outreach_domains_daily: async (_p: unknown, ctx: JobContext) => {
      await runManagedCheck({ ...deps(ctx), resolver: base.resolver ?? nodeResolver }).catch((error) => ctx.log.warn("managed sending check failed", { error }));
      const ws = await db.asService(async (q) => (await q.query<{ workspace_id: string }>("select distinct workspace_id from public.outreach_mailboxes limit 5000")).rows);
      for (const w of ws) {
        if (ctx.signal?.aborted) break;
        try {
          await checkWorkspaceDomains(deps(ctx), w.workspace_id);
        } catch (e) {
          ctx.log.warn("domain check failed", { workspace_id: w.workspace_id, error: e });
        }
      }
    },
    outreach_domain_check: (p: unknown, ctx: JobContext) =>
      runRequest(db, "outreach_domain_check", p, ctx, async (req, progress) => {
        progress.report({ stage: "Checking your sending domains" });
        return checkWorkspaceDomains(deps(ctx), req.workspaceId);
      }),
    outreach_placement_test: (p: unknown, ctx: JobContext) =>
      runRequest(db, "outreach_placement_test", p, ctx, async (req, progress) => {
        const testId = req.payload.test_id;
        if (!isUuid(testId)) throw new PermanentError("test_id is required.");
        const owns = await db.asService(async (q) => (await q.query("select 1 from public.outreach_placement_tests where id = $1 and workspace_id = $2", [testId, req.workspaceId])).rows.length > 0);
        if (!owns) throw new PermanentError("Test not found.");
        progress.report({ stage: "Sending the test emails" });
        return sendPlacementTest(deps(ctx), testId);
      }),
    outreach_personalise: (p: unknown, ctx: JobContext) =>
      runRequest(db, "outreach_personalise", p, ctx, async (req, progress) => personalise(deps(ctx), req.workspaceId, req.payload.batch_id, req.requestedBy, progress)),
  };
}

/** Writes an AI first line ({{first_line}}) for everyone in a draft campaign who doesn't have one yet. */
export async function personalise(d: EngineDeps, ws: string, batchId: unknown, actor: string | null, progress: { report: (u: { stage: string; detail?: string; percent?: number }) => void }) {
  if (!isUuid(batchId)) throw new PermanentError("batch_id is required.");
  if (!actor) throw new PermanentError("Someone has to ask for this.");
  if (!d.ai?.firstLine) throw new PermanentError("AI isn't set up for this workspace.");
  const items = await d.db.asService(async (q) => {
    const b = (await q.query<{ status: string; engine: string }>("select status::text, engine from public.outreach_batches where id = $1 and workspace_id = $2", [batchId, ws])).rows[0];
    if (!b || b.engine !== "v2") throw new PermanentError("Campaign not found.");
    if (b.status !== "draft") throw new PermanentError("First lines can only be written before you ask for approval.");
    return (
      await q.query<{ id: string; vars: Record<string, string>; category: string | null; description: string | null }>(
        `select i.id, i.vars, co.category, left(coalesce(to_jsonb(co) ->> 'description', ''), 400) as description
         from public.outreach_items i left join public.companies co on co.id = i.company_id
         where i.batch_id = $1 and coalesce(i.vars ->> 'first_line', '') = '' order by i.created_at limit 500`,
        [batchId],
      )
    ).rows;
  });
  let done = 0;
  let failed = 0;
  for (const [n, it] of items.entries()) {
    progress.report({ stage: "Writing first lines", detail: `${n + 1} of ${items.length}`, percent: (n / Math.max(1, items.length)) * 100 });
    const facts = Object.fromEntries(
      Object.entries({ company: it.vars.company, website: it.vars.website, city: it.vars.city, their_role: it.vars.title, category: it.category, about: it.description }).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== ""),
    );
    const r = await d.ai.firstLine({ workspaceId: ws, actor, itemId: it.id, facts });
    if (!r.ok) {
      failed += 1;
      if (/credits|limit|isn't set up/i.test(r.error)) break;
      continue;
    }
    const saved = await d.db.asService(async (q) =>
      (await q.query("update public.outreach_items i set vars = i.vars || jsonb_build_object('first_line', $2::text) from public.outreach_batches b where i.id = $1 and b.id = i.batch_id and b.status = 'draft' returning i.id", [it.id, r.value.slice(0, 300)])).rows.length,
    );
    done += saved;
  }
  return { written: done, failed, total: items.length };
}
