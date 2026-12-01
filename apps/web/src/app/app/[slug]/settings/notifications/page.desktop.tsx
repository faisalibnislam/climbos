// Settings › Notifications in the desktop app: the Next.js page's markup without web push (lib/push loads
// web-push, a Node library, and the Mac app has no browser push). Email and in-app preferences work as they are.
import { Suspense } from "react";
import { Card } from "@/components/ui";
import { mySettings } from "@/lib/me";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { NotificationPrefsTable } from "./prefs";
import { AlertPrefsCard } from "./alert-prefs";

// Its own title (re-exporting page.tsx's would load lib/push).
export const metadata = { title: "Notification settings" };

export default function DesktopNotificationSettings() {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const settings = await mySettings();
  return (
    <>
      <SettingsHeader title="Notifications" subtitle="Choose what reaches you by email or browser push. The bell always shows everything." />
      <div className="flex max-w-2xl flex-col gap-4 p-6 pt-4">
        <Card className="flex flex-col gap-2 p-5">
          <p className="text-[13px] font-medium">Notifications on this Mac</p>
          <p className="text-xs text-fg-2">Alerts can reach you as Mac notifications (below). Other notifications are on the bell.</p>
        </Card>
        <AlertPrefsCard initial={settings.alert_prefs} desktop={true} />
        <NotificationPrefsTable initial={settings.notification_prefs} />
      </div>
    </>
  );
}
