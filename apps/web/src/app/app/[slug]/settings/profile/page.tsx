import type { Metadata } from "next";
import { Suspense } from "react";
import { timeZoneOptions } from "@/lib/business-profile";
import { myBookingLink, myProfile, mySettings } from "@/lib/me";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { ProfileSettings } from "./profile-settings";

export const metadata: Metadata = { title: "Your profile" };

export default function ProfilePage() {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const [me, settings, booking] = await Promise.all([myProfile(), mySettings(), myBookingLink()]);
  if (!me) return null;
  return (
    <>
      <SettingsHeader title="Your profile" subtitle="How teammates see you, and how climbOS looks for you. Same in every workspace." />
      <div className="p-6 pt-4">
        <ProfileSettings me={me} theme={settings.theme} timeZone={settings.time_zone ?? ""} timeZones={timeZoneOptions()} bookingLink={booking} />
      </div>
    </>
  );
}
