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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

export type BulkState = { error?: string; ok?: string; requestId?: string } | undefined;

export async function enrichSelected(_: BulkState, fd: FormData): Promise<BulkState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const ids = [...new Set(fd.getAll("ids").map(String).filter((v) => UUID.test(v)))];
  if (!ids.length) return { error: "Tick the companies to enrich first." };
  const supabase = await createClient();
  if (workerEnabled()) {
    if (ids.length > BULK_MAX) return { error: `Pick at most ${BULK_MAX} companies at a time.` };
    const { data, error } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "bulk_enrich", payload: { company_ids: ids } });
    if (error || !data) return { error: userMessage(error, "We couldn't start enrichment.") };
    return { requestId: String(data), ok: `Enriching ${ids.length} compan${ids.length === 1 ? "y" : "ies"} in the background.` };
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

const FILTER_KEYS = ["q", "category", "city", "min_score", "has_email", "enriched"] as const;

export async function saveFilterList(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const name = String(fd.get("name") ?? "").trim().slice(0, 80);
  if (!name) return { error: "Give the list a name." };
  const filters: Record<string, string> = {};
  for (const k of FILTER_KEYS) {
    const v = String(fd.get(k) ?? "").trim().slice(0, 100);
    if (v) filters[k] = v;
  }
  const supabase = await createClient();
  const { error } = await supabase.from("lead_lists").insert({ workspace_id: r.ws.id, name, kind: "filter", filters });
  if (error) return { error: error.code === "23505" ? "A list with that name already exists." : "We couldn't save the list." };
  refresh();
  return { ok: "Saved" };
}

export async function addSelectedToList(_: BulkState, fd: FormData): Promise<BulkState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const ids = [...new Set(fd.getAll("ids").map(String).filter((v) => UUID.test(v)))];
  const name = String(fd.get("list_name") ?? "").trim().slice(0, 80);
  if (!ids.length) return { error: "Tick the companies to add first." };
  if (!name) return { error: "Name the list to add them to." };
  const supabase = await createClient();
  let { data: list } = await supabase.from("lead_lists").select("id, kind").eq("workspace_id", r.ws.id).eq("name", name).maybeSingle();
  if (list && list.kind !== "static") return { error: "That name belongs to a saved filter. Pick another name." };
  if (!list) {
    ({ data: list } = await supabase.from("lead_lists").insert({ workspace_id: r.ws.id, name, kind: "static" }).select("id, kind").single());
  }
  if (!list) return { error: "We couldn't create the list." };
  await supabase.from("lead_list_members").upsert(
    ids.map((company_id) => ({ list_id: list.id, company_id, workspace_id: r.ws.id })),
    { onConflict: "list_id,company_id", ignoreDuplicates: true },
  );
  refresh();
  return { ok: `Added ${ids.length} to "${name}".` };
}

export async function deleteList(fd: FormData): Promise<void> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return;
  const supabase = await createClient();
  await supabase.from("lead_lists").delete().eq("id", String(fd.get("id") ?? "")).eq("workspace_id", r.ws.id);
  refresh();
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
  }
  const supabase = await createClient();
  const { error } = await supabase.from("lead_settings").upsert(row, { onConflict: "workspace_id" });
  if (error) return { error: error.message.includes("Only owners") ? "Only owners can change paid lookups." : "We couldn't save the settings." };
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
