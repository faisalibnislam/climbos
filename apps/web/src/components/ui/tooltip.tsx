"use client";

import { Tooltip as Base } from "@base-ui/react/tooltip";
import type { ReactNode } from "react";
import { layerClass } from "./styles";

export const tooltipPopupClass =
  "max-w-64 origin-[var(--transform-origin)] rounded-chip bg-fg px-2 py-1 text-xs font-normal leading-snug text-shell shadow-md transition-[opacity,scale] duration-100 ease-[var(--ease)] data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0";

/**
 * A climbOS hover/focus tooltip, replacing the browser's `title=` bubble.
 * Tooltips are visual only: icon buttons still need their own `aria-label`.
 *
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
  delay = 400,
  className = "inline-flex min-w-0 max-w-full",
}: {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  delay?: number;
  className?: string;
}) {
  if (content == null || content === "" || content === false) return <>{children}</>;
  return (
    <Base.Root>
      <Base.Trigger render={<span className={className} />} delay={delay}>
        {children}
      </Base.Trigger>
      <Base.Portal>
        <Base.Positioner className={`${layerClass} z-[75]`} side={side} align={align} sideOffset={6} collisionPadding={8}>
          <Base.Popup className={tooltipPopupClass}>{content}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <Base.Provider delay={400}>{children}</Base.Provider>;
}
