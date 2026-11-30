"use client";

import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui/tooltip";

/**
 * A label to the right of an icon in the collapsed sidebar, on hover and on
 * keyboard focus: the shared Tooltip, drawn in a portal so the sidebar's
 * scrolling can't clip it. Off (just the wrapper) when the sidebar is wide.
 */
export function SideTip({ label, enabled, children, className = "" }: { label: ReactNode; enabled: boolean; children: ReactNode; className?: string }) {
  if (!enabled) return <div className={className}>{children}</div>;
  return (
    <Tooltip content={label} side="right" delay={300} className={`flex ${className}`}>
      {children}
    </Tooltip>
  );
}
