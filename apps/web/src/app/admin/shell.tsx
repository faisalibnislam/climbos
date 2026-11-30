import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass, inputClass } from "@/components/ui";
import { IconSearch } from "@/components/icons";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 pb-4 pt-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl tracking-tight">{title}</h1>
        {subtitle ? <p className="text-[13px] text-fg-2">{subtitle}</p> : null}
      </div>
      {actions}
    </header>
  );
}

export function PageSkeleton() {
  return (
    <div className="flex flex-col gap-4 p-6" aria-hidden="true">
      <div className="h-6 w-48 skeleton motion-loop rounded-md bg-hover" />
      <div className="grid gap-3 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 skeleton motion-loop rounded-lg bg-hover" />
        ))}
      </div>
      <div className="h-64 skeleton motion-loop rounded-lg bg-hover" />
    </div>
  );
}

export function Stat({ label, value, note, href }: { label: string; value: ReactNode; note?: ReactNode; href?: string }) {
  const body = (
    <>
      <p className="text-xs font-medium text-fg-3">{label}</p>
      <p className="text-2xl font-semibold tabular-nums tracking-tight">{value}</p>
      {note ? <p className="text-xs text-fg-3">{note}</p> : null}
    </>
  );
  const cls = "flex flex-col gap-1 rounded-lg border border-line bg-surface p-4";
  return href ? (
    <Link href={href} className={`${cls} hover:-translate-y-px hover:border-line-3 hover:shadow-sm`}>
      {body}
    </Link>
  ) : (
    <div className={`${cls} hover:border-line-2`}>{body}</div>
  );
}

/** A GET search form; the page reads ?q= from its searchParams. */
export function SearchBox({ action, q, placeholder }: { action: string; q: string; placeholder: string }) {
  return (
    <form action={action} className="flex w-full max-w-md gap-2" role="search">
      <div className="relative flex-1">
        <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
        <input name="q" defaultValue={q} placeholder={placeholder} className={`${inputClass} pl-8`} aria-label="Search" />
      </div>
      <button type="submit" className={buttonClass("secondary")}>Search</button>
    </form>
  );
}

export function Pager({ base, params, page, pageSize, total }: { base: string; params: Record<string, string>; page: number; pageSize: number; total: number }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const href = (p: number) => {
    const sp = new URLSearchParams({ ...params, page: String(p) });
    return `${base}?${sp.toString()}`;
  };
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 text-[13px] text-fg-2">
      <span>
        Page {page} of {pages} · {total.toLocaleString("en-GB")} in all
      </span>
      <div className="flex gap-2">
        {page > 1 ? <Link href={href(page - 1)} className={buttonClass("secondary", "sm")}>Previous</Link> : null}
        {page < pages ? <Link href={href(page + 1)} className={buttonClass("secondary", "sm")}>Next</Link> : null}
      </div>
    </div>
  );
}

export function Avatar({ name }: { name: string }) {
  return (
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-sage-soft text-xs font-semibold text-sage">
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

export function LoadError({ message }: { message: string }) {
  return (
    <div className="p-6">
      <p role="alert" className="rounded-md bg-red-soft px-3 py-2 text-[13px] text-red">
        We couldn&apos;t load this page: {message}
      </p>
    </div>
  );
}

/** Reads a string search param, trimmed and capped. */
export function param(sp: Record<string, string | string[] | undefined>, key: string, max = 200): string {
  const v = sp[key];
  return (Array.isArray(v) ? v[0] : v ?? "").trim().slice(0, max);
}

export function pageNumber(sp: Record<string, string | string[] | undefined>): number {
  const n = Number(param(sp, "page", 6));
  return Number.isInteger(n) && n > 0 ? n : 1;
}
