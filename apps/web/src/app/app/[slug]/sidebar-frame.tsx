"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconBell, IconMenu, IconSearch, IconSidebar, IconX } from "@/components/icons";
import { Kbd } from "@/components/ui";
import { saveSidebar, type SidebarState } from "@/lib/sidebar-state";
import Link from "next/link";
import { useParams } from "next/navigation";
import { SideTip } from "./sidebar-tooltip";
import { Tooltip } from "@/components/ui/tooltip";

export const PALETTE_EVENT = "climbos:open-palette";
/** View › Hide Sidebar in climbOS for Mac's menu bar (desktop/shell/desktop-commands.tsx). */
export const SIDEBAR_TOGGLE_EVENT = "climbos:toggle-sidebar";

export function openPalette() {
  window.dispatchEvent(new Event(PALETTE_EVENT));
}

// Loads the command palette's dialog early when a search button is hovered or focused.
const preload = () => void import("./command-palette").then((m) => m.preloadPalette());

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
          onPointerEnter={preload}
          onFocus={preload}
          aria-haspopup="dialog"
          aria-label="Search"
          className="grid size-8 shrink-0 place-items-center rounded-control border border-line-2 bg-surface text-fg-3 shadow-xs hover:border-line-3 hover:text-fg-2"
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
      onPointerEnter={preload}
      onFocus={preload}
      aria-haspopup="dialog"
      className="flex h-8 w-full shrink-0 items-center gap-2 rounded-control border border-line-2 bg-surface px-2.5 text-ui text-fg-2 shadow-xs hover:border-line-3 hover:text-fg"
    >
      <IconSearch className="text-fg-2" /> <span className="flex-1 text-left">Search</span> <Kbd>⌘K</Kbd>
    </button>
  );
}

/**
 * The scrolling nav list, with a fade at whichever edge has more to see, so
 * a short window (1280×800, 1024×768) shows that the list continues.
 */
export function ScrollFade({ children, className = "" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const more = el.scrollHeight - el.clientHeight - el.scrollTop;
      el.style.setProperty("--fade-top", el.scrollTop > 2 ? "24px" : "0px");
      el.style.setProperty("--fade-bottom", more > 2 ? "32px" : "0px");
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, []);
  return (
    <div ref={ref} className={`scroll-fade-y min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:thin] ${className}`}>
      {children}
    </div>
  );
}

/**
 * Desktop: the sidebar sits on the left, full width or collapsed to icons
 * ("[" toggles it). Below 768px it becomes a sheet that slides in from the
 * left, opened from a top bar that also keeps search and notifications in
 * reach; the sheet is always full width.
 *
 * The frame lives in the /app layout, so it stays mounted (with its
 * collapsed and folded state) when you switch workspace. The parts that need
 * the workspace's data (switcher, bell, account menu, palette) come in
 * `data` from the @sidebar slot and place themselves in the frame's grid
 * areas: bell, switch and foot.
 */
const MOBILE = "(max-width: 767.98px)";
function subscribe(cb: () => void) {
  const mq = window.matchMedia(MOBILE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest("[role=combobox],[role=dialog]") !== null);

// The sidebar is a grid, so the data slot's parts can sit in named areas.
const FULL_GRID =
  "grid-cols-[minmax(0,1fr)_auto_auto] grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] [grid-template-areas:'brand_bell_toggle'_'switch_switch_switch'_'search_search_search'_'nav_nav_nav'_'foot_foot_foot']";
const COMPACT_GRID =
  "grid-cols-1 grid-rows-[auto_auto_auto_auto_auto_minmax(0,1fr)_auto] justify-items-center [grid-template-areas:'brand'_'toggle'_'bell'_'switch'_'search'_'nav'_'foot']";

export function SidebarFrame({
  brand,
  brandMark,
  initial,
  data,
  children,
}: {
  brand: ReactNode;
  /** The logo mark shown instead of the logo when the sidebar is collapsed. */
  brandMark?: ReactNode;
  /** From the cookie, so the first paint is already right. */
  initial: SidebarState;
  /** The workspace's own parts (switcher, bell, account menu, palette), streamed separately. */
  data: ReactNode;
  /** Search and the nav, which need no data and show straight away. */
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
    const fromMenu = () => {
      if (!window.matchMedia(MOBILE).matches) toggleCollapsed();
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, fromMenu);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(SIDEBAR_TOGGLE_EVENT, fromMenu);
    };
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

  const iconButton = "grid size-8 place-items-center rounded-control text-fg-3 hover:bg-hover hover:text-fg active:scale-[0.97]";
  const collapseButton = (
    <SideTip enabled label={<>{compact ? "Expand sidebar" : "Collapse sidebar"} <span className="opacity-60">[</span></>}>
      <button
        type="button"
        onClick={toggleCollapsed}
        aria-label={compact ? "Expand sidebar" : "Collapse sidebar"}
        aria-keyshortcuts="["
        aria-controls="workspace-sidebar"
        aria-expanded={!compact}
        className={iconButton}
      >
        <IconSidebar />
      </button>
    </SideTip>
  );

  return (
    <SidebarContext.Provider value={{ compact, folded: state.folded, toggleGroup }}>
      {/* Phones: a top bar with the menu, search and notifications (the slot adds the unread count). */}
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-1 border-b border-line bg-shell/90 px-2 backdrop-blur md:hidden">
        <Tooltip content="Open menu">
          <button
            ref={menuButton}
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            aria-expanded={open}
            aria-controls="workspace-sidebar"
            className="grid size-11 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
          >
            <IconMenu />
          </button>
        </Tooltip>
        <div className="min-w-0 flex-1 pl-1">{brand}</div>
        <Tooltip content="Search">
          <button
            type="button"
            onClick={openPalette}
            aria-label="Search"
            aria-haspopup="dialog"
            className="grid size-11 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
          >
            <IconSearch />
          </button>
        </Tooltip>
        <MobileBellLink />
      </header>

      {/* The sheet's scrim fades; the sheet slides by its own width on the drawer curve. */}
      <div
        aria-hidden="true"
        onClick={closeAndReturn}
        className={`fixed inset-0 z-40 bg-scrim transition-opacity duration-(--dur-sheet) md:hidden ${open ? "opacity-100" : "pointer-events-none opacity-0"}`}
      />

      <aside
        id="workspace-sidebar"
        data-app-sidebar
        data-tauri-drag-region
        aria-label="Workspace navigation"
        data-compact={compact || undefined}
        inert={mobile && !open}
        onClick={(e) => {
          // Following a link closes the sheet.
          if (mobile && (e.target as Element).closest("a")) setOpen(false);
        }}
        className={`fixed inset-y-0 left-0 z-50 grid w-72 max-w-[85vw] gap-x-0.5 gap-y-4 overflow-y-auto bg-shell py-4 shadow-lg transition-transform ease-drawer md:sticky md:top-0 md:z-auto md:h-dvh md:max-w-none md:translate-x-0 md:overflow-visible md:shadow-none md:transition-none ${
          open ? "translate-x-0 duration-(--dur-sheet)" : "-translate-x-full duration-(--dur-sheet-out)"
        } ${compact ? `${COMPACT_GRID} px-3 md:w-14 md:px-2` : `${FULL_GRID} px-3 md:w-56 xl:w-60`}`}
      >
        <MacTitlebar />
        {compact ? (
          brandMark ? <div className="flex items-center justify-center [grid-area:brand]">{brandMark}</div> : null
        ) : (
          <div className="flex min-w-0 items-center self-center pl-1.5 [grid-area:brand]">{brand}</div>
        )}
        <div className="flex items-center self-center [grid-area:toggle]">
          {mobile ? (
            <Tooltip content="Close menu">
              <button ref={closeButton} type="button" onClick={closeAndReturn} aria-label="Close menu" className={iconButton}>
                <IconX />
              </button>
            </Tooltip>
          ) : (
            collapseButton
          )}
        </div>
        {children}
        {data}
      </aside>
    </SidebarContext.Provider>
  );
}

/**
 * climbOS for Mac (app/mac.css shows it only there): the sidebar's top, where the window buttons sit, drags the
 * window, and keeps an empty spot the app puts the buttons in (desktop/shell/mac-chrome.ts).
 */
export function MacTitlebar() {
  return (
    <div aria-hidden="true" data-chrome className="ui-mac-only ui-drag pointer-events-none absolute inset-x-0 top-0 h-11">
      <span data-window-buttons className="absolute left-4 top-3 h-5 w-[54px]" />
    </div>
  );
}

/**
 * climbOS for Mac: the strip across the window's top (the gap above the page panel, taller while the sidebar is
 * collapsed and the window buttons sit over the page) drags the window.
 */
export function MacTitlebarStrip() {
  return <div aria-hidden="true" data-chrome className="ui-mac-only ui-drag ui-titlebar-strip pointer-events-none fixed inset-x-0 top-0" />;
}

/** Where the sidebar slot puts the unread count on phones (see MobileUnreadBadge). */
export const MOBILE_BADGE_ID = "mobile-notification-badge";

function MobileBellLink() {
  const params = useParams<{ slug?: string }>();
  if (typeof params?.slug !== "string") return null;
  return (
    <Tooltip content="Notifications">
      <Link
        href={`/app/${params.slug}/notifications`}
        aria-label="Notifications"
        className="relative grid size-11 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg active:bg-press"
      >
        <IconBell />
        <span id={MOBILE_BADGE_ID} className="contents" />
      </Link>
    </Tooltip>
  );
}
