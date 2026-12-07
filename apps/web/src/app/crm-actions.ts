"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { withTrashed } from "@/lib/trash";
import { isMissingColumn } from "@/lib/business-profile";
import { userMessage } from "@/lib/db-errors";
import { workspaceCurrency } from "./app/[slug]/leads/currency";
import { cleanWebsite, domainOf, parseMoney, validDay } from "./crm-input";
import type { FormState } from "./actions";

// Editing companies and deals by hand: details, people, notes, deals and
// deleting. Row-level security also checks every write (owners and editors).

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can change leads." as const };
  return { ws };
}

const text = (fd: FormData, key: string, max = 300) => String(fd.get(key) ?? "").trim().slice(0, max) || null;

export async function updateCompany(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const name = text(fd, "name", 200);
  if (!name) return { error: "Enter the company name." };
  const website = cleanWebsite(text(fd, "website"));
  const supabase = await createClient();
  const { error } = await supabase
    .from("companies")
    .update({
      name,
      website,
      domain: domainOf(website),
      email: text(fd, "email", 200),
      phone: text(fd, "phone", 60),
      address: text(fd, "address"),
      city: text(fd, "city", 120),
      country: text(fd, "country", 120),
      category: text(fd, "category", 120),
      notes: text(fd, "notes", 2000),
      updated_at: new Date().toISOString(),
    })
    .eq("workspace_id", r.ws.id)
    .eq("id", String(fd.get("id") ?? ""));
  if (error) return { error: error.code === "23505" ? "Another company in your leads already has that website." : "We couldn't save the changes." };
  refresh();
  return { ok: "Saved." };
}

export async function addPerson(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const fullName = text(fd, "full_name", 200);
  const email = text(fd, "email", 200)?.toLowerCase() ?? null;
  if (!fullName && !email) return { error: "Enter a name or an email." };
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "That email doesn't look right." };
  const linkedin = text(fd, "linkedin_url");
  if (linkedin && !/^https:\/\/www\.linkedin\.com\/in\//.test(linkedin)) return { error: "LinkedIn links look like https://www.linkedin.com/in/name." };
  const user = await currentUser();
  const supabase = await createClient();
  const { data: company } = await supabase.from("companies").select("id").eq("workspace_id", r.ws.id).eq("id", String(fd.get("company_id") ?? "")).maybeSingle();
  if (!company) return { error: "Company not found." };
  const { error } = await supabase.from("contacts").insert({
    workspace_id: r.ws.id,
    company_id: company.id,
    full_name: fullName,
    email,
    role: text(fd, "role", 120),
    linkedin_url: linkedin,
    email_status: email ? "unverified" : null,
    created_by: user?.id,
    // Added by hand: the person who added them owns them.
    assignee: user?.id ?? null,
  });
  if (error) return { error: error.code === "23505" ? "Someone with that email is already in your leads." : "We couldn't add the person." };
  refresh();
  return { ok: "Added." };
}

export async function addCompanyNote(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const note = String(fd.get("note") ?? "").trim();
  if (!note) return { error: "Write a note first." };
  if (note.length > 2000) return { error: "Keep notes under 2,000 characters." };
  const user = await currentUser();
  if (!user) return { error: "Please sign in again." };
  const supabase = await createClient();
  const { data: company } = await supabase.from("companies").select("id").eq("workspace_id", r.ws.id).eq("id", String(fd.get("company_id") ?? "")).maybeSingle();
  if (!company) return { error: "Company not found." };
  const { error } = await supabase.from("activities").insert({ workspace_id: r.ws.id, company_id: company.id, kind: "note", title: note, actor_id: user.id });
  if (error) return { error: "The note wasn't saved. Please try again." };
  refresh();
  return { ok: "Note added." };
}

/**
 * Moves a company to the Trash (30 days, with Undo). Its people stay, without a
 * company, unless erasing them is picked (immediate and permanent), and its
 * domain can go on the do-not-contact list so it never comes back through a
 * search or import. Deals stay, without the company.
 */
export async function deleteCompany(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "Company not found." };
  const supabase = await createClient();
  // One transaction (trash_companies, migration 20261226510000): the domain onto the do-not-contact list when
  // asked, the people erased with erase_contact only when asked (privacy erasure: immediate, never in the Trash),
  // then the company and what hangs off it to the Trash for 30 days. People kept stay, without a company.
  const { data, error } = await supabase.rpc("trash_companies", { ws: r.ws.id, ids: [id], f: null, erase_people: fd.get("people") === "erase", suppress: fd.get("suppress") === "on" });
  if (error) return { error: error.code === "P0002" ? "Company not found." : "We couldn't delete the company. Nothing was changed. Try again." };
  const item = ((data ?? []) as { item: string | null }[])[0]?.item;
  redirect(withTrashed(`/app/${r.ws.slug}/leads/companies`, item));
}

/** Adds a deal in the workspace's currency, optionally linked to a company and a person. */
export async function createDeal(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const title = text(fd, "title", 200);
  if (!title) return { error: "Give the deal a name." };
  const value = parseMoney(String(fd.get("value") ?? ""));
  if (value === null) return { error: "Enter the value as a number, for example 1200." };
  const user = await currentUser();
  const supabase = await createClient();
  const currency = await workspaceCurrency(supabase, r.ws.id);
  const { error } = await supabase.from("deals").insert({
    workspace_id: r.ws.id,
    title,
    value_cents: value,
    currency,
    company_id: text(fd, "company_id", 40),
    contact_id: text(fd, "contact_id", 40),
    created_by: user?.id,
    assignee: user?.id ?? null,
  });
  if (error) return { error: "We couldn't add the deal." };
  refresh();
  return { ok: "Deal added." };
}

export async function updateDeal(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const title = text(fd, "title", 200);
  if (!title) return { error: "Give the deal a name." };
  const value = parseMoney(String(fd.get("value") ?? ""));
  if (value === null) return { error: "Enter the value as a number, for example 1200." };
  const close = text(fd, "expected_close_on", 10);
  if (close && !validDay(close)) return { error: "Pick a close date." };
  const base = { title, value_cents: value, company_id: text(fd, "company_id", 40), contact_id: text(fd, "contact_id", 40) };
  const supabase = await createClient();
  const id = String(fd.get("id") ?? "");
  let { error } = await supabase
    .from("deals")
    .update({ ...base, expected_close_on: close, next_step: text(fd, "next_step", 300) })
    .eq("workspace_id", r.ws.id)
    .eq("id", id);
  // Until the close-date columns are on this database, save the rest.
  if (isMissingColumn(error)) ({ error } = await supabase.from("deals").update(base).eq("workspace_id", r.ws.id).eq("id", id));
  if (error) return { error: error.code === "23514" ? "That company or person belongs to another workspace." : "We couldn't save the deal." };
  refresh();
  return { ok: "Saved." };
}

export async function deleteDeal(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  const id = String(fd.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "Deal not found." };
  // To the Trash for 30 days, with its activity (migration 20261226510000); the pipeline shows Undo.
  const { data, error } = await supabase.rpc("trash_put", { ws: r.ws.id, kind: "deal", ids: [id] });
  if (error) return { error: "We couldn't delete the deal." };
  const item = ((data ?? []) as { item: string | null }[])[0]?.item;
  redirect(withTrashed(`/app/${r.ws.slug}/leads/pipeline`, item));
}

const LOST_KEYS = ["price", "timing", "competitor", "no_budget", "no_response", "not_a_fit", "other"];

/**
 * Moves a deal to a stage (drag and drop, or the keyboard buttons). The stages are the workspace's own (G13); moving
 * to Lost takes the reason the team gave, if any.
 */
export async function moveDealStage(slug: string, id: string, stage: string, lost?: { reason: string | null; note: string | null }): Promise<{ error?: string }> {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(stage)) return { error: "Unknown stage." };
  if (lost?.reason && !LOST_KEYS.includes(lost.reason)) return { error: "Choose a reason from the list." };
  const fd = new FormData();
  fd.set("slug", slug);
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  const patch: Record<string, unknown> = { stage };
  if (stage === "lost" && lost) Object.assign(patch, { lost_reason: lost.reason, lost_note: lost.note?.trim().slice(0, 500) || null });
  const { error } = await supabase.from("deals").update(patch).eq("workspace_id", r.ws.id).eq("id", id);
  if (error) return { error: error.code === "23503" ? "That stage doesn't exist any more. Reload the page." : "We couldn't move the deal." };
  refresh();
  return {};
}

/**
 * A deal's own chance of winning, 0 to 100, or null to use its stage's (G32): the weighted forecast in Pipeline ›
 * Reports, Money and Forecast reads deals.probability before the stage's.
 */
export async function setDealProbability(slug: string, id: string, probability: number | null): Promise<{ error?: string }> {
  if (probability !== null && (!Number.isFinite(probability) || probability < 0 || probability > 100)) return { error: "Enter a chance from 0 to 100%." };
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "Deal not found." };
  const fd = new FormData();
  fd.set("slug", slug);
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("deals")
    .update({ probability: probability === null ? null : Math.round(probability) })
    .eq("workspace_id", r.ws.id)
    .eq("id", id)
    .select("id");
  if (error) return { error: "We couldn't save the chance of winning." };
  if (!data?.length) return { error: "Deal not found." };
  refresh();
  return {};
}

export type StageInput = { key: string | null; name: string; probability: number };

/** Saves the pipeline's stages in board order (Owner and Admin, G13). */
export async function savePipelineStages(slug: string, stages: StageInput[]): Promise<{ ok: true; stages: { key: string; name: string; probability: number }[] } | { error: string }> {
  const fd = new FormData();
  fd.set("slug", slug);
  const r = await editable(fd);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_pipeline_stages", { ws: r.ws.id, stages });
  if (error) return { error: userMessage(error, "We couldn't save the stages.") };
  refresh();
  return { ok: true, stages: ((data ?? []) as { key: string; name: string; probability: number }[]).map((s) => ({ key: s.key, name: s.name, probability: s.probability })) };
}

/** Deletes an open stage, moving its deals to `moveTo` (Owner and Admin, G13). */
export async function deletePipelineStage(slug: string, key: string, moveTo: string): Promise<{ moved: number } | { error: string }> {
  const fd = new FormData();
  fd.set("slug", slug);
  const r = await editable(fd);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("delete_pipeline_stage", { ws: r.ws.id, stage_key: key, move_to: moveTo });
  if (error) return { error: userMessage(error, "We couldn't delete the stage.") };
  refresh();
  return { moved: Number(data ?? 0) };
}

/**
 * Erases a person (a right-to-erasure request): deletes them and scrubs the
 * copies of their details (form answers, email history, outreach). With
 * "never contact again" ticked (`suppress`), a hashed entry stays on the
 * do-not-contact list; people who unsubscribed always stay suppressed.
 * On success it goes to the People list, which shows a short confirmation.
 */
export async function erasePerson(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "Choose the person to erase." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("erase_contact", { contact: id, suppress: fd.get("suppress") === "on" });
  if (error) return { error: userMessage(error, "We couldn't erase this person. Try again.") };
  redirect(`/app/${r.ws.slug}/leads/contacts?erased=1`);
}
