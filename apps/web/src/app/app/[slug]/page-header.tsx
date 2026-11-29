import type { ReactNode } from "react";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 pb-4 pt-6">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-xl tracking-tight [overflow-wrap:anywhere]">{title}</h1>
        {subtitle ? <p className="max-w-3xl text-[13px] text-fg-2">{subtitle}</p> : null}
      </div>
      {actions}
    </header>
  );
}

export function PageSkeleton() {
  return (
    <div className="flex flex-col gap-4 p-6" aria-hidden="true">
      <div className="h-6 w-48 animate-pulse rounded-md bg-hover" />
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-24 animate-pulse rounded-lg bg-hover" />
        ))}
      </div>
      <div className="h-48 animate-pulse rounded-lg bg-hover" />
    </div>
  );
}
