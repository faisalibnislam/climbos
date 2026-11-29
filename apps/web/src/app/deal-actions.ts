"use server";

import { refresh } from "next/cache";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

/** Adds a note to a deal's timeline. Row-level security checks the editor role and the actor. */
export async function addDealNote(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't add notes. Ask an owner or editor." };
  const note = String(fd.get("note") ?? "").trim();
  if (!note) return { error: "Write a note first." };
  if (note.length > 2000) return { error: "Keep notes under 2,000 characters." };
  const user = await currentUser();
  if (!user) return { error: "Please sign in again." };
  const supabase = await createClient();
  const { data: deal } = await supabase
    .from("deals")
    .select("id, company_id, contact_id")
    .eq("workspace_id", ws.id)
    .eq("id", String(fd.get("id") ?? ""))
    .maybeSingle();
  if (!deal) return { error: "Deal not found." };
  const { error } = await supabase.from("activities").insert({
    workspace_id: ws.id,
    deal_id: deal.id,
    company_id: deal.company_id,
    contact_id: deal.contact_id,
    kind: "note",
    title: note,
    actor_id: user.id,
  });
  if (error) return { error: "The note wasn't saved. Please try again." };
  refresh();
  return { ok: "Note added." };
}
