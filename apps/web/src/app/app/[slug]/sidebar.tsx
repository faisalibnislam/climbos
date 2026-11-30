import { notFound } from "next/navigation";
import { after } from "next/server";
import Link from "next/link";
import { Logo } from "@/components/ui";
import { IconLogout } from "@/components/icons";
import { createClient, currentUser } from "@/lib/supabase/server";
import { myWorkspaces } from "@/lib/workspaces";
import type { NotificationItem } from "@/lib/notifications";
import { CommandPalette } from "./command-palette";
import { NavLinks } from "./nav-links";
import { IconBellLine } from "./nav-icons";
import { NotificationBell } from "./notification-bell";
import { SearchButton, SidebarFrame } from "./sidebar-frame";
import { WorkspaceSwitcher } from "./workspace-switcher";

export async function Sidebar({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // Three calls at once: the user (checked locally against the signing keys), their
  // workspaces, and one shell_context call for the admin link and notifications.
  const [user, workspaces, shell] = await Promise.all([currentUser(), myWorkspaces(), shellContext(slug)]);
  // Records "last seen" for the staff console after the response is sent; the database limits it to once an hour.
  // The client is made here, during the request: connection() and cookies() aren't allowed inside after().
  const supabase = await createClient();
  // Also remembers this workspace, so /app (sign-in, a new browser) opens it again.
  after(async () => {
    await Promise.all([supabase.rpc("touch_last_seen"), supabase.rpc("remember_workspace", { ws_slug: slug })]);
  });
  const current = workspaces.find((w) => w.slug === slug);
  if (!current) notFound();
  const notes = user ? { items: shell.notifications, unread: shell.unread } : { items: [], unread: 0 };
  const showAdmin = Boolean(shell.admin_role || shell.can_claim_admin);

  return (
    <SidebarFrame
      brand={<Logo href={`/app/${slug}`} />}
      bell={
        user ? <NotificationBell key={current.id} slug={slug} userId={user.id} workspaceId={current.id} initial={notes.items} initialUnread={notes.unread} /> : null
      }
      mobileTrailing={
        <Link
          href={`/app/${slug}/notifications`}
          aria-label={notes.unread ? `Notifications, ${notes.unread} unread` : "Notifications"}
          className="relative grid size-9 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
        >
          <IconBellLine />
          {notes.unread ? (
            <span className="tnum absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-lime px-1 text-[10px] font-semibold text-lime-ink">
              {notes.unread > 99 ? "99+" : notes.unread}
            </span>
          ) : null}
        </Link>
      }
      palette={
        <CommandPalette slug={slug} workspaceId={current.id} canEdit={current.role !== "viewer"} workspaces={workspaces.map((w) => ({ name: w.name, slug: w.slug }))} />
      }
    >
      <WorkspaceSwitcher current={current} workspaces={workspaces} />
      <SearchButton />
      <div className="-mx-1 min-h-0 shrink-0 px-1 py-0.5 md:shrink md:overflow-y-auto">
        <NavLinks slug={slug} />
      </div>
      {showAdmin ? (
        <Link href="/admin" className="mt-auto flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
          <span className="size-1.5 rounded-full bg-leaf" /> Admin console
        </Link>
      ) : null}
      <div className={`${showAdmin ? "" : "mt-auto "}flex shrink-0 items-center gap-2 rounded-md px-1.5 py-1`}>
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-lime text-[11px] font-semibold text-lime-ink">
          {(user?.email ?? "?").slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-fg-2">{user?.email}</span>
        <form action="/auth/sign-out" method="post">
          <button type="submit" title="Sign out" aria-label="Sign out" className="grid size-7 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
            <IconLogout />
          </button>
        </form>
      </div>
    </SidebarFrame>
  );
}

type Shell = { admin_role: string | null; can_claim_admin: boolean; notifications: NotificationItem[]; unread: number };

async function shellContext(slug: string): Promise<Shell> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shell_context", { ws_slug: slug });
  if (error || !data) return { admin_role: null, can_claim_admin: false, notifications: [], unread: 0 };
  return data as Shell;
}

export function SidebarSkeleton() {
  return (
    <>
      <div className="h-12 shrink-0 border-b border-line md:hidden" aria-hidden="true" />
      <aside className="hidden w-60 shrink-0 flex-col gap-3 px-3 py-4 md:flex" aria-hidden="true">
        {[28, 36, 32, 28, 28, 28, 28].map((h, i) => (
          <div key={i} className="animate-pulse rounded-md bg-hover" style={{ height: h }} />
        ))}
      </aside>
    </>
  );
}
