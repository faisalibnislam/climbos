"use client";

// A wait started from a menu (no button to put a bar beside): once it passes 0.5 s, a small bar at the bottom of
// the window says what is happening (the owner's rule: every wait over 0.5 s shows a bar and what is going on).

import { ProgressBar } from "@/components/progress";
import { useSlow } from "@/lib/use-slow";

export function WaitBar({ pending, label }: { pending: boolean; label: string }) {
  const slow = useSlow(pending);
  if (!pending || !slow) return null;
  return (
    <div role="status" aria-live="polite" className="fixed bottom-6 left-1/2 z-[60] flex w-[min(360px,calc(100vw-24px))] -translate-x-1/2 flex-col gap-1.5 rounded-card border border-line bg-surface p-3 shadow-lg">
      <ProgressBar label={label} />
      <p className="text-meta text-fg-2">{label}…</p>
    </div>
  );
}
