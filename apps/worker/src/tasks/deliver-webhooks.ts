// Sends due outgoing webhooks (supabase/migrations/20261129190000_api.sql).
// Claims a batch with claim_webhook_deliveries(), sends each one signed
// (@climbos/webhooks), and records every attempt with
// record_webhook_attempt(), which schedules retries with backoff.
//
// The claim is a 2 minute lease. A batch must finish well inside it, or a
// second run would reclaim deliveries still being sent and send them twice.
// So the batch is small (16, 4 at a time), each request is limited to 10
// seconds (plus 5 for DNS), and no new delivery starts after 75 seconds:
// whatever is left stays claimed and goes out on a later run once the lease
// has passed. Worst case: 75 s + 15 s = 90 s, under the 120 s lease.

import { deliverWebhook, type Transport } from "@climbos/webhooks";
import type { Database } from "../db";
import type { JobContext } from "./context";

type Claimed = { id: string; url: string; secret: string; payload: unknown; event_type: string };

export type DeliverWebhooksDeps = {
  db: Database;
  /** Tests only: send through this fetch instead of the pinned HTTPS transport. */
  fetch?: typeof fetch;
  transport?: Transport;
  lookup?: (host: string) => Promise<string[]>;
  batchSize?: number;
  concurrency?: number;
  /** Per request, in milliseconds. */
  timeoutMs?: number;
  /** No delivery starts later than this after the claim, in milliseconds. */
  startDeadlineMs?: number;
  /** For tests. */
  clock?: () => number;
};

/** claim_webhook_deliveries() leases for 2 minutes. */
export const WEBHOOK_LEASE_MS = 120_000;
export const WEBHOOK_BATCH_SIZE = 16;
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_START_DEADLINE_MS = 75_000;

export function makeDeliverWebhooks(deps: DeliverWebhooksDeps) {
  const concurrency = Math.max(1, deps.concurrency ?? 4);
  const clock = deps.clock ?? Date.now;
  const startDeadlineMs = deps.startDeadlineMs ?? WEBHOOK_START_DEADLINE_MS;

  return async (_payload: unknown, ctx: JobContext) => {
    const claimedAt = clock();
    const batch = await deps.db.asService(async (q) => {
      const { rows } = await q.query<Claimed>(
        "select id, url, secret, payload, event_type from public.claim_webhook_deliveries($1)",
        [deps.batchSize ?? WEBHOOK_BATCH_SIZE],
      );
      return rows;
    });
    if (batch.length === 0) return;

    let sent = 0;
    let failed = 0;
    let deferred = 0;
    const queue = [...batch];
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let d = queue.shift(); d; d = queue.shift()) {
        if (clock() - claimedAt > startDeadlineMs || ctx.signal?.aborted) {
          // Too close to the lease's end, or the worker is stopping: leave it claimed for a later run.
          deferred += 1 + queue.length;
          queue.length = 0;
          return;
        }
        try {
          const result = await deliverWebhook(
            { id: d.id, url: d.url, secret: d.secret, payload: d.payload },
            {
              ...(deps.fetch ? { fetch: deps.fetch } : {}),
              ...(deps.transport ? { transport: deps.transport } : {}),
              ...(deps.lookup ? { lookup: deps.lookup } : {}),
              timeoutMs: deps.timeoutMs ?? WEBHOOK_TIMEOUT_MS,
            },
          );
          await deps.db.asService((q) =>
            q.query("select public.record_webhook_attempt($1, $2, $3, $4, $5)", [d.id, result.ok, result.statusCode, result.error, result.durationMs]),
          );
          if (result.ok) sent++;
          else failed++;
        } catch (e) {
          // One delivery's problem never stops the rest of the batch.
          failed++;
          ctx.log.warn("webhook delivery could not be recorded", { delivery_id: d.id, error: e });
        }
      }
    });
    await Promise.all(workers);
    ctx.log.info("webhooks delivered", { sent, failed, deferred });
  };
}
