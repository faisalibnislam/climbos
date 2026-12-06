// The assistant's tools: each wraps an existing server action, RPC or engine
// endpoint (lib/assistant/registry.ts explains the rules). They run in the
// window as the signed-in person; in the Mac app the actions are their
// desktop twins, on the web the server actions, so the checks are the same as
// pressing the buttons. Nothing here decides who may do what: the actions and
// the database do, and the registry refuses tools above the person's role
// first.
//
// When a feature lands, its tool is one more entry in TOOLS. Smart search
// (@climbos/leads/search) reads plain language for smart_search,
// search_directory and search_leads (lib/assistant/smart.ts). Planned:
// business profile v2
// (feat/profile-relevance) adds its fields to update_business_field; local AI
// clean-up and profile suggestions (feat/local-ai, feat/ai-profiles) become
// read tools the cloud chat calls so the heavy work stays on the Mac.

import { findPlaces, isNewInRole, loadPlaces, placeByName, placeLabel, roleSinceText, TIME_IN_ROLE_PRESETS, toKm } from "@climbos/leads/directory-fields";
import { z } from "zod";
import { addFromDirectory } from "@/app/directory-actions";
import { addSelectedToList, deleteList, saveFilterList, saveLeadSettings, setCompanyInList } from "@/app/leads-enrich-actions";
import { mergeDuplicates, undoMerge } from "@/app/duplicates-actions";
import { startManualRun } from "@/app/manual-run-actions";
import { saveDraft, sendReply } from "@/app/outreach-inbox-actions";
import { createCampaignDraft, requestCampaignApproval, saveSteps } from "@/app/outreach-campaign-actions";
import { saveBusinessField, type BusinessField } from "@/app/actions";
import { saveMonitoringRules } from "@/app/intel-actions";
import { saveSetting } from "@/app/admin-actions";
import { setMyAlertPrefs } from "@/app/user-settings-actions";
import { askAdvisor } from "@/app/advisor-actions";
import { createDirectoryClient, searchBody, type DirectorySearchFilters } from "@/lib/directory-search";
import { sqlFilter } from "@/lib/leads-filters";
import type { AlertPrefs } from "@/lib/user-settings";
import { DATA_SOURCES } from "@/lib/data-sources";
import { canUndo, MERGE_LOG_COLUMNS, UNDO_DAYS, UNDO_NOTE, undoPreview, type WorkspaceMerge } from "@/lib/merge-log";
import { cleanAlertRules, alertRulesToStore, cleanMonitor, ALERT_TYPES, ALERT_LEVELS } from "@climbos/leads/intel";
import { defineTool, type AssistantTool, type ToolCtx, type ToolOutcome } from "./registry";
import { describeReading, directoryFiltersFor, linkFor, pageIdOf, paramsFor, readQuery, SMART_PAGES } from "./smart";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "an id");

function form(fields: Record<string, string | string[] | number | boolean | null | undefined>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) for (const x of v) fd.append(k, x);
    else fd.set(k, typeof v === "boolean" ? (v ? "on" : "") : String(v));
  }
  return fd;
}

/** A FormState-style answer as a tool outcome. */
function fromState(s: { error?: string; ok?: string | true } | undefined | null, done: string, extra: Partial<Extract<ToolOutcome, { ok: true }>> = {}): ToolOutcome {
  if (s && "error" in s && s.error) return { ok: false, error: s.error };
  return { ok: true, summary: typeof s?.ok === "string" && s.ok.length > 3 && !/^[0-9a-f-]{36}$/.test(s.ok) ? `${done} ${s.ok}`.trim() : done, ...extra };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

type JobRow = { status: string; result: unknown; error: string | null; progress?: { stage?: string; detail?: string; percent?: number } | null };

/** Follows a job request (job_requests, row-level security) until it ends, showing its progress. Gives back control after `maxMs`. */
async function followJob(ctx: ToolCtx, id: string, label: string, maxMs = 90_000): Promise<{ state: "done"; result: unknown } | { state: "failed"; error: string } | { state: "running" }> {
  const started = Date.now();
  let quietSince = Date.now();
  let lastStage = "";
  while (Date.now() - started < maxMs) {
    if (ctx.signal?.aborted) return { state: "running" };
    const { data } = await ctx.supabase.from("job_requests").select("status, result, error, progress").eq("id", id).maybeSingle();
    const row = data as JobRow | null;
    if (row?.status === "done") return { state: "done", result: row.result };
    if (row?.status === "failed" || row?.status === "cancelled") return { state: "failed", error: row.error ?? "It stopped before it finished." };
    const stage = row?.progress?.stage ?? (row?.status === "queued" ? "Waiting to start" : "Working");
    if (stage !== lastStage) {
      lastStage = stage;
      quietSince = Date.now();
    }
    const quiet = Date.now() - quietSince;
    ctx.progress({
      label,
      detail: row?.progress?.detail ? `${stage}: ${row.progress.detail}` : stage,
      percent: typeof row?.progress?.percent === "number" ? row.progress.percent : null,
      slow: row?.status === "queued" && quiet > 10_000 ? "The background worker hasn't picked this up yet." : quiet > 20_000 ? `"${stage}" is taking a while.` : null,
    });
    await new Promise((r) => setTimeout(r, 700));
  }
  refreshWhenDone(ctx, async () => {
    const { data } = await ctx.supabase.from("job_requests").select("status").eq("id", id).maybeSingle();
    return !["queued", "running"].includes((data as { status?: string } | null)?.status ?? "done");
  });
  return { state: "running" };
}

/**
 * A job handed back while still running ("… in the background. The page updates when it's done."): keeps checking
 * it quietly (every 3 s, up to an hour) and reloads the open views when it ends.
 */
function refreshWhenDone(ctx: ToolCtx, ended: () => Promise<boolean>, everyMs = 3000, maxMs = 3_600_000): void {
  if (!ctx.refresh) return;
  const started = Date.now();
  const tick = async () => {
    const done = await ended().catch(() => false);
    if (done) return ctx.refresh?.();
    if (Date.now() - started < maxMs) setTimeout(() => void tick(), everyMs);
  };
  setTimeout(() => void tick(), everyMs);
}

// ---------------------------------------------------------------------------
// Find and organise leads
// ---------------------------------------------------------------------------

const smartSearch = defineTool({
  name: "smart_search",
  description:
    "Read a plain-language search (\"marketing heads at dental clinics in Texas\", \"hot companies using Shopify\", \"funding signals this month\") into a page's filter chips, exactly as the page's own search box reads it, and open that page with them. Pages: find (the Directory), companies, people, lists, signals, intent, opportunities, tenders; defaults to the page on screen, else find. Returns the chips, the words left as keywords and any questions with their choices.",
  input: z.object({ query: z.string().min(2).max(300), page: z.enum(SMART_PAGES).optional(), open: z.boolean().default(true) }),
  role: "member",
  confirm: "none",
  kind: "read",
  async run(i, ctx) {
    const page = i.page ?? pageIdOf(ctx.page) ?? "find";
    const r = await readQuery(ctx, page, i.query);
    const href = linkFor(ctx.slug, page, r);
    if (i.open) ctx.navigate(href);
    const d = describeReading(r);
    const read = d.chips.map((c) => `${c.filter}: ${c.values.join(", ")}`).join("; ");
    return { ok: true, summary: `${i.open ? "Opened" : "Read"} ${page === "find" ? "Find" : page} with ${read || "keywords only"}${d.keywords ? ` (keywords "${d.keywords}")` : ""}.`, data: { page, ...d }, link: { href, label: "Open the search" } };
  },
});

const searchDirectory = defineTool({
  name: "search_directory",
  description:
    "Search the climbOS Directory of people and their companies (for finding new leads). Prefer `query`, plain language read by smart search exactly as Find's search box reads it (\"heads of marketing at dental clinics in Austin with an email\", \"CTOs who started this year\", \"VPs of sales within 50 miles of Austin\"); the explicit filters are added on top. time_in_role: started in the last 3m, 6m or 12m, 1-3y or 3y+ in role, or started_from/started_to (YYYY-MM-DD; a year-only start counts from 1 January). near: a city from the offline place list with within (default 50) and unit (km or mi). Returns people with ids (numbers) to add to leads or lists, each with when they started in their role, and how the query was read.",
  input: z.object({
    query: z.string().max(300).optional(),
    keywords: z.string().max(200).optional(),
    titles: z.array(z.string().max(80)).max(10).optional(),
    seniority: z.array(z.string().max(40)).max(8).optional(),
    departments: z.array(z.string().max(40)).max(8).optional(),
    countries: z.array(z.string().max(60)).max(10).optional(),
    states: z.array(z.string().max(60)).max(10).optional(),
    cities: z.array(z.string().max(60)).max(10).optional(),
    industries: z.array(z.string().max(80)).max(10).optional(),
    companies: z.array(z.string().max(120)).max(10).optional(),
    min_employees: z.number().int().min(0).optional(),
    max_employees: z.number().int().min(0).optional(),
    technologies: z.array(z.string().max(60)).max(10).optional(),
    has_email: z.boolean().optional(),
    time_in_role: z.enum(TIME_IN_ROLE_PRESETS).optional(),
    started_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    started_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    near: z.string().max(80).optional(),
    within: z.number().min(1).max(500).optional(),
    unit: z.enum(["km", "mi"]).optional(),
    limit: z.number().int().min(1).max(50).default(15),
  }),
  role: "member",
  confirm: "none",
  kind: "read",
  async run(i, ctx) {
    // A place by name from the offline place list (no geocoding calls), loaded the first time it's needed.
    if (i.near) await loadPlaces();
    const place = i.near ? placeByName(i.near) ?? findPlaces(i.near, 1)[0] ?? null : null;
    if (i.near && !place) return { ok: false, error: `"${i.near}" isn't in the place list. Try a nearby large city.` };
    const unit = i.unit ?? "km";
    const near = place ? { lat: place.lat, lng: place.lng, km: Math.round(toKm(i.within ?? (unit === "mi" ? 30 : 50), unit) * 10) / 10, label: placeLabel(place), unit } : null;
    const explicit: DirectorySearchFilters = {
      ...(i.keywords ? { keywords: i.keywords } : {}),
      person: {
        ...(i.titles?.length ? { titles: { include: i.titles } } : {}),
        ...(i.seniority?.length ? { seniority: i.seniority } : {}),
        ...(i.departments?.length ? { department: i.departments } : {}),
        ...(i.countries?.length ? { countries: i.countries } : {}),
        ...(i.states?.length ? { states: i.states } : {}),
        ...(i.cities?.length ? { cities: i.cities } : {}),
        ...(i.has_email ? { hasEmail: true } : {}),
        ...(i.time_in_role ? { timeInRole: { preset: i.time_in_role } } : i.started_from || i.started_to ? { timeInRole: { ...(i.started_from ? { from: i.started_from } : {}), ...(i.started_to ? { to: i.started_to } : {}) } } : {}),
        ...(near ? { near } : {}),
      },
      company: {
        ...(i.industries?.length ? { industries: { include: i.industries } } : {}),
        ...(i.companies?.length ? { names: { include: i.companies } } : {}),
        ...(i.min_employees !== undefined || i.max_employees !== undefined ? { employees: { ...(i.min_employees !== undefined ? { min: i.min_employees } : {}), ...(i.max_employees !== undefined ? { max: i.max_employees } : {}) } } : {}),
        ...(i.technologies?.length ? { technologies: i.technologies } : {}),
      },
    };
    // Smart search reads the plain words into Find's own filters (the same chips the page would show).
    const reading = i.query?.trim() ? await readQuery(ctx, "find", i.query) : null;
    const read = reading ? directoryFiltersFor(reading, explicit) : explicit;
    // The reading's leftover words replace the keywords; explicit keywords are kept beside them.
    const filters = reading && i.keywords ? { ...read, keywords: [read.keywords, i.keywords].filter(Boolean).join(" ") } : read;
    const r = await createDirectoryClient(ctx.supabase).search(searchBody(ctx.workspaceId, filters, { limit: i.limit }), ctx.signal);
    const people = r.people.map((p) => {
      const x = p as unknown as Record<string, unknown> & { company?: Record<string, unknown> | null };
      return { id: x.id, name: x.name ?? x.full_name, title: x.title ?? x.job_title, email: x.email ?? x.email_masked ?? null, has_phone: Boolean(x.phone ?? x.has_phone), location: [x.city, x.state, x.country].filter(Boolean).join(", ") || null, in_role: roleSinceText(x.job_start_date as string | null) ?? null, company: x.company ? { name: x.company.name, domain: x.company.domain, industry: x.company.industry, employees: x.company.employees } : null, in_leads: Boolean(x.contact_id ?? x.added) };
    });
    return {
      ok: true,
      summary: `${plural(r.total, "person", "people")}${r.totalIsEstimate ? " (about)" : ""} match; showing ${people.length}.`,
      data: { total: r.total, people, ...(reading ? { read_as: describeReading(reading) } : {}) },
      ...(reading ? { link: { href: linkFor(ctx.slug, "find", reading), label: "Open in Find" } } : {}),
    };
  },
});

const searchLeads = defineTool({
  name: "search_leads",
  description:
    "Search this workspace's companies (its leads). Prefer `query`, plain language read by smart search exactly as the Companies search box reads it (\"hot dental clinics in Austin using Shopify with an email\"). Explicit filters go on top: q (name or domain words), category, city, min_score (0-100), intent (cold|warm|hot), enriched (yes|no), has_email (yes), signal (a signal category), list (a list id). Sort by score, intent, priority or new. Returns ids (uuids) for other tools.",
  input: z.object({
    query: z.string().max(300).optional(),
    q: z.string().max(120).optional(),
    category: z.string().max(80).optional(),
    city: z.string().max(80).optional(),
    min_score: z.number().int().min(0).max(100).optional(),
    intent: z.enum(["cold", "warm", "hot"]).optional(),
    enriched: z.enum(["yes", "no"]).optional(),
    has_email: z.enum(["yes"]).optional(),
    signal: z.string().max(60).optional(),
    list: uuid.optional(),
    sort: z.enum(["score", "intent", "priority", "new"]).default("score"),
    limit: z.number().int().min(1).max(100).default(20),
  }),
  role: "member",
  confirm: "none",
  kind: "read",
  async run(i, ctx) {
    const reading = i.query?.trim() ? await readQuery(ctx, "companies", i.query) : null;
    let sp = reading ? paramsFor("companies", reading) : new URLSearchParams();
    for (const k of ["q", "category", "city", "intent", "enriched", "has_email", "signal", "list"] as const) if (i[k]) sp.set(k, String(i[k]));
    if (i.min_score !== undefined) sp.set("min_score", String(i.min_score));
    sp = new URLSearchParams(sp);
    const { data, error } = await ctx.supabase.rpc("company_search", { ws: ctx.workspaceId, f: sqlFilter(sp), sort: i.sort, after: null, lim: i.limit });
    if (error) return { ok: false, error: "The leads search didn't work. Try fewer filters." };
    const rows = ((data ?? []) as Record<string, unknown>[]).map((r) => ({ id: r.id, name: r.name, domain: r.domain, category: r.category, city: r.city, score: r.score, intent: r.intent_band ?? r.band ?? null, people: r.people, enriched: r.enriched_at ? true : undefined }));
    const total = Number((data as { total?: number }[] | null)?.[0]?.total ?? rows.length);
    return {
      ok: true,
      summary: `${plural(total, "company", "companies")} match; showing ${rows.length}.`,
      data: { total, companies: rows, ...(reading ? { read_as: describeReading(reading) } : {}) },
      ...(reading ? { link: { href: `/app/${ctx.slug}/leads/companies?${sp.toString()}`, label: "Open in Companies" } } : {}),
    };
  },
});

const addToLeads = defineTool({
  name: "add_to_leads",
  description: "Add Directory people (their numeric ids from search_directory) to this workspace's leads, with their companies. At most 100 at a time.",
  input: z.object({ person_ids: z.array(z.number().int().positive()).min(1).max(100) }),
  role: "member",
  confirm: "none",
  kind: "act",
  async run(i, ctx) {
    const r = await addFromDirectory(ctx.slug, i.person_ids);
    return r.error ? { ok: false, error: r.error } : { ok: true, summary: r.ok ?? `Added ${plural(i.person_ids.length, "person", "people")} to your leads.`, link: { href: `/app/${ctx.slug}/leads/contacts`, label: "Open People" } };
  },
});

async function listByName(ctx: ToolCtx, name: string): Promise<{ id: string; kind: string } | null> {
  const { data } = await ctx.supabase.from("lead_lists").select("id, kind").eq("workspace_id", ctx.workspaceId).eq("name", name).maybeSingle();
  return (data as { id: string; kind: string } | null) ?? null;
}

const addToList = defineTool({
  name: "add_to_list",
  description: "Add companies (uuids) to a hand-picked list by name. The list is made if it doesn't exist. At most 500 companies.",
  input: z.object({ list_name: z.string().min(1).max(120), company_ids: z.array(uuid).min(1).max(500) }),
  role: "member",
  confirm: "none",
  kind: "act",
  async run(i, ctx) {
    const before = await listByName(ctx, i.list_name);
    const already = new Set<string>();
    if (before) {
      const { data } = await ctx.supabase.from("lead_list_members").select("company_id").eq("list_id", before.id).in("company_id", i.company_ids);
      for (const r of (data ?? []) as { company_id: string }[]) already.add(r.company_id);
    }
    const s = await addSelectedToList(undefined, form({ slug: ctx.slug, list_name: i.list_name, ids: i.company_ids }));
    if (s?.error) return { ok: false, error: s.error };
    const list = before ?? (await listByName(ctx, i.list_name));
    const added = i.company_ids.filter((id) => !already.has(id));
    return {
      ok: true,
      summary: `Added ${plural(added.length, "company", "companies")} to "${i.list_name}"${already.size ? ` (${already.size} were already in it)` : ""}.`,
      ...(list ? { link: { href: `/app/${ctx.slug}/leads/lists/${list.id}`, label: "Open the list" } } : {}),
      ...(list && added.length
        ? {
            undo: {
              label: before ? `Take the ${plural(added.length, "company", "companies")} out of "${i.list_name}"` : `Remove the new list "${i.list_name}"`,
              async run(c: ToolCtx) {
                if (!before) {
                  const d = await deleteList(undefined, form({ slug: c.slug, id: list.id }));
                  return d?.error ? { ok: false as const, error: d.error } : { ok: true as const, summary: `Removed the list "${i.list_name}".` };
                }
                for (const id of added) {
                  const r = await setCompanyInList(c.slug, id, list.id, false);
                  if (r.error) return { ok: false as const, error: r.error };
                }
                return { ok: true as const, summary: `Took ${plural(added.length, "company", "companies")} out of "${i.list_name}".` };
              },
            },
          }
        : {}),
    };
  },
});

const createList = defineTool({
  name: "create_list",
  description:
    "Make a list that follows a search (a filter list: it updates itself). `query` uses the leads search filters as URL parameters, for example \"category=Dentist&city=Austin&min_score=60\". For a hand-picked list of given companies use add_to_list instead.",
  input: z.object({ name: z.string().min(1).max(120), query: z.string().min(3).max(800) }),
  role: "member",
  confirm: "none",
  kind: "act",
  async run(i, ctx) {
    const s = await saveFilterList(undefined, form({ slug: ctx.slug, name: i.name, query: i.query.replace(/^\?/, "") }));
    if (s?.error) return { ok: false, error: s.error };
    const list = await listByName(ctx, i.name);
    return {
      ok: true,
      summary: `Made the list "${i.name}".`,
      ...(list
        ? {
            link: { href: `/app/${ctx.slug}/leads/lists/${list.id}`, label: "Open the list" },
            undo: {
              label: `Remove the list "${i.name}"`,
              async run(c: ToolCtx) {
                const d = await deleteList(undefined, form({ slug: c.slug, id: list.id }));
                return d?.error ? { ok: false as const, error: d.error } : { ok: true as const, summary: `Removed the list "${i.name}".` };
              },
            },
          }
        : {}),
    };
  },
});

const mergeRecords = defineTool({
  name: "merge_duplicates",
  description: `Merge duplicate companies or people in this workspace into one record (\`keep\` survives; the others are merged into it). It can be undone for ${UNDO_DAYS} days (undo_merge).`,
  input: z.object({ kind: z.enum(["companies", "people"]), ids: z.array(uuid).min(2).max(50), keep: uuid }),
  role: "member",
  confirm: "delete_merge",
  kind: "act",
  async describe(i, ctx) {
    const table = i.kind === "companies" ? "companies" : "contacts";
    const { data } = await ctx.supabase.from(table).select(i.kind === "companies" ? "id, name, domain" : "id, first_name, last_name").in("id", i.ids);
    const name = (r: Record<string, unknown>) => (i.kind === "companies" ? `${r.name ?? "Unnamed"}${r.domain ? ` (${r.domain})` : ""}` : `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim() || "Unnamed");
    const rows = (data ?? []) as Record<string, unknown>[];
    const kept = rows.find((r) => r.id === i.keep);
    return {
      title: `Merge ${i.ids.length} ${i.kind} into one`,
      lines: [`Keep: ${kept ? name(kept) : i.keep}`, ...rows.filter((r) => r.id !== i.keep).map((r) => `Merge in: ${name(r)}`), "Their people, notes and history move to the one kept.", UNDO_NOTE],
      confirmLabel: "Merge",
    };
  },
  async run(i, ctx) {
    const s = await mergeDuplicates(undefined, form({ slug: ctx.slug, kind: i.kind, id: [...new Set([i.keep, ...i.ids])], keep: i.keep }));
    const out = fromState(s, `Merged ${i.ids.length} ${i.kind} into one.`);
    if (!out.ok) return out;
    // The merge log entry it wrote: Undo right here, as well as in the merge log.
    const { data } = await ctx.supabase.from("merge_log").select("id").eq("workspace_id", ctx.workspaceId).eq("keep_id", i.keep).order("merged_at", { ascending: false }).limit(1).maybeSingle();
    const logId = (data as { id?: string } | null)?.id;
    return logId
      ? {
          ...out,
          undo: {
            label: "Undo merge",
            run: async (c: ToolCtx) => {
              const r = await undoMerge(c.slug, logId);
              return r.error ? { ok: false as const, error: r.error } : { ok: true as const, summary: r.ok ?? "Merge undone." };
            },
          },
        }
      : out;
  },
});

type DirectoryLog = { entries: { id: string; kind: "single" | "bulk"; can_undo: boolean; made_at: string; made_by: { name: string | null } }[] };
type UndoDry = { count: number; people: number; companies: number; records: number; groups: number; inline: boolean; examples: { a: { key: string; name: string | null }; b: { key: string; name: string | null } }[] };
const sideText = (x: { key: string; name: string | null }) => (x.name ? `${x.name} (${x.key.replace(/^[eldn]:/, "")})` : x.key.replace(/^[eldn]:/, ""));

/** The workspace merge to undo: by id, else the latest one into `record_id`, else the latest one that can still be undone. */
async function workspaceMerge(i: { id?: string; record_id?: string }, ctx: ToolCtx): Promise<WorkspaceMerge> {
  let q = ctx.supabase.from("merge_log").select(MERGE_LOG_COLUMNS).eq("workspace_id", ctx.workspaceId);
  if (i.id) q = q.eq("id", i.id);
  else if (i.record_id) q = q.eq("keep_id", i.record_id);
  else q = q.is("undone_at", null);
  const { data } = await q.order("merged_at", { ascending: false }).limit(1).maybeSingle();
  const m = data as WorkspaceMerge | null;
  if (!m) throw new Error("There's no merge like that in this workspace's merge log.");
  if (m.undone_at) throw new Error("That merge was already undone.");
  if (!canUndo(m)) throw new Error(`Merges can be undone for ${UNDO_DAYS} days. That one is older.`);
  return m;
}

/** The Directory merge to undo (Owners and Admins, Mac app): by id, else the latest one that can still be undone. */
async function directoryEntry(i: { id?: string }, ctx: ToolCtx): Promise<string> {
  if (!ctx.desktop) throw new Error("Directory merges are undone in the Mac app.");
  if (ctx.role !== "admin" && ctx.role !== "owner") throw new Error("Only Owners and Admins can undo Directory merges.");
  if (i.id) return i.id;
  const { data, error } = await ctx.supabase.rpc("climbos_directory_merge_log", { lim: 20 });
  if (error) throw new Error(error.message);
  const e = (data as DirectoryLog | null)?.entries.find((x) => x.can_undo);
  if (!e) throw new Error(`No Directory merge from the last ${UNDO_DAYS} days is left to undo.`);
  return e.id;
}

/** Follows a Directory job (directory_jobs) until it ends, showing its bar. Gives back control after `maxMs`. */
async function followDirectoryJob(ctx: ToolCtx, id: string, label: string, maxMs = 90_000): Promise<{ state: "done"; detail: string | null } | { state: "failed"; error: string } | { state: "running" }> {
  const started = Date.now();
  while (Date.now() - started < maxMs) {
    if (ctx.signal?.aborted) return { state: "running" };
    const { data } = await ctx.supabase.from("directory_jobs").select("status, error, progress").eq("id", id).maybeSingle();
    const row = data as { status: string; error: string | null; progress?: { stage?: string; detail?: string; percent?: number } | null } | null;
    if (row?.status === "done") return { state: "done", detail: row.progress?.detail ?? null };
    if (row?.status === "failed") return { state: "failed", error: row.error ?? "It stopped before it finished." };
    ctx.progress({ label, detail: row?.progress?.detail ?? row?.progress?.stage ?? "Waiting to start", percent: row?.progress?.percent ?? null });
    await new Promise((r) => setTimeout(r, 1000));
  }
  refreshWhenDone(ctx, async () => {
    const { data } = await ctx.supabase.from("directory_jobs").select("status").eq("id", id).maybeSingle();
    return ["done", "failed", "cancelled"].includes((data as { status?: string } | null)?.status ?? "done");
  });
  return { state: "running" };
}

const undoMergeTool = defineTool({
  name: "undo_merge",
  description:
    `Undo a merge from the merge log, for ${UNDO_DAYS} days after it was made. scope "workspace" (default): a merge of companies or people in this workspace; give the merge log entry's id, or record_id (the kept company or person) for the latest merge into it, or neither for the latest merge here. The merged records come back with their links; changes made since stay. scope "directory": a Directory merge or a whole bulk batch from Admin › Directory's merge log (id: the entry's id; Owners and Admins, Mac app only). Shows what comes back first.`,
  input: z.object({ scope: z.enum(["workspace", "directory"]).default("workspace"), id: uuid.optional(), record_id: uuid.optional() }),
  role: "member",
  confirm: "delete_merge",
  kind: "act",
  async describe(i, ctx) {
    if (i.scope === "directory") {
      const entry = await directoryEntry(i, ctx);
      const { data, error } = await ctx.supabase.rpc("climbos_directory_unmerge", { entry, dry_run: true });
      if (error) throw new Error(error.message);
      const d = data as UndoDry;
      return {
        title: d.count === 1 ? "Undo this Directory merge" : `Undo ${plural(d.count, "Directory merge")}`,
        lines: [
          d.count === 1 ? "The two records come back apart, each rebuilt from its own source rows." : `${plural(d.groups, "merged record")} split back into ${plural(d.records, "record")}.`,
          ...d.examples.slice(0, 3).map((e) => `For example: ${sideText(e.b)} apart from ${sideText(e.a)}`),
          "Linked workspace contacts go back to the record they were added from; the pairs go back to Possible duplicates.",
          "Edits made since the merge stay.",
        ],
        confirmLabel: d.count === 1 ? "Undo merge" : `Undo ${plural(d.count, "merge")}`,
      };
    }
    const m = await workspaceMerge(i, ctx);
    const p = undoPreview(m);
    return { title: p.title.replace(/\?$/, ""), lines: [p.body], confirmLabel: "Undo merge" };
  },
  async run(i, ctx) {
    if (i.scope === "directory") {
      const entry = await directoryEntry(i, ctx);
      const { data, error } = await ctx.supabase.rpc("climbos_directory_unmerge", { entry });
      if (error) return { ok: false, error: error.message };
      const r = data as { mode: "inline"; summary?: string } | { mode: "job"; job_id: string; count: number };
      if (r.mode === "job") {
        const done = await followDirectoryJob(ctx, r.job_id, `Undoing ${plural(r.count, "merge")}`);
        ctx.progress(null);
        if (done.state === "failed") return { ok: false, error: done.error };
        return { ok: true, summary: done.state === "done" ? (done.detail ?? `Undid ${plural(r.count, "merge")}.`) : `Undoing ${plural(r.count, "merge")} in the background. Admin › Directory shows the progress.` };
      }
      return { ok: true, summary: r.summary ?? "Merge undone." };
    }
    let m: WorkspaceMerge;
    try {
      m = await workspaceMerge(i, ctx);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "That merge can't be undone." };
    }
    const r = await undoMerge(ctx.slug, m.id);
    return r.error ? { ok: false, error: r.error } : { ok: true, summary: r.ok ?? "Merge undone." };
  },
});

type DryRun = { count: number; people: number; companies: number; groups: number; examples?: { a?: string; b?: string; pct?: number }[] };

const bulkMerge = defineTool({
  name: "bulk_merge_directory",
  description:
    `Admin › Directory › Possible duplicates: merge every pair at least \`min_pct\` percent alike (optionally only people or only companies). A dry run is shown first. Owners and Admins, Mac app only. The batch can be undone for ${UNDO_DAYS} days (undo_merge, scope "directory").`,
  input: z.object({ min_pct: z.number().int().min(70).max(100).default(95), record_type: z.enum(["person", "company"]).optional() }),
  role: "admin",
  confirm: "delete_merge",
  kind: "act",
  desktopOnly: true,
  async describe(i, ctx) {
    const filter = { record_type: i.record_type ?? null, min_pct: i.min_pct, max_pct: null, reasons: null };
    const { data, error } = await ctx.supabase.rpc("climbos_directory_bulk_decide", { decision: "merge", dry_run: true, filter, except: [], include: [] });
    if (error) throw new Error(error.message);
    const d = data as DryRun;
    if (!d?.count) throw new Error(`No open pairs are ${i.min_pct}% alike or more.`);
    return {
      title: `Merge ${plural(d.count, "pair")} ${i.min_pct}% alike or more`,
      lines: [
        `${plural(d.people + d.companies, "record")} become ${plural(d.groups, "record")}.`,
        ...(d.examples ?? []).slice(0, 3).map((e) => `For example: ${e.a ?? "?"} and ${e.b ?? "?"}${e.pct ? ` (${e.pct}%)` : ""}`),
        "The smaller id is kept; chains become one; linked contacts follow.",
        UNDO_NOTE,
      ],
      confirmLabel: `Merge ${plural(d.count, "pair")}`,
    };
  },
  async run(i, ctx) {
    const filter = { record_type: i.record_type ?? null, min_pct: i.min_pct, max_pct: null, reasons: null };
    const { data, error } = await ctx.supabase.rpc("climbos_directory_bulk_decide", { decision: "merge", filter, except: [], include: [] });
    if (error) return { ok: false, error: error.message };
    const r = data as { mode: "inline"; summary?: string } | { mode: "job"; job_id: string; count: number };
    if (r.mode === "job") {
      const done = await followJob(ctx, r.job_id, `Merging ${plural(r.count, "pair")}`);
      if (done.state === "failed") return { ok: false, error: done.error };
      return { ok: true, summary: done.state === "done" ? `Merged ${plural(r.count, "pair")}.` : `Merging ${plural(r.count, "pair")} in the background. Admin › Directory shows the progress.` };
    }
    return { ok: true, summary: r.summary ?? "Merged." };
  },
});

// ---------------------------------------------------------------------------
// Enrich, check intent, explain
// ---------------------------------------------------------------------------

const manualTarget = z
  .object({
    company_ids: z.array(uuid).max(150).optional(),
    contact_ids: z.array(uuid).max(150).optional(),
    list_id: uuid.optional(),
    person_ids: z.array(z.number().int().positive()).max(150).optional(),
  })
  .refine((t) => [t.company_ids?.length, t.contact_ids?.length, t.list_id, t.person_ids?.length].filter(Boolean).length === 1, "Give exactly one of company_ids, contact_ids, list_id or person_ids.");

type ManualTargetInput = z.infer<typeof manualTarget>;
const targetOf = (t: ManualTargetInput) => (t.company_ids?.length ? { company_ids: t.company_ids } : t.contact_ids?.length ? { contact_ids: t.contact_ids } : t.list_id ? { list_id: t.list_id } : { person_ids: t.person_ids! });
const targetWords = (t: ManualTargetInput) => (t.company_ids?.length ? plural(t.company_ids.length, "company", "companies") : t.contact_ids?.length ? plural(t.contact_ids.length, "person", "people") : t.list_id ? "everyone in the list" : plural(t.person_ids!.length, "Directory person", "Directory people"));

type Estimate = { estimate?: { toRun?: number; fresh?: number; rows?: { provider: string; calls: number; left?: number | null; cap?: number | null }[]; fits?: boolean; refusal?: string | null }; include_paid_allowed?: boolean; message?: string };

function manualTool(kind: "enrich" | "intent") {
  const verb = kind === "enrich" ? "Enrich" : "Check buying intent for";
  return defineTool({
    name: kind === "enrich" ? "enrich" : "check_intent",
    description:
      kind === "enrich"
        ? "Enrich (or re-enrich) companies, people, a list or Directory people: website, people, emails and facts from free sources. include_paid also uses paid lookups (Hunter and others; Owners and Admins only) and asks the person first with the estimate."
        : "Check buying intent now for companies, people or a list: fresh signals and scores from free sources. include_paid adds paid sources (Owners and Admins only) and asks the person first.",
    input: z.object({ target: manualTarget, include_paid: z.boolean().default(false) }),
    role: "member",
    confirm: (i) => (i.include_paid ? "spend" : "none"),
    kind: "act",
    async describe(i, ctx) {
      // The same free estimate the Enrich dialog shows before the paid tick.
      const est = await startManualRun({ slug: ctx.slug, kind, target: targetOf(i.target), includePaid: true, force: false, dryRun: true });
      if (est.error || !est.requestId) throw new Error(est.error ?? "Couldn't estimate the paid lookups.");
      const r = await followJob(ctx, est.requestId, "Estimating the paid lookups", 45_000);
      if (r.state !== "done") throw new Error(r.state === "failed" ? r.error : "The estimate is taking too long. Try again in a minute.");
      const e = r.result as Estimate;
      if (e.include_paid_allowed === false) throw new Error("Only the Owner and Admins can use paid lookups.");
      if (e.estimate?.fits === false) throw new Error(e.estimate.refusal ?? "That's more paid lookups than this month's allowance has left.");
      const rows = e.estimate?.rows ?? [];
      return {
        title: `${verb} ${targetWords(i.target)}, with paid lookups`,
        lines: [`${plural(e.estimate?.toRun ?? 0, "record")} to run${e.estimate?.fresh ? `, ${plural(e.estimate.fresh, "part")} skipped as fresh` : ""}.`, "Free sources first; paid ones only where they're still missing."],
        cost: rows.length ? rows.map((x) => `Up to ${plural(x.calls, `${x.provider} lookup`)}${x.left != null ? ` (${x.left.toLocaleString("en-GB")} left this month)` : ""}`).join("; ") : "No paid lookups needed.",
        confirmLabel: "Run with paid lookups",
      };
    },
    async run(i, ctx) {
      const s = await startManualRun({ slug: ctx.slug, kind, target: targetOf(i.target), includePaid: i.include_paid, force: false, dryRun: false });
      if (s.error || !s.requestId) return { ok: false, error: s.error ?? "It didn't start. Try again." };
      const label = `${kind === "enrich" ? "Enriching" : "Checking buying intent for"} ${targetWords(i.target)}`;
      const r = await followJob(ctx, s.requestId, label);
      if (r.state === "failed") return { ok: false, error: r.error };
      if (r.state === "running") return { ok: true, summary: `${label} in the background. The page updates when it's done.` };
      const res = r.result as { summary?: string; message?: string } | null;
      return { ok: true, summary: res?.summary ?? res?.message ?? `${kind === "enrich" ? "Enriched" : "Checked buying intent for"} ${targetWords(i.target)}.`, data: res };
    },
  });
}

const explainRecord = defineTool({
  name: "explain_record",
  description: "Read a company's scores (fit, intent, timing, opportunity), the reasons behind them, its recent signals (\"New in role\" among them), open opportunities and its people with how long they've been in their role, to explain why it is hot or not.",
  input: z.object({ company_id: uuid }),
  role: "member",
  confirm: "none",
  kind: "read",
  async run(i, ctx) {
    const [company, scores, signals, opps, people] = await Promise.all([
      ctx.supabase.from("companies").select("id, name, domain, category, city, facts").eq("workspace_id", ctx.workspaceId).eq("id", i.company_id).maybeSingle(),
      ctx.supabase.from("company_scores").select("fit, intent, signal, timing, opportunity, band, trend, confidence, explanation, computed_at").eq("company_id", i.company_id).maybeSingle(),
      ctx.supabase.from("company_signals").select("kind, category, title, reason, strength, event_at, detected_at, source").eq("workspace_id", ctx.workspaceId).eq("company_id", i.company_id).order("detected_at", { ascending: false }).limit(10),
      ctx.supabase.from("opportunities").select("problem, details, status, score, created_at").eq("workspace_id", ctx.workspaceId).eq("company_id", i.company_id).order("created_at", { ascending: false }).limit(5),
      ctx.supabase.from("contacts").select("id, full_name, role, job_start_date").eq("workspace_id", ctx.workspaceId).eq("company_id", i.company_id).not("job_start_date", "is", null).limit(20),
    ]);
    if (!company.data) return { ok: false, error: "That company isn't in this workspace." };
    const inRole = ((people.data ?? []) as { id: string; full_name: string | null; role: string | null; job_start_date: string | null }[])
      .map((p) => ({ id: p.id, name: p.full_name, title: p.role, in_role: roleSinceText(p.job_start_date), new_in_role: isNewInRole(p.job_start_date) }))
      .filter((p) => p.in_role);
    const fresh = inRole.filter((p) => p.new_in_role);
    // Head count lives in companies.facts (there is no employees column).
    const { facts, ...base } = company.data as { name?: string; facts?: { employees?: unknown } | null } & Record<string, unknown>;
    const companyData = { ...base, employees: facts?.employees ?? null };
    const name = String(base.name ?? "the company");
    return {
      ok: true,
      summary: `Read ${name}'s scores and signals.${fresh.length ? ` New in role: ${fresh.map((p) => `${p.name ?? "someone"}${p.title ? ` (${p.title})` : ""}, ${p.in_role!.replace(/^In role since /, "since ")}`).join("; ")}.` : ""}`,
      data: { company: companyData, scores: scores.data, signals: signals.data ?? [], opportunities: opps.data ?? [], people_in_role: inRole },
    };
  },
});

// ---------------------------------------------------------------------------
// Outreach (nothing sends without the person's confirmation and, for campaigns, an approval)
// ---------------------------------------------------------------------------

const draftReply = defineTool({
  name: "draft_reply",
  description: "Save a draft reply in an Outreach inbox thread (thread id). Saves only; nothing is sent.",
  input: z.object({ thread_id: uuid, body: z.string().min(1).max(8000) }),
  role: "member",
  confirm: "none",
  kind: "act",
  async run(i, ctx) {
    const r = await saveDraft(ctx.slug, i.thread_id, i.body);
    return r.ok ? { ok: true, summary: "Saved the draft reply. Nothing was sent.", link: { href: `/app/${ctx.slug}/outreach/inbox?thread=${i.thread_id}`, label: "Open the thread" } } : { ok: false, error: r.error };
  },
});

const sendReplyTool = defineTool({
  name: "send_reply",
  description: "Send a reply in an Outreach inbox thread from the person's own mailbox. Owners and Admins only. Always asks first.",
  input: z.object({ thread_id: uuid, body: z.string().min(1).max(8000) }),
  role: "admin",
  confirm: "send",
  kind: "act",
  async describe(i, ctx) {
    const { data } = await ctx.supabase.from("outreach_threads").select("subject, counterpart, counterpart_name").eq("id", i.thread_id).maybeSingle();
    const t = (data ?? {}) as { subject?: string; counterpart?: string; counterpart_name?: string };
    return { title: "Send this reply", lines: [`To: ${t.counterpart_name ? `${t.counterpart_name} ` : ""}${t.counterpart ?? "the person in the thread"}`, `Subject: ${t.subject ?? "(the thread's subject)"}`, `"${i.body.slice(0, 280)}${i.body.length > 280 ? "…" : ""}"`], irreversible: true, confirmLabel: "Send" };
  },
  async run(i, ctx) {
    const r = await sendReply(ctx.slug, i.thread_id, i.body, globalThis.crypto.randomUUID());
    return "error" in r && r.error ? { ok: false, error: r.error } : { ok: true, summary: "Sent the reply." };
  },
});

const step = z.object({ subject: z.string().min(1).max(200), body: z.string().min(1).max(8000), delay_days: z.number().int().min(0).max(60).default(3) });

const createCampaign = defineTool({
  name: "create_campaign_draft",
  description:
    "Make an Outreach campaign draft with an email sequence (1-6 steps; the first step's delay is 0). Variables like {{first_name}} and {{company}} are allowed. A draft only: sending needs approval later (request_campaign_approval).",
  input: z.object({ name: z.string().min(1).max(120), steps: z.array(step).min(1).max(6) }),
  role: "member",
  confirm: "none",
  kind: "act",
  async run(i, ctx) {
    const c = await createCampaignDraft(ctx.slug, i.name);
    if ("error" in c) return { ok: false, error: c.error };
    const steps = i.steps.map((s, n) => ({ subject: s.subject, body: s.body, delay_days: n === 0 ? 0 : s.delay_days }));
    const saved = await saveSteps(ctx.slug, c.id, steps as never);
    const href = `/app/${ctx.slug}/outreach/campaigns/${c.id}/sequence`;
    if (!saved.ok) return { ok: false, error: `The campaign "${i.name}" was made, but its emails weren't saved: ${saved.error}` };
    return { ok: true, summary: `Made the campaign draft "${i.name}" with ${plural(steps.length, "email")}. Nothing is sent until it's approved.`, data: { campaign_id: c.id }, link: { href, label: "Open the campaign" } };
  },
});

const requestApproval = defineTool({
  name: "request_campaign_approval",
  description: "Ask for approval to send a campaign (campaign id). Once an Owner or Admin approves, it starts sending. Always asks the person first.",
  input: z.object({ campaign_id: uuid }),
  role: "member",
  confirm: "send",
  kind: "act",
  async describe(i, ctx) {
    const { data } = await ctx.supabase.from("outreach_batches").select("name, status").eq("id", i.campaign_id).eq("workspace_id", ctx.workspaceId).maybeSingle();
    const b = (data ?? {}) as { name?: string };
    const { count } = await ctx.supabase.from("outreach_items").select("id", { count: "exact", head: true }).eq("batch_id", i.campaign_id);
    return { title: `Ask to send "${b.name ?? "this campaign"}"`, lines: [`${plural(count ?? 0, "person", "people")} in it.`, "An Owner or Admin approves it; then it sends from your mailbox on its schedule."], confirmLabel: "Ask for approval" };
  },
  async run(i, ctx) {
    const s = await requestCampaignApproval(undefined, form({ slug: ctx.slug, batch_id: i.campaign_id }));
    return fromState(s, "Asked for approval. It sends once an Owner or Admin approves it.", { link: { href: `/app/${ctx.slug}/approvals`, label: "Open Approvals" } });
  },
});

// ---------------------------------------------------------------------------
// Settings and admin (always asks first; keys are never entered by the assistant)
// ---------------------------------------------------------------------------

const BUSINESS_FIELDS = ["business_name", "website", "business_model", "offerings", "customers", "locations", "channels", "goal", "sender_name", "postal_address", "time_zone"] as const;
const LIST_FIELDS = new Set<BusinessField>(["offerings", "customers", "locations", "channels"]);

async function businessValue(ctx: ToolCtx, field: BusinessField): Promise<string | string[] | null> {
  const { data } = await ctx.supabase.from("business_profiles").select(field).eq("workspace_id", ctx.workspaceId).maybeSingle();
  return ((data as Record<string, unknown> | null)?.[field] as string | string[] | null) ?? null;
}

const show = (v: string | string[] | null) => (v === null || (Array.isArray(v) && !v.length) || v === "" ? "(empty)" : Array.isArray(v) ? v.join(", ") : v);

const updateBusinessField = defineTool({
  name: "update_business_field",
  description: `Change one field of the business profile (Settings › Business profile). Fields: ${BUSINESS_FIELDS.join(", ")}. List fields (offerings, customers, locations, channels) take a list.`,
  input: z.object({ field: z.enum(BUSINESS_FIELDS), value: z.union([z.string().max(2000), z.array(z.string().max(200)).max(30)]) }),
  role: "member",
  confirm: "settings",
  kind: "act",
  async describe(i, ctx) {
    const before = await businessValue(ctx, i.field);
    return { title: `Change the business profile's ${i.field.replace(/_/g, " ")}`, lines: [`From: ${show(before)}`, `To: ${show(i.value)}`], confirmLabel: "Change it" };
  },
  async run(i, ctx) {
    const before = await businessValue(ctx, i.field);
    const value = LIST_FIELDS.has(i.field) && typeof i.value === "string" ? i.value.split(/\s*[,;\n]\s*/).filter(Boolean) : i.value;
    const r = await saveBusinessField(ctx.slug, i.field, value);
    if (!r.ok) return { ok: false, error: r.error };
    return {
      ok: true,
      summary: `Changed the ${i.field.replace(/_/g, " ")} to ${show(value)}.`,
      undo: {
        label: `Put the ${i.field.replace(/_/g, " ")} back`,
        async run(c: ToolCtx) {
          const u = await saveBusinessField(c.slug, i.field, before ?? (LIST_FIELDS.has(i.field) ? [] : ""));
          return u.ok ? { ok: true as const, summary: `Put the ${i.field.replace(/_/g, " ")} back to ${show(before)}.` } : { ok: false as const, error: u.error };
        },
      },
    };
  },
});

async function monitoringNow(ctx: ToolCtx) {
  const { data } = await ctx.supabase.from("intent_settings").select("monitor, alert_rules, keywords").eq("workspace_id", ctx.workspaceId).maybeSingle();
  const d = (data ?? {}) as { monitor?: unknown; alert_rules?: unknown; keywords?: string[] | null };
  return { monitor: cleanMonitor(d.monitor), alerts: cleanAlertRules(d.alert_rules), keywords: d.keywords ?? [] };
}

const updateMonitoring = defineTool({
  name: "update_monitoring_rules",
  description: `Change monitoring and alert rules (Leads › Scoring). Alert types: ${ALERT_TYPES.join(", ")}; levels: ${ALERT_LEVELS.join(", ")}. Set an alert type on or off and its minimum level, the score jump (5-60), keywords to watch, or how often to check (daily or weekly). Owners and Admins.`,
  input: z.object({
    alerts: z.array(z.object({ type: z.enum(ALERT_TYPES), on: z.boolean().optional(), min: z.enum(ALERT_LEVELS).optional() })).max(12).optional(),
    score_jump: z.number().int().min(5).max(60).optional(),
    keywords: z.array(z.string().max(60)).max(30).optional(),
    frequency: z.enum(["daily", "weekly"]).optional(),
  }),
  role: "admin",
  confirm: "settings",
  kind: "act",
  async describe(i, ctx) {
    const now = await monitoringNow(ctx);
    const lines = [
      ...(i.alerts ?? []).map((a) => `${a.type.replace(/_/g, " ")} alerts: ${now.alerts.types[a.type].on ? "on" : "off"} from ${now.alerts.types[a.type].min} → ${(a.on ?? now.alerts.types[a.type].on) ? "on" : "off"} from ${a.min ?? now.alerts.types[a.type].min}`),
      ...(i.score_jump !== undefined ? [`Score jump: ${now.alerts.scoreJump} → ${i.score_jump}`] : []),
      ...(i.keywords ? [`Keywords: ${now.keywords.join(", ") || "(none)"} → ${i.keywords.join(", ") || "(none)"}`] : []),
      ...(i.frequency ? [`Checks: ${now.monitor.frequency} → ${i.frequency}`] : []),
    ];
    return { title: "Change monitoring and alerts", lines: lines.length ? lines : ["Nothing changes."], confirmLabel: "Change them" };
  },
  async run(i, ctx) {
    const before = await monitoringNow(ctx);
    const types = { ...before.alerts.types };
    for (const a of i.alerts ?? []) types[a.type] = { on: a.on ?? types[a.type].on, min: a.min ?? types[a.type].min };
    const alerts = alertRulesToStore({ types, scoreJump: i.score_jump ?? before.alerts.scoreJump });
    const monitor = { ...before.monitor, ...(i.frequency ? { frequency: i.frequency } : {}) };
    const r = await saveMonitoringRules(ctx.slug, monitor, alerts, i.keywords ?? before.keywords);
    if (!r.ok) return { ok: false, error: r.error };
    return {
      ok: true,
      summary: "Changed the monitoring and alert rules.",
      undo: {
        label: "Put the monitoring rules back",
        async run(c: ToolCtx) {
          const u = await saveMonitoringRules(c.slug, before.monitor, alertRulesToStore(before.alerts), before.keywords);
          return u.ok ? { ok: true as const, summary: "Put the monitoring and alert rules back." } : { ok: false as const, error: u.error };
        },
      },
    };
  },
});

const SOURCE_IDS = DATA_SOURCES.filter((s) => s.switchKey).map((s) => s.id) as [string, ...string[]];

async function settingValue(ctx: ToolCtx, key: string): Promise<unknown> {
  const { data } = await ctx.supabase.rpc("admin_get_settings");
  const rows = (Array.isArray(data) ? data : []) as { key: string; value: unknown }[];
  return rows.find((r) => r.key === key)?.value;
}

const toggleSource = defineTool({
  name: "toggle_data_source",
  description: `Switch a data source on or off (Admin › Data sources). Sources: ${SOURCE_IDS.join(", ")}. Keys are never set here: the person adds them in Admin themselves.`,
  input: z.object({ source: z.enum(SOURCE_IDS), on: z.boolean() }),
  role: "admin",
  confirm: "settings",
  kind: "act",
  describe(i) {
    const s = DATA_SOURCES.find((x) => x.id === i.source)!;
    return { title: `Turn ${s.name} ${i.on ? "on" : "off"}`, lines: [s.supplies, ...(s.cost ? [`Cost: ${s.cost}`] : [])], confirmLabel: i.on ? "Turn on" : "Turn off" };
  },
  async run(i, ctx) {
    const s = DATA_SOURCES.find((x) => x.id === i.source)!;
    const before = await settingValue(ctx, s.switchKey!);
    const r = await saveSetting(undefined, form({ key: s.switchKey!, value: JSON.stringify(i.on) }));
    if (r?.error) return { ok: false, error: r.error };
    return {
      ok: true,
      summary: `Turned ${s.name} ${i.on ? "on" : "off"}.`,
      undo: {
        label: `Turn ${s.name} ${i.on ? "off" : "on"} again`,
        async run() {
          const u = await saveSetting(undefined, form({ key: s.switchKey!, value: JSON.stringify(before ?? !i.on) }));
          return u?.error ? { ok: false as const, error: u.error } : { ok: true as const, summary: `Turned ${s.name} ${i.on ? "off" : "on"} again.` };
        },
      },
    };
  },
});

type LeadSettings = { target_categories: string[] | null; target_locations: string[] | null; target_tech: string[] | null; min_people: number | null; max_people: number | null; allow_paid_lookups: boolean | null; monthly_paid_cap_credits: number | null; enrich_phone: boolean | null };

async function leadSettings(ctx: ToolCtx): Promise<LeadSettings> {
  const { data } = await ctx.supabase.from("lead_settings").select("target_categories, target_locations, target_tech, min_people, max_people, allow_paid_lookups, monthly_paid_cap_credits, enrich_phone").eq("workspace_id", ctx.workspaceId).maybeSingle();
  return (data ?? { target_categories: [], target_locations: [], target_tech: [], min_people: null, max_people: null, allow_paid_lookups: false, monthly_paid_cap_credits: 0, enrich_phone: false }) as LeadSettings;
}

/** saveLeadSettings writes every field, so the current ones go back with the change (rescore=0: no re-score). */
function leadSettingsForm(slug: string, s: LeadSettings) {
  return form({
    slug,
    categories: (s.target_categories ?? []).join("\n"),
    locations: (s.target_locations ?? []).join("\n"),
    tech: (s.target_tech ?? []).join("\n"),
    min_people: s.min_people ?? "",
    max_people: s.max_people ?? "",
    allow_paid_lookups: s.allow_paid_lookups === true,
    monthly_paid_cap_credits: s.monthly_paid_cap_credits ?? 0,
    enrich_phone: s.enrich_phone === true,
    rescore: "0",
  });
}

const setLimits = defineTool({
  name: "set_limits",
  description: "Change this workspace's paid lookup limits (Leads › Settings): whether paid lookups are allowed, the monthly cap in credits, and phone lookups. Owners and Admins.",
  input: z.object({ allow_paid_lookups: z.boolean().optional(), monthly_paid_cap_credits: z.number().int().min(0).max(100000).optional(), enrich_phone: z.boolean().optional() }),
  role: "admin",
  confirm: "settings",
  kind: "act",
  async describe(i, ctx) {
    const s = await leadSettings(ctx);
    const yes = (b: boolean | null | undefined) => (b ? "on" : "off");
    return {
      title: "Change the paid lookup limits",
      lines: [
        ...(i.allow_paid_lookups !== undefined ? [`Paid lookups: ${yes(s.allow_paid_lookups)} → ${yes(i.allow_paid_lookups)}`] : []),
        ...(i.monthly_paid_cap_credits !== undefined ? [`Monthly cap: ${s.monthly_paid_cap_credits ?? 0} → ${i.monthly_paid_cap_credits} credits`] : []),
        ...(i.enrich_phone !== undefined ? [`Phone lookups: ${yes(s.enrich_phone)} → ${yes(i.enrich_phone)}`] : []),
      ],
      confirmLabel: "Change them",
    };
  },
  async run(i, ctx) {
    const before = await leadSettings(ctx);
    const next = { ...before, ...(i.allow_paid_lookups !== undefined ? { allow_paid_lookups: i.allow_paid_lookups } : {}), ...(i.monthly_paid_cap_credits !== undefined ? { monthly_paid_cap_credits: i.monthly_paid_cap_credits } : {}), ...(i.enrich_phone !== undefined ? { enrich_phone: i.enrich_phone } : {}) };
    const r = await saveLeadSettings(undefined, leadSettingsForm(ctx.slug, next));
    if (r?.error) return { ok: false, error: r.error };
    return {
      ok: true,
      summary: "Changed the paid lookup limits.",
      undo: {
        label: "Put the limits back",
        async run(c: ToolCtx) {
          const u = await saveLeadSettings(undefined, leadSettingsForm(c.slug, before));
          return u?.error ? { ok: false as const, error: u.error } : { ok: true as const, summary: "Put the paid lookup limits back." };
        },
      },
    };
  },
});

const alertPrefs = defineTool({
  name: "set_my_alerts",
  description: "Change the person's own alert preferences: in-app alerts, Mac notifications and the daily email digest on or off, the digest hour (0-23, their time zone), and muting alerts until a date and time (ISO), or null to unmute.",
  input: z.object({ in_app: z.boolean().optional(), mac: z.boolean().optional(), digest: z.boolean().optional(), digest_hour: z.number().int().min(0).max(23).optional(), mute_until: z.string().datetime({ offset: true }).nullable().optional() }),
  role: "member",
  confirm: "settings",
  kind: "act",
  describe(i) {
    return {
      title: "Change your alert preferences",
      lines: [
        ...(i.in_app !== undefined ? [`In-app alerts: ${i.in_app ? "on" : "off"}`] : []),
        ...(i.mac !== undefined ? [`Mac notifications: ${i.mac ? "on" : "off"}`] : []),
        ...(i.digest !== undefined ? [`Daily email digest: ${i.digest ? "on" : "off"}`] : []),
        ...(i.digest_hour !== undefined ? [`Digest at ${String(i.digest_hour).padStart(2, "0")}:00`] : []),
        ...(i.mute_until !== undefined ? [i.mute_until ? `Muted until ${new Date(i.mute_until).toLocaleString("en-GB")}` : "Unmuted"] : []),
      ],
      confirmLabel: "Change them",
    };
  },
  async run(i) {
    const patch: Partial<AlertPrefs> = {};
    if (i.in_app !== undefined) patch.in_app = i.in_app;
    if (i.mac !== undefined) patch.mac = i.mac;
    if (i.digest !== undefined) patch.digest = i.digest;
    if (i.digest_hour !== undefined) patch.digest_hour = i.digest_hour;
    if (i.mute_until !== undefined) patch.mute_until = i.mute_until;
    const r = await setMyAlertPrefs(patch);
    return r.ok ? { ok: true, summary: "Changed your alert preferences." } : { ok: false, error: r.error };
  },
});

// ---------------------------------------------------------------------------
// Ask climbOS (the advisor), navigation and sync
// ---------------------------------------------------------------------------

const askAdvisorTool = defineTool({
  name: "ask_advisor",
  description:
    "Ask climbOS's advisor a business question (\"why are bookings down?\", \"what should I focus on?\"): it reads the workspace's own numbers and answers with checked recommendations, saved on the Ask climbOS page. Uses AI credits beyond this chat, so it asks first.",
  input: z.object({ question: z.string().min(10).max(600) }),
  role: "member",
  confirm: "spend",
  kind: "act",
  describe(i) {
    return { title: "Ask climbOS's advisor", lines: [`"${i.question}"`, "It reads your own numbers and saves the answer on Ask climbOS."], cost: "One advisor run (5 AI credits; none on your own key).", confirmLabel: "Ask" };
  },
  async run(i, ctx) {
    ctx.progress({ label: "Asking the advisor", detail: "Reading your numbers and checking each recommendation", percent: null });
    const r = await askAdvisor(ctx.slug, i.question);
    if (r?.error || !r?.ok) return { ok: false, error: r?.error ?? "The advisor didn't answer." };
    const { data } = await ctx.supabase.from("advisor_recommendations").select("title, why, steps, impact, effort").eq("question_id", r.ok).order("position").limit(6);
    return { ok: true, summary: "The advisor answered.", data: { recommendations: data ?? [] }, link: { href: `/app/${ctx.slug}/ask?q=${r.ok}`, label: "Open the answer" } };
  },
});

const SAFE_PATH = /^\/(app\/[a-z0-9-]+|admin)(\/[A-Za-z0-9_\-./?=&%]*)?$/;

/**
 * Pages that moved in the UX audit (2026-12-02), opened where they live now: Intent and Tenders
 * are views of Signals. Their old addresses still redirect; this saves the hop and keeps the
 * filters.
 */
export function currentPath(path: string): string {
  const m = path.match(/^(\/app\/[a-z0-9-]+\/leads)\/(intent|tenders)\/?(?:\?(.*))?$/);
  if (!m) return path;
  const q = new URLSearchParams(m[3] ?? "");
  q.delete("view");
  const rest = q.toString();
  return `${m[1]}/signals?view=${m[2]}${rest ? `&${rest}` : ""}`;
}

const navigate = defineTool({
  name: "navigate",
  description:
    "Open a page in climbOS (a path such as /app/<slug>/leads/companies or /admin/settings). Only climbOS's own pages. Leads: /leads (Find), /leads/companies, /leads/contacts (People), /leads/lists, /leads/opportunities, /leads/signals (views: ?view=intent for companies by buying intent, ?view=tenders, ?view=mentions, ?view=alerts), /leads/pipeline, /leads/settings. Admin (Owners and Admins): /admin/models is Admin › Local AI models (which models this Mac should download, and Download recommended when local AI isn't set up). A company's sections are ?tab=people, intent, signals, opportunities, data, technologies, infrastructure, financials, digital, deals or history.",
  input: z.object({ path: z.string().max(300) }),
  role: "member",
  confirm: "none",
  kind: "read",
  async run(i, ctx) {
    const path = currentPath(i.path.replace("<slug>", ctx.slug));
    if (!SAFE_PATH.test(path) || path.includes("..")) return { ok: false, error: "That isn't a climbOS page." };
    ctx.navigate(path);
    return { ok: true, summary: `Opened ${path}.` };
  },
});

const openRecord = defineTool({
  name: "open_record",
  description:
    "Open a record's page: a company, a person (contact), a list or a campaign, by id. For a company, `section` opens one part of its page: people, intent, signals, opportunities (the Signals and intent tab), data, technologies, infrastructure, financials, digital (Company data), deals or history.",
  input: z.object({
    type: z.enum(["company", "contact", "list", "campaign"]),
    id: uuid,
    section: z.enum(["overview", "people", "intent", "signals", "opportunities", "data", "technologies", "infrastructure", "financials", "digital", "deals", "history"]).optional(),
  }),
  role: "member",
  confirm: "none",
  kind: "read",
  async run(i, ctx) {
    const section = i.type === "company" && i.section && i.section !== "overview" ? `?tab=${i.section === "people" ? "contacts" : i.section}` : "";
    const href = { company: `/leads/companies/${i.id}${section}`, contact: `/leads/contacts/${i.id}`, list: `/leads/lists/${i.id}`, campaign: `/outreach/campaigns/${i.id}/sequence` }[i.type];
    ctx.navigate(`/app/${ctx.slug}${href}`);
    return { ok: true, summary: `Opened the ${i.type}${section ? `'s ${i.section}` : ""}.` };
  },
});

const syncStatus = defineTool({
  name: "sync_status",
  description: "Whether this Mac is synced with the team: pending changes, failures, the teammates' Macs and the cloud copy.",
  input: z.object({}),
  role: "member",
  confirm: "none",
  kind: "read",
  desktopOnly: true,
  async run() {
    const { engineApi } = await import("@/desktop/data/engine");
    const { headline } = await import("@/lib/sync-center");
    const s = await engineApi<Parameters<typeof headline>[0]>("/__climbos/sync/status");
    const h = headline(s, Date.now());
    return { ok: true, summary: `${h.title}. ${h.subtitle}`.trim(), data: { title: h.title, detail: h.subtitle } };
  },
});

type ModelsView = {
  manager?: {
    recommended?: { missing: string[]; missingBytes: number; ready: number; features: number };
    models?: { name: string; label: string; bytes: number; status: string; removed?: { by: string } | null; previous?: { bytes: number } | null; uses?: { label: string }[]; stopped?: string | null }[];
    storage?: { unfinished: { label: string; why: string; bytes: number; active: boolean }[] };
    unused?: { names: string[]; bytes: number };
  };
  queued?: string[];
  queuedBytes?: number;
  skipped?: { label: string; why: string }[];
  freed?: number;
  removedModels?: string[];
  refused?: { label: string; why: string }[];
  message?: string;
};
type RecommendedView = ModelsView;
const gbOrMb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

const downloadRecommended = defineTool({
  name: "download_recommended_models",
  description:
    "Download this Mac's recommended local AI models (Admin › Local AI models, \"Download recommended\"): the model each AI feature uses on this Mac, plus enrichment's. Use it when local AI isn't set up (features then fall back to cloud AI). They download one at a time, ahead of background work, while the person keeps working; progress is on /admin/models. Mac app; Owners and Admins.",
  input: z.object({}),
  role: "admin",
  confirm: "settings",
  kind: "act",
  desktopOnly: true,
  async describe() {
    const { engineApi } = await import("@/desktop/data/engine");
    const v = await engineApi<RecommendedView>("/__climbos/models");
    const r = v.manager?.recommended;
    if (!r || !r.missing.length) return { title: "Everything this Mac needs is downloaded", lines: ["No recommended model is missing."], confirmLabel: "OK" };
    const models = r.missing.map((n) => v.manager?.models?.find((m) => m.name === n));
    const labels = r.missing.map((n, i) => models[i]?.label ?? n);
    const removed = models.filter((m) => m?.removed).map((m) => `${m!.label} (removed by ${m!.removed!.by})`);
    return {
      title: `Download ${plural(r.missing.length, "recommended model")} (${gbOrMb(r.missingBytes)})`,
      lines: [
        labels.join(", "),
        ...(removed.length ? [`Includes ${removed.join(", ")}: downloading brings ${removed.length === 1 ? "it" : "them"} back.`] : []),
        `Local AI runs ${r.ready} of ${r.features} features on this Mac now.`,
        "They download in the background, one at a time; you can keep working.",
      ],
      confirmLabel: "Download them",
    };
  },
  async run(_i, ctx) {
    const { engineApi } = await import("@/desktop/data/engine");
    const r = await engineApi<RecommendedView>("/__climbos/models/install-recommended", {});
    const n = r.queued?.length ?? 0;
    const skipped = r.skipped?.length ? ` Not downloaded: ${r.skipped.map((x) => `${x.label} (${x.why})`).join("; ")}.` : "";
    if (!n) return { ok: true, summary: `Everything this Mac needs is downloaded.${skipped}` };
    ctx.navigate("/admin/models");
    return { ok: true, summary: `Downloading ${plural(n, "model")} (${gbOrMb(r.queuedBytes ?? 0)}), one at a time. Progress is on Admin › Local AI models.${skipped}`, data: { queued: r.queued, bytes: r.queuedBytes } };
  },
});

/** Finds models by id or name, as the person said them. */
function pickModels(v: ModelsView, wanted: string[]) {
  const all = v.manager?.models ?? [];
  return wanted.map((w) => all.find((m) => m.name === w || m.label.toLowerCase() === w.trim().toLowerCase()) ?? null);
}

const removeModels = defineTool({
  name: "remove_models",
  description:
    "Free disk space taken by local AI models on this Mac (Admin › Local AI models): action \"remove\" deletes the named models (ids or names) and remembers it so automatic downloads skip them; \"cleanup\" deletes unfinished downloads and leftover trial files; \"unused\" removes every model no feature uses in the current mode. Features that used a removed model use cloud AI until it's downloaded again. Mac app; Owners and Admins.",
  input: z.object({ action: z.enum(["remove", "cleanup", "unused"]), models: z.array(z.string().max(80)).max(20).optional() }),
  role: "admin",
  confirm: "delete_merge",
  kind: "act",
  desktopOnly: true,
  async describe(i) {
    const { engineApi } = await import("@/desktop/data/engine");
    const v = await engineApi<ModelsView>("/__climbos/models");
    if (i.action === "cleanup") {
      const u = (v.manager?.storage?.unfinished ?? []).filter((x) => !x.active);
      const bytes = u.reduce((n, x) => n + x.bytes, 0);
      return u.length
        ? { title: `Clean up ${gbOrMb(bytes)} of unfinished downloads`, lines: u.slice(0, 8).map((x) => `${x.label} · ${x.why} · ${gbOrMb(x.bytes)}`), confirmLabel: "Clean up" }
        : { title: "Nothing to clean up", lines: ["No unfinished downloads or leftover files."], confirmLabel: "OK" };
    }
    const list = i.action === "unused" ? pickModels(v, v.manager?.unused?.names ?? []) : pickModels(v, i.models ?? []);
    const found = list.filter((m): m is NonNullable<typeof m> => !!m && (m.status !== "not_downloaded" || !!m.stopped));
    if (!found.length) return { title: i.action === "unused" ? "No unused models" : "No such downloaded model", lines: [i.action === "unused" ? "Every model on this Mac is used by a feature." : "Name a model shown in Admin › Local AI models."], confirmLabel: "OK" };
    const bytes = found.reduce((n, m) => n + m.bytes + (m.previous?.bytes ?? 0), 0);
    return {
      title: `Remove ${plural(found.length, "model")} (frees ${gbOrMb(bytes)})`,
      lines: [
        ...found.map((m) => `${m.label} · ${gbOrMb(m.bytes)}${m.uses?.length ? ` · ${m.uses.map((u) => u.label).join(", ")} will use cloud AI` : ""}`),
        "Automatic downloads skip them until someone downloads them again.",
      ],
      confirmLabel: "Remove",
    };
  },
  async run(i, ctx) {
    const { engineApi } = await import("@/desktop/data/engine");
    if (i.action === "cleanup") {
      const r = await engineApi<ModelsView>("/__climbos/models/cleanup", {});
      return { ok: true, summary: `Cleaned up ${gbOrMb(r.freed ?? 0)} of unfinished downloads.` };
    }
    if (i.action === "unused") {
      const r = await engineApi<ModelsView>("/__climbos/models/remove-unused", {});
      const refused = r.refused?.length ? ` Not removed: ${r.refused.map((x) => `${x.label} (${x.why})`).join("; ")}.` : "";
      return { ok: true, summary: r.removedModels?.length ? `Removed ${r.removedModels.join(", ")}, freeing ${gbOrMb(r.freed ?? 0)}.${refused}` : `No unused models to remove.${refused}` };
    }
    const v = await engineApi<ModelsView>("/__climbos/models");
    const done: string[] = [];
    const refused: string[] = [];
    for (const m of pickModels(v, i.models ?? [])) {
      if (!m) continue;
      try {
        await engineApi<ModelsView>("/__climbos/models/remove", { name: m.name });
        done.push(m.label);
      } catch (e) {
        refused.push(`${m.label} (${e instanceof Error ? e.message : String(e)})`);
      }
    }
    if (!done.length && !refused.length) return { ok: false, error: "No downloaded model by that name on this Mac." };
    ctx.navigate("/admin/models");
    return { ok: true, summary: `${done.length ? `Removed ${done.join(", ")}.` : ""}${refused.length ? ` Not removed: ${refused.join("; ")}.` : ""}`.trim() };
  },
});

/** Every tool, in the order the model is told about them. */
export const TOOLS: readonly AssistantTool[] = [
  smartSearch,
  searchDirectory,
  searchLeads,
  explainRecord,
  addToLeads,
  addToList,
  createList,
  manualTool("enrich"),
  manualTool("intent"),
  mergeRecords,
  bulkMerge,
  undoMergeTool,
  draftReply,
  createCampaign,
  requestApproval,
  sendReplyTool,
  updateBusinessField,
  updateMonitoring,
  toggleSource,
  setLimits,
  alertPrefs,
  askAdvisorTool,
  navigate,
  openRecord,
  syncStatus,
  downloadRecommended,
  removeModels,
] as readonly AssistantTool[];
