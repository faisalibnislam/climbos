"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { useParams, usePathname } from "next/navigation";
import { SETTINGS_GROUPS, settingsHref } from "@/lib/settings-routes";

/** The tabs: a list on the left from 768px, a scrolling row above the content on phones. */
export function SettingsNav() {
  const { slug } = useParams<{ slug: string }>();
  const path = usePathname();
  const nav = useRef<HTMLElement>(null);
  // On phones the tabs scroll sideways: bring the open one into view.
  useEffect(() => {
    const el = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const box = nav.current;
    if (el && box && box.scrollWidth > box.clientWidth) box.scrollTo({ left: el.offsetLeft - 16 });
  }, [path]);
  return (
    <nav
      ref={nav}
      aria-label="Settings"
      className="relative flex shrink-0 gap-4 overflow-x-auto [scrollbar-width:none] border-b border-line px-4 py-2 md:w-52 md:flex-col md:gap-4 md:overflow-visible md:border-b-0 md:border-r md:px-3 md:py-5"
    >
      {SETTINGS_GROUPS.map((g) => (
        <div key={g.label} className="flex shrink-0 items-center gap-0.5 md:flex-col md:items-stretch">
          <p className="hidden px-2.5 pb-1 text-[11px] font-medium text-fg-3 md:block">{g.label}</p>
          {g.tabs.map((t) => {
            const href = settingsHref(slug, t.id);
            const active = path === href || path.startsWith(`${href}/`);
            return (
              <Link
                key={t.id}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex h-8 shrink-0 items-center whitespace-nowrap rounded-[6px] px-2.5 text-[13px] ${
                  active ? "bg-hover font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg"
                } ${t.id === "danger" && !active ? "md:text-red/80" : ""}`}
              >
                {t.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
