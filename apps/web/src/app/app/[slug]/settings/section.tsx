import type { ReactNode } from "react";
import { Pill, Skeleton } from "@/components/ui";

/** The heading of one Settings tab. */
export function SettingsHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 px-gutter pb-2 pt-6">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-title">{title}</h2>
        {subtitle ? <p className="text-body text-fg-2">{subtitle}</p> : null}
      </div>
      {actions}
    </header>
  );
}

export function SettingsSkeleton() {
  return (
    <div className="skeleton-delay flex flex-col gap-4 p-gutter" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-40 max-w-2xl rounded-card" />
      <Skeleton className="h-28 max-w-2xl rounded-card" />
    </div>
  );
}

/** A small label ("Owner", "Coming soon"): the shared tag (Pill). */
export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "info" | "warn" | "bad" }) {
  return <Pill tone={tone}>{children}</Pill>;
}
