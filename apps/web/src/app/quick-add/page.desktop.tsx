// /quick-add: the page climbOS for Mac's Quick Add panel shows (apps/mac/src-tauri/src/desktop/quick_add.rs). Desktop
// bundle only (there is no page.tsx): the website has no Quick Add.
"use client";

import { QuickAdd, type Mode } from "@/components/desktop/quick-add";

export const metadata = { title: "Quick Add" };

export default function QuickAddPage() {
  const q = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const ws = (q.get("ws") ?? "").replace(/[^a-z0-9_-]/gi, "").slice(0, 80);
  const mode = q.get("mode");
  return (
    <div className="p-0">
      <QuickAdd initialSlug={ws} initialMode={mode === "person" || mode === "note" || mode === "search" ? (mode as Mode) : "company"} />
    </div>
  );
}
