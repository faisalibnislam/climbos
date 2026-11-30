"use client";

import { Tooltip as Base } from "@base-ui/react/tooltip";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { layerClass } from "./styles";

export const tooltipPopupClass =
  "max-w-64 origin-[var(--transform-origin)] rounded-chip bg-fg px-2 py-1 text-xs font-normal leading-snug text-shell shadow-md transition-[opacity,scale] duration-100 ease-[var(--ease)] data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0";

/**
 * A climbOS hover/focus tooltip, replacing the browser's `title=` bubble.
 * Tooltips are visual only: icon buttons still need their own `aria-label`.
 * `children` should be one element (button, link, span); text is wrapped in a span.
 */
export function Tooltip({
  content,
  children,
  side = "top",
  align = "center",
  delay = 400,
}: {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  delay?: number;
}) {
  if (content == null || content === "" || content === false) return <>{children}</>;
  const trigger: ReactElement = isValidElement(children) ? (children as ReactElement) : <span>{children}</span>;
  return (
    <Base.Root>
      <Base.Trigger render={trigger} delay={delay} />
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
