"use client";

import { usePathname, useRouter } from "next/navigation";
import { slugFromPath } from "@/lib/request-path";
import { useEffect, type ReactNode } from "react";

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
