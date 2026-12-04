"use server";

// The Trash (supabase/migrations/20261226400100_trash.sql): deletes go there for 30 days. Each delete returns the
// Trash item as `undo` for the result toast's Undo; Settings › Trash (the Workspace section's Trash page) restores
// or deletes forever. Privacy erasure (erase_contact) and the do-not-contact list never go through here.

import { refresh } from "next/cache";
import { peopleFilter, sqlFilter } from "@/lib/leads-filters";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { trashNoun, type TrashKind } from "@/lib/trash";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Most ticked items one call takes ("all matching" has no cap here: the database works it out). */
const MAX_IDS = 5000;

const KINDS: TrashKind[] = ["deal", "list", "journey", "journey_step", "page", "form_response", "content", "note", "ad_draft", "experiment", "feedback", "offer"];

/** `undo`: the Trash item, for restoreFromTrash. */
export type TrashResult = { error?: string; ok?: string; undo?: string; count?: number };
/** The ticked rows, or every row the page's filters (`query`, the address's search params) match. */
export type TrashTarget = { ids?: string[]; query?: string };

async function editable(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can delete things." as const };
  return { ws };
}

const cleanIds = (ids: unknown, re: RegExp = UUID) => [...new Set((Array.isArray(ids) ? ids : []).map(String).filter((v) => re.test(v)))].slice(0, MAX_IDS);

type Put = { trashed: number | string; item: string | null; label: string | null };

function putResult(kind: TrashKind, row: Put | undefined, extra = ""): TrashResult {
  const count = Number(row?.trashed ?? 0);
  if (!count) return { error: "That's gone already, or you can't delete it." };
  const what = count === 1 && row?.label ? `"${row.label}"` : trashNoun(kind, count);
  return { ok: `Moved ${what} to the Trash.${extra}`, undo: row?.item ?? undefined, count };
}

/** Moves deals, lists, journeys, pages and the rest to the Trash (not companies or people: see below). */
export async function moveToTrash(slug: string, kind: TrashKind, ids: (string | number)[]): Promise<TrashResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!KINDS.includes(kind)) return { error: "That can't go to the Trash." };
  // Notes have number ids; everything else uuids.
  const clean = cleanIds(ids, kind === "note" ? /^\d{1,19}$/ : UUID);
  if (!clean.length) return { error: "Pick what to delete first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("trash_put", { ws: r.ws.id, kind, ids: clean });
  if (error) return { error: error.code === "42501" ? "You can't delete that." : "We couldn't delete it. Nothing was changed. Try again." };
  refresh();
  return putResult(kind, ((data ?? []) as Put[])[0]);
}

/**
 * Companies to the Trash: the ticked ones, or every company the Companies filters match (`query`). Their people
 * stay, without a company, unless `erasePeople` (privacy erasure: immediate and permanent). `suppress` puts their
 * websites on the do-not-contact list.
 */
export async function deleteCompanies(slug: string, target: TrashTarget, opts: { erasePeople?: boolean; suppress?: boolean } = {}): Promise<TrashResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  const byQuery = typeof target?.query === "string";
  const ids = byQuery ? null : cleanIds(target?.ids);
  if (!byQuery && !ids?.length) return { error: "Tick the companies to delete first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("trash_companies", {
    ws: r.ws.id,
    ids,
    f: byQuery ? sqlFilter(new URLSearchParams(target.query!.slice(0, 6000))) : null,
    erase_people: !!opts.erasePeople,
    suppress: !!opts.suppress,
  });
  if (error) return { error: error.code === "P0002" ? "Company not found." : "We couldn't delete them. Nothing was changed. Try again." };
  const row = ((data ?? []) as (Put & { people_erased: number; people_kept: number })[])[0];
  refresh();
  const kept = Number(row?.people_kept ?? 0);
  const erased = Number(row?.people_erased ?? 0);
  const extra = erased ? ` Erased ${trashNoun("person", erased)}.` : kept ? ` Kept ${trashNoun("person", kept)}, without a company.` : "";
  return putResult("company", row, extra);
}

/** People to the Trash: the ticked ones, or everyone the People search and filters match (`query`). */
export async function deletePeople(slug: string, target: TrashTarget): Promise<TrashResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  let args: Record<string, unknown>;
  if (typeof target?.query === "string") {
    const sp = new URLSearchParams(target.query.slice(0, 6000));
    args = { ws: r.ws.id, ids: null, q: sp.get("q")?.slice(0, 200) || null, f: peopleFilter(sp).f, match_all: true };
  } else {
    const ids = cleanIds(target?.ids);
    if (!ids.length) return { error: "Tick the people to delete first." };
    args = { ws: r.ws.id, ids, q: null, f: null, match_all: false };
  }
  const { data, error } = await supabase.rpc("trash_people", args);
  if (error) return { error: error.code === "22023" ? "Nobody matches any more." : "We couldn't delete them. Nothing was changed. Try again." };
  refresh();
  return putResult("person", ((data ?? []) as Put[])[0]);
}

/** Puts a Trash item back (Undo, or the Trash page's Restore). */
export async function restoreFromTrash(slug: string, id: string): Promise<TrashResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(String(id))) return { error: "That isn't in the Trash any more." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("trash_restore", { ws: r.ws.id, trash: id });
  if (error) {
    if (error.code === "P0002") return { error: "That isn't in the Trash any more." };
    if (error.code === "42501") return { error: "Only an Owner or Admin can restore what someone else deleted." };
    return { error: "We couldn't restore it. Try again." };
  }
  const row = ((data ?? []) as { restored: number; skipped: number; kind: TrashKind; label: string }[])[0];
  refresh();
  const restored = Number(row?.restored ?? 0);
  const skipped = Number(row?.skipped ?? 0);
  if (!restored && skipped) return { error: `Couldn't put ${row?.label ? `"${row.label}"` : "it"} back: it's been added again since.`, count: 0 };
  const what = restored === 1 && row?.label ? `"${row.label}"` : trashNoun(row?.kind ?? "company", restored);
  return { ok: `Restored ${what}.${skipped ? ` ${skipped} had been added again since, so they stay as they are.` : ""}`, count: restored };
}

/** Deletes Trash items for good (Owner/Admin); no ids: empties the Trash. */
export async function deleteForever(slug: string, ids: string[] | null): Promise<TrashResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (r.ws.role !== "owner") return { error: "Only an Owner or Admin can delete forever." };
  const clean = ids === null ? null : cleanIds(ids);
  if (clean && !clean.length) return { error: "Pick what to delete first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("trash_delete_forever", { ws: r.ws.id, ids: clean });
  if (error) return { error: error.code === "42501" ? "Only an Owner or Admin can delete forever." : "We couldn't delete it. Try again." };
  refresh();
  const n = Number(data ?? 0);
  return { ok: clean === null ? "Emptied the Trash." : n === 1 ? "Deleted forever." : `Deleted ${n} for good.`, count: n };
}
