"use server";

// Admin › Websites (docs/site-intent.md): add, change and remove the team's
// websites, and how strong each website signal is. Owner and Admins; the
// database checks (save_workspace_site, remove_workspace_site,
// save_site_bands in supabase/migrations/20261203100000_site_intent.sql) and
// writes the audit entries, so the desktop twin runs these as they are.

import { revalidatePath } from "next/cache";
import { PAGE_KINDS, SITE_SIGNALS, isSiteBand } from "@climbos/leads/site";
import type { SaveResult } from "@/lib/autosave";
import { createClient } from "@/lib/supabase/server";
import type { FormState } from "./actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The database's own words for a refusal it explains; a plain fallback otherwise. */
function said(error: { message?: string } | null, fallback: string): string {
  const m = error?.message ?? "";
  return /^(Only|Give the|Add one|"|Pick how|Keep |The privacy|Up to|Each |.* is already set up|Website not found|Workspace not found)/.test(m) ? m : fallback;
}

/** The site's settings from the form. Rules come as rule_prefix_N / rule_kind_N pairs. */
function settingsOf(fd: FormData) {
  const rules: { prefix: string; kind: string }[] = [];
  for (const [k, v] of fd.entries()) {
    const m = /^rule_prefix_(\d{1,2})$/.exec(k);
    if (!m) continue;
    const prefix = String(v).trim();
    const kind = String(fd.get(`rule_kind_${m[1]}`) ?? "");
    if (prefix && (PAGE_KINDS as readonly string[]).includes(kind)) rules.push({ prefix: prefix.startsWith("/") ? prefix : `/${prefix}`, kind });
  }
  return {
    name_in: String(fd.get("name") ?? "").trim(),
    domains_in: String(fd.get("domains") ?? "")
      .split(/[\s,;]+/)
      .map((d) => d.trim())
      .filter(Boolean)
      .slice(0, 20),
    consent_in: String(fd.get("consent") ?? "banner"),
    strict_in: fd.get("strict") === "on",
    rules_in: rules.slice(0, 50),
    add_contacts_in: fd.get("add_contacts") === "on",
    retention_in: Number(fd.get("retention") ?? 90) || 90,
    banner_in: String(fd.get("banner_text") ?? "").trim() || null,
    policy_in: String(fd.get("policy_url") ?? "").trim() || null,
  };
}

/** Adds a website (no `site`) or changes one. */
export async function saveSite(_: FormState, fd: FormData): Promise<FormState> {
  const ws = String(fd.get("workspace") ?? "");
  const site = String(fd.get("site") ?? "");
  if (!UUID.test(ws)) return { error: "Pick a workspace." };
  if (site && !UUID.test(site)) return { error: "Website not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_workspace_site", { ws, site: site || null, ...settingsOf(fd) });
  if (error) return { error: said(error, "We couldn't save the website. Try again.") };
  // The daily cap on people added from forms has its own check (set_site_form_cap); unchanged values are a no-op.
  const cap = Number(fd.get("form_cap"));
  const id = site || String(data ?? "");
  if (fd.has("form_cap") && Number.isInteger(cap) && UUID.test(id)) {
    const { error: capError } = await supabase.rpc("set_site_form_cap", { site: id, cap });
    if (capError) return { error: said(capError, "We couldn't save the daily limit. Try again.") };
  }
  // Companies visiting the site (company level only, with consent): its own check (set_site_reveal), a no-op when unchanged.
  if (fd.has("reveal_max") && UUID.test(id)) {
    const max = Number(fd.get("reveal_max"));
    const { error: revealError } = await supabase.rpc("set_site_reveal", { site: id, on_in: fd.get("reveal") === "on", daily_max: Number.isInteger(max) ? max : 500, paid_in: fd.get("reveal_paid") === "on" });
    if (revealError) return { error: said(revealError, "We couldn't save the company setting. Try again.") };
  }
  revalidatePath("/admin/websites");
  return { ok: site ? "Saved" : "Website added. Paste the snippet into your site.", link: String(data ?? "") };
}

/** Autosave for an existing website's settings. */
export async function saveSiteSettings(fd: FormData): Promise<SaveResult> {
  const r = await saveSite(undefined, fd);
  return r?.error ? { error: r.error } : { ok: true };
}

export async function removeSite(_: FormState, fd: FormData): Promise<FormState> {
  const site = String(fd.get("site") ?? "");
  if (!UUID.test(site)) return { error: "Website not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_workspace_site", { site });
  if (error) return { error: said(error, "We couldn't remove the website. Try again.") };
  revalidatePath("/admin/websites");
  return { ok: "Removed. The script stops sending within a few minutes." };
}

/** How strong each website signal is, per workspace (band_<signal> = very_high … very_low, off; missing = default). */
export async function saveSiteBands(fd: FormData): Promise<SaveResult> {
  const ws = String(fd.get("workspace") ?? "");
  if (!UUID.test(ws)) return { error: "Pick a workspace." };
  const bands: Record<string, string> = {};
  for (const s of SITE_SIGNALS) {
    const v = String(fd.get(`band_${s}`) ?? "");
    if (v && isSiteBand(v)) bands[s] = v;
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_site_bands", { ws, bands_in: bands });
  if (error) return { error: said(error, "Couldn't save") };
  return { ok: true };
}

/** "Add company to leads" from the companies visiting your site (add_site_company_to_leads). Returns the lead company's id. */
export async function addSiteCompanyToLeads(row: string): Promise<{ ok: true; companyId: string } | { error: string }> {
  if (!UUID.test(row)) return { error: "Company not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("add_site_company_to_leads", { row_id: row });
  if (error) return { error: /^(Only|That domain|Company not found)/.test(error.message ?? "") ? error.message : "We couldn't add the company. Try again." };
  return { ok: true, companyId: String(data ?? "") };
}

/** Hides a visiting company from the list (dismiss_site_company). */
export async function dismissSiteCompany(row: string): Promise<{ ok: true } | { error: string }> {
  if (!UUID.test(row)) return { error: "Company not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("dismiss_site_company", { row_id: row });
  if (error) return { error: /^(Only|Company not found)/.test(error.message ?? "") ? error.message : "We couldn't hide the company. Try again." };
  return { ok: true };
}
