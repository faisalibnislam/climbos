// Sends due outgoing webhooks (supabase/migrations/20261129190000_api.sql).
// Claims a batch with claim_webhook_deliveries(), sends each one signed
// (@climbos/webhooks), and records every attempt with
// record_webhook_attempt(), which schedules retries with backoff.

import { lookup as dnsLookup } from "node:dns/promises";
import { deliverWebhook } from "@climbos/webhooks";
import type { Database } from "../db";
import type { JobContext } from "./context";

type Claimed = { id: string; url: string; secret: string; payload: unknown; event_type: string };

export type DeliverWebhooksDeps = {
  db: Database;
  fetch?: typeof fetch;
  lookup?: (host: string) => Promise<string[]>;
  batchSize?: number;
  concurrency?: number;
};

const defaultLookup = async (host: string) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

export function makeDeliverWebhooks(deps: DeliverWebhooksDeps) {
  const send = deps.fetch ?? fetch;
  const lookup = deps.lookup ?? defaultLookup;
  const concurrency = Math.max(1, deps.concurrency ?? 4);

  return async (_payload: unknown, ctx: JobContext) => {
    const batch = await deps.db.asService(async (q) => {
      const { rows } = await q.query<Claimed>(
        "select id, url, secret, payload, event_type from public.claim_webhook_deliveries($1)",
        [deps.batchSize ?? 50],
      );
      return rows;
    });
    if (batch.length === 0) return;

    let sent = 0;
    let failed = 0;
    const queue = [...batch];
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let d = queue.shift(); d; d = queue.shift()) {
        const result = await deliverWebhook({ id: d.id, url: d.url, secret: d.secret, payload: d.payload }, { fetch: send, lookup });
        await deps.db.asService((q) =>
          q.query("select public.record_webhook_attempt($1, $2, $3, $4, $5)", [d.id, result.ok, result.statusCode, result.error, result.durationMs]),
        );
        if (result.ok) sent++;
        else failed++;
      }
    });
    await Promise.all(workers);
    ctx.log.info("webhooks delivered", { sent, failed });
  };
}
