"use server";

// Remove from list, Remove from Companies, Restore and their Undo (Leads › Companies). Nothing is deleted:
// supabase/migrations/20261226100000_company_remove.sql. Each takes the ticked companies, or (query) every
// company the page's filters match, worked out in the database as the page lists them.

import { refresh } from "next/cache";
import { sqlFilter } from "@/lib/leads-filters";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Most ticked companies one call takes ("all matching" has no cap: the database works it out). */
const MAX_IDS = 5000;

/** The ticked companies, or every company the page's filters (`query`, the address's search params) match. */
export type RemoveTarget = { ids?: string[]; query?: string };
/** `undo`: the removal's batch, for undoRemoval. */
export type RemoveResult = { error?: string; ok?: string; undo?: string; count?: number };

async function editable(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can change leads." as const };
  return { ws };
}

/** The ids, or the filter, for the database; null when there's nothing to act on. */
function targetArgs(t: RemoveTarget): { ids: string[] | null; f: Record<string, unknown> | null } | null {
  if (typeof t?.query === "string") return { ids: null, f: sqlFilter(new URLSearchParams(t.query.slice(0, 6000))) };
  const ids = [...new Set((Array.isArray(t?.ids) ? t.ids : []).map(String).filter((v) => UUID.test(v)))].slice(0, MAX_IDS);
  return ids.length ? { ids, f: null } : null;
}

const n = (x: number) => x.toLocaleString("en-GB");
const companies = (x: number) => `${n(x)} ${x === 1 ? "company" : "companies"}`;

/** Hides companies from Companies, lists, counts, search and suggestions. Their data stays; Restore brings them back. */
export async function removeFromCompanies(slug: string, target: RemoveTarget): Promise<RemoveResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  const args = targetArgs(target);
  if (!args) return { error: "Tick the companies to remove first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("remove_companies", { ws: r.ws.id, ids: args.ids, f: args.f });
  if (error) return { error: "We couldn't remove them. Try again." };
  const row = ((data ?? []) as { removed: number | string; batch: string | null }[])[0];
  const count = Number(row?.removed ?? 0);
  refresh();
  if (!count) return { ok: "Those were removed already.", count };
  return { ok: `Removed ${companies(count)} from Companies.`, undo: row?.batch ?? undefined, count };
}

/** Takes companies out of a hand-picked list. They stay in Companies and in other lists. */
export async function removeFromList(slug: string, listId: string, target: RemoveTarget): Promise<RemoveResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(String(listId))) return { error: "List not found." };
  const args = targetArgs(target);
  if (!args) return { error: "Tick the companies to take out first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("remove_from_list", { ws: r.ws.id, list: listId, ids: args.ids, f: args.f });
  if (error) {
    if (error.code === "22023" && /updates itself/.test(error.message ?? "")) return { error: "This list updates itself from its filters, so companies can't be taken out of it." };
    return { error: error.code === "P0002" ? "List not found." : "We couldn't take them out of the list. Try again." };
  }
  const row = ((data ?? []) as { removed: number | string; batch: string | null; list_name: string | null }[])[0];
  const count = Number(row?.removed ?? 0);
  refresh();
  if (!count) return { ok: "Those weren't in the list.", count };
  return { ok: `Took ${companies(count)} out of ${row?.list_name ? `"${row.list_name}"` : "the list"}.`, undo: row?.batch ?? undefined, count };
}

/** Brings removed companies back into Companies (the Removed view's Restore). */
export async function restoreToCompanies(slug: string, target: RemoveTarget): Promise<RemoveResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  const args = targetArgs(target);
  if (!args) return { error: "Tick the companies to restore first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("restore_companies", { ws: r.ws.id, ids: args.ids, f: args.f });
  if (error) return { error: "We couldn't restore them. Try again." };
  const count = Number(data ?? 0);
  refresh();
  return { ok: count ? `Restored ${companies(count)} to Companies.` : "Those are in Companies already.", count };
}

/** Undo for a removal: puts back exactly what it took out, once. */
export async function undoRemoval(slug: string, batch: string): Promise<RemoveResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(String(batch))) return { error: "That can't be undone any more." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("undo_company_removal", { ws: r.ws.id, batch });
  if (error) return { error: error.code === "P0002" ? "That can't be undone any more." : "We couldn't undo that. Try again." };
  const count = Number(data ?? 0);
  refresh();
  return { ok: `Put back ${companies(count)}.`, count };
}
