"use client";

import { forwardRef, useEffect, useRef, useState, type ReactNode } from "react";

/**
 * A bar that sticks to the top of the page while the content under it scrolls (a search box and section links,
 * as on Admin › Data sources and Leads › Settings). It is fully opaque in the panel's colour (light and dark),
 * stays above the rows (z-20), spans the panel from edge to edge so nothing shows beside it, and in climbOS for
 * Mac sticks below the window's drag strip (`--sticky-top`, mac.css), covering the strip's gap so no row shows
 * above it either. Once stuck it gets a hairline bottom border (`data-stuck`).
 *
 * Put it first in a column directly inside PageBody (it bleeds out over the page gutter; its marker sits at the
 * column's top, out of the flow so it adds no gap).
 */
export const StickyBar = forwardRef<HTMLDivElement, { children: ReactNode; className?: string; label?: string }>(function StickyBar({ children, className = "", label }, ref) {
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sticky-top")) || 0;
    // The zero-height marker just above the bar leaves the area under the sticky line once the bar sticks.
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e) return;
        const rootTop = e.rootBounds?.top ?? 0;
        setStuck(!e.isIntersecting && e.boundingClientRect.top < rootTop + 1);
      },
      { rootMargin: `${-(top + 1)}px 0px 0px 0px`, threshold: [0] },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinel} aria-hidden="true" data-sticky-sentinel className="pointer-events-none absolute h-0 w-0" />
      <div
        ref={ref}
        role={label ? "region" : undefined}
        aria-label={label}
        data-sticky-bar=""
        data-stuck={stuck ? "" : undefined}
        className={`sticky top-(--sticky-top) z-20 -mx-gutter flex flex-col gap-2 border-b border-transparent bg-surface px-gutter pb-2 pt-2 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:hidden before:h-(--sticky-top) before:bg-surface data-stuck:border-line data-stuck:before:block ${className}`}
      >
        {children}
      </div>
    </>
  );
});
