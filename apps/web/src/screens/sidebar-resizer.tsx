"use client";
// The sidebar's right edge: drag it, or use ← and →. A double click puts it back.
import { useRef } from "react";
import { SIDEBAR } from "@/lib/sidebar-width";

export function SidebarResizer({ width, onChange }: { width: number; onChange: (px: number) => void }) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label="Sidebar width" tabIndex={0}
      aria-valuemin={SIDEBAR.min} aria-valuemax={SIDEBAR.max} aria-valuenow={width}
      className="absolute inset-y-0 -right-1 z-10 hidden w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 hover:after:bg-line-2 focus-visible:after:w-0.5 focus-visible:after:bg-sage md:block"
      onPointerDown={(e) => { drag.current = { x: e.clientX, w: width }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (drag.current) onChange(drag.current.w + e.clientX - drag.current.x); }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={() => onChange(SIDEBAR.usual)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") { e.preventDefault(); onChange(width - 16); }
        else if (e.key === "ArrowRight") { e.preventDefault(); onChange(width + 16); }
      }}
    />
  );
}
