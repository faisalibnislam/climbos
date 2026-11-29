import "server-only";
import webpush from "web-push";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPushServiceEndpoint } from "@/lib/push-endpoints";
import { createAdminClient } from "@/lib/supabase/admin";

// Browser push for notifications (web-push, MPL-2.0). Only used when the
// VAPID keys are configured; otherwise every function here does nothing.

export type PushPayload = { title: string; body?: string | null; url?: string | null; tag?: string };

type Subscription = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string };

export function pushConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim());
}

function vapid() {
  return {
    subject: process.env.VAPID_SUBJECT?.trim() || "mailto:support@climbos.app",
    publicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!.trim(),
    privateKey: process.env.VAPID_PRIVATE_KEY!.trim(),
  };
}

/** Keeps a push small and points it only at an app path. */
export function pushBody(p: PushPayload): string {
  const url = p.url && p.url.startsWith("/") && !p.url.startsWith("//") ? p.url : "/app";
  return JSON.stringify({ title: p.title.slice(0, 120), body: p.body?.slice(0, 240) ?? "", url, tag: p.tag });
}

/** Sends to the given subscriptions; deletes the ones the push service says are gone. Returns how many were delivered. */
async function sendAll(admin: SupabaseClient, subs: Subscription[], payload: PushPayload): Promise<number> {
  const body = pushBody(payload);
  const gone: string[] = [];
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      // Subscriptions saved before the push-service check: never send, and drop them.
      if (!isPushServiceEndpoint(s.endpoint)) {
        gone.push(s.id);
        return;
      }
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          vapidDetails: vapid(),
          TTL: 60 * 60 * 24,
          timeout: 10_000,
        });
        sent++;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) gone.push(s.id);
      }
    }),
  );
  if (gone.length) await admin.from("web_push_subscriptions").delete().in("id", gone);
  return sent;
}

/** Pushes to one person's own devices (used by "Send a test"). */
export async function pushToUser(userId: string, payload: PushPayload): Promise<number> {
  if (!pushConfigured()) return 0;
  const admin = createAdminClient();
  if (!admin) return 0;
  const { data } = await admin.from("web_push_subscriptions").select("id, user_id, endpoint, p256dh, auth").eq("user_id", userId);
  return sendAll(admin, (data ?? []) as Subscription[], payload);
}

/**
 * Pushes notifications from the last hour that haven't been pushed yet, to
 * their owners' devices, and marks them pushed. Safe to call often.
 */
export async function deliverPendingPush(limit = 100): Promise<number> {
  if (!pushConfigured()) return 0;
  const admin = createAdminClient();
  if (!admin) return 0;
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { data: pending } = await admin
    .from("notifications")
    .select("id, user_id, kind, title, body, link")
    .is("pushed_at", null)
    .is("read_at", null)
    .gte("created_at", since)
    .order("created_at")
    .limit(limit);
  if (!pending?.length) return 0;
  // Claim them first, so two callers don't push the same notification.
  const { data: claimed } = await admin
    .from("notifications")
    .update({ pushed_at: new Date().toISOString() })
    .in("id", pending.map((n) => n.id))
    .is("pushed_at", null)
    .select("id");
  const mine = new Set((claimed ?? []).map((c) => c.id));
  const rows = pending.filter((n) => mine.has(n.id));
  if (!rows.length) return 0;
  const { data: subs } = await admin
    .from("web_push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth")
    .in("user_id", [...new Set(rows.map((r) => r.user_id))]);
  let sent = 0;
  for (const n of rows) {
    const theirs = ((subs ?? []) as Subscription[]).filter((s) => s.user_id === n.user_id);
    if (theirs.length) sent += await sendAll(admin, theirs, { title: n.title, body: n.body, url: n.link, tag: n.kind });
  }
  return sent;
}
