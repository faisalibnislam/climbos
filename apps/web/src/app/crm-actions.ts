"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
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
  if (ws.role === "viewer") return { error: "Viewers can't change leads. Ask an owner or editor." as const };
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
 * Deletes a company. Its people go too unless the owner keeps them, and its
 * domain can go on the do-not-contact list so it never comes back through a
 * search or import. Deals stay, without the company.
 */
export async function deleteCompany(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  const { data: company } = await supabase.from("companies").select("id, domain").eq("workspace_id", r.ws.id).eq("id", String(fd.get("id") ?? "")).maybeSingle();
  if (!company) return { error: "Company not found." };
  if (fd.get("suppress") === "on" && company.domain) {
    const user = await currentUser();
    await supabase.from("suppressions").upsert(
      { workspace_id: r.ws.id, value: company.domain, reason: "deleted", created_by: user?.id },
      { onConflict: "workspace_id,value", ignoreDuplicates: true },
    );
  }
  if (fd.get("people") !== "keep") {
    // erase_contact (migration 20261129320000) also scrubs copies of each person's details
    // (form answers, message addresses, email events). With do-not-contact ticked, their
    // addresses stay suppressed as hashes; people who unsubscribed always stay suppressed.
    const { data: people } = await supabase.from("contacts").select("id").eq("workspace_id", r.ws.id).eq("company_id", company.id);
    for (const p of people ?? []) {
      const { error } = await supabase.rpc("erase_contact", { contact: p.id, suppress: fd.get("suppress") === "on" });
      if (error) return { error: "We couldn't delete everyone at this company. Try again." };
    }
  }
  const { error } = await supabase.from("companies").delete().eq("workspace_id", r.ws.id).eq("id", company.id);
  if (error) return { error: "We couldn't delete the company." };
  redirect(`/app/${r.ws.slug}/leads/companies`);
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
  const { error } = await supabase.from("deals").delete().eq("workspace_id", r.ws.id).eq("id", String(fd.get("id") ?? ""));
  if (error) return { error: "We couldn't delete the deal." };
  redirect(`/app/${r.ws.slug}/leads/pipeline`);
}

/** Moves a deal to a stage (drag and drop, or the keyboard buttons). */
export async function moveDealStage(slug: string, id: string, stage: string): Promise<{ error?: string }> {
  if (!["lead", "qualified", "booked", "won", "lost"].includes(stage)) return { error: "Unknown stage." };
  const fd = new FormData();
  fd.set("slug", slug);
  const r = await editable(fd);
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.from("deals").update({ stage }).eq("workspace_id", r.ws.id).eq("id", id);
  if (error) return { error: "We couldn't move the deal." };
  refresh();
  return {};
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
