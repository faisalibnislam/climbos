"use client";

import { useEffect } from "react";
import { recordWorkspaceVisit } from "@/app/shell-actions";

/**
 * Remembers the open workspace once per visit (when the slug changes), so the
 * sidebar's re-render after every save or refresh() doesn't write anything.
 */
export function RememberWorkspace({ slug }: { slug: string }) {
  useEffect(() => {
    recordWorkspaceVisit(slug).catch(() => {});
  }, [slug]);
  return null;
}
