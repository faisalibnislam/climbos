"use server";

// Outreach templates and snippets (docs/gaps-2026-12.md G25, supabase/migrations/20261227200300_outreach_templates.sql):
// read them for the sequence editor and the Unibox, save what's written as one, delete one. Row-level security
// decides who may write (anyone on the team who can edit the workspace).

import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

export type OutreachTemplate = { id: string; name: string; kind: "email" | "snippet"; subject: string | null; body: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The workspace's templates, by name. */
export async function listTemplates(slug: string): Promise<{ templates: OutreachTemplate[] } | { error: string }> {
  const ws = await workspaceBySlug(String(slug ?? "").slice(0, 100));
  if (!ws) return { error: "Workspace not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("outreach_templates").select("id, name, kind, subject, body").eq("workspace_id", ws.id).order("name").limit(500);
  if (error) return { error: "We couldn't load the templates. Try again." };
  return { templates: (data ?? []) as OutreachTemplate[] };
}

/** Saves what's written as a template (or replaces the one with the same name). */
export async function saveTemplate(
  slug: string,
  input: { name: string; kind: "email" | "snippet"; subject: string | null; body: string },
): Promise<{ template: OutreachTemplate } | { error: string }> {
  const ws = await workspaceBySlug(String(slug ?? "").slice(0, 100));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Only people on the team can save templates." };
  const name = String(input?.name ?? "").replace(/\s+/g, " ").trim();
  if (!name || name.length > 80) return { error: "Give the template a name (under 80 characters)." };
  const body = String(input?.body ?? "");
  if (!body.trim()) return { error: "Write the message first." };
  if (body.length > 5000) return { error: "Keep a template under 5,000 characters." };
  const subject = input?.kind === "email" ? String(input?.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200) || null : null;
  const kind = input?.kind === "snippet" ? "snippet" : "email";
  const supabase = await createClient();
  const { data: same } = await supabase.from("outreach_templates").select("id").eq("workspace_id", ws.id).eq("name", name).maybeSingle();
  const { data, error } = same
    ? await supabase.from("outreach_templates").update({ kind, subject, body }).eq("id", (same as { id: string }).id).eq("workspace_id", ws.id).select("id, name, kind, subject, body").single()
    : await supabase.from("outreach_templates").insert({ workspace_id: ws.id, name, kind, subject, body }).select("id, name, kind, subject, body").single();
  if (error || !data) return { error: "We couldn't save the template. Try again." };
  return { template: data as OutreachTemplate };
}

export async function deleteTemplate(slug: string, id: string): Promise<{ ok: true } | { error: string }> {
  const ws = await workspaceBySlug(String(slug ?? "").slice(0, 100));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Only people on the team can delete templates." };
  if (!UUID.test(id)) return { error: "Template not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("outreach_templates").delete().eq("id", id).eq("workspace_id", ws.id).select("id");
  if (error) return { error: "We couldn't delete the template. Try again." };
  if (!data?.length) return { error: "Template not found." };
  return { ok: true };
}
