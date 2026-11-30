import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DataTable, Skeleton, buttonClass } from "@/components/ui";

// Small helpers the admin pages share. The page patterns themselves (header,
// body, stat tiles, data tables, empty states, skeletons) come from
// components/ui, so the console looks like the rest of climbOS.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id from the address, or the not-found page. */
export function workspaceId(id: string): string {
  if (!UUID.test(id)) notFound();
  return id;
}

/** For data loaders: "not found" from the database becomes the not-found page; other failures go to admin/error.tsx. */
export function orNotFound<T>(load: Promise<T>): Promise<T> {
  return load.catch((e: unknown) => {
    if (e instanceof Error && /not found/i.test(e.message)) notFound();
    throw e;
  });
}

/** Previous and Next under a table, with where you are. */
export function Pager({ base, params, page, pageSize, total }: { base: string; params: Record<string, string>; page: number; pageSize: number; total: number }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const href = (p: number) => `${base}?${new URLSearchParams({ ...params, page: String(p) }).toString()}`;
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-3 text-ui text-fg-2">
      <span className="tnum">
        Page {page} of {pages}, {total.toLocaleString("en-GB")} in all
      </span>
      <div className="flex gap-2">
        {page > 1 ? (
          <Link href={href(page - 1)} className={buttonClass("secondary", "sm")}>
            Previous
          </Link>
        ) : null}
        {page < pages ? (
          <Link href={href(page + 1)} className={buttonClass("secondary", "sm")}>
            Next
          </Link>
        ) : null}
      </div>
    </div>
  );
}

export function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-sage-soft text-meta font-semibold text-sage">
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

/** A person or workspace cell: the name (with tags), then one quiet line under it. */
export function Primary({ children, sub, tags, lead }: { children: ReactNode; sub?: ReactNode; tags?: ReactNode; lead?: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {lead}
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-fg">
          <span className="min-w-0 truncate">{children}</span>
          {tags}
        </span>
        {sub ? <span className="truncate text-meta font-normal text-fg-2">{sub}</span> : null}
      </span>
    </span>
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

const SKELETON_COLUMNS = [
  { key: "a", header: "", cell: () => null },
  { key: "b", header: "", cell: () => null },
  { key: "c", header: "", priority: 2 as const, cell: () => null },
];

/** While a list loads: the toolbar and a dense table frame with skeleton rows. */
export function TableSkeleton({ toolbar = true }: { toolbar?: boolean }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading">
      {toolbar ? <Skeleton className="h-8 w-full rounded-control sm:w-72" /> : null}
      <DataTable dense loading caption="Loading" rows={[] as never[]} rowKey={() => ""} columns={SKELETON_COLUMNS} />
    </div>
  );
}
