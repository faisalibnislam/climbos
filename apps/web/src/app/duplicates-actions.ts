"use server";

import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Kind = "companies" | "people";

/** The posted group: its kind, the record to keep and every member (at most 50). */
function readGroup(fd: FormData): { kind: Kind; keep: string; ids: string[] } | { error: string } {
  const kind = String(fd.get("kind") ?? "");
  if (kind !== "companies" && kind !== "people") return { error: "Choose companies or people." };
  const ids = [...new Set(fd.getAll("id").map(String).filter((v) => UUID.test(v)))].slice(0, 50);
  if (ids.length < 2) return { error: "A group needs at least two records." };
  const keep = String(fd.get("keep") ?? "");
  return { kind, keep, ids };
}

async function editable(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Viewers can't change leads. Ask an owner or editor." as const };
  return { ws };
}

/** Folds the group into the record picked to keep. */
export async function mergeDuplicates(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const g = readGroup(fd);
  if ("error" in g) return { error: g.error };
  if (!g.ids.includes(g.keep)) return { error: "Pick the record to keep." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(g.kind === "companies" ? "merge_companies" : "merge_contacts", {
    keep: g.keep,
    others: g.ids.filter((x) => x !== g.keep),
  });
  if (error) {
    console.error("[leads] merge failed", error.code ?? "", error.message);
    return { error: ["42501", "P0002", "22023"].includes(error.code ?? "") ? error.message : "We couldn't merge these. Try again." };
  }
  refresh();
  const n = Number(data ?? 0);
  return { ok: n ? `Merged ${n} ${n === 1 ? "record" : "records"}.` : "Already merged." };
}

/** "Not duplicates": the group won't be suggested again. */
export async function dismissDuplicates(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const g = readGroup(fd);
  if ("error" in g) return { error: g.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("dismiss_duplicates", { ws: r.ws.id, kind: g.kind, ids: g.ids });
  if (error) {
    console.error("[leads] dismiss_duplicates failed", error.code ?? "", error.message);
    return { error: ["42501", "22023"].includes(error.code ?? "") ? error.message : "We couldn't save that. Try again." };
  }
  refresh();
  return { ok: "Marked as not duplicates." };
}
