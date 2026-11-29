"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const tabs = [
  { href: "", label: "Find" },
  { href: "/companies", label: "Companies" },
  { href: "/lists", label: "Lists" },
  { href: "/contacts", label: "People" },
  { href: "/pipeline", label: "Pipeline" },
  { href: "/outreach", label: "Outreach" },
  { href: "/import", label: "Import" },
];
const DIRECTORY = { href: "/directory", label: "Directory" };

/**
 * The Leads tab bar. On narrow screens it scrolls sideways, with a fade on the side that has more tabs.
 * directory: show the climbOS Directory tab (staff can turn it off).
 */
export function LeadsTabs({ directory = false }: { directory?: boolean }) {
  const { slug } = useParams<{ slug: string }>();
  const path = usePathname();
  const base = `/app/${slug}/leads`;
  const scroller = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => setFade({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
    const active = el.querySelector<HTMLElement>('[aria-current="page"]');
    if (active) el.scrollLeft = Math.max(0, active.offsetLeft - el.clientWidth / 2 + active.offsetWidth / 2);
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [path]);

  return (
    <div className="relative -mx-4 sm:-mx-6">
      <div ref={scroller} className="overflow-x-auto px-4 [scrollbar-width:none] sm:px-6 [&::-webkit-scrollbar]:hidden">
        <nav aria-label="Leads" className="-mb-px flex w-max gap-1">
          {(directory ? [...tabs.slice(0, 1), DIRECTORY, ...tabs.slice(1)] : tabs).map((t) => {
            const to = base + t.href;
            const active = t.href === "" ? path === base : path.startsWith(to);
            return (
              <Link
                key={t.label}
                href={to}
                aria-current={active ? "page" : undefined}
                className={`whitespace-nowrap border-b-2 px-2.5 pb-2.5 pt-1 text-[13px] ${active ? "border-fg font-medium text-fg" : "border-transparent text-fg-2 hover:border-line-3 hover:text-fg"}`}
              >
                {t.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <span aria-hidden className={`pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-surface to-transparent transition-opacity duration-150 ${fade.left ? "opacity-100" : "opacity-0"}`} />
      <span aria-hidden className={`pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface to-transparent transition-opacity duration-150 ${fade.right ? "opacity-100" : "opacity-0"}`} />
    </div>
  );
}
