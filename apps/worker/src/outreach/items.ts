// One person's outreach ending: kept apart from the engine (engine.ts) so the unsubscribe pull
// (tasks/outreach-unsubscribes.ts) doesn't bring the mail transports along (it runs in the Mac app's background
// window, which has no raw TCP).

import type { Queryable } from "../db";

const ACTIVITY: Record<string, string> = {
  replied: "Replied to outreach",
  opted_out: "Asked to stop outreach emails",
  bounced: "Outreach email bounced",
  finished: "No reply to outreach",
  stopped: "Outreach stopped",
};

/**
 * Ends (or moves) one person's outreach and records what it means: an
 * activity, contacts.outreach_status, a suppression for an opt-out, the
 * address marked invalid for a hard bounce. False when nothing changed.
 */
export async function markItem(q: Queryable, ws: string, itemId: string, status: "replied" | "opted_out" | "bounced" | "finished" | "stopped" | "skipped", outcome: string | null, excerpt?: string | null): Promise<boolean> {
  const { rows } = await q.query<{ contact_id: string; company_id: string | null; batch_id: string; email: string }>(
    `update public.outreach_items set status = $3, outcome = coalesce($4, outcome),
       replied_at = case when $3 = 'replied' then coalesce(replied_at, now()) else replied_at end,
       reply_excerpt = coalesce(left($5, 600), reply_excerpt),
       finished_at = coalesce(finished_at, now()), next_send_at = null,
       sub_next_at = case when $3 in ('opted_out', 'bounced', 'stopped') then null else sub_next_at end, updated_at = now()
     where id = $1 and workspace_id = $2 and status <> $3 and status not in ('opted_out', 'bounced', 'finished', 'stopped', 'skipped')
       and ($3 <> 'replied' or status <> 'replied')
     returning contact_id, company_id, batch_id, email`,
    [itemId, ws, status, outcome ? outcome.slice(0, 60) : null, excerpt ?? null],
  );
  const it = rows[0];
  if (!it) return false;
  if (status === "skipped") return true;
  await q.query("update public.contacts set outreach_status = $3, outreach_at = now() where id = $1 and workspace_id = $2", [it.contact_id, ws, status]);
  const title = ACTIVITY[status];
  if (title)
    await q.query("insert into public.activities (workspace_id, contact_id, company_id, kind, title, details) values ($1, $2, $3, $4, $5, $6::jsonb)", [
      ws,
      it.contact_id,
      it.company_id,
      `outreach.${status}`,
      title,
      JSON.stringify({ batch_id: it.batch_id, item_id: itemId, outcome, excerpt: excerpt ? excerpt.slice(0, 300) : undefined }),
    ]);
  if (status === "opted_out") {
    await q.query("insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'asked to stop (outreach reply)') on conflict (workspace_id, value) do nothing", [ws, it.email]);
    await q.query("update public.contacts set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = $1 and workspace_id = $2", [it.contact_id, ws]);
  }
  if (status === "bounced") await q.query("update public.contacts set email_status = 'invalid' where id = $1 and workspace_id = $2", [it.contact_id, ws]);
  return true;
}
