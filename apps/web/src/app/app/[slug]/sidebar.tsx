import { cookies } from "next/headers";
import { after } from "next/server";
import Link from "next/link";
import { logoUrl } from "@/lib/business-profile";
import { myProfile } from "@/lib/me";
import { createClient, currentUser } from "@/lib/supabase/server";
import { isTheme, THEME_COOKIE, type Theme } from "@/lib/user-settings";
import { myWorkspaces } from "@/lib/workspaces";
import type { NotificationItem } from "@/lib/notifications";
import { AccountMenu } from "./account-menu";
import { CommandPalette } from "./command-palette";
import { IconBellLine } from "./nav-icons";
import { NotificationBell } from "./notification-bell";
import { SidebarSlugGuard } from "./sidebar-guard";
import { ThemeSync } from "./theme-sync";
import { WorkspaceSwitcher } from "./workspace-switcher";

/**
 * The workspace's own parts of the sidebar, rendered by the @sidebar slot:
 * the switcher, the bell, the account menu and the command palette. Each
 * places itself in a grid area of SidebarFrame (which, with the nav, stays
 * mounted in the /app layout). Switching workspace only re-renders these.
 */
export async function SidebarData({ slug }: { slug: string }) {
  // Three calls at once: the user (checked locally against the signing keys), their
  // workspaces (with logos), and one shell_context call for the account menu and notifications.
  const [user, workspaces, shell, jar] = await Promise.all([currentUser(), myWorkspaces(), shellContext(slug), cookies()]);
  const current = workspaces.find((w) => w.slug === slug);
  // Not one of yours: the page shows "This page isn't here"; the sidebar keeps just the nav.
  if (!current) return null;
  // Records "last seen" for the staff console after the response is sent; the database limits it to once an hour.
  // The client is made here, during the request: connection() and cookies() aren't allowed inside after().
  const supabase = await createClient();
  // Also remembers this workspace, so /app (sign-in, a new browser) opens it again.
  after(async () => {
    await Promise.all([supabase.rpc("touch_last_seen"), supabase.rpc("remember_workspace", { ws_slug: slug })]);
  });
  const notes = user ? { items: shell.notifications, unread: shell.unread } : { items: [], unread: 0 };
  const showAdmin = Boolean(shell.admin_role || shell.can_claim_admin);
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
    <SidebarSlugGuard slug={slug}>
      {user ? (
        <div className="hidden self-center md:block [grid-area:bell]">
          <NotificationBell key={current.id} slug={slug} userId={user.id} workspaceId={current.id} initial={notes.items} initialUnread={notes.unread} />
        </div>
      ) : null}
      {/* Phones: pinned at the right end of the top bar. */}
      <Link
        href={`/app/${slug}/notifications`}
        aria-label={notes.unread ? `Notifications, ${notes.unread} unread` : "Notifications"}
        className="fixed right-1 top-0.5 z-[35] grid size-11 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg active:bg-press md:hidden"
      >
        <IconBellLine />
        {notes.unread ? (
          <span className="tnum absolute right-1.5 top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-lime px-1 text-caption font-semibold text-lime-ink">
            {notes.unread > 99 ? "99+" : notes.unread}
          </span>
        ) : null}
      </Link>
      <div className="w-full min-w-0 [grid-area:switch] [[data-compact]_&]:w-auto">
        <WorkspaceSwitcher current={withLogos.find((w) => w.slug === slug)!} workspaces={withLogos} />
      </div>
      <div className="mt-auto w-full min-w-0 [grid-area:foot] [[data-compact]_&]:w-auto">
        <AccountMenu slug={slug} me={me} credits={credits} showAdmin={showAdmin} />
      </div>
      <CommandPalette
        slug={slug}
        workspaceId={current.id}
        canEdit={current.role !== "viewer"}
        showAdmin={showAdmin}
        workspaces={withLogos.map((w) => ({ name: w.name, slug: w.slug, logo: w.logo }))}
      />
      {cookieTheme !== theme && shell.me ? <ThemeSync theme={theme} /> : null}
    </SidebarSlugGuard>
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

/** While the workspace's parts load: quiet blocks where the switcher and account menu go. The nav is already there. */
export function SidebarDataSkeleton() {
  return (
    <>
      <div aria-hidden="true" className="w-full [grid-area:switch] [[data-compact]_&]:w-9">
        <div className="skeleton motion-loop h-10 rounded-control" />
      </div>
      <div aria-hidden="true" className="mt-auto w-full [grid-area:foot] [[data-compact]_&]:w-9">
        <div className="skeleton motion-loop h-11 rounded-control" />
      </div>
    </>
  );
}

/** The first paint of a hard load, before the sidebar cookie is read: the whole shell, quietly. */
export function ShellSkeleton() {
  return (
    <div className="flex min-h-dvh min-w-0 flex-1 flex-col bg-shell md:flex-row" aria-busy="true" aria-label="Loading">
      <div className="h-12 shrink-0 border-b border-line md:hidden" aria-hidden="true" />
      {/* Collapsed or not comes from the cookie, set on <html> before paint (app/layout.tsx), so this never jumps. */}
      <aside className="hidden w-56 shrink-0 flex-col gap-3 px-3 py-4 md:flex xl:w-60 [[data-sidebar=c]_&]:w-14 [[data-sidebar=c]_&]:px-2" aria-hidden="true">
        {[28, 40, 32, 28, 28, 28, 28].map((h, i) => (
          <div key={i} className="skeleton motion-loop rounded-chip" style={{ height: h }} />
        ))}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col sm:p-2 md:pl-0">
        <div className="min-h-full flex-1 bg-surface sm:rounded-panel sm:border sm:border-line" />
      </div>
    </div>
  );
}
