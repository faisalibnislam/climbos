"use server";

// Bulk enrichment, saved lists, CSV import and lead settings.

import { refresh } from "next/cache";
import { guessMapping, hostOf, mapCompanies, mapPeople, parseCsv, politeMap, type ColumnMapping, type ImportKind } from "@climbos/leads";
import { workerEnabled } from "@/lib/jobs";
import { enrichCompanyInline, INLINE_ENRICH_MAX, rescoreCompanies } from "@/lib/leads-enrich";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import type { JobFormState } from "@/lib/use-job-form";
import { userMessage } from "@/lib/db-errors";
import { IMPORT_ATTESTATION, type LeadImportResult } from "@/lib/lead-import";
import { readCompanyFilters, sqlFilter } from "@/lib/leads-filters";
import { activePlatformProviders } from "@/lib/platform-cache";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The worker's bulk_enrich takes this many per job (apps/worker/src/tasks/bulk-enrich.ts). */
const BULK_MAX = 150;
/** Server actions accept about 1 MB; the import form checks this first. */
const MAX_CSV_CHARS = 950_000;
const MAX_IMPORT_ROWS = 5000;
/** With the worker on, files with more rows than this import in the background. */
const WORKER_IMPORT_ROWS = 1000;

async function editable(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Viewers can't change leads. Ask an owner or editor." as const };
  return { ws };
}

function domainOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const h = new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? h : null;
  } catch {
    return null;
  }
}

export type BulkState = { error?: string; ok?: string; requestId?: string; requestIds?: string[] } | undefined;

/** Most companies one "select all matching" action takes. */
const MATCHING_MAX = 5000;

/**
 * The companies a bulk action is for: the ticked ids, or (all=1) every company
 * the Companies filters in `query` match, resolved in the database the same
 * way the page lists them.
 */
async function bulkTargets(fd: FormData): Promise<{ ids: string[] | null; filter: Record<string, unknown> | null }> {
  if (fd.get("all") !== "1") return { ids: [...new Set(fd.getAll("ids").map(String).filter((v) => UUID.test(v)))], filter: null };
  return { ids: null, filter: sqlFilter(new URLSearchParams(String(fd.get("query") ?? "").slice(0, 6000))) };
}

export async function enrichSelected(_: BulkState, fd: FormData): Promise<BulkState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  const t = await bulkTargets(fd);
  let ids = t.ids ?? [];
  if (t.filter) {
    const { data, error } = await supabase.rpc("company_ids_matching", { ws: r.ws.id, f: t.filter, lim: MATCHING_MAX + 1 });
    if (error) return { error: "We couldn't find the matching companies. Try again." };
    ids = (data ?? []) as string[];
    if (ids.length > MATCHING_MAX) return { error: `Enrich up to ${MATCHING_MAX.toLocaleString("en-GB")} companies at a time. Add a filter to narrow them down.` };
  }
  if (!ids.length) return { error: "Tick the companies to enrich first." };
  if (workerEnabled()) {
    // The worker takes BULK_MAX per job; more run as a queue of jobs, one after another.
    const requestIds: string[] = [];
    for (let i = 0; i < ids.length; i += BULK_MAX) {
      const { data, error } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "bulk_enrich", payload: { company_ids: ids.slice(i, i + BULK_MAX) } });
      if (error || !data) {
        if (!requestIds.length) return { error: userMessage(error, "We couldn't start enrichment.") };
        break;
      }
      requestIds.push(String(data));
    }
    const queued = Math.min(ids.length, requestIds.length * BULK_MAX);
    const noun = `compan${queued === 1 ? "y" : "ies"}`;
    return {
      requestId: requestIds[0],
      requestIds,
      ok:
        queued < ids.length
          ? `Enriching ${queued.toLocaleString("en-GB")} of ${ids.length.toLocaleString("en-GB")} companies. Try the rest in an hour.`
          : `Enriching ${queued.toLocaleString("en-GB")} ${noun} in the background.`,
    };
  }
  if (ids.length > INLINE_ENRICH_MAX) {
    return { error: `Enrich up to ${INLINE_ENRICH_MAX} companies at a time.` };
  }
  const user = await currentUser();
  const { data: rows } = await supabase.from("companies").select("id, domain, website").eq("workspace_id", r.ws.id).in("id", ids);
  const results = await politeMap(rows ?? [], (c) => enrichCompanyInline(supabase, r.ws.id, c.id, user?.id ?? null, "bulk"), {
    concurrency: INLINE_ENRICH_MAX,
    keyOf: (c) => c.domain ?? (c.website ? hostOf(c.website) : c.id),
    gapMs: 2_000,
  });
  const done = results.filter((x) => x.ok && x.value.ok).length;
  const people = results.reduce((n, x) => n + (x.ok ? (x.value.summary?.people_added ?? 0) : 0), 0);
  refresh();
  return done === results.length
    ? { ok: `Enriched ${done} compan${done === 1 ? "y" : "ies"}; ${people} new people.` }
    : { ok: `Enriched ${done} of ${results.length}; the rest couldn't be read (see each company's history).` };
}

/**
 * Re-scores every company: on the worker when it runs (rescore_companies),
 * otherwise here. Returns true when it was handed to the worker.
 */
async function rescoreWorkspace(supabase: Awaited<ReturnType<typeof createClient>>, workspaceId: string): Promise<string | false> {
  if (workerEnabled()) {
    const { data, error } = await supabase.rpc("enqueue_job", { ws: workspaceId, kind: "rescore_companies", payload: {} });
    if (!error && data) return String(data);
  }
  await rescoreCompanies(supabase, workspaceId);
  return false;
}

export async function rescoreAll(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const requestId = await rescoreWorkspace(await createClient(), r.ws.id);
  if (requestId) return { requestId, ok: "Re-scoring…" };
  refresh();
  return { ok: "Scores updated." };
}

// ---------- lists ----------

export async function saveFilterList(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const name = String(fd.get("name") ?? "").trim().slice(0, 80);
  if (!name) return { error: "Give the list a name." };
  // The same reading of the filters as the Companies page, so the list keeps exactly what was on screen.
  const filters = readCompanyFilters(new URLSearchParams(String(fd.get("query") ?? "").slice(0, 6000)));
  if (!Object.keys(filters).length) return { error: "Pick some filters first. A saved list keeps them." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("lead_lists").insert({ workspace_id: r.ws.id, name, kind: "filter", filters }).select("id").single();
  if (error) return { error: error.code === "23505" ? "A list with that name already exists." : "We couldn't save the list." };
  refresh();
  return { ok: `Saved "${name}"`, link: `/app/${r.ws.slug}/leads/companies?list=${data.id}` };
}

export async function addSelectedToList(_: BulkState, fd: FormData): Promise<BulkState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const name = String(fd.get("list_name") ?? "").trim().slice(0, 80);
  if (!name) return { error: "Name the list to add them to." };
  const supabase = await createClient();
  const t = await bulkTargets(fd);
  if (t.ids && !t.ids.length) return { error: "Tick the companies to add first." };
  const { data, error } = await supabase.rpc("add_companies_to_list", { ws: r.ws.id, list_name: name, ids: t.ids, f: t.filter });
  if (error) return { error: error.code === "23505" ? "That name belongs to a saved filter. Pick another name." : "We couldn't add them to the list. Try again." };
  const row = ((data ?? []) as { added: number; total: number }[])[0];
  const added = Number(row?.added ?? 0);
  const total = Number(row?.total ?? 0);
  refresh();
  if (!total) return { error: "None of those companies are in this workspace any more." };
  const already = total - added;
  return { ok: `Added ${added.toLocaleString("en-GB")} to "${name}"${already ? `. ${already.toLocaleString("en-GB")} ${already === 1 ? "was" : "were"} in it already` : ""}.` };
}

/** Deletes a list. Its companies stay. */
export async function deleteList(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  if (!UUID.test(id)) return { error: "List not found." };
  const supabase = await createClient();
  const { error } = await supabase.from("lead_lists").delete().eq("id", id).eq("workspace_id", r.ws.id);
  if (error) return { error: "We couldn't delete the list. Try again." };
  refresh();
  return { ok: "List deleted. Its companies stay." };
}

/** Puts one company in a hand-picked list, or takes it out (the company page's list chips). */
export async function setCompanyInList(slug: string, companyId: string, listId: string, inList: boolean): Promise<{ error?: string }> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(companyId) || !UUID.test(listId)) return { error: "List not found." };
  const supabase = await createClient();
  const { data: list } = await supabase.from("lead_lists").select("id, kind").eq("workspace_id", r.ws.id).eq("id", listId).maybeSingle();
  if (!list || list.kind !== "static") return { error: "Only hand-picked lists can be changed here." };
  const { error } = inList
    ? await supabase.from("lead_list_members").upsert({ list_id: listId, company_id: companyId, workspace_id: r.ws.id }, { onConflict: "list_id,company_id", ignoreDuplicates: true })
    : await supabase.from("lead_list_members").delete().eq("workspace_id", r.ws.id).eq("list_id", listId).eq("company_id", companyId);
  if (error) return { error: inList ? "We couldn't add it to the list." : "We couldn't take it out of the list." };
  refresh();
  return {};
}

// ---------- signals ----------

/** Marks a company's signals as seen (for the whole workspace). */
export async function markSignalsSeen(fd: FormData): Promise<void> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return;
  const id = String(fd.get("id") ?? "");
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.rpc("mark_company_signals_seen", { company: id });
  refresh();
}

// ---------- settings ----------

/**
 * Whether paid contact lookups can run: the platform has an active BetterContact
 * key (only whether, never the key). Lead settings shows the paid options when it does.
 */
export async function paidLookupsAvailable(): Promise<boolean> {
  return (await activePlatformProviders()).includes("bettercontact");
}

const listField = (fd: FormData, name: string) =>
  String(fd.get(name) ?? "")
    .split(/[,\n]/)
    .map((s) => s.trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 30);

export async function saveLeadSettings(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const num = (k: string) => {
    const v = String(fd.get(k) ?? "").trim();
    if (!v) return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 100000 ? n : NaN;
  };
  const minPeople = num("min_people");
  const maxPeople = num("max_people");
  if (Number.isNaN(minPeople) || Number.isNaN(maxPeople)) return { error: "Team sizes must be whole numbers." };
  if (minPeople !== null && maxPeople !== null && minPeople > maxPeople) return { error: "The smallest team size is larger than the biggest." };
  const row: Record<string, unknown> = {
    workspace_id: r.ws.id,
    target_categories: listField(fd, "categories"),
    target_locations: listField(fd, "locations"),
    target_tech: listField(fd, "tech"),
    min_people: minPeople,
    max_people: maxPeople,
    updated_by: (await currentUser())?.id,
  };
  if (r.ws.role === "owner") {
    const cap = num("monthly_paid_cap_credits");
    if (Number.isNaN(cap)) return { error: "The monthly cap must be a whole number." };
    row.allow_paid_lookups = fd.get("allow_paid_lookups") === "on";
    row.monthly_paid_cap_credits = cap ?? 0;
    // Phone lookups are paid too, so they need paid lookups on.
    row.enrich_phone = row.allow_paid_lookups === true && fd.get("enrich_phone") === "on";
  }
  const supabase = await createClient();
  const { error } = await supabase.from("lead_settings").upsert(row, { onConflict: "workspace_id" });
  if (error) return { error: error.message.includes("Only owners") ? "Only owners can change paid lookups." : "We couldn't save the settings." };
  // Autosave passes rescore=0: the page offers one "Re-score" once the targets are right, not one per keystroke.
  if (fd.get("rescore") === "0") return { ok: "Saved" };
  const queued = await rescoreWorkspace(supabase, r.ws.id);
  refresh();
  return { ok: queued ? "Saved. Scores update in the background in a minute or two." : "Saved and re-scored" };
}

// ---------- CSV import ----------

export type ImportState =
  | {
      error?: string;
      ok?: string;
      added?: number;
      skipped?: { line: number; reason: string }[];
      withConsent?: number;
      /** People the file said agreed, imported with no consent because the box wasn't ticked. */
      consentDropped?: number;
      /** People with a personal email address, saved as consumers. */
      freeMailConsumers?: number;
      requestId?: string;
    }
  | undefined;

export async function importCsv(_: ImportState, fd: FormData): Promise<ImportState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const kind = String(fd.get("kind")) as ImportKind;
  if (kind !== "companies" && kind !== "people") return { error: "Choose companies or people." };
  const text = String(fd.get("csv") ?? "");
  if (!text.trim()) return { error: "Choose a CSV file first." };
  if (text.length > MAX_CSV_CHARS) return { error: "That file is too big. Split it into files under 900 KB." };
  const filename = String(fd.get("filename") ?? "").slice(0, 200) || null;
  const rows = parseCsv(text, MAX_IMPORT_ROWS);
  if (rows.length < 2) return { error: "The file needs a header row and at least one row." };
  let mapping: ColumnMapping;
  try {
    const raw = JSON.parse(String(fd.get("mapping") ?? "{}")) as Record<string, string>;
    mapping = Object.fromEntries(Object.entries(raw).filter(([k, v]) => /^\d+$/.test(k) && typeof v === "string" && v));
  } catch {
    mapping = guessMapping(rows[0]!, kind);
  }
  const contactKind = String(fd.get("contact_kind") ?? "business") === "consumer" ? "consumer" : "business";
  const attested = ["on", "true", "1"].includes(String(fd.get("attested") ?? ""));
  // The wording stored is the server's own copy of what the page shows, never text from the browser.
  const attestationText = attested ? IMPORT_ATTESTATION : null;

  // Mapping and row checks happen here; the database adds everything in one call
  // (import_leads), matching each person's company once by domain or name.
  let pre: { line: number; reason: string }[];
  let payload: Record<string, unknown>[];
  if (kind === "companies") {
    const mapped = mapCompanies(rows, mapping);
    pre = mapped.skipped;
    payload = mapped.rows.map((c) => ({
      ...c,
      website: c.website ? (c.website.startsWith("http") ? c.website : `https://${c.website}`) : null,
      domain: domainOf(c.domain ?? c.website),
    }));
  } else {
    const mapped = mapPeople(rows, mapping);
    pre = mapped.skipped;
    payload = mapped.rows.map((p) => ({
      full_name: p.full_name,
      email: p.email,
      phone: p.phone,
      role: p.role,
      linkedin_url: p.linkedin && /^https:\/\/www\.linkedin\.com\/in\//.test(p.linkedin) ? p.linkedin : null,
      company: p.company,
      company_domain: domainOf(p.company_website ?? (p.email ? p.email.split("@")[1]! : null)),
      // Consent only when the file states it; otherwise 'none'. The database records where it came from.
      consent: p.consent,
      consent_source: p.consent_source,
    }));
  }
  const supabase = await createClient();
  const args = {
    ws: r.ws.id,
    kind,
    rows: payload,
    contact_kind: contactKind,
    attested,
    filename,
    mapping,
    rows_total: rows.length - 1,
    pre_skipped: pre.slice(0, 200),
    attestation_text: attestationText,
  };

  // Big files go to the worker when it runs, so the page isn't held open.
  if (workerEnabled() && payload.length > WORKER_IMPORT_ROWS) {
    const { data: batch, error } = await supabase
      .from("lead_import_batches")
      .insert({ workspace_id: r.ws.id, kind, contact_kind: contactKind, attested, attestation_text: attestationText, filename, mapping, data: payload, pre_skipped: pre.slice(0, 200), rows_total: rows.length - 1 })
      .select("id")
      .single();
    if (error || !batch) return { error: userMessage(error, "We couldn't start the import.") };
    const { data: requestId, error: jobError } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "leads_import", payload: { batch_id: batch.id } });
    if (jobError || !requestId) {
      await supabase.from("lead_import_batches").delete().eq("id", batch.id);
      return { error: userMessage(jobError, "We couldn't start the import.") };
    }
    return { ok: `Importing ${payload.length.toLocaleString("en-GB")} rows in the background.`, requestId: String(requestId), skipped: pre.slice(0, 50) };
  }

  const { data, error } = await supabase.rpc("import_leads", args);
  if (error || !data) return { error: userMessage(error, "We couldn't import the file. Please try again.") };
  const result = data as LeadImportResult;
  const skipped = [...pre, ...result.skipped];
  const added = result.added;
  refresh();
  return {
    ok: `Imported ${added} ${kind === "companies" ? "compan" + (added === 1 ? "y" : "ies") : added === 1 ? "person" : "people"}.`,
    added,
    skipped: skipped.slice(0, 50),
    withConsent: result.with_consent,
    consentDropped: result.consent_dropped,
    freeMailConsumers: result.free_mail_consumers,
  };
}
