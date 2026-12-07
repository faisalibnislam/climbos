"use client";

import { useEffect, useRef, type ReactNode } from "react";

// A product moment's loop (see app/(site)/site.css) plays only while the card is on screen.
export function MomentLoop({ children, className = "", label }: { children: ReactNode; className?: string; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => el.toggleAttribute("data-paused", !e.isIntersecting), { rootMargin: "80px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    // An illustration of the app with sample data: read as one image, not as live content.
    <div ref={ref} role="img" aria-label={label} data-paused="" className={`moment theme-light ${className}`}>
      <div aria-hidden>{children}</div>
    </div>
  );
}
