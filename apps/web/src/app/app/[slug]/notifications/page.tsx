import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { markAllRead } from "@/app/notification-actions";
import Link from "next/link";
import { Button, Card, EmptyState } from "@/components/ui";
import { IconSettings } from "@/components/icons";
import { settingsHref } from "@/lib/settings-routes";
import { createClient } from "@/lib/supabase/server";
import { NOTIFICATION_COLUMNS, type NotificationItem } from "@/lib/notifications";
import { workspaceBySlug } from "@/lib/workspaces";
import { IconBell } from "../notification-bell";
import { PageHeader, PageSkeleton } from "../page-header";
import { NotificationList } from "./list";

export const metadata: Metadata = { title: "Notifications" };

export default function NotificationsPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NotificationsContent params={params} />
    </Suspense>
  );
}

async function NotificationsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase
    .from("notifications")
    .select(NOTIFICATION_COLUMNS)
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(100);
  const items = (data ?? []) as NotificationItem[];
  const unread = items.filter((n) => !n.read_at).length;

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle="Approvals, finished work and new responses. Only you see these."
        actions={
          <div className="flex items-center gap-2">
            <Link href={settingsHref(slug, "notifications")} className="flex items-center gap-1.5 text-[13px] text-fg-2 hover:text-fg">
              <IconSettings /> Email and push settings
            </Link>
            {unread ? (
              <form action={markAllRead}>
                <input type="hidden" name="slug" value={slug} />
                <Button type="submit" variant="secondary">Mark all read</Button>
              </form>
            ) : null}
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        {items.length ? (
          <Card className="overflow-hidden">
            <NotificationList slug={slug} items={items} />
          </Card>
        ) : (
          <EmptyState
            icon={<IconBell />}
            title="No notifications yet"
            body="When an approval is waiting, an audit or a lead search finishes, or someone fills in a form, it shows up here and on the bell."
          />
        )}
      </div>
    </>
  );
}
