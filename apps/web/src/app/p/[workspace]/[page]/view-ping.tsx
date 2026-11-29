"use client";

import { useEffect } from "react";
import { recordPageView } from "@/app/page-actions";

/** Counts one view per page per browser session. Sends only the page address. */
export function ViewPing({ ws, page }: { ws: string; page: string }) {
  useEffect(() => {
    if (navigator.webdriver) return;
    const key = `climbos:viewed:${ws}/${page}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      // Storage blocked: count the view anyway.
    }
    void recordPageView(ws, page).catch(() => {});
  }, [ws, page]);
  return null;
}
