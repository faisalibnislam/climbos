import type { Metadata } from "next";
import { Suspense } from "react";
import { Card } from "@/components/ui";
import { mySettings } from "@/lib/me";
import { pushConfigured } from "@/lib/push";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { NotificationPrefsTable } from "./prefs";
import { AlertPrefsCard } from "./alert-prefs";
import { AlertTypesCard } from "./alert-types-card";
import { workspaceAlertTypes } from "./alert-types";
import { PushToggle } from "./push-toggle";

export const metadata: Metadata = { title: "Notification settings" };

export default function NotificationSettings({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [settings, types] = await Promise.all([mySettings(), workspaceAlertTypes(slug)]);
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  return (
    <>
      <SettingsHeader title="Notifications" subtitle="Choose what reaches you by email or browser push. The bell always shows everything." />
      <div className="flex max-w-2xl flex-col gap-4 p-6 pt-4">
        <Card className="flex flex-col gap-2 p-5">
          <p className="text-[13px] font-medium">Browser notifications on this device</p>
          {publicKey && pushConfigured() ? (
            <PushToggle slug={slug} publicKey={publicKey} />
          ) : (
            <p className="text-xs text-fg-2">Browser notifications are coming soon.</p>
          )}
        </Card>
        <AlertPrefsCard initial={settings.alert_prefs} desktop={false} />
        <AlertTypesCard types={types} initial={settings.alert_types_off} channelsOn={{ in_app: settings.alert_prefs.in_app, mac: settings.alert_prefs.mac, digest: settings.alert_prefs.digest }} desktop={false} />
        <NotificationPrefsTable initial={settings.notification_prefs} />
      </div>
    </>
  );
}
