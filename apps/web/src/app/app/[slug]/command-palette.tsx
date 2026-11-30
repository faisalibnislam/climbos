"use client";

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { CommandPaletteProps } from "./command-palette-dialog";
import { PALETTE_EVENT } from "./sidebar-frame";

// The dialog (and its search) loads the first time someone opens it, so it
// isn't in every page's first load. Hovering or focusing a search button
// starts loading it early (see preloadPalette).
const load = () => import("./command-palette-dialog");
const Dialog = lazy(load);
let preloaded = false;
export function preloadPalette() {
  if (preloaded) return;
  preloaded = true;
  void load();
}

/**
 * ⌘K / Ctrl+K, and the search buttons (PALETTE_EVENT): opens the command
 * palette. The shortcut listener is registered once.
 */
export function CommandPalette(props: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  const show = useCallback(() => {
    returnFocus.current = document.activeElement as HTMLElement | null;
    setOpen(true);
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    returnFocus.current?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((was) => {
          if (!was) returnFocus.current = document.activeElement as HTMLElement | null;
          return !was;
        });
      }
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener(PALETTE_EVENT, show);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(PALETTE_EVENT, show);
    };
  }, [show]);

  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <Dialog {...props} onClose={close} />
    </Suspense>
  );
}
