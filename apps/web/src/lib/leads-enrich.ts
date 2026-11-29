import "server-only";
// Inline enrichment for the web app (when the worker is off, or for a few
// companies at once). Same pipeline and the same writes as the worker's
// enrich_company task (apps/worker/src/tasks/enrich-company.ts), through the
// signed-in user's Supabase client so row-level security applies.
//
// Inline runs never use paid lookups: those only run on the worker, where
// the monthly cap is enforced across the whole job. The free hiring and
// company-facts steps run here too (Companies House and SEC EDGAR only when
// COMPANIES_HOUSE_API_KEY and SEC_USER_AGENT are set for the web app).

import {
  enrichCompanyPeople,
  findHiring,
  lookupCompanyFacts,
  nodeMxResolver,
  planEnrichmentWrite,
  reacherVerify,
  scoreProfileFrom,
  scoreStoredCompany,
  type ExistingCompany,
  type ExistingContact,
  type ScoreProfile,
  type StoredCompany,
} from "@climbos/leads";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export const INLINE_ENRICH_MAX = 5;

export async function loadScoreProfile(supabase: Supabase, workspaceId: string): Promise<ScoreProfile> {
  const [{ data: s }, { data: bp }] = await Promise.all([
    supabase.from("lead_settings").select("target_categories, target_locations, target_tech, min_people, max_people").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("business_profiles").select("customers, locations").eq("workspace_id", workspaceId).maybeSingle(),
  ]);
  return scoreProfileFrom(s, bp as { customers: string | null; locations: string[] } | null);
}

function reacherFromEnv() {
  const baseUrl = process.env.REACHER_URL?.trim();
  if (!baseUrl) return undefined;
  return (email: string) =>
    reacherVerify(email, {
      baseUrl,
      secret: process.env.REACHER_SECRET?.trim() || undefined,
      fromEmail: process.env.REACHER_FROM_EMAIL?.trim() || undefined,
      helloName: process.env.REACHER_HELLO_NAME?.trim() || undefined,
      timeoutMs: 20_000,
    });
}

export type InlineResult = { ok: boolean; error?: string; summary?: { people_found: number; people_added: number; emails_found: number; phones_found: number; verified: number; score: number } };

export async function enrichCompanyInline(
  supabase: Supabase,
  workspaceId: string,
  companyId: string,
  userId: string | null,
  trigger: "manual" | "bulk" = "manual",
): Promise<InlineResult> {
  const [{ data: company }, { data: contacts }, profile] = await Promise.all([
    supabase
      .from("companies")
      .select("id, name, website, domain, email, phone, address, city, postcode, country, category, enrichment, hiring, facts")
      .eq("id", companyId)
      .eq("workspace_id", workspaceId)
      .maybeSingle(),
    supabase.from("contacts").select("id, full_name, email, email_status, linkedin_url, enrichment").eq("company_id", companyId).eq("workspace_id", workspaceId),
    loadScoreProfile(supabase, workspaceId),
  ]);
  if (!company) return { ok: false, error: "Company not found." };
  const { data: run, error: runError } = await supabase
    .from("enrichment_runs")
    .insert({ workspace_id: workspaceId, company_id: companyId, trigger, requested_by: userId })
    .select("id")
    .single();
  if (runError || !run) return { ok: false, error: "We couldn't start enrichment." };
  const fail = async (error: string) => {
    await supabase.from("enrichment_runs").update({ status: "failed", error: error.slice(0, 1000), finished_at: new Date().toISOString() }).eq("id", run.id);
    return { ok: false, error };
  };
  if (!company.website) return fail("This company has no website to read.");

  const registry = { companiesHouseKey: process.env.COMPANIES_HOUSE_API_KEY?.trim() || null, secUserAgent: process.env.SEC_USER_AGENT?.trim() || null };
  const outcome = await enrichCompanyPeople(
    { name: company.name, website: company.website, domain: company.domain, country: company.country, postcode: company.postcode, city: company.city },
    {
      resolveMx: nodeMxResolver,
      reacher: reacherFromEnv(),
      allowPaid: false,
      maxPeople: 12,
      findHiring: (boards) => findHiring(boards),
      findFacts: (c) => lookupCompanyFacts(c, registry),
    },
  ).catch((e: unknown) => ({ error: e instanceof Error ? e.message : "Enrichment failed." }));
  if ("error" in outcome) return fail(outcome.error);
  const at = new Date().toISOString();
  const plan = planEnrichmentWrite({ company: company as ExistingCompany, outcome, existingContacts: (contacts ?? []) as ExistingContact[], profile, at });
  const logRow = (l: (typeof plan.log)[number], contactId: string | null) => ({
    workspace_id: workspaceId,
    run_id: run.id,
    company_id: companyId,
    contact_id: contactId,
    source: l.source,
    ok: l.ok,
    fields: l.fields,
    confidence: l.confidence,
    cost_credits: l.cost_credits,
    paid: l.paid,
    ms: l.ms,
    note: l.note,
    error: l.error,
  });
  if (!outcome.facts) {
    await supabase.from("enrichment_log").insert(plan.log.map((l) => logRow(l, null)));
    return fail(outcome.log[0]?.error ?? "Couldn't read the website.");
  }

  await supabase.from("companies").update(plan.companyPatch).eq("id", companyId).eq("workspace_id", workspaceId);
  const ids = new Map<string, string>();
  const rows = plan.inserts.map(({ key, ...c }) => ({ key, row: { ...c, workspace_id: workspaceId, company_id: companyId, created_by: userId } }));
  // Everyone in one insert. Rows are matched back by name and email, so the order
  // the database returns them in doesn't matter.
  const sig = (r: { full_name?: string | null; email?: string | null }) => `${r.full_name ?? ""}\u0000${r.email ?? ""}`;
  const { data: inserted, error: insertError } = rows.length
    ? await supabase.from("contacts").insert(rows.map((r) => r.row)).select("id, full_name, email")
    : { data: [], error: null };
  if (!insertError && inserted?.length === rows.length) {
    const bySig = new Map<string, string[]>();
    for (const c of inserted) bySig.set(sig(c), [...(bySig.get(sig(c)) ?? []), c.id]);
    for (const r of rows) {
      const id = bySig.get(sig(r.row))?.shift();
      if (id) ids.set(r.key, id);
    }
  } else {
    // One email is already used by another contact in the workspace: add them one
    // by one, keeping that person without the email.
    for (const { key, row } of rows) {
      let { data } = await supabase.from("contacts").insert(row).select("id").maybeSingle();
      if (!data && row.email) ({ data } = await supabase.from("contacts").insert({ ...row, email: null, email_status: null, email_check: null, email_checked_at: null }).select("id").maybeSingle());
      if (data) ids.set(key, data.id);
    }
  }
  for (const u of plan.updates) ids.set(u.key, u.id);
  await Promise.all(
    plan.updates
      .filter((u) => Object.keys(u.patch).length)
      .map((u) => supabase.from("contacts").update({ ...u.patch, updated_at: at }).eq("id", u.id).eq("workspace_id", workspaceId)),
  );
  await supabase.from("enrichment_log").insert(plan.log.map((l) => logRow(l, l.contactKey ? (ids.get(l.contactKey) ?? null) : null)));
  if (plan.signals.length) {
    await supabase.rpc("record_company_signals", { company: companyId, signals: plan.signals.map((s) => ({ kind: s.kind, title: s.title.slice(0, 300), detail: s.detail })) });
  }
  await supabase.from("enrichment_runs").update({ status: "done", cost_credits: plan.costCredits, summary: plan.summary, finished_at: at }).eq("id", run.id);
  await supabase.from("activities").insert({
    workspace_id: workspaceId,
    company_id: companyId,
    kind: "enrich.run",
    title: `Enriched: ${plan.summary.people_found} people, ${plan.summary.emails_found} emails (${plan.summary.verified} verified), score ${plan.summary.score}`,
    details: { run_id: run.id, ...plan.summary },
    actor_id: userId,
  });
  return { ok: true, summary: plan.summary };
}

const RESCORE_PAGE = 1000;
const ID_CHUNK = 100;
const COMPANY_COLUMNS = "id, category, city, country, address, website, email, phone, tech, facts, hiring, contacts(email_status)";

/**
 * Re-scores companies from what is already stored (no fetching): reads them a
 * page at a time (past the API's 1,000-row cap), scores each page here and
 * writes it back with one apply_fit_scores call. Returns how many changed.
 */
export async function rescoreCompanies(supabase: Supabase, workspaceId: string, companyIds?: string[]): Promise<number> {
  const profile = await loadScoreProfile(supabase, workspaceId);
  const write = async (rows: (StoredCompany & { id: string })[]) => {
    if (!rows.length) return 0;
    const scores = rows.map((c) => {
      const s = scoreStoredCompany(c, profile);
      return { id: c.id, score: s.score, reasons: s.reasons };
    });
    const { data, error } = await supabase.rpc("apply_fit_scores", { ws: workspaceId, scores });
    if (error) throw new Error(`apply_fit_scores: ${error.message}`);
    return Number(data ?? 0);
  };
  let n = 0;
  if (companyIds?.length) {
    // Short id lists keep the request URL small.
    for (let i = 0; i < companyIds.length; i += ID_CHUNK) {
      const { data, error } = await supabase.from("companies").select(COMPANY_COLUMNS).eq("workspace_id", workspaceId).in("id", companyIds.slice(i, i + ID_CHUNK));
      if (error) throw new Error(`load companies: ${error.message}`);
      n += await write((data ?? []) as unknown as (StoredCompany & { id: string })[]);
    }
    return n;
  }
  let after: string | null = null;
  for (;;) {
    let q = supabase.from("companies").select(COMPANY_COLUMNS).eq("workspace_id", workspaceId).order("id").limit(RESCORE_PAGE);
    if (after) q = q.gt("id", after);
    const { data, error } = await q;
    if (error) throw new Error(`load companies: ${error.message}`);
    const rows = (data ?? []) as unknown as (StoredCompany & { id: string })[];
    n += await write(rows);
    if (rows.length < RESCORE_PAGE) return n;
    after = rows[rows.length - 1]!.id;
  }
}
