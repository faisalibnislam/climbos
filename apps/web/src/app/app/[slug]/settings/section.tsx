import type { ReactNode } from "react";

/** The heading of one Settings tab. */
export function SettingsHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 px-6 pb-2 pt-6">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-base tracking-tight">{title}</h2>
        {subtitle ? <p className="text-[13px] text-fg-2">{subtitle}</p> : null}
      </div>
      {actions}
    </header>
  );
}

export function SettingsSkeleton() {
  return (
    <div className="flex flex-col gap-4 p-6" aria-hidden="true">
      <div className="h-5 w-40 animate-pulse rounded-[6px] bg-hover" />
      <div className="h-40 max-w-2xl animate-pulse rounded-[10px] bg-hover" />
      <div className="h-28 max-w-2xl animate-pulse rounded-[10px] bg-hover" />
    </div>
  );
}

const TAG_TONES = { neutral: "bg-hover text-fg-2", good: "bg-lime-soft text-sage", info: "bg-blue-soft text-blue", warn: "bg-amber-soft text-amber", bad: "bg-red-soft text-red" } as const;

/** A small label ("Owner", "Coming soon"). Square-ish, not a pill. TODO(ui-controls): swap to the shared tag. */
export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: keyof typeof TAG_TONES }) {
  return <span className={`inline-flex h-5 w-fit shrink-0 items-center rounded-[4px] px-1.5 text-xs font-medium ${TAG_TONES[tone]}`}>{children}</span>;
}
