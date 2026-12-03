"use client";

import type { ReactNode } from "react";
import { Tooltip } from "./tooltip";

/** A small "?" that explains a term on hover, focus or a press. */
export function InfoTip({ children, label = "What does this mean?", side = "top" }: { children: ReactNode; label?: string; side?: "top" | "bottom" }) {
  return (
    <span className="inline-flex align-middle">
      <Tooltip content={children} side={side} delay={150} openOnPress>
        <button
          type="button"
          aria-label={label}
          className="grid size-4 place-items-center rounded-full border border-line-2 text-[10px] font-semibold leading-none text-fg-3 hover:border-line-3 hover:text-fg"
        >
          ?
        </button>
      </Tooltip>
    </span>
  );
}
