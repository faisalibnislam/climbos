// deliver_notification_emails (cron, every minute): emails each person the
// notifications they asked for by email in Settings › Notifications
// (supabase/migrations/20261130190000_user_settings.sql). The claim marks
// every new notification as handled for email, and returns only the wanted
// ones, so each is emailed at most once. A failed send is logged, not retried.
//
// Off until RESEND_API_KEY, NOTIFICATIONS_FROM_EMAIL ("climbOS
// <notifications@climbos.app>") and APP_URL are all set; then nothing is
// claimed, so turning it on later doesn't email old notifications (the claim
// only looks at the last hour anyway).

import type { Database } from "../db";
import type { JobContext } from "./context";

export type ClaimedEmail = { id: string; user_id: string; kind: string; title: string; body: string | null; link: string | null; email: string; name: string | null };

export type NotificationEmailDeps = {
  db: Database;
  apiKey?: string;
  from?: string;
  appUrl?: string;
  fetch?: typeof fetch;
  batchSize?: number;
};

export function notificationEmailDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<NotificationEmailDeps, "db"> {
  return {
    apiKey: env.RESEND_API_KEY?.trim() || undefined,
    from: env.NOTIFICATIONS_FROM_EMAIL?.trim() || undefined,
    appUrl: env.APP_URL?.trim().replace(/\/+$/, "") || undefined,
  };
}

/** The message for one notification: plain text, a link into the app, and where to change what gets emailed. */
export function notificationEmail(n: ClaimedEmail, appUrl: string): { subject: string; text: string } {
  const slug = /^\/app\/([a-z0-9-]+)(?:[/?#]|$)/.exec(n.link ?? "")?.[1];
  const open = n.link && n.link.startsWith("/") && !n.link.startsWith("//") ? `${appUrl}${n.link}` : `${appUrl}/app`;
  const settings = slug ? `${appUrl}/app/${slug}/settings/notifications` : `${appUrl}/app`;
  const hello = n.name?.trim() ? `Hi ${n.name.trim().split(/\s+/)[0]},` : "Hi,";
  const text = [hello, "", n.title, ...(n.body ? ["", n.body] : []), "", `Open it: ${open}`, "", "—", `You get this because it's on in your notification settings. Change what we email you: ${settings}`].join("\n");
  return { subject: n.title.slice(0, 150), text };
}

export function makeDeliverNotificationEmails(deps: NotificationEmailDeps) {
  const doFetch = deps.fetch ?? fetch;
  return async (_payload: unknown, ctx: JobContext) => {
    if (!deps.apiKey || !deps.from || !deps.appUrl) return;
    const appUrl = deps.appUrl;
    const rows = await deps.db.asService(async (q) => {
      const { rows } = await q.query<ClaimedEmail>(
        "select id, user_id, kind, title, body, link, email, name from public.claim_notification_deliveries('email', $1)",
        [deps.batchSize ?? 50],
      );
      return rows;
    });
    let sent = 0;
    let failed = 0;
    for (const n of rows) {
      if (ctx.signal?.aborted) break;
      if (!n.email) continue;
      const { subject, text } = notificationEmail(n, appUrl);
      try {
        const res = await doFetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${deps.apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `notification-${n.id}` },
          body: JSON.stringify({ from: deps.from, to: [n.email], subject, text }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) sent += 1;
        else {
          failed += 1;
          ctx.log.warn("notification email failed", { status: res.status, kind: n.kind });
        }
      } catch {
        failed += 1;
        ctx.log.warn("notification email failed", { kind: n.kind });
      }
    }
    if (sent || failed) ctx.log.info("notification emails", { sent, failed });
  };
}
