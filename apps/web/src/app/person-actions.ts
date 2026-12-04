"use server";

// A person, by hand (docs/audit-basics-2026-12.md items 1, 2 and 14): autosaved field edits, notes, the Never
// contact switch and Add person. The database does the real checks (update_person, set_person_never_contact,
// find_people in migration 20261226200000_person_basics, plus row-level security); these actions tidy the input
// with the same rules as the page (lib/person-fields) and refresh every view of the person after a change.

import { refresh } from "next/cache";
import { normaliseLinkedIn } from "@climbos/leads/directory";
import { splitName } from "@climbos/leads";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { userMessage } from "@/lib/db-errors";
import { PERSON_EDIT_COLUMNS, checkPersonField, cleanEmail, toEditablePerson, validEmail, PERSON_FIELDS, type ContactState, type EditablePerson, type PersonField } from "@/lib/person-fields";
import type { FormState } from "./actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function editable(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can change leads." as const };
  return { ws };
}

export type SaveFieldResult = { ok: true } | { ok?: false; error: string; existing?: { id: string } };

/** Saves one field of a person (the Edit sheet's autosave). A hand edit is marked as manual and wins over enrichment. */
export async function savePersonField(slug: string, id: string, field: PersonField, value: unknown): Promise<SaveFieldResult> {
  if (!UUID.test(id) || !PERSON_FIELDS.includes(field)) return { error: "Person not found." };
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const checked = checkPersonField(field, value, normaliseLinkedIn);
  if (!checked.ok) return { error: checked.error };
  const patch: Record<string, unknown> = { [field]: checked.value };
  // The first and last name follow the full name (merge fields like {{first_name}} use them).
  if (field === "full_name") {
    const parts = typeof checked.value === "string" ? splitName(checked.value) : null;
    patch.first_name = parts?.first ?? null;
    patch.last_name = parts?.last ?? null;
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_person", { person: id, patch });
  if (error) {
    if (error.code === "23505") {
      const other = (error as { details?: string }).details;
      return { error: error.message && error.message.length < 240 ? error.message : "Someone else already has that email.", existing: other && UUID.test(other) ? { id: other } : undefined };
    }
    if (error.code === "23514") return { error: field === "linkedin_url" ? "LinkedIn links look like https://www.linkedin.com/in/name." : "That value can't be saved." };
    return { error: userMessage(error, "Couldn't save") };
  }
  refresh();
  return { ok: true };
}

export type CompanyOption = { value: string; label: string; hint?: string };

/** Companies for the Edit sheet's company picker, by name or domain. */
export async function findCompanies(slug: string, q: string): Promise<CompanyOption[]> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return [];
  const supabase = await createClient();
  const term = q.replace(/[%_*,()"\\]/g, " ").trim().slice(0, 80);
  let query = supabase.from("companies").select("id, name, domain").eq("workspace_id", ws.id).order("name").limit(20);
  if (term) query = query.or(`name.ilike."*${term}*",domain.ilike."*${term}*"`);
  const { data } = await query;
  return ((data ?? []) as { id: string; name: string; domain: string | null }[]).map((c) => ({ value: c.id, label: c.name, hint: c.domain ?? undefined }));
}

/** A person as the Edit sheet needs them (opened from the People row menu, which only has part of the row). */
export async function personForEdit(slug: string, id: string): Promise<EditablePerson | { error: string }> {
  if (!UUID.test(id)) return { error: "Person not found." };
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("contacts").select(PERSON_EDIT_COLUMNS).eq("workspace_id", ws.id).eq("id", id).maybeSingle();
  if (error) return { error: "Couldn't load the person. Try again." };
  if (!data) return { error: "Person not found." };
  return toEditablePerson(data as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Notes (activities of kind 'note'), on a person or a company.

export type NoteResult = { ok: true; undo?: string } | { error: string };

export async function addNote(slug: string, on: { contactId?: string; companyId?: string }, text: string): Promise<NoteResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const note = text.trim();
  if (!note) return { error: "Write a note first." };
  if (note.length > 2000) return { error: "Keep notes under 2,000 characters." };
  const user = await currentUser();
  if (!user) return { error: "Please sign in again." };
  const supabase = await createClient();
  let contactId: string | null = null;
  let companyId: string | null = null;
  if (on.contactId) {
    if (!UUID.test(on.contactId)) return { error: "Person not found." };
    const { data } = await supabase.from("contacts").select("id, company_id").eq("workspace_id", r.ws.id).eq("id", on.contactId).maybeSingle();
    if (!data) return { error: "Person not found." };
    contactId = data.id as string;
    // A person's note also shows on their company's history.
    companyId = (data.company_id as string | null) ?? null;
  } else if (on.companyId) {
    if (!UUID.test(on.companyId)) return { error: "Company not found." };
    const { data } = await supabase.from("companies").select("id").eq("workspace_id", r.ws.id).eq("id", on.companyId).maybeSingle();
    if (!data) return { error: "Company not found." };
    companyId = data.id as string;
  } else return { error: "Nothing to add the note to." };
  const { error } = await supabase.from("activities").insert({ workspace_id: r.ws.id, contact_id: contactId, company_id: companyId, kind: "note", title: note, actor_id: user.id });
  if (error) return { error: "The note wasn't saved. Please try again." };
  refresh();
  return { ok: true };
}

/** Changes a note's text. Row-level security lets only its author, or an Owner or Admin, do it. */
export async function editNote(slug: string, id: number, text: string): Promise<NoteResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const note = text.trim();
  if (!note) return { error: "A note can't be empty. Delete it instead." };
  if (note.length > 2000) return { error: "Keep notes under 2,000 characters." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("activities").update({ title: note, edited_at: new Date().toISOString() }).eq("workspace_id", r.ws.id).eq("id", id).eq("kind", "note").select("id");
  if (error) return { error: "Couldn't save the note. Try again." };
  if (!data?.length) return { error: "Only the person who wrote a note, or an Owner or Admin, can change it." };
  refresh();
  return { ok: true };
}

export async function deleteNote(slug: string, id: number): Promise<NoteResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const supabase = await createClient();
  if (!Number.isSafeInteger(Number(id))) return { error: "Note not found." };
  // To the Trash for 30 days (migration 20261226510000): its author, or an Owner or Admin. `undo` is for the toast.
  const { data, error } = await supabase.rpc("trash_put", { ws: r.ws.id, kind: "note", ids: [String(id)] });
  if (error) return { error: "Couldn't delete the note. Try again." };
  const item = ((data ?? []) as { item: string | null }[])[0]?.item;
  if (!item) return { error: "Only the person who wrote a note, or an Owner or Admin, can delete it." };
  refresh();
  return { ok: true, undo: item };
}

// ---------------------------------------------------------------------------
// Never contact.

/**
 * Puts all the person's addresses on the do-not-contact list, or takes off the ones this switch added (the same
 * list the leads `suppress` action writes to; an unsubscribe, complaint or erasure is never removed here).
 */
export async function setNeverContact(slug: string, id: string, never: boolean): Promise<{ ok: true; state: ContactState } | { error: string }> {
  if (!UUID.test(id)) return { error: "Person not found." };
  const r = await editable(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_person_never_contact", { person: id, never });
  if (error) return { error: userMessage(error, "Couldn't change it. Try again.") };
  refresh();
  return { ok: true, state: data as ContactState };
}

// ---------------------------------------------------------------------------
// Add person.

export type AddPersonState = (FormState & { duplicates?: { id: string; name: string; matched_on: "email" | "linkedin" }[] }) | undefined;

/**
 * Adds a person, with or without a company. Unless "add anyway" is ticked, someone already in the workspace with
 * one of the addresses or the LinkedIn profile is offered instead (and the main email can never be in twice).
 */
export async function createPerson(_: AddPersonState, fd: FormData): Promise<AddPersonState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const field = (f: PersonField) => checkPersonField(f, String(fd.get(f) ?? ""), normaliseLinkedIn);
  const name = field("full_name");
  const email = field("email");
  const role = field("role");
  const phone = field("phone");
  const linkedin = field("linkedin_url");
  const location = field("location");
  const companyId = field("company_id");
  for (const c of [name, email, role, phone, linkedin, location, companyId]) if (!c.ok) return { error: c.error };
  const v = (c: typeof name) => (c.ok ? (c.value as string | null) : null);
  const others = String(fd.get("other_emails") ?? "")
    .split(/[\s,;]+/)
    .map(cleanEmail)
    .filter(Boolean);
  const bad = others.find((e) => !validEmail(e));
  if (bad) return { error: `"${bad.slice(0, 80)}" doesn't look like an email.` };
  if (!v(name) && !v(email)) return { error: "Enter a name or an email." };

  const supabase = await createClient();
  const emails = [v(email), ...others].filter((e): e is string => !!e);
  if (fd.get("add_anyway") !== "on" && (emails.length || v(linkedin))) {
    const { data, error } = await supabase.rpc("find_people", { ws: r.ws.id, emails, linkedin: v(linkedin) });
    if (error) return { error: "Couldn't check for duplicates. Try again." };
    const found = (data ?? []) as { id: string; full_name: string | null; email: string | null; matched_on: "email" | "linkedin" }[];
    if (found.length) {
      return {
        error: found.length === 1 ? "This person may already be in your leads." : "These people may already be in your leads.",
        duplicates: found.map((p) => ({ id: p.id, name: p.full_name || p.email || "Unnamed", matched_on: p.matched_on })),
      };
    }
  }
  if (v(companyId)) {
    const { data } = await supabase.from("companies").select("id").eq("workspace_id", r.ws.id).eq("id", v(companyId)!).maybeSingle();
    if (!data) return { error: "Company not found." };
  }
  const user = await currentUser();
  const parts = v(name) ? splitName(v(name)!) : null;
  const manual = { source: "workspace", manual: true, by: user?.id ?? null, at: new Date().toISOString() };
  const filled = { full_name: v(name), role: v(role), email: v(email), phone: v(phone), linkedin_url: v(linkedin), company_id: v(companyId), location: v(location) };
  const { data, error } = await supabase
    .from("contacts")
    .insert({
      workspace_id: r.ws.id,
      ...filled,
      first_name: parts?.first ?? null,
      last_name: parts?.last ?? null,
      other_emails: others.filter((e) => e !== v(email)),
      email_status: v(email) ? "unverified" : null,
      // Everything typed here is the team's own (a later enrichment or the Directory doesn't overwrite it).
      enrichment: Object.fromEntries(Object.entries(filled).filter(([, x]) => x).map(([k]) => [k, manual])),
      source: { kind: "manual" },
      created_by: user?.id,
      // Added by hand: the person who added them owns them (imports and automation leave it empty).
      assignee: user?.id ?? null,
    })
    .select("id")
    .single();
  if (error) return { error: error.code === "23505" ? "Someone with that email is already in your leads." : "We couldn't add the person." };
  refresh();
  return { ok: `Added ${v(name) || v(email)}`, link: `/app/${r.ws.slug}/leads/contacts/${data.id}` };
}
