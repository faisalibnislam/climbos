// Shared by Leads › Signals and Leads › Intent: offset pages in the address
// (?page=2), the page links, and the topic choices for the filters.

import type { SelectGroup, SelectOption } from "@/components/ui";
import { param, withParams, type SearchParams } from "@/lib/leads-filters";

/** Rows per page on the intelligence lists. */
export const INTEL_PAGE = 50;
/** The furthest page the database pages to (offset 10,000). */
const MAX_PAGE = 200;

export function pageOf(sp: SearchParams): number {
  const n = Number(param(sp, "page", 4));
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_PAGE) : 1;
}

/** First / Previous / Next links for a page of `total` rows (null when there's one page). */
export function pageLinks(base: string, sp: SearchParams, page: number, total: number): { first: string | null; prev: string | null; next: string | null; label: string } | null {
  const pages = Math.max(1, Math.ceil(total / INTEL_PAGE));
  if (pages <= 1 && page <= 1) return null;
  const at = (p: number) => withParams(base, sp, { page: p <= 1 ? null : String(p) });
  return {
    first: page > 2 ? at(1) : null,
    prev: page > 1 ? at(page - 1) : null,
    next: page < pages && page < MAX_PAGE ? at(page + 1) : null,
    label: `Page ${page.toLocaleString("en-GB")} of ${pages.toLocaleString("en-GB")}`,
  };
}

export type TopicRow = { id: string; parent_id: string | null; kind: string; name: string; workspace_id: string | null };

/** Topics as filter choices: top-level topics, each followed by its children, grouped by top-level kind. */
export function topicOptions(topics: readonly TopicRow[], anyLabel = "Any topic"): (SelectOption | SelectGroup)[] {
  const kids = new Map<string, TopicRow[]>();
  for (const t of topics) if (t.parent_id) kids.set(t.parent_id, [...(kids.get(t.parent_id) ?? []), t]);
  const tops = topics.filter((t) => !t.parent_id || !topics.some((p) => p.id === t.parent_id));
  const group = (label: string, kind: string): SelectGroup | null => {
    const options = tops
      .filter((t) => t.kind === kind)
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((t) => [
        { value: t.id, label: t.name, textValue: t.name } as SelectOption,
        ...(kids.get(t.id) ?? []).sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({ value: c.id, label: `– ${c.name}`, textValue: c.name })),
      ]);
    return options.length ? { label, options } : null;
  };
  const groups = [group("Categories", "category"), group("Industries", "industry"), ...["competitor", "product", "service", "problem"].map((k) => group(`Your ${k}s`, k))].filter((g): g is SelectGroup => !!g);
  return [{ value: "", label: anyLabel }, ...groups];
}

export const day = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : null;
