// Selection on Admin › Directory › Possible duplicates (duplicates.tsx), kept free of React so it can be tested.
//
// A selection is either the pairs ticked one by one ("ids"), or every open pair matching a filter across all
// pages ("filter"), less the ones unticked (`except`) and plus pairs outside the filter ticked by hand
// (`include`). A filter selection is sent to the engine as the filter, so pairs that aren't loaded count too.

export type RecordType = "person" | "company";

/** What the engine filters by (apps/mac/src/engine/directory/bulk.ts CandidateFilter). */
export type QueryFilter = { record_type: RecordType | null; min_pct: number | null; max_pct: number | null; reasons: string[] | null };

export type ViewFilter = { type: RecordType | "all"; band: BandId; reason: string | null };

export type BandId = "all" | "95" | "90" | "85" | "80" | "70";
export const BANDS: { id: BandId; label: string; min: number | null; max: number | null }[] = [
  { id: "all", label: "Any similarity", min: null, max: null },
  { id: "95", label: "95% or more", min: 95, max: 100 },
  { id: "90", label: "90–94%", min: 90, max: 94 },
  { id: "85", label: "85–89%", min: 85, max: 89 },
  { id: "80", label: "80–84%", min: 80, max: 84 },
  { id: "70", label: "Below 80%", min: null, max: 79 },
];
const band = (id: BandId) => BANDS.find((b) => b.id === id) ?? BANDS[0]!;

export const NO_FILTER: ViewFilter = { type: "all", band: "all", reason: null };

export function queryFilter(v: ViewFilter): QueryFilter {
  const b = band(v.band);
  return { record_type: v.type === "all" ? null : v.type, min_pct: b.min, max_pct: b.max, reasons: v.reason ? [v.reason] : null };
}

/** The view's filter narrowed to `pct`% alike or more ("Select all 90% alike or more"). */
export function thresholdFilter(v: ViewFilter, pct: number): QueryFilter {
  const f = queryFilter(v);
  return { ...f, min_pct: Math.max(f.min_pct ?? 0, pct) };
}

/** How many open pairs a similarity range holds, from the engine's per-percent counts. */
export function countIn(pcts: readonly { pct: number; n: number }[], min: number | null, max: number | null): number {
  return pcts.reduce((s, p) => s + ((min === null || p.pct >= min) && (max === null || p.pct <= max) ? p.n : 0), 0);
}
export const bandCount = (pcts: readonly { pct: number; n: number }[], id: BandId) => countIn(pcts, band(id).min, band(id).max);

export type Row = { id: string; record_type: string; pct: number; reasons: string[] };

export function matches(f: QueryFilter, r: Row): boolean {
  return (
    (!f.record_type || r.record_type === f.record_type) &&
    (f.min_pct === null || r.pct >= f.min_pct) &&
    (f.max_pct === null || r.pct <= f.max_pct) &&
    (!f.reasons?.length || f.reasons.some((x) => r.reasons.includes(x)))
  );
}

export type Selection =
  | { kind: "ids"; ids: ReadonlySet<string> }
  | { kind: "filter"; filter: QueryFilter; count: number; except: ReadonlySet<string>; include: ReadonlySet<string> };

export const EMPTY: Selection = { kind: "ids", ids: new Set() };

export const selectAll = (filter: QueryFilter, count: number): Selection => ({ kind: "filter", filter, count, except: new Set(), include: new Set() });

export function size(s: Selection): number {
  return s.kind === "ids" ? s.ids.size : Math.max(0, s.count - s.except.size) + s.include.size;
}

export function isSelected(s: Selection, r: Row): boolean {
  if (s.kind === "ids") return s.ids.has(r.id);
  return matches(s.filter, r) ? !s.except.has(r.id) : s.include.has(r.id);
}

const withOut = (set: ReadonlySet<string>, id: string, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

export function setRow(s: Selection, r: Row, on: boolean): Selection {
  if (s.kind === "ids") return { kind: "ids", ids: withOut(s.ids, r.id, on) };
  return matches(s.filter, r) ? { ...s, except: withOut(s.except, r.id, !on) } : { ...s, include: withOut(s.include, r.id, on) };
}

/** The page's tick box: every row on the page, some, or none. */
export function pageState(s: Selection, rows: readonly Row[]): "all" | "some" | "none" {
  const n = rows.filter((r) => isSelected(s, r)).length;
  return n === 0 ? "none" : n === rows.length ? "all" : "some";
}

export function setPage(s: Selection, rows: readonly Row[], on: boolean): Selection {
  return rows.reduce((acc, r) => setRow(acc, r, on), s);
}

/** The ticked pairs on this page that will be decided (for the examples when nothing else is known). */
export const onPage = (s: Selection, rows: readonly Row[]) => rows.filter((r) => isSelected(s, r));

/** What climbos_directory_bulk_decide takes. */
export function requestBody(s: Selection, decision: "merge" | "separate", dryRun = false): Record<string, unknown> {
  const base = { decision, ...(dryRun ? { dry_run: true } : {}) };
  if (s.kind === "ids") return { ...base, ids: [...s.ids] };
  return { ...base, filter: s.filter, except: [...s.except], include: [...s.include] };
}
