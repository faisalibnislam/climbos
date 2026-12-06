// /app/[slug]/settings/mac in the desktop app only: Settings › This Mac › Background work. The setting belongs to
// this Mac (apps/mac/src-tauri/src/bgwork.rs), so the web app has no such page.
import { BackgroundWork } from "./background-work";
import { SettingsHeader } from "../section";

export const metadata = { title: "Background work" };

export default function BackgroundWorkSettings() {
  return (
    <>
      <SettingsHeader title="Background work" subtitle="How hard this Mac works on the AI clean-up and other background jobs." />
      <div className="flex max-w-2xl flex-col gap-4 p-6 pt-4">
        <BackgroundWork />
      </div>
    </>
  );
}
