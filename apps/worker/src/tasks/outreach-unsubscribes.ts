// Unsubscribes that came in through the team's relay (apps/relay
// unsubscribe.ts). In the Mac app the links in outreach email point at the
// relay, which is always online, so a recipient can unsubscribe while every
// Mac is asleep. The Mac holding the sending lease pulls the queued tokens
// every few minutes (and before each tick's sends would matter), checks each
// signature with the team's unsubscribe secret, and applies it exactly as the
// web app's /u/[token] does: unsubscribe_contact() (the contact's
// unsubscribed_at, the workspace suppression list, journeys), plus the
// person's open outreach: not yet emailed are skipped, part-way are opted out.
// A token whose signature doesn't match is dropped. Then the batch is acknowledged.

import { verifyUnsubscribeToken } from "@climbos/journeys";
import type { Database } from "../db";
import type { Log } from "../log";
import { markItem } from "../outreach/engine";

export interface UnsubscribeRelay {
  pull(limit: number): Promise<{ items: { id: number; token: string; at: number }[]; more: boolean }>;
  ack(upTo: number): Promise<void>;
}

export type UnsubscribePullSummary = { applied: number; invalid: number; batches: number };

export async function runUnsubscribePull(db: Database, relay: UnsubscribeRelay, secret: string, log?: Log, opts: { maxBatches?: number } = {}): Promise<UnsubscribePullSummary> {
  const s: UnsubscribePullSummary = { applied: 0, invalid: 0, batches: 0 };
  if (!secret || secret.length < 32) return s;
  for (let b = 0; b < (opts.maxBatches ?? 20); b++) {
    const { items, more } = await relay.pull(500);
    if (!items.length) break;
    s.batches += 1;
    for (const it of items) {
      const ids = verifyUnsubscribeToken(secret, it.token);
      if (!ids) {
        s.invalid += 1;
        continue;
      }
      await db.asService(async (q) => {
        await q.query("select public.unsubscribe_contact($1::uuid, $2::uuid)", [ids.workspaceId, ids.contactId]);
        const open = await q.query<{ id: string; status: string }>(
          "select id, status from public.outreach_items where workspace_id = $1 and contact_id = $2 and status in ('queued', 'emailed', 'pushed')",
          [ids.workspaceId, ids.contactId],
        );
        for (const i of open.rows) await markItem(q, ids.workspaceId, i.id, i.status === "queued" ? "skipped" : "opted_out", "unsubscribed");
      }).catch((error) => {
        // A token for a workspace or contact this computer doesn't have: nothing to apply.
        log?.warn("unsubscribe from the relay not applied", { error: error instanceof Error ? error.message : String(error) });
      });
      s.applied += 1;
    }
    await relay.ack(items[items.length - 1]!.id);
    if (!more) break;
  }
  if (s.applied || s.invalid) log?.info("unsubscribes from the relay", s);
  return s;
}
