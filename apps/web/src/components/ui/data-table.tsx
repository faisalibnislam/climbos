import Link from "next/link";
import type { ReactNode } from "react";
import { Skeleton } from "./page";

/*
  The data table (DESIGN.md Data table): a card frame with a surface-2 header
  row, 44px rows (36px dense) and line dividers, a toolbar above it (search,
  Filters, sort, then the page's primary action on the far right), and the
  count in the frame header. Numbers right-align with tabular figures; an
  empty cell is an fg-3 dash. Columns have a priority: P3 hides below 1280px,
  and below 768px every row becomes a stacked card. Empty and loading states
  render inside the frame. No client state, so server pages can use it.
*/

export type Column<Row> = {
  key: string;
  header: ReactNode;
  /** The cell. Return null or "" for an empty cell (shown as a dash). */
  cell: (row: Row) => ReactNode;
  /** 1 always shows (default), 2 shows from 768px, 3 from 1280px. */
  priority?: 1 | 2 | 3;
  align?: "left" | "right";
  /** Tailwind width, e.g. "w-32". */
  width?: string;
  /** The column the rows are sorted by, and which way (aria-sort on its header). */
  sorted?: "ascending" | "descending";
};

const HIDE: Record<1 | 2 | 3, string> = { 1: "", 2: "hidden md:table-cell", 3: "hidden xl:table-cell" };

const dash = <span className="text-fg-3">–</span>;
const filled = (v: ReactNode) => (v === null || v === undefined || v === "" ? dash : v);

/** The row above the table: search on the left, then filters and sort, the primary action at the far right. */
export function DataTableToolbar({ search, filters, sort, actions, children }: { search?: ReactNode; filters?: ReactNode; sort?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {search ? <div className="w-full min-w-0 sm:w-60">{search}</div> : null}
        {filters}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {sort}
          {actions}
        </div>
      </div>
      {children ? <div className="flex flex-wrap items-center gap-1.5">{children}</div> : null}
    </div>
  );
}

/**
 * A table of rows. `empty` renders inside the frame when there are no rows,
 * `loading` swaps the body for skeleton rows. `actions` adds a trailing cell
 * for a row menu, so actions never push the table wider.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  count,
  empty,
  loading = false,
  dense = false,
  actions,
  rowMenu,
  selection,
  footer,
}: {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** For screen readers: what the table lists. */
  caption: string;
  /** "24 companies", shown in the frame header. */
  count?: ReactNode;
  empty?: ReactNode;
  loading?: boolean;
  /** 36px rows (admin). */
  dense?: boolean;
  /** A trailing cell per row (a "..." menu). A DropdownMenu with `contextMenu="row"` in it also opens on a right-click on the row. */
  actions?: (row: Row) => ReactNode;
  /** A right-click menu for rows with no "⋯" (a ContextOnlyMenu): rendered hidden in the row, no column of its own. */
  rowMenu?: (row: Row) => ReactNode;
  /** A leading checkbox cell per row. */
  selection?: { header?: ReactNode; cell: (row: Row) => ReactNode };
  /** Under the frame: paging or "Load more". */
  footer?: ReactNode;
}) {
  const rowH = dense ? "h-9" : "h-11";
  const cell = `${dense ? "py-2" : "py-3"} px-4 text-ui`;
  const showEmpty = !loading && rows.length === 0;
  const [primary, ...rest] = columns;
  // Rows with a menu are what the Mac app's right-click looks for (desktop/shell/app-feel.ts).
  const contextRow = actions || rowMenu ? { "data-context-row": "" } : {};
  return (
    <div className="flex flex-col gap-2">
      {/* Scrolls sideways rather than clipping a wide cell (full emails and phones are never cut). */}
      <div className="overflow-x-auto rounded-card border border-line bg-surface">
        {count ? <div className="border-b border-line px-4 py-2.5 text-meta font-medium text-fg-2 tnum">{count}</div> : null}

        {/* 768px and up: a real table. */}
        <table className="hidden w-full border-collapse md:table" aria-busy={loading || undefined}>
          <caption className="sr-only">{caption}</caption>
          <thead className="bg-surface-2">
            <tr className="border-b border-line">
              {selection ? (
                <th scope="col" className="w-10 px-4 py-2 text-left">
                  {selection.header}
                </th>
              ) : null}
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={c.sorted}
                  className={`px-4 py-2 text-meta font-medium text-fg-2 ${c.align === "right" ? "text-right" : "text-left"} ${HIDE[c.priority ?? 1]} ${c.width ?? ""}`}
                >
                  {c.header}
                </th>
              ))}
              {actions ? <th scope="col" className="w-12"><span className="sr-only">Actions</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: 5 }, (_, i) => (
                  <tr key={i} className={`border-b border-line last:border-0 ${rowH}`}>
                    {selection ? <td className={cell} /> : null}
                    {columns.map((c, j) => (
                      <td key={c.key} className={`${cell} ${HIDE[c.priority ?? 1]}`}>
                        <Skeleton className={`h-3.5 ${j === 0 ? "w-40" : "w-20"} ${c.align === "right" ? "ml-auto" : ""}`} />
                      </td>
                    ))}
                    {actions ? <td /> : null}
                  </tr>
                ))
              : rows.map((r) => (
                  <tr key={rowKey(r)} {...contextRow} className={`border-b border-line last:border-0 hover:bg-hover ${rowH}`}>
                    {selection ? <td className="w-10 px-4">{selection.cell(r)}</td> : null}
                    {columns.map((c, j) => {
                      const Tag = j === 0 ? "th" : "td";
                      return (
                        <Tag
                          key={c.key}
                          scope={j === 0 ? "row" : undefined}
                          className={`${cell} ${j === 0 ? "font-medium text-fg" : "text-fg"} text-left font-normal ${c.align === "right" ? "text-right tnum" : ""} ${HIDE[c.priority ?? 1]}`}
                        >
                          {filled(c.cell(r))}
                          {j === 0 && rowMenu ? rowMenu(r) : null}
                        </Tag>
                      );
                    })}
                    {actions ? <td className="w-12 pr-2 text-right">{actions(r)}</td> : null}
                  </tr>
                ))}
          </tbody>
        </table>

        {/* Under 768px: each row is a stacked card with its primary text and two key facts. */}
        <ul className="flex flex-col md:hidden" aria-label={caption} aria-busy={loading || undefined}>
          {loading
            ? Array.from({ length: 4 }, (_, i) => (
                <li key={i} className="flex flex-col gap-2 border-b border-line px-4 py-3 last:border-0">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-24" />
                </li>
              ))
            : rows.map((r) => (
                <li key={rowKey(r)} {...contextRow} className="flex items-start gap-3 border-b border-line px-4 py-3 last:border-0">
                  {selection ? <div className="pt-0.5">{selection.cell(r)}</div> : null}
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {primary ? <div className="text-ui font-medium text-fg">{filled(primary.cell(r))}</div> : null}
                    {rest
                      .filter((c) => (c.priority ?? 1) === 1)
                      .slice(0, 2)
                      .map((c) => (
                        <div key={c.key} className="flex gap-1.5 text-meta text-fg-2">
                          <span>{c.header}:</span>
                          <span className="min-w-0 text-fg">{filled(c.cell(r))}</span>
                        </div>
                      ))}
                  </div>
                  {actions ? <div className="shrink-0">{actions(r)}</div> : null}
                  {rowMenu ? rowMenu(r) : null}
                </li>
              ))}
        </ul>

        {showEmpty ? <div className="border-t border-line first:border-0 md:border-0">{empty ?? <p className="px-4 py-8 text-center text-ui text-fg-2">Nothing here yet.</p>}</div> : null}
      </div>
      {footer ? <div className="flex items-center justify-center gap-2">{footer}</div> : null}
    </div>
  );
}

/** A removable active-filter tag under the toolbar ("Leeds ×"). Pass an href that clears it. */
export function FilterTag({ children, clearHref, label }: { children: ReactNode; clearHref: string; label: string }) {
  return (
    <Link href={clearHref} replace scroll={false} aria-label={label} className="inline-flex h-6 items-center gap-1 rounded-chip border border-line-2 bg-surface px-2 text-meta text-fg hover:border-line-3">
      {children}
      <span aria-hidden="true" className="text-fg-3">
        ×
      </span>
    </Link>
  );
}
