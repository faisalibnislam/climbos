"use client";
/* eslint-disable @next/next/no-img-element */
// One screen with what visitors said about it, pinned to the spot they were looking at. apps/runner/sample/scenes.ts makes the screens and measures the spots.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { cx, job } from "./look";
import scenes from "./scenes.json";

export type SceneId = keyof typeof scenes;
type Pin = { who: string; age: number; job: string; face: string; say: string; mood: string; x: number; y: number; w?: number; h?: number };
/** Where each note sits on a wide screen, as a share of the picture. It hangs beside what it is about, never over it. */
const NOTES: Record<SceneId, [number, number][]> = {
  website: [[36, 55], [35, 36], [73, 12]], inbox: [[78, 39]], email: [[2, 66], [80, 44]], "search-ad": [[79, 40]], "social-post": [[80, 10], [80, 74]],
  deck: [[56, 54], [54, 76]], "app-listing": [[62, 38], [62, 14]], "ai-answer": [[52, 46]],
};
const RING: Record<string, string> = { good: "border-leaf", unsure: "border-amber", bad: "border-red" }, MOOD: Record<string, string> = { good: "Liked it", unsure: "Wasn’t sure", bad: "Put off" };

function Note({ pin, className }: { pin: Pin; className?: string }) {
  return (
    <figure className={cx("flex items-start gap-3 rounded-panel border border-line-2 bg-surface p-3 pr-4 shadow-lg", className)}>
      <img src={pin.face} alt="" width={36} height={36} className="size-9 shrink-0 rounded-full bg-lime-soft object-cover" />
      <span><blockquote className="font-display text-[17px] leading-[21px] tracking-[-0.005em]">“{pin.say}”</blockquote><figcaption className="mt-1 text-meta text-fg-2">{pin.who}, {pin.age}, {job(pin.job)}</figcaption></span>
    </figure>
  );
}
/** `first` is for the one at the top of a page: its picture loads right away. */
export function Thoughts({ id, first = false, className }: { id: SceneId; first?: boolean; className?: string }) {
  const { alt, pins } = scenes[id] as { alt: string; pins: Pin[] }, box = useRef<HTMLDivElement>(null), [seen, setSeen] = useState(first);
  useEffect(() => {
    if (first) return;
    const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { setSeen(true); o.disconnect(); } }, { threshold: 0.35 });
    o.observe(box.current!);
    return () => o.disconnect();
  }, [first]);
  // A phone shows a closer look at the spots, or at the first one when they are too far apart, with the notes about what it shows below it.
  const ZOOM = 1.75, WIDE = 100 / ZOOM, TALL = 90 / (ZOOM * 0.625);
  const middle = (k: "x" | "y", room: number) => { const all = pins.map((p) => p[k]), low = Math.min(...all), high = Math.max(...all); return (high - low + 12 < room ? (low + high) / 2 : pins[0]![k]) / 100; };
  const mid = { x: middle("x", WIDE), y: middle("y", TALL) }, shows = (p: Pin) => { const from = (at: number, room: number) => Math.max(0, Math.min(at * 100 - room / 2, 100 - room)); const x = from(mid.x, WIDE), y = from(mid.y, TALL); return p.x > x && p.x < x + WIDE && p.y > y && p.y < y + TALL; };
  const shift = (at: number, size: number, shown: number) => Math.max(0, Math.min(at * size - shown / 2, size - shown));
  const share = (n: number) => `${n.toFixed(2)}%`, near = { "--x": share(-shift(mid.x, ZOOM, 1) / ZOOM * 100), "--y": share(-shift(mid.y, ZOOM * 0.625, 0.9) / (ZOOM * 0.625) * 100) } as CSSProperties;
  return (
    <div ref={box} className={cx("relative", !seen && "still", className)}>
      <div className="aspect-[10/9] overflow-hidden rounded-panel border border-line-2 bg-surface shadow-lg md:aspect-[1040/650]">
        <div style={near} className="relative w-[175%] translate-x-(--x) translate-y-(--y) md:w-full md:translate-x-0 md:translate-y-0">
          <img src={`/site/scenes/${id}.webp`} alt={alt} width={1800} height={1125} loading={first ? "eager" : "lazy"} fetchPriority={first ? "high" : "auto"} className="block h-auto w-full" />
          {pins.map((p, n) => <span key={p.say} aria-hidden="true" title={MOOD[p.mood]} className={cx("pin absolute -translate-x-1/2 -translate-y-1/2 border-[2.5px]", p.w ? "box-content rounded-chip px-0.5 py-px shadow-[0_0_0_1px_#fff]" : "size-7 rounded-full shadow-[0_0_0_2px_#fff]", RING[p.mood])} style={{ left: `${p.x}%`, top: `${p.y}%`, ...(p.w ? { width: `${p.w}%`, height: `${p.h}%` } : {}), animationDelay: `${300 + n * 550}ms` }} />)}
        </div>
      </div>
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 hidden size-full overflow-visible md:block">
        {pins.map((p, n) => { const [x, y] = NOTES[id][n]!; const above = x < p.x && p.x < x + 24, side = x > p.x ? 1 : -1; return <line key={p.say} x1={above ? p.x : p.x + side * ((p.w ?? 1.4) / 2 + 0.7)} y1={above ? p.y + (p.h ?? 3) / 2 + 0.5 : p.y} x2={above ? p.x : x + (side > 0 ? 1 : 24)} y2={y + 4} vectorEffect="non-scaling-stroke" stroke="currentColor" strokeWidth="1.5" className="pin text-pine" style={{ animationDelay: `${450 + n * 550}ms` }} />; })}
      </svg>
      <div className="mt-3 grid gap-2.5 md:contents">
        {pins.map((p, n) => { const [x, y] = NOTES[id][n]!; return <div key={p.say} className={cx("pin md:absolute md:left-[min(var(--left),100%-236px)] md:top-(--top) md:w-[270px]", !shows(p) && "max-md:hidden")} style={{ "--left": `${x}%`, "--top": `${y}%`, animationDelay: `${520 + n * 550}ms` } as CSSProperties}><Note pin={p} /></div>; })}
      </div>
    </div>
  );
}
