"use client";

// Admin › Data sources: a search box that filters the sources as you type, and a bar of links to jump between
// sections (with how many sources in each match). The rows stay server-rendered: each list item carries its own
// search text in data-filter-text and each section is a [data-filter-section] with an id, so this only shows and
// hides what's already on the page.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { inputClass } from "@/components/ui";

export type SourcesNavItem = { id: string; label: string };

const words = (q: string) => q.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Whether a row's search text holds every typed word (pure, for tests). */
export function matches(text: string, query: string): boolean {
  const t = text.toLowerCase();
  return words(query).every((w) => t.includes(w));
}

export function SourcesFilter({ nav, children }: { nav: SourcesNavItem[]; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [active, setActive] = useState<string | null>(nav[0]?.id ?? null);

  // Show and hide rows and whole sections for the current query, and count what's left in each section.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const next: Record<string, number> = {};
    for (const section of el.querySelectorAll<HTMLElement>("[data-filter-section]")) {
      let shown = 0;
      for (const item of section.querySelectorAll<HTMLElement>("[data-filter-text]")) {
        const ok = matches(item.dataset.filterText ?? "", query);
        item.style.display = ok ? "" : "none";
        if (ok) shown++;
      }
      section.style.display = shown > 0 ? "" : "none";
      next[section.id] = shown;
    }
    setCounts(next);
  }, [query]);

  // Highlight the section in view.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const sections = [...el.querySelectorAll<HTMLElement>("[data-filter-section]")];
    const seen = new Map<string, boolean>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = sections.find((s) => seen.get(s.id) && s.style.display !== "none");
        if (first) setActive(first.id);
      },
      { rootMargin: "-96px 0px -55% 0px" },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, []);

  // ⌘F / Ctrl+F or "/" focuses the search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") || (e.key === "/" && !typing)) {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const jump = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    setActive(id);
  };
  const total = Object.values(counts).reduce((n, c) => n + c, 0);
  const searching = words(query).length > 0;

  return (
    <div ref={root} className="flex flex-col gap-section">
      <div className="sticky top-0 z-10 -mx-1 flex flex-col gap-2 bg-bg px-1 pb-2 pt-1">
        <div className="flex items-center gap-2">
          <input
            ref={input}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="Search sources, e.g. tenders, needs a key, email"
            aria-label="Search data sources"
            className={`${inputClass} h-8 max-w-md flex-1`}
          />
          {searching ? (
            <span className="text-meta text-fg-2 tnum" aria-live="polite">
              {total === 1 ? "1 match" : `${total} matches`}
            </span>
          ) : null}
        </div>
        <nav aria-label="Data sources sections" className="flex flex-wrap gap-1">
          {nav.map((n) => {
            const count = counts[n.id] ?? 0;
            const empty = searching && count === 0;
            return (
              <button
                key={n.id}
                type="button"
                onClick={() => jump(n.id)}
                disabled={empty}
                aria-current={active === n.id ? "true" : undefined}
                className={`rounded-chip px-2 py-1 text-meta transition-colors ${active === n.id ? "bg-hover font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg"} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent`}
              >
                {n.label} <span className="tnum text-fg-2">{count}</span>
              </button>
            );
          })}
        </nav>
      </div>
      {searching && total === 0 ? (
        <p className="text-meta text-fg-2">
          No sources match “{query.trim()}”.{" "}
          <button type="button" className="underline hover:text-fg" onClick={() => setQuery("")}>
            Clear the search
          </button>
        </p>
      ) : null}
      {children}
    </div>
  );
}
