// Table basics for Leads › Companies and People (docs/audit-basics-2026-12.md item 13): a column header that
// sorts, the pager (First, Previous, Page x of y, Next), the Last contacted cell, and which columns a person hid.
// Everything the view shows is in the address (sort, dir, page, filters), so a view can be shared or bookmarked.

import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass, Tooltip } from "@/components/ui";
import { IconArrowUp } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/format";
import type { SortDir } from "@/lib/leads-filters";

/** A column header that sorts: the link sorts by it (again: the other way), the arrow shows the current order. */
export function SortHeader({ label, href, active, dir }: { label: string; href: string; active: boolean; dir: SortDir }) {
  const next = active ? (dir === "asc" ? "descending" : "ascending") : null;
  return (
    <Link
      href={href}
      replace
      scroll={false}
      aria-label={active ? `${label}, sorted ${dir === "asc" ? "ascending" : "descending"}. Sort ${next}` : `Sort by ${label}`}
      className={`-mx-1 inline-flex items-center gap-1 rounded-chip px-1 hover:bg-hover hover:text-fg ${active ? "text-fg" : ""}`}
    >
      {label}
      <IconArrowUp aria-hidden className={`size-3 shrink-0 ${active ? "" : "opacity-0"} ${dir === "desc" ? "rotate-180" : ""}`} />
    </Link>
  );
}

/** First, Previous, "Page 2 of 14" and Next under a table. */
export function Pager({ links }: { links: { first: string | null; prev: string | null; next: string | null; label: string } | null }) {
  if (!links) return null;
  const step = (href: string | null, text: string) =>
    href ? (
      <Link href={href} scroll={false} className={buttonClass("secondary", "sm")}>
        {text}
      </Link>
    ) : (
      <span aria-disabled="true" className={`${buttonClass("secondary", "sm")} pointer-events-none opacity-50`}>
        {text}
      </span>
    );
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-center gap-2">
      {step(links.first, "First")}
      {step(links.prev, "Previous")}
      <span className="tnum px-1 text-meta text-fg-2">{links.label}</span>
      {step(links.next, "Next")}
    </nav>
  );
}

const DAY = 86_400_000;

/** "Today", "3 days ago", "5 weeks ago", then the date; null when never. */
export function contactedText(at: string | null | undefined, now = Date.now()): string | null {
  if (!at) return null;
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  const days = Math.floor((now - t) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return formatDate(at);
}

/** The Last contacted cell: how long ago, with the exact time on hover; "Never" in grey. */
export function LastContacted({ at }: { at: string | null | undefined }): ReactNode {
  const text = contactedText(at);
  if (!text || !at) return <span className="text-meta text-fg-3">Never</span>;
  return (
    <Tooltip content={formatDateTime(at)}>
      <time dateTime={at} className="tnum whitespace-nowrap">
        {text}
      </time>
    </Tooltip>
  );
}

export type TableName = "companies" | "people";

/** The columns a person can hide on each table (the first column always shows). */
export const TABLE_COLUMNS: Record<TableName, { key: string; label: string }[]> = {
  companies: [
    { key: "score", label: "Score" },
    { key: "intent", label: "Intent" },
    { key: "contact", label: "Contact" },
    { key: "people", label: "People" },
    { key: "industry", label: "Industry" },
    { key: "employees", label: "Employees" },
    { key: "contacted", label: "Last contacted" },
    { key: "owner", label: "Owner" },
    { key: "status", label: "Lead status" },
    { key: "tags", label: "Tags" },
    { key: "tools", label: "Tools" },
  ],
  people: [
    { key: "company", label: "Company" },
    { key: "intent", label: "Intent" },
    { key: "email", label: "Email and phone" },
    { key: "contacted", label: "Last contacted" },
    { key: "consent", label: "Permission" },
    { key: "owner", label: "Owner" },
    { key: "status", label: "Lead status" },
    { key: "tags", label: "Tags" },
  ],
};

/** The columns this person hid on a table, from user_settings.table_columns (unknown keys dropped). */
export function hiddenColumns(stored: unknown, table: TableName): string[] {
  const all = stored && typeof stored === "object" ? (stored as Record<string, unknown>)[table] : null;
  const known = new Set(TABLE_COLUMNS[table].map((c) => c.key));
  return Array.isArray(all) ? [...new Set(all.filter((k): k is string => typeof k === "string" && known.has(k)))] : [];
}
