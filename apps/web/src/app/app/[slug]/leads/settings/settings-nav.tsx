"use client";

// Leads › Settings: a sticky bar with a search box and links to each section (owner decision
// 2026-12-02, UX audit), like Admin › Data sources. The sections stay server-rendered; each is
// a [data-settings-section] with an id, so this only shows, hides and scrolls to what's there.
// Searching matches a section's own words (titles, labels, help) and its keywords.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { inputClass } from "@/components/ui";
import { IconSearch } from "@/components/icons";

export type SettingsNavItem = { id: string; label: string };

const words = (q: string) => q.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Whether a section's text holds every typed word (pure, for tests). */
export function sectionMatches(text: string, query: string): boolean {
  const t = text.toLowerCase();
  return words(query).every((w) => t.includes(w));
}

export function LeadsSettingsNav({ nav, children }: { nav: SettingsNavItem[]; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [active, setActive] = useState<string | null>(nav[0]?.id ?? null);
  const searching = words(query).length > 0;

  // Show the sections that hold every typed word; hide the rest.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const next: Record<string, boolean> = {};
    for (const section of el.querySelectorAll<HTMLElement>("[data-settings-section]")) {
      const ok = !searching || sectionMatches(`${section.dataset.keywords ?? ""} ${section.textContent ?? ""}`, query);
      section.style.display = ok ? "" : "none";
      next[section.id] = ok;
    }
    setShown(next);
  }, [query, searching]);

  // Light the section in view.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const sections = [...el.querySelectorAll<HTMLElement>("[data-settings-section]")];
    const seen = new Map<string, boolean>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = sections.find((s) => seen.get(s.id) && s.style.display !== "none");
        if (first) setActive(first.id);
      },
      { rootMargin: "-120px 0px -55% 0px" },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, []);

  // "/" focuses the search box when you aren't typing somewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if (e.key === "/" && !typing) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Scroll the panel (the nearest scrolling box), not the window, so the shell stays put; the
  // section lands just under the sticky bar.
  const bar = useRef<HTMLDivElement>(null);
  const jump = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    setActive(id);
    let box: HTMLElement | null = el.parentElement;
    while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    // The page itself scrolls: land below the bar, which pins at --sticky-top (app/mac.css).
    if (!box) {
      const pinned = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sticky-top")) || 0;
      const top = el.getBoundingClientRect().top + window.scrollY - pinned - (bar.current?.offsetHeight ?? 0) - 8;
      return window.scrollTo({ top, behavior: "smooth" });
    }
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - (bar.current?.offsetHeight ?? 0) - 8;
    box.scrollTo({ top, behavior: "smooth" });
  };
  const matching = nav.filter((n) => shown[n.id] !== false).length;

  return (
    <div ref={root} className="flex flex-col gap-section">
      <div ref={bar} className="sticky top-[var(--sticky-top)] z-20 -mx-1 flex flex-col gap-2 border-b border-line bg-surface px-1 pb-2 pt-2">
        <div className="flex items-center gap-2">
          <span className="relative flex max-w-md flex-1 items-center">
            <IconSearch aria-hidden className="pointer-events-none absolute left-3 size-4 text-fg-3" />
            <input
              ref={input}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
              }}
              placeholder="Search settings, e.g. weights, alerts, phone"
              aria-label="Search Leads settings"
              className={`${inputClass} h-8 pl-9`}
            />
          </span>
          {searching ? (
            <span className="tnum text-meta text-fg-2" aria-live="polite">
              {matching === 1 ? "1 section" : `${matching} sections`}
            </span>
          ) : null}
        </div>
        <nav aria-label="Leads settings sections" className="flex flex-wrap gap-1">
          {nav.map((n) => {
            const hidden = searching && shown[n.id] === false;
            return (
              <button
                key={n.id}
                type="button"
                onClick={() => jump(n.id)}
                disabled={hidden}
                aria-current={active === n.id ? "true" : undefined}
                className={`rounded-chip px-2 py-1 text-meta transition-colors ${active === n.id ? "bg-hover font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg"} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent`}
              >
                {n.label}
              </button>
            );
          })}
        </nav>
      </div>
      {searching && matching === 0 ? (
        <p className="text-meta text-fg-2">
          No settings match “{query.trim()}”.{" "}
          <button type="button" className="underline hover:text-fg" onClick={() => setQuery("")}>
            Clear the search
          </button>
        </p>
      ) : null}
      {children}
    </div>
  );
}
