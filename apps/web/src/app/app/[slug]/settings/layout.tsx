import { Suspense } from "react";
import { PageHeader } from "../page-header";
import { SettingsNav } from "./settings-nav";

// One Settings page: Account tabs (yours, in every workspace) and Workspace
// tabs (this workspace). Old addresses (/billing, /team, /settings,
// /connections) redirect here; see lib/settings-routes.ts.
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader title="Settings" subtitle="Your own preferences, and how this workspace is set up." />
      <div className="flex min-w-0 flex-1 flex-col md:flex-row">
        <Suspense fallback={<div className="h-11 shrink-0 border-b border-line md:h-auto md:w-52 md:border-b-0 md:border-r" />}>
          <SettingsNav />
        </Suspense>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </>
  );
}
