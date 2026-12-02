"use client";

import { useEffect, useState } from "react";

/**
 * True once `pending` has lasted `ms` (half a second by default, the owner's rule for when a wait shows a
 * progress bar), so a quick action doesn't flash one.
 */
export function useSlow(pending: boolean, ms = 500): boolean {
  const [slow, setSlow] = useState(false);
  if (!pending && slow) setSlow(false);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [pending, ms]);
  return slow;
}
