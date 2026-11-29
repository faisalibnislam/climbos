import { notFound } from "next/navigation";
import { Logo, Kbd } from "@/components/ui";
import { IconLogout, IconSearch } from "@/components/icons";
import { createClient, currentUser } from "@/lib/supabase/server";
import { adminRole, canClaimAdmin } from "@/lib/admin";
import Link from "next/link";
import { myWorkspaces } from "@/lib/workspaces";
import { notificationsFor } from "@/lib/notifications";
import { NavLinks } from "./nav-links";
import { NotificationBell } from "./notification-bell";
import { WorkspaceSwitcher } from "./workspace-switcher";

export async function Sidebar({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [user, workspaces, role, canClaim] = await Promise.all([currentUser(), myWorkspaces(), adminRole(), canClaimAdmin()]);
  // Records "last seen" for the staff console; the database limits it to once an hour.
  void createClient().then((s) => s.rpc("touch_last_seen")).catch(() => {});
  const current = workspaces.find((w) => w.slug === slug);
  if (!current) notFound();
  const notes = user ? await notificationsFor(current.id).catch(() => ({ items: [], unread: 0 })) : { items: [], unread: 0 };

  return (
    <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-4 px-3 py-4 md:flex">
      <div className="flex items-center justify-between pl-1.5">
        <Logo href="/app" />
        {user ? (
          <NotificationBell key={current.id} slug={slug} userId={user.id} workspaceId={current.id} initial={notes.items} initialUnread={notes.unread} />
        ) : null}
      </div>
      <WorkspaceSwitcher current={current} workspaces={workspaces} />
      <button
        type="button"
        className="flex h-8 items-center gap-2 rounded-md border border-line-2 bg-surface px-2.5 text-[13px] text-fg-3 shadow-xs hover:border-line-3 hover:text-fg-2"
        title="Search is coming soon"
      >
        <IconSearch /> <span className="flex-1 text-left">Search</span> <Kbd>⌘K</Kbd>
      </button>
      <NavLinks slug={slug} />
      {role || canClaim ? (
        <Link href="/admin" className="mt-auto flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
          <span className="size-1.5 rounded-full bg-leaf" /> Admin console
        </Link>
      ) : null}
      <div className={`${role || canClaim ? "" : "mt-auto "}flex items-center gap-2 rounded-md px-1.5 py-1`}>
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-lime text-[11px] font-semibold text-lime-ink">
          {(user?.email ?? "?").slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-fg-2">{user?.email}</span>
        <form action="/auth/sign-out" method="post">
          <button type="submit" title="Sign out" className="grid size-7 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
            <IconLogout />
          </button>
        </form>
      </div>
    </aside>
  );
}

export function SidebarSkeleton() {
  return (
    <aside className="hidden w-60 shrink-0 flex-col gap-3 px-3 py-4 md:flex" aria-hidden="true">
      {[28, 36, 32, 28, 28, 28, 28].map((h, i) => (
        <div key={i} className="animate-pulse rounded-md bg-hover" style={{ height: h }} />
      ))}
    </aside>
  );
}
