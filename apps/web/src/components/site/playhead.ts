"use client";

import { useEffect, useRef, useState } from "react";

/*
  The clock behind the site's animated examples. It counts milliseconds while the example is on screen and not paused,
  and loops (or stops at the end, with `once`). With reduced motion it never runs: `t` sits at `rest`, the moment
  where everything has happened, so the example shows its finished state.
*/
export function usePlayhead({ loop, rest, once = false }: { loop: number; rest: number; once?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(m.matches);
    update();
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "120px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (reduced || !playing || !visible) return;
    const step = 40;
    const id = window.setInterval(() => setT((x) => (x + step >= loop ? (once ? loop : 0) : x + step)), step);
    return () => window.clearInterval(id);
  }, [reduced, playing, visible, loop, once]);

  return { ref, t: reduced ? rest : t, playing: playing && !reduced, reduced, toggle: () => setPlaying((p) => !p), restart: () => setT(0) };
}

/** The part of `text` typed by time `t`, typing from `start` at `cps` characters a second. */
export function typed(text: string, t: number, start: number, cps = 32): string {
  const n = Math.floor(((t - start) * cps) / 1000);
  return n <= 0 ? "" : text.slice(0, n);
}

/** When typing `text` from `start` at `cps` ends. */
export function typedEnd(text: string, start: number, cps = 32): number {
  return start + (text.length * 1000) / cps;
}
