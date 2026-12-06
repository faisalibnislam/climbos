// Desktop twin of leads-enrich-actions.ts (docs/stage4-conversion.md, "Actions").
// Same names, arguments and answers as the server actions. Database writes go
// through the signed-in person's client (row-level security, as on the
// server). Work that reads other websites or runs long (enrichment,
// re-scoring every company, big imports) goes to the background job queue,
// which the engine's worker runs: the server's "worker on" path, always.
import { refresh } from "next/cache";
import { engineApi } from "@/desktop/data/engine";
import { guessMapping, mapCompanies, mapPeople, parseCsv, type ColumnMapping, type ImportKind } from "@climbos/leads/csv";
import { userMessage } from "@/lib/db-errors";
import { IMPORT_ATTESTATION, importParts, type LeadImportResult } from "@/lib/lead-import";
import { readCompanyFilters, sqlFilter } from "@/lib/leads-filters";
import { addContactsToList, addMatchingPeopleToList } from "@/lib/people-lists";
import { createClient, currentUser } from "@/lib/supabase/server";
import type { JobFormState } from "@/lib/use-job-form";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import type { BulkState, ImportState } from "./leads-enrich-actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The worker's bulk_enrich takes this many per job (apps/worker/src/tasks/bulk-enrich.ts). */
/**
 * No size cap in the Mac app (gap G15): the file never leaves this Mac. Big files go to the engine
 * in parts of PART_ROWS (import_leads() takes at most 5,000 rows at a time), as one leads_import job.
 */
const PART_ROWS = 5000;
/** Most rows one file can hold: far beyond any bought list, it only stops a runaway file. */
const MAX_IMPORT_ROWS = 2_000_000;
/** Files with more rows than this import in the background (leads_import). */
const WORKER_IMPORT_ROWS = 1000;
/** Most companies one "select all matching" action takes. */

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function editable(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can change leads." as const };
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

/** The ticked ids, or (all=1) every company the Companies filters in `query` match. */
function bulkTargets(fd: FormData): { ids: string[] | null; filter: Record<string, unknown> | null } {
  if (fd.get("all") !== "1") return { ids: [...new Set(fd.getAll("ids").map(String).filter((v) => UUID.test(v)))], filter: null };
  return { ids: null, filter: sqlFilter(new URLSearchParams(String(fd.get("query") ?? "").slice(0, 6000))) };
}

/** Re-scores every company on the worker (rescore_companies); the request id to follow, or null when it couldn't be queued. */
async function rescoreWorkspace(supabase: Supabase, workspaceId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("enqueue_job", { ws: workspaceId, kind: "rescore_companies", payload: {} });
  return !error && data ? String(data) : null;
}

export async function rescoreAll(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const requestId = await rescoreWorkspace(await createClient(), r.ws.id);
  if (!requestId) return { error: "We couldn't start re-scoring. Try again." };
  return { requestId, ok: "Re-scoring…" };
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
  // Leads › People, a person's page and Find: the people themselves go on a list of people (lib/people-lists.ts).
  // People's "Select all N matching": the page's search params; the server works out who matches.
  const peopleQuery = fd.get("people_query");
  if (typeof peopleQuery === "string") {
    const res = await addMatchingPeopleToList(supabase, r.ws.id, peopleQuery, name);
    if (res.ok) refresh();
    return res;
  }
  const people = String(fd.get("contact_ids") ?? "").split(",").filter((x) => UUID.test(x)).slice(0, 1000);
  if (people.length) {
    const res = await addContactsToList(supabase, r.ws.id, people, name);
    if (res.ok) refresh();
    return res;
  }
  const t = bulkTargets(fd);
  if (t.ids && !t.ids.length) return { error: "Tick the companies to add first." };
  const { data, error } = await supabase.rpc("add_companies_to_list", { ws: r.ws.id, list_name: name, ids: t.ids, f: t.filter });
  if (error) return { error: error.code === "23505" ? (/people/.test(error.message ?? "") ? "That name belongs to a list of people. Pick another name." : "That name belongs to a saved filter. Pick another name.") : "We couldn't add them to the list. Try again." };
  const row = ((data ?? []) as { added: number; total: number }[])[0];
  const added = Number(row?.added ?? 0);
  const total = Number(row?.total ?? 0);
  refresh();
  if (!total) return { error: "None of those companies are in this workspace any more." };
  const already = total - added;
  return { ok: `Added ${added.toLocaleString("en-GB")} to "${name}"${already ? `. ${already.toLocaleString("en-GB")} ${already === 1 ? "was" : "were"} in it already` : ""}.` };
}

/** Moves a list to the Trash (30 days, with Undo). Its companies stay. */
export async function deleteList(_: FormState, fd: FormData): Promise<FormState & { undo?: string }> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  if (!UUID.test(id)) return { error: "List not found." };
  // To the Trash for 30 days with its memberships (migration 20261226510000); `undo` is for the toast's Undo.
  const { data, error } = await (await createClient()).rpc("trash_put", { ws: r.ws.id, kind: "list", ids: [id] });
  if (error) return { error: "We couldn't delete the list. Try again." };
  refresh();
  const undo = ((data ?? []) as { item: string | null }[])[0]?.item ?? undefined;
  return { ok: "List moved to the Trash. Its companies stay.", undo };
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
  await (await createClient()).rpc("mark_company_signals_seen", { company: id });
  refresh();
}

// ---------- settings ----------

/** Platform keys are the engine's (the service role): it answers whether a BetterContact key is active. */
export async function paidLookupsAvailable(): Promise<boolean> {
  try {
    const r = await engineApi<{ available?: boolean }>("/__climbos/leads/paid-lookups");
    return r.available === true;
  } catch {
    return false;
  }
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
  if (error) return { error: /^Only /.test(error.message) ? "Only an Owner or Admin can change paid lookups." : "We couldn't save the settings." };
  // Autosave passes rescore=0: the page offers one "Re-score" once the targets are right, not one per keystroke.
  if (fd.get("rescore") === "0") return { ok: "Saved" };
  const queued = await rescoreWorkspace(supabase, r.ws.id);
  refresh();
  return { ok: queued ? "Saved. Scores update in the background in a minute or two." : "Saved. Re-score from the Companies page to update the scores." };
}

// ---------- CSV import ----------

export async function importCsv(_: ImportState, fd: FormData): Promise<ImportState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const kind = String(fd.get("kind")) as ImportKind;
  if (kind !== "companies" && kind !== "people") return { error: "Choose companies or people." };
  const text = String(fd.get("csv") ?? "");
  if (!text.trim()) return { error: "Choose a CSV file first." };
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
  // Owner of what the import adds (optional; the database checks they're on the team).
  const ownerIn = String(fd.get("owner") ?? "");
  const owner = UUID.test(ownerIn) ? ownerIn : null;
  // The wording stored is the app's own copy of what the page shows, never text from the form.
  const attestationText = attested ? IMPORT_ATTESTATION : null;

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

  // Big files go to the engine (leads_import), so the window isn't held on one long call: in parts of
  // PART_ROWS, each its own batch, run by one job that shows the parts as it goes (gap G15).
  if (payload.length > WORKER_IMPORT_ROWS) {
    const parts = importParts(payload, PART_ROWS);
    const ids: string[] = [];
    const removeParts = async () => {
      if (ids.length) await supabase.from("lead_import_batches").delete().in("id", ids);
    };
    for (const [i, part] of parts.entries()) {
      const { data: batch, error } = await supabase
        .from("lead_import_batches")
        .insert({
          workspace_id: r.ws.id,
          kind,
          contact_kind: contactKind,
          attested,
          attestation_text: attestationText,
          filename,
          mapping,
          data: part,
          // The rows skipped before the import, and the file's row count, are recorded once (with the first part).
          pre_skipped: i === 0 ? pre.slice(0, 200) : [],
          rows_total: i === 0 ? rows.length - 1 - (payload.length - part.length) : part.length,
          owner,
        })
        .select("id")
        .single();
      if (error || !batch) {
        await removeParts();
        return { error: userMessage(error, "We couldn't start the import.") };
      }
      ids.push(String(batch.id));
    }
    const job = parts.length === 1 ? { batch_id: ids[0] } : { batch_ids: ids };
    const { data: requestId, error: jobError } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "leads_import", payload: job });
    if (jobError || !requestId) {
      await removeParts();
      return { error: userMessage(jobError, "We couldn't start the import.") };
    }
    return { ok: `Importing ${payload.length.toLocaleString("en-GB")} rows in the background.`, requestId: String(requestId), skipped: pre.slice(0, 50) };
  }

  const { data, error } = await supabase.rpc("import_leads_with_owner", {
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
    owner,
  });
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
