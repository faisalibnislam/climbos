"use server";

// People lists and the tables' basics (docs/audit-basics-2026-12.md items 5 and 13): Remove from list on a list
// of people and its Undo, renaming a list, "Email this list", and the columns a person hid. The database does the
// checks (supabase/migrations/20261226400000_lists_and_tables.sql, plus row-level security).

import { refresh } from "next/cache";
import { userMessage } from "@/lib/db-errors";
import { peopleFilter } from "@/lib/leads-filters";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 5000;

export type ListResult = { error?: string; ok?: string; undo?: string; count?: number };

async function editable(slug: string) {
  const ws = await workspaceBySlug(String(slug ?? "").slice(0, 100));
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can change lists." as const };
  return { ws };
}

const n = (x: number) => x.toLocaleString("en-GB");
const peopleText = (x: number) => `${n(x)} ${x === 1 ? "person" : "people"}`;

/** Takes people out of a list of people (they stay in People and other lists). `undo` is the batch for undoPeopleListRemoval. */
export async function removePeopleFromList(slug: string, listId: string, ids: string[]): Promise<ListResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!UUID.test(String(listId))) return { error: "List not found." };
  const picked = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter((v) => UUID.test(v)))].slice(0, MAX_IDS);
  if (!picked.length) return { error: "Tick the people to take out first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("remove_people_from_list", { ws: r.ws.id, list: listId, ids: picked });
  if (error) return { error: error.code === "P0002" ? "List not found." : "We couldn't take them out of the list. Try again." };
  const row = ((data ?? []) as { removed: number | string; batch: string | null; list_name: string | null }[])[0];
  const count = Number(row?.removed ?? 0);
  refresh();
  if (!count) return { ok: "Those weren't in the list.", count };
  return { ok: `Took ${peopleText(count)} out of ${row?.list_name ? `"${row.list_name}"` : "the list"}.`, undo: row?.batch ?? undefined, count };
}

/**
 * Remove from list with "Select all N matching": everyone on the list the page's search and filters match (its
 * search params, `query`), worked out on the server (up to 20,000), as one batch for Undo.
 */
export async function removeMatchingPeopleFromList(slug: string, listId: string, query: string): Promise<ListResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!UUID.test(String(listId))) return { error: "List not found." };
  const sp = new URLSearchParams(String(query ?? "").slice(0, 6000));
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("remove_matching_people_from_list", { ws: r.ws.id, list: listId, q: sp.get("q")?.slice(0, 200) || null, f: peopleFilter(sp).f });
  if (error) {
    if (error.code === "P0002") return { error: "List not found." };
    if (error.code === "22023") return { error: "Nobody on the list matches these filters any more." };
    return { error: "We couldn't take them out of the list. Try again." };
  }
  const row = ((data ?? []) as { removed: number | string; batch: string | null; list_name: string | null }[])[0];
  const count = Number(row?.removed ?? 0);
  refresh();
  if (!count) return { ok: "Those weren't in the list.", count };
  return { ok: `Took ${peopleText(count)} out of ${row?.list_name ? `"${row.list_name}"` : "the list"}.`, undo: row?.batch ?? undefined, count };
}

/** Undo for Remove from list: puts back exactly who it took out, once. */
export async function undoPeopleListRemoval(slug: string, batch: string): Promise<ListResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!UUID.test(String(batch))) return { error: "That can't be undone any more." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("undo_people_list_removal", { ws: r.ws.id, batch });
  if (error) return { error: error.code === "P0002" ? "That can't be undone any more." : "We couldn't undo that. Try again." };
  const count = Number(data ?? 0);
  refresh();
  return { ok: `Put back ${peopleText(count)}.`, count };
}

/** Renames a list (autosaved as it is typed on the Lists page). */
export async function renameList(slug: string, listId: string, name: string): Promise<{ ok: true } | { error: string }> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!UUID.test(String(listId))) return { error: "List not found." };
  const clean = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return { error: "Give the list a name." };
  if (clean.length > 80) return { error: "Keep the name under 80 characters." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("lead_lists").update({ name: clean }).eq("id", listId).eq("workspace_id", r.ws.id).select("id");
  if (error) return { error: error.code === "23505" ? "Another list has that name." : "We couldn't rename the list." };
  if (!data?.length) return { error: "List not found." };
  refresh();
  return { ok: true };
}

/**
 * "Email this list": a new campaign draft named after the list, then its People step with the list already
 * picked (the campaign's People page reads ?list=). Nothing is added or sent until the person presses Add people
 * and the campaign is approved.
 */
export async function emailList(slug: string, listId: string): Promise<{ href: string } | { error: string }> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!UUID.test(String(listId))) return { error: "List not found." };
  const supabase = await createClient();
  const { data: list } = await supabase.from("lead_lists").select("id, name").eq("id", listId).eq("workspace_id", r.ws.id).maybeSingle();
  if (!list) return { error: "List not found." };
  const { data, error } = await supabase.rpc("create_outreach_campaign", { ws: r.ws.id, name_in: String((list as { name: string }).name).slice(0, 120) });
  if (error || !data) return { error: userMessage(error, "We couldn't start the campaign.") };
  refresh();
  return { href: `/app/${r.ws.slug}/outreach/campaigns/${String(data)}/people?list=${listId}` };
}

/** The columns this person hides on Companies or People (kept for them on every Mac and workspace). */
export async function setTableColumns(table: string, hidden: string[]): Promise<{ ok: true } | { error: string }> {
  if (table !== "companies" && table !== "people") return { error: "Unknown table." };
  const keys = [...new Set((Array.isArray(hidden) ? hidden : []).map(String).filter((k) => /^[a-z_]{1,30}$/.test(k)))].slice(0, 20);
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_my_table_columns", { tbl: table, hidden: keys });
  if (error) return { error: "We couldn't save your columns." };
  refresh();
  return { ok: true };
}
