"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/*
  The one segmented control (DESIGN.md Segmented control): for switching a
  view of the same data (Month / Week, 30 / 90 / 365 days, Companies /
  People). Never for navigation between pages; that's Tabs. At most 4
  options. The track is surface-2, the thumb a raised surface chip that
  slides between options in 200ms, or jumps when you use the arrow keys.
*/

export type SegmentedOption = { value: string; label: ReactNode; disabled?: boolean };
type Size = "sm" | "md";

const track = "relative inline-flex w-fit max-w-full shrink-0 rounded-control border border-line bg-surface-2 p-0.5";
const itemBase =
  "relative z-[1] inline-flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-chip font-medium select-none disabled:cursor-not-allowed disabled:opacity-45";
const itemSize: Record<Size, string> = { sm: "h-6 px-2 text-meta", md: "h-7 px-2.5 text-ui" };
const thumbClass =
  "pointer-events-none absolute left-0 top-0.5 bottom-0.5 rounded-chip bg-surface shadow-sm ring-1 ring-line transition-[translate,width] duration-(--dur-move) ease-in-out data-[instant]:transition-none";

/** Moves the thumb under the active item. `instant` skips the slide (keyboard, first paint). */
function useThumb(activeIndex: number) {
  const root = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  // No slide on first paint or after a keyboard move.
  const [instant, setInstant] = useState(true);
  useLayoutEffect(() => {
    const el = root.current?.querySelectorAll<HTMLElement>("[data-segment]")[activeIndex];
    if (!el) return setThumb(null);
    const measure = () => setThumb({ x: el.offsetLeft, w: el.offsetWidth });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeIndex]);
  return { root, thumb, instant, setInstant };
}

function Thumb({ thumb, instant }: { thumb: { x: number; w: number } | null; instant: boolean }) {
  if (!thumb) return null;
  return <span aria-hidden="true" data-instant={instant || undefined} className={thumbClass} style={{ width: thumb.w, translate: `${thumb.x}px 0` }} />;
}

/**
 * A segmented control. Posts its value under `name` like a radio group.
 * Arrow keys move and choose; Home and End jump to the ends.
 */
export function Segmented({
  name,
  options,
  value: controlled,
  defaultValue,
  onValueChange,
  size = "md",
  disabled,
  className = "",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: {
  name?: string;
  options: SegmentedOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  size?: Size;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  const [inner, setInner] = useState(defaultValue ?? options[0]?.value ?? "");
  const value = controlled ?? inner;
  const active = Math.max(0, options.findIndex((o) => o.value === value));
  const { root, thumb, instant, setInstant } = useThumb(active);

  const choose = (v: string, fromKeyboard: boolean) => {
    setInstant(fromKeyboard);
    if (controlled === undefined) setInner(v);
    if (v !== value) onValueChange?.(v);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const enabled = options.map((o, i) => ({ o, i })).filter(({ o }) => !o.disabled);
    const at = enabled.findIndex(({ i }) => i === active);
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (at + 1) % enabled.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (at - 1 + enabled.length) % enabled.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = enabled.length - 1;
    if (next === null || !enabled[next]) return;
    e.preventDefault();
    const target = enabled[next];
    choose(target.o.value, true);
    root.current?.querySelectorAll<HTMLElement>("[data-segment]")[target.i]?.focus();
  };

  return (
    <div
      ref={root}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
      className={`${track} ${className}`}
    >
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <Thumb thumb={thumb} instant={instant} />
      {options.map((o, i) => {
        const on = i === active;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={disabled || o.disabled}
            data-segment=""
            onClick={() => choose(o.value, false)}
            className={`${itemBase} ${itemSize[size]} ${on ? "text-fg" : "text-fg-2 hover:text-fg"} ${thumb ? "" : on ? "bg-surface shadow-sm ring-1 ring-line" : ""}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The same control where each option is a link (a view kept in the URL,
 * such as ?range=90). The active option is marked with aria-current.
 */
export function SegmentedLinks({
  items,
  size = "md",
  className = "",
  "aria-label": ariaLabel,
}: {
  items: { href: string; label: ReactNode; active: boolean }[];
  size?: Size;
  className?: string;
  "aria-label": string;
}) {
  return (
    <nav aria-label={ariaLabel} className={`${track} gap-0.5 ${className}`}>
      {items.map((it) => (
        <Link
          key={it.href}
          href={it.href}
          replace
          scroll={false}
          aria-current={it.active ? "true" : undefined}
          className={`${itemBase} ${itemSize[size]} ${it.active ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-fg-2 hover:text-fg"}`}
        >
          {it.label}
        </Link>
      ))}
    </nav>
  );
}
