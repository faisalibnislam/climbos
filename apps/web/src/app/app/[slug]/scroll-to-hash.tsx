"use client";

import { useEffect } from "react";

/**
 * Scrolls to and focuses the element named in the URL hash once it exists.
 * Pages that stream their content render this after the list, so a ⌘K link
 * such as `#contact-…` lands on the right row even though the row arrives
 * after navigation.
 */
export function ScrollToHash() {
  useEffect(() => {
    const go = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id) return;
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
      el.focus({ preventScroll: true });
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);
  return null;
}
