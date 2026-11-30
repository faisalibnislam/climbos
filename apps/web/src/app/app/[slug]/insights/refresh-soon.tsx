"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * While the saved analysis is being rebuilt (just after feedback was added
 * or removed), reloads the page's data a few times, a few seconds apart,
 * then stops. No polling beyond that.
 */
export function RefreshSoon({ tries = 3, delayMs = 2500 }: { tries?: number; delayMs?: number }) {
  const router = useRouter();
  const [left, setLeft] = useState(tries);
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => {
      setLeft((n) => n - 1);
      router.refresh();
    }, delayMs);
    return () => clearTimeout(t);
  }, [left, delayMs, router]);
  return null;
}
