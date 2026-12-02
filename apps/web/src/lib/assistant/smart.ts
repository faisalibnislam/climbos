// Smart search for the assistant's tools: the same reading the pages' search
// boxes make (@climbos/leads/search: the rules in the window, then in the Mac
// app the engine's meaning and local-model reading), so a search the assistant
// runs shows the same chips the person would see on the page. The heavy part
// (e5 meaning, the small Qwen) runs on this Mac, never in the cloud chat.

import { loadPlaces, needsPlaces } from "@climbos/leads/directory-fields";
import { applyToDirectory, applyToParams, FIELD_LABEL, isPageId, parseCached, PAGES, type PageId, type ParseResult } from "@climbos/leads/search";
import { filtersToQuery, normaliseFilters, type DirectorySearchFilters } from "@/lib/directory-search";
import { createSmartClient, hasEngine } from "@/lib/smart-search";
import type { PageContext } from "./page-context";
import type { ToolCtx } from "./registry";

export { PAGES as SMART_PAGES, type PageId };

/** Where each page lives under /app/<slug>. Intent and Tenders are views of Signals (UX audit, 2026-12-02). */
export const PAGE_ROUTE: Record<PageId, string> = {
  find: "/leads/directory/search",
  companies: "/leads/companies",
  people: "/leads/contacts",
  lists: "/leads/lists",
  signals: "/leads/signals",
  intent: "/leads/signals?view=intent",
  opportunities: "/leads/opportunities",
  tenders: "/leads/signals?view=tenders",
};

/** The smart-search page for the page on screen, when it has one. */
export function pageIdOf(p: PageContext): PageId | null {
  const [path, query = ""] = p.route.replace(/^\/app\/[^/]+/, "").split("?");
  const view = p.view ?? new URLSearchParams(query).get("view");
  // Signals' Intent and Tenders views have their own smart search; the old addresses redirect there.
  if (path === "/leads/signals" || path === "/leads/intent" || path === "/leads/tenders") {
    const v = path === "/leads/signals" ? view : path.slice("/leads/".length);
    return v === "intent" || v === "tenders" ? v : "signals";
  }
  for (const id of PAGES) if (path === PAGE_ROUTE[id]) return id;
  if (path!.startsWith("/leads/directory")) return "find";
  return null;
}

/** The reading of `text` on `page`: the engine's (meaning and the local model) in the Mac app, else the rules'. */
export async function readQuery(ctx: Pick<ToolCtx, "supabase" | "workspaceId" | "signal">, page: PageId, text: string, engine = hasEngine()): Promise<ParseResult> {
  if (engine) {
    const r = await createSmartClient(ctx.supabase, true)
      .parse(ctx.workspaceId, page, text, ctx.signal)
      .catch(() => null);
    if (r && isPageId(r.page)) return r;
  }
  if (needsPlaces(text)) await loadPlaces().catch(() => {});
  return parseCached(text, { page });
}

/** The reading in words, for the model and the action line: the chips, the words left as keywords, the questions. */
export function describeReading(r: ParseResult) {
  return {
    chips: r.chips.map((c) => ({ filter: FIELD_LABEL[c.field], values: c.summary ? [c.summary] : c.labels, range: c.range ?? null, from: c.source })),
    keywords: r.keywords || null,
    // Words it could read more than one way: their words stay in the keywords until the person picks.
    questions: r.ambiguities.map((a) => ({ words: a.text, question: a.question, choices: a.choices.map((c) => c.label) })),
    notes: r.notes,
  };
}

/** The Directory search filters for a reading, on top of `base` (the explicit filters). */
export function directoryFiltersFor(r: ParseResult, base: DirectorySearchFilters = {}): DirectorySearchFilters {
  return normaliseFilters(applyToDirectory(base as never, { text: r.text, chips: r.chips, keywords: r.keywords }));
}

/** A list page's address parameters for a reading, on top of `base`. */
export function paramsFor(page: Exclude<PageId, "find">, r: ParseResult, base = new URLSearchParams()): URLSearchParams {
  return applyToParams(page, base, r.text, r.chips, r.keywords);
}

/** The page with the reading applied, as the person would have it after typing the same words there. */
export function linkFor(slug: string, page: PageId, r: ParseResult): string {
  const base = `/app/${slug}${PAGE_ROUTE[page]}`;
  if (page === "find") {
    const q = filtersToQuery(directoryFiltersFor(r));
    return q ? `${base}?${q}` : base;
  }
  const [path, view] = base.split("?");
  const q = paramsFor(page, r, new URLSearchParams(view ?? "")).toString();
  return q ? `${path}?${q}` : path!;
}
