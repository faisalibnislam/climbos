"use client";

// The account button at the bottom of the sidebar and its menu: profile,
// settings, billing (with this workspace's credits), team, the admin console
// for staff, help, and sign out. A menu button in the WAI-ARIA sense: Enter,
// Space or the arrow keys open it; arrows, Home and End move; Escape or a
// click outside closes it and focus goes back to the button.
// It stays hand-built rather than on the shared <Menu>: it is in the shell on
// every page, and the Menu's floating-UI core would add about 39 KB gzip there.

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IconLogout, IconSettings, IconUsers } from "@/components/icons";
import { Avatar } from "@/components/avatar";
import { settingsHref } from "@/lib/settings-routes";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";
import { personName, type Person } from "@/lib/user-settings";
import { IconCard, IconHelp, IconShield, IconUser } from "./nav-icons";
import { useSidebar } from "./sidebar-frame";
import { SideTip } from "./sidebar-tooltip";


export const HELP_EMAIL = "support@climbos.app";

export function AccountMenu({ slug, me, credits, showAdmin }: { slug: string; me: Person & { email: string }; credits: number | null; showAdmin: boolean }) {
  const { compact } = useSidebar();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const name = personName(me);

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const focusItem = (i: number) => {
    const all = items();
    if (all.length) all[(i + all.length) % all.length]!.focus();
  };
  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) button.current?.focus();
  }, []);

  // Open: focus the first (or last) item once the menu is drawn.
  const [startAt, setStartAt] = useState<"first" | "last">("first");
  useEffect(() => {
    if (!open) return;
    const all = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (all?.length) all[startAt === "first" ? 0 : all.length - 1]!.focus();
  }, [open, startAt]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, close]);

  const openAt = (at: "first" | "last") => {
    setStartAt(at);
    setOpen(true);
  };

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openAt(e.key === "ArrowDown" ? "first" : "last");
    }
  };

  const onMenuKey = (e: KeyboardEvent) => {
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLElement);
    const keys: Record<string, (() => void) | undefined> = {
      ArrowDown: () => focusItem(i + 1),
      ArrowUp: () => focusItem(i - 1),
      Home: () => focusItem(0),
      End: () => focusItem(-1),
      Escape: () => close(true),
    };
    if (e.key === "Tab") return close(false);
    const run = keys[e.key];
    if (!run) return;
    e.preventDefault();
    // Escape must not also close the phone sheet around the sidebar.
    e.stopPropagation();
    run();
  };

  const row = "flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2 text-left text-[13px] text-fg-2 outline-none hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:text-fg";
  const link = (href: string, label: string, icon: ReactNode, trailing?: ReactNode) => (
    <Link href={href} role="menuitem" tabIndex={-1} onClick={() => close(false)} className={row}>
      <span className="text-fg-3">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </Link>
  );

  return (
    <div ref={root} className="relative">
      <SideTip enabled={compact && !open} label={name}>
        <button
          ref={button}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? `${id}-menu` : undefined}
          aria-label={`Account: ${name}`}
          onClick={() => (open ? close(false) : openAt("first"))}
          onKeyDown={onButtonKey}
          className={`flex items-center gap-2 rounded-[8px] text-left hover:bg-hover ${open ? "bg-hover" : ""} ${compact ? "size-9 justify-center" : "w-full px-1.5 py-1.5"}`}
        >
          <Avatar person={me} size={compact ? 28 : 28} />
          {compact ? null : (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-fg">{name}</span>
                <span className="block truncate text-[11px] text-fg-2">{me.email}</span>
              </span>
              <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0 text-fg-3" aria-hidden="true">
                <path d="m3.5 4.5 2.5-2 2.5 2M3.5 7.5l2.5 2 2.5-2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            </>
          )}
        </button>
      </SideTip>
      {open ? (
        <div
          ref={menu}
          id={`${id}-menu`}
          role="menu"
          aria-label="Account"
          onKeyDown={onMenuKey}
          className={`absolute z-40 w-60 rounded-[8px] border border-line bg-surface p-1 shadow-md animate-[pop_120ms_var(--ease)] ${
            compact ? "bottom-0 left-full ml-2" : "inset-x-0 bottom-full mb-1 w-auto"
          }`}
        >
          <div className="flex items-center gap-2.5 px-2 pb-2 pt-1.5" role="presentation">
            <Avatar person={me} size={32} />
            <div className="min-w-0">
              <p className="truncate text-[13px] font-medium">{name}</p>
              <p className="truncate text-xs text-fg-2">{me.email}</p>
            </div>
          </div>
          <div className="my-1 h-px bg-line" role="separator" />
          {link(settingsHref(slug, "profile"), "Your profile", <IconUser />)}
          {link(settingsHref(slug, "business"), "Settings", <IconSettings />)}
          {/* The Mac app has no billing (no Polar, prices hidden; lib/billing-hidden.ts); its Settings hide the tab too. */}
          {BILLING_HIDDEN
            ? null
            : link(
                settingsHref(slug, "billing"),
                "Billing",
                <IconCard />,
                credits === null ? null : <span className="tnum text-xs text-fg-2">{credits.toLocaleString("en-GB")} credits</span>,
              )}
          {link(settingsHref(slug, "team"), "Team", <IconUsers />)}
          {showAdmin ? link("/admin", "Admin console", <IconShield />) : null}
          <div className="my-1 h-px bg-line" role="separator" />
          <a href={`mailto:${HELP_EMAIL}?subject=${encodeURIComponent("climbOS help and feedback")}`} role="menuitem" tabIndex={-1} onClick={() => close(false)} className={row}>
            <span className="text-fg-3">
              <IconHelp />
            </span>
            <span className="flex-1">Help &amp; feedback</span>
          </a>
          <form action="/auth/sign-out" method="post">
            <button type="submit" role="menuitem" tabIndex={-1} className={row}>
              <span className="text-fg-3">
                <IconLogout />
              </span>
              <span className="flex-1">Sign out</span>
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
