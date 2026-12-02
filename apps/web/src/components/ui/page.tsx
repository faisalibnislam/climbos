import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { PendingProgress } from "@/components/progress";
import { Tooltip } from "./tooltip";

/*
  Page-level patterns from DESIGN.md Components: PageHeader, PageBody,
  Section, Stat, DetailsList, EmptyState, Banner and the skeletons. They
  have no client state, so server pages can use them directly.
*/

/**
 * The top of every page: the title (the page's one H1), a one-line
 * description in fg-2, and actions on the right (one primary at most).
 * A breadcrumb shows above the title on detail pages; tabs sit flush on the
 * divider. The description truncates to one line, with the full text in a
 * tooltip, as a safety net for the One Line Description Rule.
 */
export function PageHeader({
  title,
  description,
  subtitle,
  actions,
  breadcrumb,
  tags,
  tabs,
  record = false,
}: {
  title: ReactNode;
  /** One line: what the page is for. */
  description?: string;
  /** Older name for `description`. */
  subtitle?: string;
  actions?: ReactNode;
  /** Detail pages: [{ label: "Leads", href }, { label: "Companies", href }]. */
  breadcrumb?: { label: string; href?: string }[];
  /** Status tags beside the title on detail pages. */
  tags?: ReactNode;
  /** LinkTabs (or Tabs) attached to the header divider. */
  tabs?: ReactNode;
  /**
   * A record's header (a company, a person): in the Mac app a right-click on it opens the record's menu (a
   * DropdownMenu or ContextOnlyMenu with `contextMenu="record"` in `actions`), and its name can be selected.
   */
  record?: boolean;
}) {
  const line = description ?? subtitle;
  return (
    <header className={`flex flex-col ${tabs ? "" : "border-b border-line"}`} {...(record ? { "data-context-record": "" } : {})}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 px-gutter pb-4 pt-6">
        {/* basis-64: on a phone the actions wrap under the title instead of squeezing the description. */}
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          {breadcrumb?.length ? (
            <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-meta text-fg-2">
              {breadcrumb.map((b, i) => (
                <span key={`${b.label}-${i}`} className="flex items-center gap-1">
                  {i > 0 ? <span aria-hidden="true" className="text-fg-3">/</span> : null}
                  {b.href ? (
                    <Link href={b.href} className="hover:text-fg hover:underline">
                      {b.label}
                    </Link>
                  ) : (
                    <span>{b.label}</span>
                  )}
                </span>
              ))}
            </nav>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className={`text-page-title [overflow-wrap:anywhere] ${record ? "select-text" : ""}`}>{title}</h1>
            {tags}
          </div>
          {line ? (
            <Tooltip content={line.length > 100 ? line : null} className="flex min-w-0 max-w-full">
              <p className="truncate text-body text-fg-2">{line}</p>
            </Tooltip>
          ) : null}
        </div>
        {actions ? <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {tabs}
    </header>
  );
}

const WIDTHS = { full: "", dashboard: "max-w-dashboard mx-auto w-full", form: "max-w-form w-full" } as const;

/**
 * The page content under the header, with the page gutter and 24px between
 * sections. `width`: "full" for tables, boards and calendars, "dashboard"
 * (1200px, centred) for dashboards and lists, "form" (720px, left) for forms
 * and settings.
 */
export function PageBody({ children, width = "full", className = "" }: { children: ReactNode; width?: keyof typeof WIDTHS; className?: string }) {
  return <div className={`flex min-w-0 flex-col gap-section p-gutter ${WIDTHS[width]} ${className}`}>{children}</div>;
}

/**
 * A section of a page. A card only when it holds a distinct object or form
 * (`card`), otherwise it sits on the panel. The header has a section title,
 * an optional one-line description and right-aligned (ghost) actions.
 */
export function Section({
  title,
  description,
  actions,
  card = false,
  flush = false,
  children,
  className = "",
  id,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Draw it as a card (border, 10px corners, 16px padding). */
  card?: boolean;
  /** Card body runs edge to edge (lists with dividers). */
  flush?: boolean;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  const head =
    title || actions ? (
      <div className={`flex flex-wrap items-start justify-between gap-x-3 gap-y-1 ${card && flush ? "px-4 pt-4" : ""}`}>
        <div className="flex min-w-0 flex-col gap-0.5">
          {title ? <h2 className="text-section-title">{title}</h2> : null}
          {description ? <p className="text-meta text-fg-2">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
    ) : null;
  return (
    <section id={id} className={`flex min-w-0 flex-col gap-3 ${card ? `rounded-card border border-line bg-surface ${flush ? "pb-1" : "p-4"}` : ""} ${className}`}>
      {head}
      {children}
    </section>
  );
}

type DeltaTone = "good" | "bad" | "neutral";
const DELTA: Record<DeltaTone, string> = { good: "bg-lime-soft text-sage", bad: "bg-red-soft text-red", neutral: "bg-hover text-fg-2" };

/**
 * A stat tile: a label, a number in Inter semibold with tabular figures, and
 * an optional delta tag (coloured by meaning, not by sign) and sparkline.
 * Only numbers go in stat tiles. It links somewhere when `href` is set.
 */
export function Stat({
  label,
  value,
  icon,
  delta,
  sparkline,
  href,
  className = "",
}: {
  label: ReactNode;
  value: ReactNode;
  /** A 14px icon before the label. */
  icon?: ReactNode;
  /** "+12%" with its meaning: good, bad or neutral for the business. */
  delta?: { label: ReactNode; tone: DeltaTone };
  /** A 32px-tall chart under the number. */
  sparkline?: ReactNode;
  href?: string;
  className?: string;
}) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-meta text-fg-2 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-fg-3">
        {icon}
        {label}
      </span>
      <span className="flex flex-wrap items-baseline gap-2">
        <span className="figure text-figure">{value}</span>
        {delta ? <span className={`tnum inline-flex h-5 items-center rounded-chip px-1.5 text-meta font-medium ${DELTA[delta.tone]}`}>{delta.label}</span> : null}
      </span>
      {sparkline ? <span className="block h-8">{sparkline}</span> : null}
    </>
  );
  const frame = `flex min-w-0 flex-col gap-2 rounded-card border border-line bg-surface p-4 ${className}`;
  if (!href) return <div className={frame}>{body}</div>;
  return (
    <Link href={href} className={`${frame} hover:border-line-3 hover:shadow-sm`}>
      {body}
    </Link>
  );
}

/**
 * A grid of stat tiles that follows the No Orphan Rule: 4 tiles go 4 or 2
 * across, 3 go 3 across, never 3 plus 1. Two across on phones, where a third
 * tile takes the full row.
 */
export function StatGrid({ children, count }: { children: ReactNode; count: number }) {
  // Phones: 2 up; an odd last tile spans the row instead of sitting alone.
  const cols =
    count >= 4
      ? "grid-cols-2 lg:grid-cols-4"
      : count === 3
        ? "grid-cols-2 sm:grid-cols-3 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1"
        : count === 2
          ? "grid-cols-2"
          : "grid-cols-1";
  return <div className={`grid gap-3 ${cols}`}>{children}</div>;
}

/** Label and value rows (right rails, detail pages). */
export function DetailsList({ items, className = "" }: { items: { label: ReactNode; value: ReactNode }[]; className?: string }) {
  return (
    <dl className={`grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 ${className}`}>
      {items.map((it, i) => (
        <div key={i} className="contents">
          <dt className="flex min-h-8 items-center text-meta text-fg-2">{it.label}</dt>
          <dd className="flex min-h-8 min-w-0 items-center text-ui text-fg [overflow-wrap:anywhere]">{it.value ?? <span className="text-fg-3">–</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export type EmptyKind = "first-run" | "no-results" | "all-done";

/**
 * An empty state, inside the area that will hold the content. Three kinds:
 * "first-run" (nothing yet: one sentence of value and one primary button),
 * "no-results" (filters found nothing: a secondary "Clear filters"), and
 * "all-done" (a queue is clear: a calm line and no action).
 */
export function EmptyState({
  icon,
  title,
  body,
  action,
  kind = "first-run",
  className = "",
}: {
  icon: ReactNode;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  kind?: EmptyKind;
  className?: string;
}) {
  return (
    <div data-empty={kind} className={`flex flex-col items-center gap-2 px-6 py-12 text-center ${className}`}>
      <div className={`mb-1 grid size-10 place-items-center rounded-control border border-line ${kind === "all-done" ? "bg-lime-soft text-sage" : "bg-surface-2 text-fg-3"}`}>{icon}</div>
      <h3 className="text-title">{title}</h3>
      {body ? <p className="max-w-[48ch] text-body text-fg-2">{body}</p> : null}
      {action && kind !== "all-done" ? <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

type BannerTone = "neutral" | "good" | "warn" | "bad" | "info";
const BANNER: Record<BannerTone, string> = {
  neutral: "bg-surface-2 text-fg border-line",
  good: "bg-lime-soft text-sage border-transparent",
  warn: "bg-amber-soft text-amber border-transparent",
  bad: "bg-red-soft text-red border-transparent",
  info: "bg-blue-soft text-blue border-transparent",
};

/** A note about the page or object, inside the content column, with an optional action on the right. */
export function Banner({ tone = "neutral", icon, children, action, className = "" }: { tone?: BannerTone; icon?: ReactNode; children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div role={tone === "bad" ? "alert" : "note"} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border px-4 py-3 text-ui ${BANNER[tone]} ${className}`}>
      {icon ? <span className="shrink-0 [&_svg]:size-4">{icon}</span> : null}
      <div className="min-w-0 flex-1">{children}</div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/** One skeleton block: the hover colour, matching radius, a slow sweep (static with reduced motion). */
export function Skeleton({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden="true" className={`skeleton motion-loop rounded-chip ${className}`} style={style} />;
}

/**
 * The loading state for a page's content: the title (or a placeholder), a
 * progress bar with what's loading (and, after a couple of seconds, what's
 * slow), then a row of tiles and a list in the page's real layout. It shows
 * only after 300ms, so quick loads don't flash. The shell and sidebar stay
 * in place around it. Pages under a section header (Leads, Outreach) pass
 * `header={false}`.
 */
export function PageSkeleton({
  tiles = 3,
  rows = 5,
  tabs = false,
  header = true,
  title,
  label = "Loading this page",
  slow = "Taking longer than usual. Workspaces with a lot of data take a few seconds.",
}: {
  tiles?: number;
  rows?: number;
  tabs?: boolean;
  header?: boolean;
  /** The page's title, shown while the rest loads. */
  title?: string;
  /** What's loading, in words ("Loading your ads"). */
  label?: string;
  /** What's slow, shown when the load runs long. */
  slow?: string;
}) {
  return (
    <div className="skeleton-delay flex flex-col" aria-busy="true" aria-label={label}>
      {header ? (
        <div className="flex flex-col gap-2 border-b border-line px-gutter pb-4 pt-6">
          {title ? <p className="text-page-title">{title}</p> : <Skeleton className="h-7 w-56" />}
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
      ) : null}
      {tabs ? (
        <div className="flex gap-4 border-b border-line px-gutter py-2.5">
          {[64, 80, 56, 72].map((w) => (
            <Skeleton key={w} className="h-4" style={{ width: w }} />
          ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-section p-gutter">
        <div className="max-w-md">
          <PendingProgress pending stages={[label, slow]} expectedMs={4_000} title={label} />
        </div>
        {tiles ? (
          <div className={`grid gap-3 ${tiles >= 4 ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-1 sm:grid-cols-3"}`}>
            {Array.from({ length: tiles }, (_, i) => (
              <Skeleton key={i} className="h-24 rounded-card" />
            ))}
          </div>
        ) : null}
        <div className="flex flex-col overflow-hidden rounded-card border border-line">
          <Skeleton className="h-9 rounded-none" />
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="flex h-11 items-center gap-4 border-t border-line px-4">
              <Skeleton className="h-3.5 w-48" />
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="ml-auto h-3.5 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
