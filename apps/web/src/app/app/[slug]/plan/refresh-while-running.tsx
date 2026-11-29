"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Shown while an audit is running: refreshes the page every few seconds (for up to 15 minutes) so results appear. */
export function RefreshWhileRunning({ everyMs = 5_000 }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const started = Date.now();
    const id = setInterval(() => {
      if (Date.now() - started > 15 * 60_000) clearInterval(id);
      else router.refresh();
    }, everyMs);
    return () => clearInterval(id);
  }, [everyMs, router]);
  return null;
}
