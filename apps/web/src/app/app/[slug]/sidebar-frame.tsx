"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconSearch, IconX } from "@/components/icons";
import { Kbd } from "@/components/ui";
import { IconMenu } from "./nav-icons";

export const PALETTE_EVENT = "climbos:open-palette";

export function openPalette() {
  window.dispatchEvent(new Event(PALETTE_EVENT));
}

/** The search field in the sidebar; opens the command palette. */
export function SearchButton() {
  return (
    <button
      type="button"
      onClick={openPalette}
      aria-haspopup="dialog"
      className="flex h-8 shrink-0 items-center gap-2 rounded-md border border-line-2 bg-surface px-2.5 text-[13px] text-fg-3 shadow-xs hover:border-line-3 hover:text-fg-2"
    >
      <IconSearch /> <span className="flex-1 text-left">Search</span> <Kbd>⌘K</Kbd>
    </button>
  );
}

/**
 * Desktop: the sidebar sits on the left. Below 768px it becomes a sheet that
 * slides in from the left, opened from a top bar that also keeps search and
 * notifications in reach.
 */
const MOBILE = "(max-width: 767.98px)";
function subscribe(cb: () => void) {
  const mq = window.matchMedia(MOBILE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

export function SidebarFrame({
  brand,
  bell,
  mobileTrailing,
  palette,
  children,
}: {
  brand: ReactNode;
  /** The live bell, shown in the sidebar's top row. */
  bell: ReactNode;
  /** What sits at the right of the mobile top bar (a link to notifications). */
  mobileTrailing: ReactNode;
  /** Rendered outside the sheet so it is never inert or clipped by it. */
  palette: ReactNode;
  children: ReactNode;
}) {
  const [openState, setOpen] = useState(false);
  const mobile = useSyncExternalStore(subscribe, () => window.matchMedia(MOBILE).matches, () => false);
  const open = mobile && openState;
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // Closing the sheet by hand (Escape, the close button, the backdrop) puts focus back on the menu button.
  const returnFocus = useRef(false);
  const closeAndReturn = useCallback(() => {
    returnFocus.current = true;
    setOpen(false);
  }, []);

  // After the sheet has closed (and gone inert), put focus back where it came from.
  useEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    menuButton.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAndReturn();
    };
    const close = () => setOpen(false);
    document.addEventListener("keydown", onKey);
    window.addEventListener(PALETTE_EVENT, close);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(PALETTE_EVENT, close);
      document.body.style.overflow = overflow;
    };
  }, [open, closeAndReturn]);

  return (
    <>
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-1 border-b border-line bg-shell/90 px-2 backdrop-blur md:hidden">
        <button
          ref={menuButton}
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls="workspace-sidebar"
          className="grid size-9 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
        >
          <IconMenu />
        </button>
        <div className="min-w-0 flex-1 pl-1">{brand}</div>
        <button
          type="button"
          onClick={openPalette}
          aria-label="Search"
          aria-haspopup="dialog"
          className="grid size-9 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
        >
          <IconSearch />
        </button>
        {mobileTrailing}
      </header>

      <div
        aria-hidden="true"
        onClick={closeAndReturn}
        className={`fixed inset-0 z-40 bg-black/30 transition-opacity duration-200 md:hidden ${open ? "opacity-100" : "pointer-events-none opacity-0"}`}
      />

      <aside
        id="workspace-sidebar"
        aria-label="Workspace navigation"
        inert={mobile && !open}
        onClick={(e) => {
          // Following a link closes the sheet.
          if (mobile && (e.target as Element).closest("a")) setOpen(false);
        }}
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col gap-4 overflow-y-auto bg-shell px-3 py-4 shadow-lg md:overflow-visible transition-transform duration-200 ease-snap md:sticky md:top-0 md:z-auto md:h-dvh md:w-60 md:max-w-none md:translate-x-0 md:shadow-none md:transition-none ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between gap-1 pl-1.5">
          {brand}
          <div className="flex items-center gap-0.5">
            {/* On phones the top bar's bell link stands in; the popover is wider than the sheet. */}
            {mobile ? null : bell}
            {mobile ? (
              <button
                ref={closeButton}
                type="button"
                onClick={closeAndReturn}
                aria-label="Close menu"
                className="grid size-8 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg"
              >
                <IconX />
              </button>
            ) : null}
          </div>
        </div>
        {children}
      </aside>
      {palette}
    </>
  );
}
