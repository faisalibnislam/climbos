"use server";

import { refresh } from "next/cache";
import { enrichFromWebsite, findLocalBusinesses, guessEmails, type Company } from "@climbos/leads";
import { workerEnabled } from "@/lib/jobs";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

/** Inline search: the results. Worker search: the job request to follow (its result has the same companies). */
export type FoundState =
  | { error?: string; companies?: Company[]; place?: string; attribution?: string; requestId?: string }
  | undefined;

async function editableWorkspace(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Viewers can't change leads. Ask an owner or editor." as const };
  return { ws };
}

function domainOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

export async function searchBusinesses(_: FoundState, fd: FormData): Promise<FoundState> {
  const category = String(fd.get("category") ?? "").trim().slice(0, 60);
  const place = String(fd.get("place") ?? "").trim().slice(0, 120);
  if (!category || !place) return { error: "Enter what kind of business and where, for example: dentist, Leeds." };
  if (workerEnabled()) {
    // The worker searches (and caches the answer for 7 days); the page follows the request.
    const r = await editableWorkspace(String(fd.get("slug") ?? ""));
    if ("error" in r) return { error: r.error };
    const supabase = await createClient();
    const { data: requestId, error } = await supabase.rpc("enqueue_job", {
      ws: r.ws.id,
      kind: "lead_search",
      payload: { category, place },
    });
    if (error || !requestId) return { error: error?.message ?? "We couldn't start the search." };
    return { requestId: String(requestId) };
  }
  try {
    const { companies, place: found } = await findLocalBusinesses({ category, place, limit: 60 });
    const { OSM_ATTRIBUTION } = await import("@climbos/leads");
    return { companies, place: found.name, attribution: OSM_ATTRIBUTION };
  } catch {
    return { error: "We couldn't search right now. The map service may be busy; try again in a minute." };
  }
}

export async function addCompanies(fd: FormData): Promise<void> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return;
  const user = await currentUser();
  const picked = fd.getAll("company").map((v) => JSON.parse(String(v)) as Company);
  if (!picked.length) return;
  const supabase = await createClient();
  const rows = picked.map((c) => ({
    workspace_id: r.ws.id,
    name: c.name.slice(0, 200),
    domain: c.domain ?? domainOf(c.website),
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
    created_by: user?.id,
  }));
  // Skip companies already saved (same domain); insert the rest one by one so one duplicate doesn't block all.
  for (const row of rows) {
    await supabase.from("companies").insert(row);
  }
  refresh();
}

export async function addCompany(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const name = String(fd.get("name") ?? "").trim().slice(0, 200);
  const website = String(fd.get("website") ?? "").trim().slice(0, 300) || null;
  if (!name) return { error: "Enter the company name." };
  const user = await currentUser();
  const supabase = await createClient();
  const { error } = await supabase.from("companies").insert({
    workspace_id: r.ws.id,
    name,
    website: website && !website.startsWith("http") ? `https://${website}` : website,
    domain: domainOf(website),
    created_by: user?.id,
  });
  if (error) return { error: error.code === "23505" ? "That company is already in your leads." : "We couldn't add the company." };
  refresh();
  return { ok: "Added" };
}

/** Free enrichment from the company's own website; contacts found are business contacts with no consent yet. */
export async function enrichCompany(fd: FormData): Promise<void> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return;
  const id = String(fd.get("id") ?? "");
  const supabase = await createClient();
  const user = await currentUser();
  const { data: company } = await supabase.from("companies").select("*").eq("id", id).eq("workspace_id", r.ws.id).maybeSingle();
  if (!company?.website) return;

  const facts = await enrichFromWebsite(company.website).catch(() => null);
  const at = new Date().toISOString();
  if (!facts) {
    await supabase.from("activities").insert({ workspace_id: r.ws.id, company_id: id, kind: "enrich.failed", title: "Couldn't read the website", actor_id: user?.id });
    refresh();
    return;
  }
  const src = { source: "website", url: facts.url, at, cost_credits: 0 };
  const generic = facts.emails.find((e) => e.kind === "generic")?.address ?? null;
  const enrichment = { ...(company.enrichment ?? {}) };
  const update: Record<string, unknown> = { enriched_at: at, updated_at: at, tech: facts.tech, socials: facts.socials };
  if (!company.email && generic) { update.email = generic; enrichment.email = src; }
  if (!company.phone && facts.phones[0]) { update.phone = facts.phones[0].number; enrichment.phone = src; }
  if (!company.address && facts.address) { update.address = facts.address; enrichment.address = src; }
  enrichment.tech = src;
  enrichment.socials = src;
  update.enrichment = enrichment;
  await supabase.from("companies").update(update).eq("id", id);

  let added = 0;
  const domain = company.domain ?? domainOf(company.website);
  const known = facts.emails.map((e) => e.address);
  for (const p of facts.people.slice(0, 15)) {
    const parts = p.name.trim().split(/\s+/);
    const direct = facts.emails.find((e) => e.kind === "personal" && e.address.startsWith(parts[0].toLowerCase()));
    const guess = !direct && domain && parts.length >= 2 ? guessEmails({ firstName: parts[0], lastName: parts.at(-1)! }, domain, known)[0] : null;
    const { error } = await supabase.from("contacts").insert({
      workspace_id: r.ws.id,
      company_id: id,
      full_name: p.name,
      role: p.role,
      email: direct?.address ?? guess?.address ?? null,
      email_status: direct ? "unverified" : guess ? "unverified" : null,
      kind: "business",
      consent: "none",
      source: { kind: "website", url: p.foundOn },
      enrichment: direct
        ? { email: { source: "website", url: direct.foundOn, at, cost_credits: 0 } }
        : guess
          ? { email: { source: "pattern-guess", pattern: guess.pattern, confidence: guess.confidence, at, cost_credits: 0 } }
          : {},
      created_by: user?.id,
    });
    if (!error) added++;
  }
  await supabase.from("activities").insert({
    workspace_id: r.ws.id,
    company_id: id,
    kind: "enrich.website",
    title: `Enriched from website: ${facts.emails.length} emails, ${facts.phones.length} phones, ${added} people added`,
    details: { tech: facts.tech.map((t) => t.name), contactPage: facts.contactPage },
    actor_id: user?.id,
  });
  refresh();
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
