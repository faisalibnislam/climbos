"use client";

// The one hook list pages use to tell the assistant what is on screen: the
// selected rows and the visible ones (lib/assistant/page-context.ts). It costs
// a string join per change and nothing else until the assistant is opened;
// leaving the page forgets it.

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { clearAssistantSelection, publishAssistantSelection, type RecordType } from "./page-context";

export function useAssistantSelection(type: RecordType, visible: readonly string[], selected: readonly string[] = []): void {
  const pathname = usePathname() ?? "/";
  const v = visible.join(",");
  const s = selected.join(",");
  useEffect(() => {
    publishAssistantSelection(pathname, { selection: s ? { type, ids: s.split(",") } : null, visible: v ? { type, ids: v.split(",") } : null });
  }, [pathname, type, v, s]);
  useEffect(() => () => clearAssistantSelection(pathname), [pathname]);
}
