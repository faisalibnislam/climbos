"use server";

import { after } from "next/server";
import { refresh } from "next/cache";
import { deliverPendingPush, pushConfigured, pushToUser } from "@/lib/push";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { isPushServiceEndpoint } from "@/lib/push-endpoints";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Marks your own notifications read: these ids, or all in the workspace when
 * ids is empty. The bell passes `{ refresh: false }`: it has already updated
 * itself, so a full page refresh would only re-render the shell.
 */
export async function markNotificationsRead(slug: string, ids: string[] = [], opts: { refresh?: boolean } = {}): Promise<void> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return;
  const clean = ids.filter((id) => UUID.test(id)).slice(0, 500);
  const supabase = await createClient();
  const { error } = await supabase.rpc("mark_notifications_read", { ids: clean.length ? clean : null, ws: ws.id });
  if (error) {
    // Before the notifications migration: update directly (RLS limits it to your own rows).
    let q = supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("workspace_id", ws.id).is("read_at", null);
    if (clean.length) q = q.in("id", clean);
    await q;
  }
  if (opts.refresh !== false) refresh();
}

export async function markAllRead(fd: FormData): Promise<void> {
  await markNotificationsRead(String(fd.get("slug") ?? ""));
}

export type PushSubscriptionJson = { endpoint?: string; keys?: { p256dh?: string; auth?: string } };

/** Saves this browser's push subscription for the signed-in person. */
export async function savePushSubscription(sub: PushSubscriptionJson, userAgent: string): Promise<{ error?: string }> {
  if (!pushConfigured()) return { error: "Browser notifications are coming soon." };
  const endpoint = sub.endpoint ?? "";
  const p256dh = sub.keys?.p256dh ?? "";
  const auth = sub.keys?.auth ?? "";
  if (!isPushServiceEndpoint(endpoint) || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) {
    return { error: "This browser gave us a subscription we can't use." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_push_subscription", {
    endpoint_in: endpoint,
    p256dh_in: p256dh,
    auth_in: auth,
    user_agent_in: userAgent.slice(0, 300),
  });
  return error ? { error: "We couldn't turn on notifications for this browser." } : {};
}

export async function removePushSubscription(endpoint: string): Promise<void> {
  const supabase = await createClient();
  await supabase.from("web_push_subscriptions").delete().eq("endpoint", endpoint);
}

/** Sends a test push to your own devices only. */
export async function sendTestPush(slug: string): Promise<{ error?: string; sent?: number }> {
  const user = await currentUser();
  if (!user) return { error: "Sign in first." };
  if (!pushConfigured()) return { error: "Browser notifications are coming soon." };
  const sent = await pushToUser(user.id, {
    title: "climbOS notifications are on",
    body: "You'll get approvals, finished audits and new leads here.",
    url: `/app/${encodeURIComponent(slug)}/notifications`,
    tag: "test",
  });
  // Also push anything still waiting, for everyone.
  after(() => deliverPendingPush().catch(() => 0));
  return sent ? { sent } : { error: "No device got it. Turn notifications off and on again in this browser." };
}
