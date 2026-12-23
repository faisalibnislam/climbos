"use client";
import { useEffect } from "react";
/** On a phone the report's contents are a row that slides. This keeps the section being read in view; the highlight itself is plain CSS. */
export function Follow() {
  useEffect(() => {
    const row = document.querySelector<HTMLElement>(".rp-side"), links = [...document.querySelectorAll<HTMLAnchorElement>(".rf-toc a")];
    if (!row) return;
    const seen = new IntersectionObserver((all) => { for (const x of all) if (x.isIntersecting && row.scrollWidth > row.clientWidth) { const a = links.find((l) => l.hash === `#${x.target.id}`); if (a) row.scrollTo({ left: a.offsetLeft - row.clientWidth / 2 + a.offsetWidth / 2, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); } }, { rootMargin: "-26% 0px -73% 0px" });
    for (const a of links) { const to = document.getElementById(a.hash.slice(1)); if (to) seen.observe(to); }
    return () => seen.disconnect();
  }, []);
  return null;
}
