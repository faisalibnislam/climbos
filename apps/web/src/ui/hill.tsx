"use client";
// The hillside the app stands on. A hill explains; the list under it does the work, so everything on a hill is also in words below it.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cx } from "./kit";
import "./hill.css";

/** Evenly rising terraces, as shares of the hill's height from the top: the first is the lowest. */
export const rising = (n: number, low = 0.84, high = 0.4) => Array.from({ length: n }, (_, i) => (n < 2 ? low : low - ((low - high) * i) / (n - 1)));

/** Rounded stairs from the left edge to the right, closed along the bottom. A step may also go down. */
export function stairs(points: [number, number][], r: number, w: number, h: number): string {
  const at = points.map(([x, y]) => [Math.round(x), Math.round(y)] as const);
  let d = `M-9 ${h + 9}V${at[0]![1]}`;
  for (let n = 1; n < at.length; n++) {
    const [x, b] = at[n]!, a = at[n - 1]![1], k = Math.min(r, Math.abs(a - b) / 2), s = a > b ? 1 : -1;
    d += a === b ? `H${x}` : `H${x - k}Q${x} ${a} ${x} ${a - s * k}V${b + s * k}Q${x} ${b} ${x + k} ${b}`;
  }
  return `${d}H${w + 9}V${h + 9}Z`;
}

/** Follows the size of the hill, so its corners and grain are never stretched. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 1440, h: 560 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(([e]) => { const w = Math.round(e!.contentRect.width), h = Math.round(e!.contentRect.height); if (w && h) setSize((s) => (s.w === w && s.h === h ? s : { w, h })); });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, size] as const;
}

function Ground({ tops, w, h }: { tops: number[]; w: number; h: number }) {
  const id = useId().replace(/:/g, ""), n = tops.length, r = Math.min(34, w / n / 4);
  const main = stairs(tops.map((t, i) => [(i / n) * w, t * h]), r, w, h), last = tops[n - 1]!, first = tops[0]!, rise = (first - last) / Math.max(1, n - 1);
  const far = stairs(Array.from({ length: n + 1 }, (_, i) => [((i - 0.42) / n) * w, Math.min(0.96, first - 0.09 - i * rise) * h] as [number, number]).map(([x, y]) => [x, Math.max(h * 0.12, y)]), r, w, h);
  const near = stairs(Array.from({ length: n }, (_, i) => [((i + 0.3) / n) * w - (i ? 0 : w), Math.min(1.02, first + 0.2 - i * rise * 0.85) * h]), r, w, h);
  const grain = (k: string, seed: number) => <filter id={`${id}${k}`} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed={seed} /><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1.9 0 0 -0.45" /><feComposite in="SourceAlpha" operator="arithmetic" k2="1" k3="1" k4="-1" /><feComponentTransfer result="d"><feFuncA type="linear" slope="18" /></feComponentTransfer><feFlood className={`ink-${k}`} /><feComposite in2="d" operator="in" /></filter>;
  const layer = (k: string, d: string, a: [number, number], b: [number, number], most: number) => <><linearGradient id={`${id}${k}s`} gradientUnits="userSpaceOnUse" x1={a[0] * w} y1={a[1] * h} x2={b[0] * w} y2={b[1] * h}><stop stopOpacity={most} /><stop offset="1" stopOpacity="0" /></linearGradient><path className={k} d={d} /><path d={d} fill={`url(#${id}${k}s)`} filter={`url(#${id}${k})`} /></>;
  return <svg aria-hidden="true" width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="absolute inset-0 block size-full"><defs>{grain("far", 3)}{grain("main", 4)}{grain("near", 5)}{grain("sun", 6)}<radialGradient id={`${id}glow`} gradientUnits="userSpaceOnUse" cx={w * 0.56} cy={h * 0.3} r={Math.min(w, h * 1.6) * 0.42}><stop stopOpacity="0.95" /><stop offset="1" stopOpacity="0" /></radialGradient></defs><rect width={w} height={h} fill={`url(#${id}glow)`} filter={`url(#${id}sun)`} />{layer("far", far, [0.62, 0.95], [0.4, 0.3], 0.9)}{layer("main", main, [1, 1.02], [0.4, 0.42], 0.95)}{layer("near", near, [1, 1], [0.55, 0.78], 0.9)}</svg>;
}

/** A page's opening. The words sit in the sky; `children` stand on the hill, placed with Stand. */
export function HillScene({ tops, words, children, tall, night, label }: { tops: number[]; words: ReactNode; children?: ReactNode; /** For hills that carry cards. */ tall?: boolean; night?: boolean; label: string }) {
  const [ref, { w, h }] = useSize();
  return (
    <section aria-label={label} className={cx("hill relative overflow-hidden", night && "night")}>
      <div className="relative z-10 mx-auto w-full max-w-[1320px] px-gutter pt-7 md:pointer-events-none md:absolute md:inset-x-0 md:top-0 md:pt-9 md:[&>*]:pointer-events-auto"><div className="max-w-[560px]">{words}</div></div>
      <div ref={ref} className={cx("relative w-full", tall ? "h-[300px] md:h-[clamp(520px,42vw,640px)]" : "h-[290px] md:h-[clamp(440px,37vw,580px)]")}><Ground tops={tops} w={w} h={h} />{children}</div>
    </section>
  );
}
export function HillTitle({ children }: { children: ReactNode }) { return <h1 className="text-balance font-display text-[34px] leading-[1.08] tracking-[-0.02em] md:text-[46px]">{children}</h1>; }
export function HillText({ children }: { children: ReactNode }) { return <p className="mt-2.5 max-w-[46ch] text-pretty text-[15px] leading-[23px]">{children}</p>; }

/** Something on a terrace: `n` counts from the left, `at` says where on it, from 0 to 1. Its feet touch the ground. */
export function Stand({ tops, n, at = 0.5, children, className, wide }: { tops: number[]; n: number; at?: number; children: ReactNode; className?: string; /** Fills the terrace. */ wide?: boolean }) {
  return <div className={cx("hill-stand absolute -translate-x-1/2 -translate-y-full pb-2", className)} style={{ left: `${((n + at) / tops.length) * 100}%`, top: `${tops[n]! * 100}%`, ...(wide ? { width: `calc(${100 / tops.length}% - 18px)` } : {}) }}>{children}</div>;
}
/** The name of a terrace, on the ground under it. */
export function Sign({ tops, n, children }: { tops: number[]; n: number; children: ReactNode }) {
  return <span className="absolute max-w-[calc(100%/var(--n)-10px)] truncate rounded-chip bg-white px-2 py-1 text-meta font-medium text-[#171f13]" style={{ left: `calc(${(n / tops.length) * 100}% + 10px)`, top: `calc(${tops[n]! * 100}% + 14px)`, "--n": tops.length } as React.CSSProperties}>{children}</span>;
}
/** One button that starts what comes next, dark on the light hill. */
export const hillButton = "inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-control px-5 text-[15px] font-medium active:scale-[0.97]";
export const hillDark = "hill-go";
export const hillLight = "bg-white text-[#171f13] shadow-xs hover:bg-[#f4f7ef]";
