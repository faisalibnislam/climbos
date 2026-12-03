import type { Metadata } from "next";
import { AssistantLauncher } from "@/components/assistant/launcher";
import { PendingActivity } from "@/components/pending-activity";
import { Suspense } from "react";
import { Logo, PageSkeleton, Pill, Skeleton, Tooltip } from "@/components/ui";
import { IconLogout } from "@/components/icons";
import { currentUser } from "@/lib/supabase/server";
import { adminRole } from "@/lib/admin";
import { cap } from "./format";
import { AdminGate } from "./gate";
import { AdminNav, AdminNavBar } from "./nav";
import { MacTitlebar, MacTitlebarStrip } from "@/app/app/[slug]/sidebar-frame";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · Admin · climbOS" }, robots: { index: false } };

// Staff console shell: the same grey sidebar and inset white panel as the app.
// Below 640px the panel goes full-bleed (no inset, corners or border), as in the app.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div data-tauri-drag-region className="flex min-h-dvh flex-1 bg-shell">
      <MacTitlebarStrip />
      <aside data-app-sidebar data-tauri-drag-region className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-4 px-3 py-4 md:flex">
        <MacTitlebar />
        <div className="flex items-center justify-between px-1.5">
          <Logo href="/admin" />
          <Pill tone="info">Admin</Pill>
        </div>
        {/* The nav scrolls on its own when the window is short; the account row stays at the bottom. */}
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1 [scrollbar-width:thin]">
          <Suspense fallback={<NavSkeleton />}>
            <StaffOnly>
              <AdminNav />
            </StaffOnly>
          </Suspense>
        </div>
        <Suspense fallback={null}>
          <Account />
        </Suspense>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col sm:p-2 md:pl-0">
        <main className="flex min-h-full min-w-0 flex-1 flex-col bg-surface sm:rounded-panel sm:border sm:border-line sm:shadow-xs">
          <Suspense fallback={null}>
            <StaffOnly>
              <AdminNavBar />
            </StaffOnly>
          </Suspense>
          <Suspense fallback={<PageSkeleton />}>
            <AdminGate>{children}</AdminGate>
          </Suspense>
        </main>
      </div>
      <AssistantLauncher />
      {/* A bar and words for any wait over 0.5 s that the page doesn't already show (components/pending-activity.tsx). */}
      <PendingActivity />
    </div>
  );
}

async function StaffOnly({ children }: { children: React.ReactNode }) {
  return (await adminRole()) ? <>{children}</> : null;
}

async function Account() {
  const [user, role] = await Promise.all([currentUser(), adminRole()]);
  if (!user) return null;
  return (
    <div className="mt-auto flex items-center gap-2 rounded-control px-1.5 py-1">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-lime text-caption font-semibold text-lime-ink">
        {(user.email ?? "?").slice(0, 1).toUpperCase()}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui text-fg">{user.email}</span>
        {role ? <span className="text-meta text-fg-2">{cap(role)}</span> : null}
      </span>
      <form action="/auth/sign-out" method="post">
        <Tooltip content="Sign out">
          <button type="submit" aria-label="Sign out" className="grid size-8 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg">
            <IconLogout />
          </button>
        </Tooltip>
      </form>
    </div>
  );
}

function NavSkeleton() {
  return (
    <div className="flex flex-col gap-1" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5, 6].map((i) => (
        <Skeleton key={i} className="h-8 rounded-control" />
      ))}
    </div>
  );
}
