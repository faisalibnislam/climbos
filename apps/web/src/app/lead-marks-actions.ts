"use server";

// Owner, lead status and tags (supabase/migrations/20261226600000_owners_tags_status.sql), from row menus, bulk bars
// (ticked rows or every row the page's filters match), record pages and the Unibox. Each is one database function
// under the signed-in person's role (desktop twin: as is).

import { refresh } from "next/cache";
import { isLeadStatus, isTagColor, LEAD_STATUS_LABEL, type MarkKind, type MarkTarget, type Tag, type TagColor } from "@/lib/lead-marks";
import { peopleFilter, sqlFilter } from "@/lib/leads-filters";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

export type MarkResult = { error?: string; ok?: string; changed?: number; total?: number };
export type TagResult = { error?: string; tag?: Tag; undo?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: MarkKind[] = ["company", "person", "deal", "thread"];
const MAX_IDS = 20000;

const NOUN: Record<MarkKind, [string, string]> = {
  company: ["company", "companies"],
  person: ["person", "people"],
  deal: ["deal", "deals"],
  thread: ["conversation", "conversations"],
};
const noun = (kind: MarkKind, n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? NOUN[kind][0] : NOUN[kind][1]}`;

async function editable(slug: string) {
  const ws = await workspaceBySlug(String(slug ?? ""));
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can change this." as const };
  return { ws };
}

/** The RPC's target arguments: ticked ids, or (companies and people) the page's filters as "all matching". */
function targetArgs(t: MarkTarget): { ok: true; args: { ids: string[] | null; f: unknown; q: string | null; match_all: boolean } } | { ok: false; error: string } {
  if (!t || !KINDS.includes(t.kind)) return { ok: false, error: "Pick what to change first." };
  if (typeof t.query === "string" && (t.kind === "company" || t.kind === "person")) {
    const sp = new URLSearchParams(t.query.slice(0, 6000));
    if (t.kind === "company") return { ok: true, args: { ids: null, f: sqlFilter(sp), q: null, match_all: true } };
    return { ok: true, args: { ids: null, f: peopleFilter(sp).f, q: sp.get("q")?.slice(0, 200) || null, match_all: true } };
  }
  const ids = [...new Set((Array.isArray(t.ids) ? t.ids : []).map(String).filter((v) => UUID.test(v)))].slice(0, t.kind === "deal" || t.kind === "thread" ? 500 : MAX_IDS);
  if (!ids.length) return { ok: false, error: "Pick what to change first." };
  return { ok: true, args: { ids, f: null, q: null, match_all: false } };
}

type Count = { changed?: number; total?: number };

/** Owner: a teammate's id, or null for no owner. */
export async function setOwner(slug: string, target: MarkTarget, owner: string | null, ownerName?: string): Promise<MarkResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (owner !== null && !UUID.test(String(owner))) return { error: "Pick someone on the team." };
  const t = targetArgs(target);
  if (!t.ok) return { error: t.error };
  const { data, error } = await (await createClient()).rpc("set_record_owner", { ws: r.ws.id, kind: target.kind, owner_in: owner, ...t.args });
  if (error) return { error: error.code === "22023" && /team/.test(error.message) ? "The owner must be someone on the team." : "We couldn't change the owner. Nothing was changed." };
  const c = (data ?? {}) as Count;
  refresh();
  const who = owner ? (ownerName?.trim().slice(0, 80) || "them") : null;
  const total = Number(c.total ?? 0);
  return {
    ok: total === 1 ? (who ? `Owner: ${who}` : "Owner removed") : who ? `Assigned ${noun(target.kind, total)} to ${who}` : `Owner removed from ${noun(target.kind, total)}`,
    changed: Number(c.changed ?? 0),
    total,
  };
}

/** Lead status by hand (companies and people). */
export async function setLeadStatus(slug: string, target: MarkTarget, status: string): Promise<MarkResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!isLeadStatus(status)) return { error: "Pick a lead status." };
  if (target?.kind !== "company" && target?.kind !== "person") return { error: "Lead status is for companies and people." };
  const t = targetArgs(target);
  if (!t.ok) return { error: t.error };
  const { data, error } = await (await createClient()).rpc("set_lead_status", { ws: r.ws.id, kind: target.kind, status_in: status, ...t.args });
  if (error) return { error: "We couldn't change the lead status. Nothing was changed." };
  const c = (data ?? {}) as Count;
  refresh();
  const total = Number(c.total ?? 0);
  return { ok: total === 1 ? `Lead status: ${LEAD_STATUS_LABEL[status]}` : `${noun(target.kind, total)} set to ${LEAD_STATUS_LABEL[status]}`, changed: Number(c.changed ?? 0), total };
}

/** Adds tags to, or takes them off, companies or people. */
export async function tagRecords(slug: string, target: MarkTarget, tagIds: string[], add: boolean, tagName?: string): Promise<MarkResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (target?.kind !== "company" && target?.kind !== "person") return { error: "Tags are for companies and people." };
  const tags = [...new Set((Array.isArray(tagIds) ? tagIds : []).map(String).filter((v) => UUID.test(v)))].slice(0, 50);
  if (!tags.length) return { error: "Pick a tag." };
  const t = targetArgs(target);
  if (!t.ok) return { error: t.error };
  const { data, error } = await (await createClient()).rpc("tag_records", { ws: r.ws.id, kind: target.kind, tag_ids: tags, add_in: !!add, ...t.args });
  if (error) return { error: "We couldn't change the tags. Nothing was changed." };
  const c = (data ?? {}) as Count;
  refresh();
  const total = Number(c.total ?? 0);
  const name = tagName?.trim().slice(0, 40) ? `"${tagName.trim().slice(0, 40)}"` : "the tag";
  return { ok: add ? `Tagged ${noun(target.kind, total)} ${name}` : `Took ${name} off ${noun(target.kind, total)}`, changed: Number(c.changed ?? 0), total };
}

const tagOf = (row: unknown): Tag | undefined => {
  const t = row as { id?: string; name?: string; color?: string } | null;
  return t?.id ? { id: t.id, name: String(t.name ?? ""), color: isTagColor(t.color) ? t.color : "neutral" } : undefined;
};

/** A new tag (or the one with that name already). */
export async function createTag(slug: string, name: string, color: TagColor = "neutral"): Promise<TagResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  const clean = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return { error: "Give the tag a name." };
  if (clean.length > 40) return { error: "A tag is at most 40 characters." };
  const { data, error } = await (await createClient()).rpc("create_tag", { ws: r.ws.id, name_in: clean, color_in: isTagColor(color) ? color : "neutral" });
  if (error) return { error: error.code === "54000" ? "A workspace has at most 500 tags." : "We couldn't add the tag." };
  refresh();
  return { tag: tagOf(data) };
}

/** Rename or recolour a tag. */
export async function updateTag(slug: string, id: string, patch: { name?: string; color?: TagColor }): Promise<TagResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(String(id))) return { error: "Tag not found." };
  const name = patch?.name === undefined ? null : String(patch.name).replace(/\s+/g, " ").trim();
  if (name !== null && !name) return { error: "Give the tag a name." };
  if (name !== null && name.length > 40) return { error: "A tag is at most 40 characters." };
  const color = patch?.color === undefined ? null : isTagColor(patch.color) ? patch.color : null;
  const { data, error } = await (await createClient()).rpc("update_tag", { tag: id, name_in: name, color_in: color });
  if (error) return { error: error.code === "23505" ? `There's already a tag called ${name}.` : "We couldn't save the tag." };
  refresh();
  return { tag: tagOf(data) };
}

/** Deletes a tag (to the Trash: Undo puts it back on everything it was on). */
export async function deleteTag(slug: string, id: string): Promise<TagResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(String(id))) return { error: "Tag not found." };
  const { data, error } = await (await createClient()).rpc("trash_put", { ws: r.ws.id, kind: "tag", ids: [id] });
  const row = ((data ?? []) as { trashed?: number; item?: string | null }[])[0];
  if (error || !Number(row?.trashed ?? 0)) return { error: "We couldn't delete the tag. Try again." };
  refresh();
  return { undo: row?.item ?? undefined };
}
