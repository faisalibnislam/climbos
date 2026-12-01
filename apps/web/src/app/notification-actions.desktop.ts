// Desktop twin of notification-actions.ts (docs/stage4-conversion.md, "Actions").
// The original file also holds browser push (web-push, a Node library), so the
// actions the window needs are copied here rather than run as is. Push
// subscriptions don't apply to the Mac app; they stay unconverted.
import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marks your own notifications read: these ids, or all in the workspace when ids is empty. */
export async function markNotificationsRead(slug: string, ids: string[] = [], opts: { refresh?: boolean } = {}): Promise<void> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return;
  const clean = ids.filter((id) => UUID.test(id)).slice(0, 500);
  const supabase = await createClient();
  await supabase.rpc("mark_notifications_read", { ids: clean.length ? clean : null, ws: ws.id });
  if (opts.refresh !== false) refresh();
}

export async function markAllRead(fd: FormData): Promise<void> {
  await markNotificationsRead(String(fd.get("slug") ?? ""));
}
