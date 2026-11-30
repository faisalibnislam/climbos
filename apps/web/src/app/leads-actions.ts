"use server";

import { refresh } from "next/cache";
import { findLocalBusinesses, type Company } from "@climbos/leads";
import { FORM_D_INDUSTRIES, FORM_D_NOT_SET_UP, FORM_D_WINDOWS, US_STATES } from "@climbos/leads/form-d-options";
import { enrichCompanyInline } from "@/lib/leads-enrich";
import { fundingSearchReady, workerEnabled } from "@/lib/jobs";
import { cleanPickedCompanies, domainOf, httpUrl } from "@/lib/leads-input";
import { workspaceRateHit } from "@/lib/rate-limit";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import type { JobFormState } from "@/lib/use-job-form";

/** Inline search: the results. Worker search: the job request to follow (its result has the same companies). */
export type FoundState =
  | { error?: string; companies?: Company[]; place?: string; areas?: string[]; notice?: string; attributions?: string[]; requestId?: string }
  | undefined;

async function editableWorkspace(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Viewers can't change leads. Ask an owner or editor." as const };
  return { ws };
}

// Inline searches call the public map services from this server: keep each workspace polite.
const INLINE_SEARCHES_PER_HOUR = 30;

export async function searchBusinesses(_: FoundState, fd: FormData): Promise<FoundState> {
  const category = String(fd.get("category") ?? "").trim().slice(0, 60);
  const place = String(fd.get("place") ?? "").trim().slice(0, 120);
  if (!category || !place) return { error: "Enter what kind of business and where, for example: dentist, Leeds." };
  // Both paths need an owner or editor of this workspace before anything leaves the server.
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const supabase = await createClient();
  if (workerEnabled()) {
    // The worker searches (and caches the answer for 7 days); the page follows the request.
    // enqueue_job also limits each workspace to 200 background jobs an hour.
    const { data: requestId, error } = await supabase.rpc("enqueue_job", {
      ws: r.ws.id,
      kind: "lead_search",
      payload: { category, place },
    });
    if (error || !requestId) {
      if (error) console.error("[leads] enqueue_job failed", error.code ?? "", error.message);
      return { error: error?.code === "P0001" ? "Too many searches this hour. Try again later." : "We couldn't start the search." };
    }
    return { requestId: String(requestId) };
  }
  if (!(await workspaceRateHit(supabase, r.ws.id, "lead_search", INLINE_SEARCHES_PER_HOUR))) {
    return { error: "Too many searches this hour. Try again later." };
  }
  try {
    const { companies, place: found, areas, notice } = await findLocalBusinesses({ category, place, limit: 60 });
    const { OSM_ATTRIBUTION } = await import("@climbos/leads");
    // The inline search (no worker) asks OpenStreetMap only: Overture needs DuckDB, which runs in the worker.
    return { companies, place: found.name, areas, notice, attributions: [OSM_ATTRIBUTION] };
  } catch {
    return { error: "We couldn't search right now. The map service may be busy; try again in a minute." };
  }
}

/** The largest minimum amount the form accepts, in dollars ($10 billion). */
const MAX_MIN_AMOUNT = 10_000_000_000;

export async function searchFunding(_: FoundState, fd: FormData): Promise<FoundState> {
  const state = String(fd.get("state") ?? "").trim().toUpperCase();
  const industry = String(fd.get("industry") ?? "").trim();
  const days = Number(fd.get("days"));
  // "500000", "$500,000", "500k" and "2m" all work.
  const rawMin = String(fd.get("min_amount") ?? "").replace(/[$,\s]/g, "").toLowerCase();
  const m = /^(\d+(?:\.\d+)?)([km]?)$/.exec(rawMin);
  const minAmount = !rawMin ? null : m ? Number(m[1]) * (m[2] === "m" ? 1_000_000 : m[2] === "k" ? 1000 : 1) : NaN;
  if (state !== "ALL" && !US_STATES[state]) return { error: "Pick a US state, or all states." };
  if (industry !== "any" && !(industry in FORM_D_INDUSTRIES)) return { error: "Pick an industry." };
  if (!(FORM_D_WINDOWS as readonly number[]).includes(days)) return { error: "Pick how far back to look." };
  if (minAmount !== null && (!Number.isFinite(minAmount) || minAmount < 0 || minAmount > MAX_MIN_AMOUNT)) return { error: "Enter the minimum amount in dollars, for example 1000000." };
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  if (!fundingSearchReady()) return { error: FORM_D_NOT_SET_UP };
  const supabase = await createClient();
  const { data: requestId, error } = await supabase.rpc("enqueue_job", {
    ws: r.ws.id,
    kind: "funding_search",
    payload: { state: state === "ALL" ? "all" : state, industry, days, ...(minAmount ? { min_amount: Math.round(minAmount) } : {}) },
  });
  if (error || !requestId) {
    if (error) console.error("[leads] enqueue_job funding_search failed", error.code ?? "", error.message);
    return { error: error?.code === "P0001" ? "Too many searches this hour. Try again later." : "We couldn't start the search." };
  }
  return { requestId: String(requestId) };
}

export async function addCompanies(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  // The rows come back from the browser as JSON: parse, type-check and cap them.
  const picked = cleanPickedCompanies(fd.getAll("company"));
  if (!picked.length) return { error: "Tick the businesses you want to add." };
  const supabase = await createClient();
  const rows = picked.map((c) => ({
    name: c.name,
    domain: c.domain,
    website: c.website,
    phone: c.phone,
    email: c.email,
    address: c.address,
    city: c.city,
    postcode: c.postcode,
    country: c.country,
    category: c.category,
    lat: c.lat,
    lon: c.lon,
    source: c.source,
  }));
  // One statement; companies already saved (same domain, or same name and listing) are skipped.
  const { data: added, error } = await supabase.rpc("add_companies", { ws: r.ws.id, rows });
  if (error) {
    console.error("[leads] add_companies failed", error.code ?? "", error.message);
    return { error: error.code === "22023" ? error.message : "We couldn't add those companies. Try again." };
  }
  refresh();
  const n = Number(added ?? 0);
  const skipped = picked.length - n;
  const base = n ? `Added ${n} ${n === 1 ? "company" : "companies"} to your leads.` : "Those are already in your leads.";
  return { ok: n && skipped ? `${base} ${skipped} ${skipped === 1 ? "was" : "were"} already there.` : base };
}

export async function addCompany(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const name = String(fd.get("name") ?? "").trim().slice(0, 200);
  const typed = String(fd.get("website") ?? "").trim().slice(0, 300);
  if (!name) return { error: "Enter the company name." };
  const website = typed ? httpUrl(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`, 300) : null;
  if (typed && !website) return { error: "Enter a website like acme.com or https://acme.com." };
  const user = await currentUser();
  const supabase = await createClient();
  const { error } = await supabase.from("companies").insert({
    workspace_id: r.ws.id,
    name,
    website,
    domain: domainOf(website),
    created_by: user?.id,
  });
  if (error) return { error: error.code === "23505" ? "That company is already in your leads." : "We couldn't add the company." };
  refresh();
  return { ok: "Added" };
}

/**
 * Enrich one company: website -> people -> emails -> checks. With the worker
 * on, it runs there (and may use paid lookups within the owner's cap);
 * otherwise it runs inline here, free sources only. People found are
 * business contacts with consent 'none'.
 */
export async function enrichCompany(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  const supabase = await createClient();
  if (workerEnabled()) {
    // The page follows the job and refreshes when it ends (useJobForm).
    const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "enrich_company", payload: { company_id: id } });
    if (error || !requestId) {
      if (error) console.error("[leads] enqueue enrich failed", error.code ?? "", error.message);
      return { error: error?.code === "P0001" ? "Too many background jobs this hour. Try again later." : "We couldn't start enrichment. Try again." };
    }
    return { requestId: String(requestId), ok: "Finding people and emails…" };
  }
  const user = await currentUser();
  const result = await enrichCompanyInline(supabase, r.ws.id, id, user?.id ?? null);
  refresh();
  if (!result.ok) return { error: result.error ?? "Enrichment failed." };
  const s = result.summary;
  return { ok: s ? `Found ${s.people_found} people and ${s.emails_found} emails.` : "Done." };
}

export async function addDeal(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const title = String(fd.get("title") ?? "").trim().slice(0, 200);
  const value = Math.max(0, Math.round(Number(String(fd.get("value") ?? "0").replace(/[^0-9.]/g, "")) * 100) || 0);
  const companyId = String(fd.get("company_id") ?? "") || null;
  if (!title) return { error: "Give the deal a name." };
  const user = await currentUser();
  const supabase = await createClient();
  const { error } = await supabase.from("deals").insert({ workspace_id: r.ws.id, title, value_cents: value, company_id: companyId, created_by: user?.id });
  if (error) return { error: "We couldn't add the deal." };
  refresh();
  return { ok: "Added" };
}

export async function moveDeal(fd: FormData): Promise<void> {
  const stage = String(fd.get("stage") ?? "");
  if (!["lead", "qualified", "booked", "won", "lost"].includes(stage)) return;
  const supabase = await createClient();
  await supabase.from("deals").update({ stage }).eq("id", String(fd.get("id") ?? ""));
  refresh();
}

export async function suppress(fd: FormData): Promise<void> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return;
  const value = String(fd.get("value") ?? "").trim().toLowerCase();
  if (!value) return;
  const user = await currentUser();
  const supabase = await createClient();
  await supabase.from("suppressions").insert({ workspace_id: r.ws.id, value, reason: "manual", created_by: user?.id });
  refresh();
}
