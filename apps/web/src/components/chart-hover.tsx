"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

/*
  The hover layer of a chart (components/charts.tsx): a guide line, a dot on
  each series and a dark tooltip for the period under the pointer, finger or
  keyboard focus. The chart itself is drawn on the server; this only receives
  the already formatted tips. No title= bubbles. Nothing moves: the tooltip
  appears in place (only its opacity changes), so reduced motion needs no
  special case.
*/

export type ChartTipRow = { name: string; value: string; colour: string; /** 0 (bottom) to 100 (top); omit for no dot. */ y?: number | null };
export type ChartTip = { /** 0 (left) to 100 (right). */ x: number; title: string; rows: ChartTipRow[] };

export function ChartHover({ tips, label, className = "", children }: { tips: ChartTip[]; label: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);

  const nearest = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || !box.width || !tips.length) return null;
    const at = ((clientX - box.left) / box.width) * 100;
    let best = 0;
    for (let i = 1; i < tips.length; i++) if (Math.abs(tips[i]!.x - at) < Math.abs(tips[best]!.x - at)) best = i;
    return best;
  };
  const onPointer = (e: PointerEvent<HTMLDivElement>) => setActive(nearest(e.clientX));
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!tips.length) return;
    const last = tips.length - 1;
    const now = active ?? last;
    const next = e.key === "ArrowLeft" ? Math.max(0, now - 1) : e.key === "ArrowRight" ? Math.min(last, now + 1) : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (e.key === "Escape") return setActive(null);
    if (next === null) return;
    e.preventDefault();
    setActive(next);
  };

  const tip = active === null ? null : (tips[active] ?? null);
  const flip = tip ? tip.x > 55 : false;
  const spoken = tip ? `${tip.title}: ${tip.rows.map((r) => `${r.name} ${r.value}`).join(", ")}` : "";

  return (
    <div
      ref={ref}
      role="group"
      aria-roledescription="chart"
      aria-label={`${label}. Use the arrow keys to read each point.`}
      tabIndex={tips.length ? 0 : -1}
      onPointerMove={onPointer}
      onPointerDown={onPointer}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") setActive(null);
      }}
      onFocus={() => setActive((a) => a ?? tips.length - 1)}
      onBlur={() => setActive(null)}
      onKeyDown={onKeyDown}
      className={`relative touch-pan-y select-none outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sage ${className}`}
    >
      {children}
      {tip ? (
        <>
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-line-3" style={{ left: `${tip.x}%` }} />
          {tip.rows.map((r) =>
            r.y === null || r.y === undefined ? null : (
              <span
                key={r.name}
                aria-hidden="true"
                className="pointer-events-none absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-surface"
                style={{ left: `${tip.x}%`, bottom: `${Math.min(100, Math.max(0, r.y))}%`, background: r.colour }}
              />
            ),
          )}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 z-10 flex w-max max-w-60 flex-col gap-1 rounded-chip bg-fg px-2 py-1.5 text-meta text-shell shadow-md"
            style={flip ? { right: `calc(${100 - tip.x}% + 8px)` } : { left: `calc(${tip.x}% + 8px)` }}
          >
            <span className="font-medium">{tip.title}</span>
            {tip.rows.map((r) => (
              <span key={r.name} className="flex items-center gap-1.5">
                <span className="size-2 shrink-0 rounded-tiny" style={{ background: r.colour }} />
                <span className="opacity-80">{r.name}</span>
                <span className="tnum ml-auto pl-3 font-medium">{r.value}</span>
              </span>
            ))}
          </div>
        </>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {spoken}
      </span>
    </div>
  );
}
