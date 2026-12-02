import { cookies } from "next/headers";
import { logoUrl } from "@/lib/business-profile";
import { myProfile } from "@/lib/me";
import { createClient, currentUser } from "@/lib/supabase/server";
import { isTheme, THEME_COOKIE, type Theme } from "@/lib/user-settings";
import { myWorkspaces } from "@/lib/workspaces";
import type { NotificationItem } from "@/lib/notifications";
import { SyncCenter } from "@/components/local/sync-center";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { AccountMenu } from "./account-menu";
import { RememberWorkspace } from "./remember-workspace";
import { CommandPalette } from "./command-palette";
import { NotificationBell } from "./notification-bell";
import { MobileUnreadBadge, SidebarSlugGuard } from "./sidebar-guard";
import { ThemeSync } from "./theme-sync";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";
import { PendingProgress } from "@/components/progress";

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
  const notes = user ? { items: shell.notifications, unread: shell.unread } : { items: [], unread: 0 };
  const showAdmin = Boolean(shell.admin_role || shell.can_claim_admin);
  const withLogos = workspaces.map((w) => ({ name: w.name, slug: w.slug, role: w.role, logo: logoUrl(w.logo_path) }));
  // shell_context has the name and photo from migration 20261130190000; before it, read the profile.
  const [profile, oldCredits] = shell.me
    ? [null, null]
    : await Promise.all([myProfile(), (await createClient()).rpc("credit_balance", { ws: current.id }).then((r) => (r.error ? null : Number(r.data)))]);
  // The Mac app shows no credit counts (lib/billing-hidden.ts).
  const credits = BILLING_HIDDEN ? null : typeof shell.credits === "number" ? shell.credits : oldCredits;
  const me = shell.me
    ? { full_name: shell.me.name, email: shell.me.email, avatar_path: shell.me.avatar_path, avatar_url: shell.me.avatar_url }
    : { full_name: profile?.full_name ?? null, email: profile?.email ?? user?.email ?? "", avatar_path: profile?.avatar_path ?? null, avatar_url: profile?.avatar_url ?? null };
  const theme: Theme = isTheme(shell.me?.theme) ? shell.me.theme : "system";
  const cookieTheme = jar.get(THEME_COOKIE)?.value ?? "system";

  return (
    <SidebarSlugGuard slug={slug}>
      {/* "Last seen" and the workspace /app opens next: written once per visit, not on every refresh(). */}
      <RememberWorkspace slug={slug} />
      {user ? (
        <div className="hidden items-center gap-0.5 self-center md:flex [grid-area:bell] [[data-compact]_&]:flex-col">
          {/* The Mac app's sync status and its details, beside the bell (one place for sync). */}
          {CLIMBOS_LOCAL ? <SyncCenter /> : null}
          <NotificationBell key={current.id} slug={slug} userId={user.id} workspaceId={current.id} initial={notes.items} initialUnread={notes.unread} />
        </div>
      ) : null}
      {/* Phones: the unread count on the top bar's bell. */}
      <MobileUnreadBadge unread={notes.unread} />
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
        {/* Never a blank panel (docs/ux-audit.md, finding 31): what's loading, with a bar, once it takes a moment. */}
        <div className="min-h-full flex-1 bg-surface p-gutter sm:rounded-panel sm:border sm:border-line">
          <div className="skeleton-delay max-w-md">
            <PendingProgress pending stages={["Opening your workspace", "Opening your workspace is slow. Big workspaces take a few seconds."]} expectedMs={4_000} title="Opening your workspace" />
          </div>
        </div>
      </div>
    </div>
  );
}
