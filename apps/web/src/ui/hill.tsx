"use client";
// The hillside the app stands on. A hill explains; the list under it does the work, so everything on a hill is also in words below it.
import { useEffect, useRef, useState, type ReactNode } from "react";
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

/** Follows the size of the hill, so its corners are never stretched. While a window is being resized the last drawing is kept, and drawn again when it rests. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 1440, h: 560 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined, first = true;
    const o = new ResizeObserver(([e]) => {
      const w = Math.round(e!.contentRect.width), h = Math.round(e!.contentRect.height);
      if (!w || !h) return;
      const set = () => setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
      clearTimeout(timer);
      if (first) { first = false; set(); } else timer = setTimeout(set, 140);
    });
    o.observe(el);
    return () => { clearTimeout(timer); o.disconnect(); };
  }, []);
  return [ref, size] as const;
}

type Shade = { ink: string; d: string | null; paint: (c: CanvasRenderingContext2D) => CanvasGradient };
/** Single dots of a second color, thick where the shade is dark: the grain of the landing page. Drawn once per size and theme, so scrolling and resizing cost nothing. */
function useGrain(shades: Shade[], w: number, h: number, key: string) {
  const ref = useRef<HTMLCanvasElement>(null), now = useRef(shades);
  now.current = shades;
  useEffect(() => {
    const el = ref.current, ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const draw = () => {
      const work = document.createElement("canvas"); work.width = el.width = w; work.height = el.height = h;
      const c = work.getContext("2d", { willReadFrequently: true })!;
      let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (const s of now.current) {
        const path = s.d ? new Path2D(s.d) : null, mark = el.parentElement?.querySelector(`.${s.ink}`);
        // What stands in front hides the grain behind it.
        if (path) { ctx.save(); ctx.globalCompositeOperation = "destination-out"; ctx.fill(path); ctx.restore(); }
        c.clearRect(0, 0, w, h); c.fillStyle = mark ? getComputedStyle(mark).color : "#0000"; c.fillRect(0, 0, 1, 1); const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
        c.clearRect(0, 0, w, h); c.fillStyle = s.paint(c); if (path) c.fill(path); else c.fillRect(0, 0, w, h);
        const px = c.getImageData(0, 0, w, h), a = px.data;
        for (let n = 3; n < a.length; n += 4) { const most = a[n]!; if (!most) continue; if (rand() * 255 < most) { a[n - 3] = r!; a[n - 2] = g!; a[n - 1] = b!; a[n] = 255; } else a[n] = 0; }
        c.putImageData(px, 0, 0); ctx.drawImage(work, 0, 0);
      }
    };
    draw();
    const dark = matchMedia("(prefers-color-scheme: dark)"), theme = new MutationObserver(draw);
    dark.addEventListener("change", draw); theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => { dark.removeEventListener("change", draw); theme.disconnect(); };
  }, [w, h, key]);
  return ref;
}

function Ground({ tops, w, h, from = 0, below }: { tops: number[]; w: number; h: number; /** Where the hill begins, as a share of the width. Left of it there is only sky, for words. */ from?: number; /** The words stand above it, so its sun must fit inside. */ below?: boolean }) {
  const n = tops.length, r = Math.min(34, (w * (1 - from)) / n / 4), at = (x: number) => from + x * (1 - from), put = (points: [number, number][]) => [...(from ? [[-9, h * 1.1] as [number, number]] : []), ...points.map(([x, y]) => [at(x / w) * w, y] as [number, number])];
  const main = stairs(put(tops.map((t, i) => [(i / n) * w, t * h])), r, w, h), last = tops[n - 1]!, first = tops[0]!, rise = (first - last) / Math.max(1, n - 1);
  const far = stairs(put(Array.from({ length: n + 1 }, (_, i) => [((i - 0.42) / n) * w, Math.min(0.96, first - 0.09 - i * rise) * h] as [number, number]).map(([x, y]) => [x, Math.max(h * 0.12, y)])), r, w, h);
  const near = stairs(put(Array.from({ length: n }, (_, i) => [((i + 0.3) / n) * w - (i ? 0 : w), Math.min(1.02, first + 0.2 - i * rise * 0.85) * h])), r, w, h);
  const fade = (a: [number, number], b: [number, number], most: number) => (c: CanvasRenderingContext2D) => { const g = c.createLinearGradient(at(a[0]) * w, a[1] * h, at(b[0]) * w, b[1] * h); g.addColorStop(0, `rgb(0 0 0 / ${most})`); g.addColorStop(1, "rgb(0 0 0 / 0)"); return g; };
  const sun = (c: CanvasRenderingContext2D) => { const phone = below || w < 768, y = h * (phone ? 0.5 : 0.3), g = c.createRadialGradient(at(0.56) * w, y, 0, at(0.56) * w, y, phone ? h * 0.5 : Math.min(w, h * 1.6) * 0.42); g.addColorStop(0, "rgb(0 0 0 / 0.95)"); g.addColorStop(1, "rgb(0 0 0 / 0)"); return g; };
  const grain = useGrain([{ ink: "ink-sun", d: null, paint: sun }, { ink: "ink-far", d: far, paint: fade([0.62, 0.95], [0.4, 0.3], 0.9) }, { ink: "ink-main", d: main, paint: fade([1, 1.02], [0.4, 0.42], 0.95) }, { ink: "ink-near", d: near, paint: fade([1, 1], [0.55, 0.78], 0.9) }], w, h, `${tops.join()}${from}${below ? "b" : ""}`);
  return (
    <div aria-hidden="true" className="absolute inset-0">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="absolute inset-0 block size-full"><path className="far" d={far} /><path className="main" d={main} /><path className="near" d={near} /></svg>
      <canvas ref={grain} className="absolute inset-0 size-full" /><i className="ink-sun" /><i className="ink-far" /><i className="ink-main" /><i className="ink-near" />
    </div>
  );
}

/** A page's opening. The words sit in the sky; `children` stand on the hill, placed with Stand. */
export function HillScene({ tops, words, children, tall, low, night, flow, wide, slim, label }: { tops: number[]; words: ReactNode; children?: ReactNode; /** For hills that carry cards. */ tall?: boolean; /** Above a form: a strip on a phone. */ low?: boolean; night?: boolean; /** For words of any length: they never run into the hill, which grows with them. Beside it from 1180px of room, above it below that. */ flow?: boolean; /** For a long headline: it may use the sky over the lower steps. What stands under it keeps its own width. */ wide?: boolean; /** A strip behind a page's title, for pages that are there to work on. */ slim?: boolean; label: string }) {
  const [ref, { w, h }] = useSize();
  if (slim) return (
    <div aria-label={label} role="group" className="hill relative shrink-0 overflow-hidden">
      {/* The words keep the left half to themselves. With little room they need the whole width, so the hill stays under them. */}
      <div ref={ref} className="absolute inset-0"><Ground tops={w < 900 ? rising(tops.length, 0.97, 0.82) : tops} from={w < 900 ? 0 : 0.5} w={w} h={h} /></div>
      <div className="relative z-10 mx-auto w-full max-w-[1080px] px-gutter pb-6 pt-6 @max-[900px]/page:pb-10 [&_h1]:!text-[34px]">{words}</div>
    </div>
  );
  if (flow) return (
    <section aria-label={label} className={cx("hill @container relative overflow-hidden", night && "night")}>
      <div className={cx("relative z-10 mx-auto w-full max-w-[1320px] px-gutter pt-7 @min-[1180px]:pointer-events-none @min-[1180px]:[&>*]:pointer-events-auto", low ? "@min-[1180px]:min-h-[400px] @min-[1180px]:pb-[110px]" : "@min-[1180px]:min-h-[620px] @min-[1180px]:pb-[270px]")}><div className={wide ? "max-w-[920px]" : "max-w-[560px]"}>{words}</div></div>
      <div ref={ref} className={cx("relative w-full @min-[1180px]:absolute @min-[1180px]:inset-0 @min-[1180px]:h-auto", low ? "h-14 @min-[700px]:h-[210px]" : "h-[340px] @min-[700px]:h-[380px]")}><Ground tops={tops} w={w} h={h} below={w < 1180} />{children}</div>
    </section>
  );
  return (
    <section aria-label={label} className={cx("hill relative overflow-hidden", night && "night")}>
      <div className="relative z-10 mx-auto w-full max-w-[1320px] px-gutter pt-7 @min-[768px]/page:pointer-events-none @min-[768px]/page:absolute @min-[768px]/page:inset-x-0 @min-[768px]/page:top-0 @min-[768px]/page:pt-9 @min-[768px]/page:[&>*]:pointer-events-auto"><div className="max-w-[560px]">{words}</div></div>
      <div ref={ref} className={cx("relative w-full", low ? "h-14 @min-[768px]/page:h-[clamp(270px,20vw,300px)]" : tall ? "h-[300px] @min-[768px]/page:h-[clamp(520px,42vw,640px)]" : "h-[290px] @min-[768px]/page:h-[clamp(440px,37vw,580px)]")}><Ground tops={tops} w={w} h={h} />{children}</div>
    </section>
  );
}
export function HillTitle({ children }: { children: ReactNode }) { return <h1 className="text-balance font-display text-[34px] leading-[1.08] tracking-[-0.02em] @min-[768px]/page:text-[46px]">{children}</h1>; }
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
