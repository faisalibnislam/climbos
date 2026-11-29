"use server";

import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Customers: copy climbOS Directory people into the workspace's leads. The
// database checks the role, the region and suppression rules, the monthly cap,
// and records each reveal.

export type AddResult = {
  ok?: string;
  error?: string;
  /** person id -> contact id, for "Open" links. */
  contacts?: Record<string, string>;
};

type DbResult = { added: number; already: number; skipped: number; limited: number; people: { person_id: number; contact_id: string; added: boolean }[] };

const READABLE = new Set(["42501", "P0001", "P0002", "22023"]);

export async function addFromDirectory(slug: string, ids: number[]): Promise<AddResult> {
  const ws = await workspaceBySlug(String(slug ?? ""));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't add leads. Ask an owner or editor." };
  const people = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!people.length) return { error: "Choose who to add." };
  if (people.length > 100) return { error: "Add at most 100 people at a time." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("directory_add_to_leads", { ws: ws.id, people });
  if (error) return { error: error.code && READABLE.has(error.code) ? error.message : "We couldn't add them. Please try again." };
  const r = data as DbResult;
  const contacts: Record<string, string> = {};
  for (const p of r.people) if (p.contact_id) contacts[String(p.person_id)] = p.contact_id;
  const parts = [
    r.added ? `Added ${r.added} ${r.added === 1 ? "person" : "people"} to your leads.` : "",
    r.already ? `${r.already} ${r.already === 1 ? "was" : "were"} already there.` : "",
    r.limited ? `${r.limited} not added: your workspace has reached this month's Directory limit.` : "",
    r.skipped ? `${r.skipped} can't be added any more.` : "",
  ].filter(Boolean);
  refresh();
  return { ok: parts.join(" ") || "Nothing to add.", contacts };
}
