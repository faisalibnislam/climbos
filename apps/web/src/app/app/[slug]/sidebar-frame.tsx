"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconSearch, IconX } from "@/components/icons";
import { Kbd } from "@/components/ui";
import { saveSidebar, type SidebarState } from "@/lib/sidebar-state";
import { IconMenu, IconSidebar } from "./nav-icons";
import { SideTip } from "./sidebar-tooltip";

export const PALETTE_EVENT = "climbos:open-palette";

export function openPalette() {
  window.dispatchEvent(new Event(PALETTE_EVENT));
}

type Ctx = {
  /** Icons only (desktop, collapsed). Never on phones, where the sidebar is a sheet. */
  compact: boolean;
  folded: string[];
  toggleGroup: (label: string) => void;
};
const SidebarContext = createContext<Ctx>({ compact: false, folded: [], toggleGroup: () => {} });
export const useSidebar = () => useContext(SidebarContext);

/** The search field in the sidebar; opens the command palette. */
export function SearchButton() {
  const { compact } = useSidebar();
  if (compact) {
    return (
      <SideTip enabled label={<>Search <span className="opacity-60">⌘K</span></>}>
        <button
          type="button"
          onClick={openPalette}
          aria-haspopup="dialog"
          aria-label="Search"
          className="grid size-8 shrink-0 place-items-center rounded-[8px] border border-line-2 bg-surface text-fg-3 shadow-xs hover:border-line-3 hover:text-fg-2"
        >
          <IconSearch />
        </button>
      </SideTip>
    );
  }
  return (
    <button
      type="button"
      onClick={openPalette}
      aria-haspopup="dialog"
      className="flex h-8 shrink-0 items-center gap-2 rounded-[8px] border border-line-2 bg-surface px-2.5 text-[13px] text-fg-3 shadow-xs hover:border-line-3 hover:text-fg-2"
    >
      <IconSearch /> <span className="flex-1 text-left">Search</span> <Kbd>⌘K</Kbd>
    </button>
  );
}

/**
 * Desktop: the sidebar sits on the left, full width or collapsed to icons
 * ("[" toggles it). Below 768px it becomes a sheet that slides in from the
 * left, opened from a top bar that also keeps search and notifications in
 * reach; the sheet is always full width.
 */
const MOBILE = "(max-width: 767.98px)";
function subscribe(cb: () => void) {
  const mq = window.matchMedia(MOBILE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest("[role=combobox],[role=dialog]") !== null);

export function SidebarFrame({
  brand,
  bell,
  mobileTrailing,
  palette,
  initial,
  footer,
  children,
}: {
  brand: ReactNode;
  /** The live bell, shown in the sidebar's top row. */
  bell: ReactNode;
  /** What sits at the right of the mobile top bar (a link to notifications). */
  mobileTrailing: ReactNode;
  /** Rendered outside the sheet so it is never inert or clipped by it. */
  palette: ReactNode;
  /** From the cookie, so the first paint is already right. */
  initial: SidebarState;
  /** Pinned to the bottom (the account menu). */
  footer: ReactNode;
  children: ReactNode;
}) {
  const [openState, setOpen] = useState(false);
  const [state, setState] = useState(initial);
  const mobile = useSyncExternalStore(subscribe, () => window.matchMedia(MOBILE).matches, () => false);
  const open = mobile && openState;
  const compact = state.collapsed && !mobile;
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // Closing the sheet by hand (Escape, the close button, the backdrop) puts focus back on the menu button.
  const returnFocus = useRef(false);
  const closeAndReturn = useCallback(() => {
    returnFocus.current = true;
    setOpen(false);
  }, []);

  const update = useCallback((fn: (s: SidebarState) => SidebarState) => {
    setState((s) => {
      const next = fn(s);
      saveSidebar(next);
      return next;
    });
  }, []);
  const toggleCollapsed = useCallback(() => update((s) => ({ ...s, collapsed: !s.collapsed })), [update]);
  const toggleGroup = useCallback(
    (label: string) => update((s) => ({ ...s, folded: s.folded.includes(label) ? s.folded.filter((g) => g !== label) : [...s.folded, label] })),
    [update],
  );

  // "[" collapses or expands, unless someone is typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "[" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typing(e.target)) return;
      if (window.matchMedia(MOBILE).matches) return;
      e.preventDefault();
      toggleCollapsed();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggleCollapsed]);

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
      if (e.key === "Escape" && !e.defaultPrevented) closeAndReturn();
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

  const collapseButton = (
    <SideTip enabled label={<>{compact ? "Expand sidebar" : "Collapse sidebar"} <span className="opacity-60">[</span></>}>
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-label={compact ? "Expand sidebar" : "Collapse sidebar"}
        aria-keyshortcuts="["
        aria-controls="workspace-sidebar"
        aria-expanded={!compact}
        className="grid size-8 place-items-center rounded-[8px] text-fg-3 hover:bg-hover hover:text-fg"
      >
        <IconSidebar />
      </button>
    </SideTip>
  );

  return (
    <SidebarContext.Provider value={{ compact, folded: state.folded, toggleGroup }}>
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-1 border-b border-line bg-shell/90 px-2 backdrop-blur md:hidden">
        <button
          ref={menuButton}
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls="workspace-sidebar"
          className="grid size-9 place-items-center rounded-[8px] text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
        >
          <IconMenu />
        </button>
        <div className="min-w-0 flex-1 pl-1">{brand}</div>
        <button
          type="button"
          onClick={openPalette}
          aria-label="Search"
          aria-haspopup="dialog"
          className="grid size-9 place-items-center rounded-[8px] text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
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
        data-compact={compact || undefined}
        inert={mobile && !open}
        onClick={(e) => {
          // Following a link closes the sheet.
          if (mobile && (e.target as Element).closest("a")) setOpen(false);
        }}
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col gap-4 overflow-y-auto bg-shell py-4 shadow-lg transition-transform duration-200 ease-snap md:sticky md:top-0 md:z-auto md:h-dvh md:max-w-none md:translate-x-0 md:overflow-visible md:shadow-none md:transition-none ${
          compact ? "px-3 md:w-14 md:items-center md:px-2" : "px-3 md:w-60"
        } ${open ? "translate-x-0" : "-translate-x-full"}`}
      >
        {compact ? (
          <div className="flex flex-col items-center gap-1">
            {collapseButton}
            {bell}
          </div>
        ) : (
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
                  className="grid size-8 place-items-center rounded-[8px] text-fg-3 hover:bg-hover hover:text-fg"
                >
                  <IconX />
                </button>
              ) : (
                collapseButton
              )}
            </div>
          </div>
        )}
        {children}
        <div className="mt-auto w-full shrink-0">{footer}</div>
      </aside>
      {palette}
    </SidebarContext.Provider>
  );
}
