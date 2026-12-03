"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { layerClass } from "./styles";

/*
  A climbOS hover/focus tooltip, replacing the browser's `title=` bubble.
  Tooltips are visual only: icon buttons still need their own `aria-label`.

  It is hand-rolled on purpose: it sits in the app shell and in every page
  header, and a floating-UI library there cost about 39 KB gzip on every
  route. It positions itself with one measurement, flips to the other side
  when there is no room, and keeps 8px from the viewport edges.

  Timing (DESIGN.md Tooltips): the first tooltip waits `delay` (500ms); once
  one has been shown, neighbours open at once and without the fade, until
  the pointer has been away for a moment.
*/

export const tooltipPopupClass =
  "pointer-events-none fixed max-w-60 rounded-chip bg-fg px-2 py-1.5 text-meta font-normal text-shell shadow-md [overflow-wrap:anywhere]";

type Side = "top" | "bottom" | "left" | "right";
type Align = "start" | "center" | "end";

// Shared across every tooltip: "warm" means one was open a moment ago.
let lastClosed = 0;
const WARM_MS = 400;
const GAP = 6;
const EDGE = 8;

function place(trigger: DOMRect, tip: { width: number; height: number }, side: Side, align: Align) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const room: Record<Side, number> = { top: trigger.top, bottom: vh - trigger.bottom, left: trigger.left, right: vw - trigger.right };
  const opposite: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };
  const need = side === "top" || side === "bottom" ? tip.height + GAP + EDGE : tip.width + GAP + EDGE;
  const s: Side = room[side] < need && room[opposite[side]] > room[side] ? opposite[side] : side;
  let x: number;
  let y: number;
  if (s === "top" || s === "bottom") {
    y = s === "top" ? trigger.top - GAP - tip.height : trigger.bottom + GAP;
    x = align === "start" ? trigger.left : align === "end" ? trigger.right - tip.width : trigger.left + trigger.width / 2 - tip.width / 2;
  } else {
    x = s === "left" ? trigger.left - GAP - tip.width : trigger.right + GAP;
    y = align === "start" ? trigger.top : align === "end" ? trigger.bottom - tip.height : trigger.top + trigger.height / 2 - tip.height / 2;
  }
  x = Math.min(Math.max(EDGE, x), vw - tip.width - EDGE);
  y = Math.min(Math.max(EDGE, y), vh - tip.height - EDGE);
  const origin = { top: "bottom", bottom: "top", left: "right", right: "left" }[s];
  return { x, y, origin };
}

/**
 * The trigger is always a wrapping <span> (inline-flex, can shrink), so the
 * markup is the same on the server and the client even when `children` comes
 * from a server component. Pass `className` to change how the wrapper lays out
 * (for example "flex min-w-0" around a truncated line).
 */
export function Tooltip({
  content,
  children,
  side = "top",
  align = "center",
  delay = 500,
  className = "inline-flex min-w-0 max-w-full",
  openOnPress = false,
}: {
  content: ReactNode;
  children: ReactNode;
  side?: Side;
  align?: Align;
  delay?: number;
  className?: string;
  /** Also open on a press (a "?" explainer is something people click, not only hover). */
  openOnPress?: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState<null | { instant: boolean }>(null);
  const [pos, setPos] = useState<{ x: number; y: number; origin: string } | null>(null);
  const empty = content == null || content === "" || content === false;

  const show = useCallback((wait: number) => {
    clearTimeout(timer.current);
    const warm = Date.now() - lastClosed < WARM_MS;
    if (warm || wait <= 0) return setOpen({ instant: warm });
    timer.current = setTimeout(() => setOpen({ instant: false }), wait);
  }, []);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setOpen((was) => {
      if (was) lastClosed = Date.now();
      return null;
    });
    setPos(null);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  // Measure once it renders (hidden), then place it.
  useLayoutEffect(() => {
    if (!open || !anchor.current || !tip.current) return;
    const r = tip.current.getBoundingClientRect();
    setPos(place(anchor.current.getBoundingClientRect(), { width: r.width, height: r.height }, side, align));
  }, [open, side, align, content]);

  // Scrolling, Escape or the window losing focus closes it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, hide]);

  if (empty) return <>{children}</>;
  return (
    <span
      ref={anchor}
      data-tooltip=""
      className={className}
      onPointerEnter={(e) => e.pointerType === "mouse" && show(delay)}
      onPointerLeave={hide}
      onPointerDown={hide}
      onClick={openOnPress ? () => show(0) : undefined}
      onFocus={(e) => {
        if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) show(0);
      }}
      onBlur={hide}
    >
      {children}
      {open
        ? createPortal(
            <div
              ref={tip}
              id={id}
              role="tooltip"
              style={pos ? { left: pos.x, top: pos.y, transformOrigin: pos.origin } : { left: 0, top: 0, visibility: "hidden" }}
              className={`${layerClass} z-[75] ${tooltipPopupClass} ${pos && !open.instant ? "animate-[pop_var(--dur-tooltip)_var(--ease-out-quint)]" : ""}`}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

/** Kept for older imports; tooltips share their timing without a provider now. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
