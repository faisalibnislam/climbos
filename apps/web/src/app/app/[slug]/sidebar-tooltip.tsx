"use client";

// A label to the right of an icon in the collapsed sidebar, on hover and on
// keyboard focus. Drawn in a portal so the sidebar's scrolling and transform
// can't clip it. TODO(ui-controls): swap to <Tooltip>.

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function SideTip({ label, enabled, children, className = "" }: { label: ReactNode; enabled: boolean; children: ReactNode; className?: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  if (!enabled) return <div className={className}>{children}</div>;
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setAt({ x: r.right + 8, y: r.top + r.height / 2 });
  };
  const hide = () => setAt(null);
  return (
    <div
      className={className}
      onMouseEnter={(e) => show(e.currentTarget)}
      onMouseLeave={hide}
      onFocus={(e) => {
        if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) show(e.currentTarget);
      }}
      onBlur={hide}
      onClick={hide}
    >
      {children}
      {at
        ? createPortal(
            <div
              role="tooltip"
              style={{ left: at.x, top: at.y }}
              className="pointer-events-none fixed z-[70] -translate-y-1/2 whitespace-nowrap rounded-[6px] bg-fg px-2 py-1 text-xs font-medium text-shell shadow-md animate-[fade_100ms_ease-out]"
            >
              {label}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
