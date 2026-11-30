import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import Link from "next/link";
import { Logo } from "@/components/ui";
import { logoUrl } from "@/lib/business-profile";
import { myProfile } from "@/lib/me";
import { parseSidebar, SIDEBAR_COOKIE } from "@/lib/sidebar-state";
import { createClient, currentUser } from "@/lib/supabase/server";
import { isTheme, THEME_COOKIE, type Theme } from "@/lib/user-settings";
import { myWorkspaces } from "@/lib/workspaces";
import type { NotificationItem } from "@/lib/notifications";
import { AccountMenu } from "./account-menu";
import { CommandPalette } from "./command-palette";
import { NavLinks } from "./nav-links";
import { IconBellLine } from "./nav-icons";
import { NotificationBell } from "./notification-bell";
import { SearchButton, SidebarFrame } from "./sidebar-frame";
import { ThemeSync } from "./theme-sync";
import { WorkspaceSwitcher } from "./workspace-switcher";

export async function Sidebar({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // Three calls at once: the user (checked locally against the signing keys), their
  // workspaces (with logos), and one shell_context call for the account menu and notifications.
  const [user, workspaces, shell, jar] = await Promise.all([currentUser(), myWorkspaces(), shellContext(slug), cookies()]);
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
  const layout = parseSidebar(jar.get(SIDEBAR_COOKIE)?.value);
  const withLogos = workspaces.map((w) => ({ name: w.name, slug: w.slug, role: w.role, logo: logoUrl(w.logo_path) }));
  // shell_context has the name and photo from migration 20261130190000; before it, read the profile.
  const [profile, oldCredits] = shell.me
    ? [null, null]
    : await Promise.all([myProfile(), supabase.rpc("credit_balance", { ws: current.id }).then((r) => (r.error ? null : Number(r.data)))]);
  const credits = typeof shell.credits === "number" ? shell.credits : oldCredits;
  const me = shell.me
    ? { full_name: shell.me.name, email: shell.me.email, avatar_path: shell.me.avatar_path, avatar_url: shell.me.avatar_url }
    : { full_name: profile?.full_name ?? null, email: profile?.email ?? user?.email ?? "", avatar_path: profile?.avatar_path ?? null, avatar_url: profile?.avatar_url ?? null };
  const theme: Theme = isTheme(shell.me?.theme) ? shell.me.theme : "system";
  const cookieTheme = jar.get(THEME_COOKIE)?.value ?? "system";

  return (
    <SidebarFrame
      initial={layout}
      brand={<Logo href={`/app/${slug}`} />}
      bell={
        user ? <NotificationBell key={current.id} slug={slug} userId={user.id} workspaceId={current.id} initial={notes.items} initialUnread={notes.unread} /> : null
      }
      mobileTrailing={
        <Link
          href={`/app/${slug}/notifications`}
          aria-label={notes.unread ? `Notifications, ${notes.unread} unread` : "Notifications"}
          className="relative grid size-9 place-items-center rounded-[8px] text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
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
        <CommandPalette
          slug={slug}
          workspaceId={current.id}
          canEdit={current.role !== "viewer"}
          showAdmin={showAdmin}
          workspaces={withLogos.map((w) => ({ name: w.name, slug: w.slug, logo: w.logo }))}
        />
      }
      footer={<AccountMenu slug={slug} me={me} credits={credits} showAdmin={showAdmin} />}
    >
      {cookieTheme !== theme && shell.me ? <ThemeSync theme={theme} /> : null}
      <WorkspaceSwitcher current={withLogos.find((w) => w.slug === slug)!} workspaces={withLogos} />
      <SearchButton />
      <div className="-mx-1 min-h-0 shrink-0 px-1 py-0.5 md:shrink md:overflow-y-auto">
        <NavLinks slug={slug} />
      </div>
    </SidebarFrame>
  );
}

type Shell = {
  admin_role: string | null;
  can_claim_admin: boolean;
  notifications: NotificationItem[];
  unread: number;
  /** From migration 20261130190000; absent on an older database. */
  me?: { name: string | null; email: string; avatar_path: string | null; avatar_url: string | null; theme: string } | null;
  credits?: number | null;
};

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
      {/* Collapsed or not comes from the cookie, set on <html> before paint (app/layout.tsx), so this never jumps. */}
      <aside className="hidden w-60 shrink-0 flex-col gap-3 px-3 py-4 md:flex [[data-sidebar=c]_&]:w-14 [[data-sidebar=c]_&]:px-2" aria-hidden="true">
        {[28, 36, 32, 28, 28, 28, 28].map((h, i) => (
          <div key={i} className="skeleton motion-loop rounded-[6px] bg-hover" style={{ height: h }} />
        ))}
      </aside>
    </>
  );
}
