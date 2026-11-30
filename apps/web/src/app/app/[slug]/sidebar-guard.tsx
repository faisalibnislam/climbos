"use client";

import { usePathname, useRouter } from "next/navigation";
import { slugFromPath } from "@/lib/request-path";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MOBILE_BADGE_ID } from "./sidebar-frame";

/**
 * The sidebar slot keeps its last render on soft navigations its routes
 * don't match. If that left another workspace's parts in place, hide them
 * and refresh once so the slot renders for this workspace.
 */
export function SidebarSlugGuard({ slug, children }: { slug: string; children: ReactNode }) {
  // The URL's path (a slot's own params stay frozen with its last render).
  const current = slugFromPath(usePathname());
  const router = useRouter();
  const stale = current !== null && current !== slug;
  useEffect(() => {
    if (stale) router.refresh();
  }, [stale, router]);
  return stale ? null : <>{children}</>;
}

const noop = () => () => {};

/** The unread count on the phone top bar's bell (the bar is part of the frame; the count comes with the slot). */
export function MobileUnreadBadge({ unread }: { unread: number }) {
  // The target is in the server-rendered frame, so it exists once this has hydrated.
  const target = useSyncExternalStore(
    noop,
    () => document.getElementById(MOBILE_BADGE_ID),
    () => null,
  );
  if (!target || !unread) return null;
  return createPortal(
    <span className="tnum absolute right-1.5 top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-lime px-1 text-caption font-semibold text-lime-ink">
      <span className="sr-only">, </span>
      {unread > 99 ? "99+" : unread}
      <span className="sr-only"> unread</span>
    </span>,
    target,
  );
}
