import { isMissingDbObject } from "@/lib/missing-db-object";
import { selectAll } from "@/lib/supabase/paginate";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type VersionTotals = { variation_key: string; units: number; conversions: number; sum: number; sum_squares: number };
export type UnitTotals = { experiment_id: string; variation_key: string; units: number };

type Num = number | string;

/** Adds up result rows per key (the fallback when the SQL totals aren't there yet). */
export function sumRows<R extends Record<string, Num | string>>(rows: R[], key: (r: R) => string, fields: (keyof R)[]): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const k = key(r);
    const t = out.get(k) ?? Object.fromEntries(fields.map((f) => [f, 0]));
    for (const f of fields) t[f as string] = (t[f as string] ?? 0) + Number(r[f]);
    out.set(k, t);
  }
  return out;
}

/**
 * Every recorded day summed per version, by experiment_totals() (migration
 * 20261201011000). Before that migration is applied it pages through the
 * rows instead, so the verdict is never cut at the API's 1,000 rows.
 */
export async function experimentTotals(supabase: Supabase, id: string): Promise<VersionTotals[]> {
  const { data, error } = await supabase.rpc("experiment_totals", { exp: id });
  if (!error) return ((data ?? []) as Record<string, Num>[]).map((r) => ({ variation_key: String(r.variation_key), units: Number(r.units), conversions: Number(r.conversions), sum: Number(r.sum), sum_squares: Number(r.sum_squares) }));
  if (!isMissingDbObject(error)) throw new Error(`experiment totals: ${error.message}`);
  const rows = await selectAll<{ variation_key: string; units: Num; conversions: Num; sum: Num; sum_squares: Num }>((from, to) =>
    supabase.from("experiment_results").select("variation_key, units, conversions, sum, sum_squares").eq("experiment_id", id).order("id").range(from, to),
  );
  return [...sumRows(rows, (r) => r.variation_key, ["units", "conversions", "sum", "sum_squares"]).entries()].map(([variation_key, t]) => ({ variation_key, units: t.units!, conversions: t.conversions!, sum: t.sum!, sum_squares: t.sum_squares! }));
}

/** Units per experiment and version in a workspace, by experiment_unit_totals() (same fallback). */
export async function experimentUnitTotals(supabase: Supabase, workspaceId: string): Promise<UnitTotals[]> {
  const { data, error } = await supabase.rpc("experiment_unit_totals", { ws: workspaceId });
  if (!error) return ((data ?? []) as Record<string, Num>[]).map((r) => ({ experiment_id: String(r.experiment_id), variation_key: String(r.variation_key), units: Number(r.units) }));
  if (!isMissingDbObject(error)) throw new Error(`experiment unit totals: ${error.message}`);
  const rows = await selectAll<{ experiment_id: string; variation_key: string; units: Num }>((from, to) =>
    supabase.from("experiment_results").select("experiment_id, variation_key, units").eq("workspace_id", workspaceId).order("id").range(from, to),
  );
  return [...sumRows(rows, (r) => `${r.experiment_id}\u0000${r.variation_key}`, ["units"]).entries()].map(([k, t]) => {
    const [experiment_id, variation_key] = k.split("\u0000") as [string, string];
    return { experiment_id, variation_key, units: t.units! };
  });
}
