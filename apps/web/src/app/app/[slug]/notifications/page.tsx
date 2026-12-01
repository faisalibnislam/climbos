import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { markAllRead } from "@/app/notification-actions";
import Link from "next/link";
import { buttonClass, EmptyState, PageBody, Section } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { mustRows } from "@/lib/must";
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
    <Suspense fallback={<PageSkeleton tiles={0} title="Notifications" label="Loading your notifications" />}>
      <NotificationsContent params={params} />
    </Suspense>
  );
}

async function NotificationsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const items = mustRows(
    await supabase.from("notifications").select(NOTIFICATION_COLUMNS).eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(100),
    "your notifications",
  ) as NotificationItem[];
  const unread = items.filter((n) => !n.read_at).length;

  return (
    <>
      <PageHeader
        title="Notifications"
        description="Approvals, finished work and new responses. Only you see these."
        actions={
          <>
            <Link href={settingsHref(slug, "notifications")} className={buttonClass("ghost")}>
              <IconSettings /> Email and push settings
            </Link>
            {unread ? (
              <form action={markAllRead}>
                <input type="hidden" name="slug" value={slug} />
                <SubmitButton variant="secondary">Mark all read</SubmitButton>
              </form>
            ) : null}
          </>
        }
      />
      <PageBody width="dashboard">
        <Section card flush>
          {items.length ? (
            <NotificationList slug={slug} items={items} />
          ) : (
            <EmptyState
              kind="all-done"
              icon={<IconBell />}
              title="Nothing new"
              body="When something waits for your yes, a check or search finishes, or someone fills in a form, it shows here and on the bell."
            />
          )}
        </Section>
      </PageBody>
    </>
  );
}
