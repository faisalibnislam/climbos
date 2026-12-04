import { cookies } from "next/headers";
import { Suspense, type ReactNode } from "react";
import { PageSkeleton } from "@/components/ui/page";
import { parseSidebar, SIDEBAR_COOKIE } from "@/lib/sidebar-state";
import { BrandLink } from "./[slug]/brand-link";
import { NavLinks } from "./[slug]/nav-links";
import { MacTitlebarStrip, ScrollFade, SearchButton, SidebarFrame } from "./[slug]/sidebar-frame";
import { ShellSkeleton } from "./[slug]/sidebar";
import { AssistantLauncher } from "@/components/assistant/launcher";
import { PendingActivity } from "@/components/pending-activity";
import { TrashedToast } from "@/components/trash/trash-toast";

/*
  The workspace app shell: grey sidebar, and the page in a white panel inset
  into the shell (full-bleed below 640px). Below 768px the sidebar becomes a
  top bar with a sheet.

  It lives above the [slug] segment, so switching workspace keeps the
  sidebar mounted: the nav shows at once (it needs no data), only the
  workspace's parts (the @sidebar slot) and the page content load. The
  sidebar's data streams in its own boundary, so the nav never waits on it.
*/
export default function AppShellLayout({ children, sidebar }: { children: ReactNode; sidebar: ReactNode }) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <Shell sidebar={sidebar}>{children}</Shell>
    </Suspense>
  );
}

async function Shell({ children, sidebar }: { children: ReactNode; sidebar: ReactNode }) {
  // Only the cookie (no database): collapsed or not, and which groups are folded.
  const jar = await cookies();
  const layout = parseSidebar(jar.get(SIDEBAR_COOKIE)?.value);
  return (
    <div data-tauri-drag-region className="flex min-h-dvh min-w-0 flex-1 flex-col bg-shell md:flex-row">
      <SidebarFrame initial={layout} brand={<BrandLink />} brandMark={<BrandLink mark />} data={sidebar}>
        <div className="w-full [grid-area:search] [[data-compact]_&]:w-auto">
          <SearchButton />
        </div>
        <ScrollFade className="-mx-1 w-[calc(100%+8px)] px-1 py-0.5 [grid-area:nav] [[data-compact]_&]:mx-0 [[data-compact]_&]:w-auto">
          <NavLinks />
        </ScrollFade>
      </SidebarFrame>
      <div data-tauri-drag-region data-app-main className="flex min-w-0 flex-1 flex-col sm:p-2 md:pl-0">
        <main className="flex min-h-full min-w-0 flex-1 flex-col bg-surface sm:rounded-panel sm:border sm:border-line sm:shadow-xs">
          <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
        </main>
      </div>
      <MacTitlebarStrip />
      {/* The assistant (components/assistant): a button until it's opened. */}
      <AssistantLauncher />
      {/* A bar and words for any wait over 0.5 s that the page doesn't already show (components/pending-activity.tsx). */}
      <PendingActivity />
      {/* After a delete that moved to another page: "Moved to the Trash" with Undo (?trashed=, lib/trash.ts). */}
      <Suspense fallback={null}>
        <TrashedToast />
      </Suspense>
    </div>
  );
}
