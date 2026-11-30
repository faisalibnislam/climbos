import type { Metadata } from "next";
import { Suspense } from "react";
import { Logo, Pill, Tooltip } from "@/components/ui";
import { IconLogout } from "@/components/icons";
import { currentUser } from "@/lib/supabase/server";
import { adminRole } from "@/lib/admin";
import { cap } from "./format";
import { AdminGate } from "./gate";
import { AdminNav, AdminNavBar } from "./nav";
import { PageSkeleton } from "./shell";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · Admin · climbOS" }, robots: { index: false } };

// Staff console shell: the same grey sidebar and inset white panel as the app.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-1 bg-shell">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-4 px-3 py-4 md:flex">
        <div className="flex items-center justify-between px-1.5">
          <Logo href="/admin" />
          <Pill tone="info">Staff</Pill>
        </div>
        <Suspense fallback={<NavSkeleton />}>
          <StaffOnly>
            <AdminNav />
          </StaffOnly>
        </Suspense>
        <Suspense fallback={null}>
          <Account />
        </Suspense>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col p-2 md:pl-0">
        <main className="flex min-h-full flex-1 flex-col rounded-xl border border-line bg-surface shadow-xs">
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
    <div className="mt-auto flex items-center gap-2 rounded-md px-1.5 py-1">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-lime text-[11px] font-semibold text-lime-ink">
        {(user.email ?? "?").slice(0, 1).toUpperCase()}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] text-fg-2">{user.email}</span>
        {role ? <span className="text-[11px] text-fg-2">{cap(role)}</span> : null}
      </span>
      <form action="/auth/sign-out" method="post">
        <Tooltip content="Sign out">
          <button type="submit" aria-label="Sign out" className="grid size-7 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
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
        <div key={i} className="h-8 skeleton motion-loop rounded-md bg-hover" />
      ))}
    </div>
  );
}
