import "server-only";
import { createClient } from "@/lib/supabase/server";

export type NotificationItem = {
  id: string;
  workspace_id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
};

export const NOTIFICATION_COLUMNS = "id, workspace_id, kind, title, body, link, read_at, created_at";

/** Your own notifications in a workspace, newest first, and how many are unread. */
export async function notificationsFor(workspaceId: string, limit = 10): Promise<{ items: NotificationItem[]; unread: number }> {
  const supabase = await createClient();
  const [list, count] = await Promise.all([
    supabase.from("notifications").select(NOTIFICATION_COLUMNS).eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(limit),
    supabase.from("notifications").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).is("read_at", null),
  ]);
  return { items: (list.data ?? []) as NotificationItem[], unread: count.count ?? 0 };
}
