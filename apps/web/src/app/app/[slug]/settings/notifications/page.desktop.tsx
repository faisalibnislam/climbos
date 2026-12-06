// Settings › Notifications in the desktop app: the Next.js page's markup without web push (lib/push loads
// web-push, a Node library, and the Mac app has no browser push). Email and in-app preferences work as they are.
import { Suspense } from "react";
import { Card } from "@/components/ui";
import { mySettings } from "@/lib/me";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { NotificationPrefsTable } from "./prefs";
import { AlertPrefsCard } from "./alert-prefs";
import { AlertTypesCard } from "./alert-types-card";
import { workspaceAlertTypes } from "./alert-types";

// Its own title (re-exporting page.tsx's would load lib/push).
export const metadata = { title: "Notification settings" };

export default function DesktopNotificationSettings({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [settings, types] = await Promise.all([mySettings(), workspaceAlertTypes(slug)]);
  return (
    <>
      <SettingsHeader title="Notifications" subtitle="Choose what reaches you by email or as a Mac notification. The bell shows everything." />
      <div className="flex max-w-2xl flex-col gap-4 p-6 pt-4">
        <Card className="flex flex-col gap-2 p-5">
          <p className="text-ui font-medium">Notifications on this Mac</p>
          <p className="text-xs text-fg-2">Alerts can reach you as Mac notifications (below). Other notifications are on the bell.</p>
        </Card>
        <AlertPrefsCard initial={settings.alert_prefs} desktop={true} />
        <AlertTypesCard types={types} initial={settings.alert_types_off} channelsOn={{ in_app: settings.alert_prefs.in_app, mac: settings.alert_prefs.mac, digest: settings.alert_prefs.digest }} desktop={true} />
        <NotificationPrefsTable initial={settings.notification_prefs} push={false} />
      </div>
    </>
  );
}
