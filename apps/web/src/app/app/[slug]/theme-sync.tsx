"use client";

import { useEffect } from "react";
import { THEME_COOKIE, type Theme } from "@/lib/user-settings";

/**
 * The saved theme comes from the database; the cookie only lets the first
 * paint use it. On a new browser (or after a change elsewhere) the cookie is
 * stale, so this brings it and the page in line once.
 */
export function ThemeSync({ theme }: { theme: Theme }) {
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      delete root.dataset.theme;
      document.cookie = `${THEME_COOKIE}=; path=/; max-age=0; samesite=lax`;
    } else {
      root.dataset.theme = theme;
      document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=31536000; samesite=lax`;
    }
  }, [theme]);
  return null;
}
