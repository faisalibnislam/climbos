"use client";

// The pieces of a Leads list toolbar (DESIGN.md Data table): a search that
// lives in the address, a "Filters" popover with a count, link menus for the
// list, the sort and "More", all keeping the rest of the address as it is.
// Hrefs are worked out on the server and passed in, so nothing here parses
// filters itself.

import { Popover } from "@base-ui/react/popover";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { IconSearch } from "@/components/icons";
import { DropdownMenu, MenuItem, MenuSeparator } from "@/components/ui";
import { Check, ChevronDown } from "@/components/ui/glyphs";
import { Spinner } from "@/components/ui/spinner";
import { buttonClass, inputClass, layerClass, popupClass } from "@/components/ui/styles";
import { openDownload } from "./export/download";

/** The params to keep when the search or the filters change, as [name, value] pairs. */
type Keep = [string, string][];

const hrefOf = (path: string, pairs: Keep) => {
  const sp = new URLSearchParams(pairs.filter(([, v]) => v));
  return sp.size ? `${path}?${sp}` : path;
};

/**
 * Search as you type: the list updates 300ms after the last key through ?q=,
 * keeping the other params (and starting again from page one). Enter
 * searches straight away.
 */
export function UrlSearch({ q, keep, placeholder, label }: { q: string; keep: Keep; placeholder: string; label: string }) {
  const router = useRouter();
  const path = usePathname();
  const [value, setValue] = useState(q);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = (v: string) => {
    clearTimeout(timer.current);
    start(() => router.replace(hrefOf(path, [...keep, ["q", v.trim()]]), { scroll: false }));
  };
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
      className="relative w-full"
    >
      <IconSearch aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
      <input
        name="q"
        type="search"
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => go(v), 300);
        }}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        className={`${inputClass} pl-8 pr-8 [&::-webkit-search-cancel-button]:hidden`}
      />
      {pending ? (
        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-3">
          <Spinner />
        </span>
      ) : null}
    </form>
  );
}

/**
 * "Filters": a button with the number of filters in force, opening a popover
 * with the filter fields (`children`, named like the params). "Apply" puts
 * them in the address with the params in `keep`; "Clear" drops them all.
 */
export function FiltersPopover({ count, keep, children }: { count: number; keep: Keep; children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const apply = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const pairs: Keep = [...keep];
    for (const [k, v] of fd.entries()) if (typeof v === "string" && v.trim()) pairs.push([k, v.trim()]);
    setOpen(false);
    router.replace(hrefOf(path, pairs), { scroll: false });
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className={buttonClass("secondary")}>
        Filters
        {count ? <span className="tnum grid h-4 min-w-4 place-items-center rounded-full bg-lime px-1 text-caption text-lime-ink">{count}</span> : null}
        <ChevronDown className="size-4 text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} side="bottom" align="start" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className={`${popupClass} max-h-[min(var(--available-height),80vh)] w-[min(400px,calc(100vw-24px))] overflow-y-auto p-4`}>
            <Popover.Title className="sr-only">Filters</Popover.Title>
            <form onSubmit={apply} className="flex flex-col gap-4">
              <div className="grid gap-3 sm:grid-cols-2">{children}</div>
              <div className="flex justify-end gap-2 border-t border-line pt-3">
                <button
                  type="button"
                  className={buttonClass("ghost", "sm")}
                  onClick={() => {
                    setOpen(false);
                    router.replace(hrefOf(path, keep), { scroll: false });
                  }}
                >
                  Clear filters
                </button>
                <button type="submit" className={buttonClass("secondary", "sm")}>
                  Apply
                </button>
              </div>
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export type MenuEntry = { label: string; href?: string; active?: boolean; hint?: string; download?: boolean; separator?: boolean };

/**
 * A button that opens a menu of links ("All companies", a list, a sort). The
 * active one is ticked. Downloads (exports) load as a file instead of a page.
 */
export function LinkMenu({ label, items, align = "start", variant = "secondary", icon, ariaLabel }: { label: ReactNode; items: MenuEntry[]; align?: "start" | "end"; variant?: "secondary" | "ghost"; icon?: ReactNode; ariaLabel?: string }) {
  const router = useRouter();
  return (
    <DropdownMenu
      align={align}
      trigger={
        <button type="button" aria-label={ariaLabel} className={buttonClass(variant, "md", "max-w-full")}>
          {icon}
          {label ? <span className="min-w-0 truncate">{label}</span> : null}
          {label ? <ChevronDown className="size-4 shrink-0 text-fg-3" /> : null}
        </button>
      }
    >
      {items.map((it, i) =>
        it.separator ? (
          <MenuSeparator key={`sep-${i}`} />
        ) : (
          <MenuItem
            key={`${it.href}-${it.label}`}
            onClick={() => {
              if (!it.href) return;
              if (it.download) openDownload(it.href);
              else router.push(it.href, { scroll: false });
            }}
            shortcut={it.hint}
            icon={<Check className={`size-4 text-sage ${it.active ? "" : "opacity-0"}`} />}
          >
            <span className={it.active ? "font-medium" : ""}>{it.label}</span>
          </MenuItem>
        ),
      )}
    </DropdownMenu>
  );
}

/** "⋯": a 32px ghost icon button for a row or toolbar menu. */
export function MoreGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  );
}
