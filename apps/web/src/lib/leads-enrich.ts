import "server-only";
// Inline enrichment for the web app (when the worker is off, or for a few
// companies at once). Same pipeline and the same writes as the worker's
// enrich_company task (apps/worker/src/tasks/enrich-company.ts), through the
// signed-in user's Supabase client so row-level security applies.
//
// Inline runs never use paid lookups: those only run on the worker, where
// the monthly cap is enforced across the whole job.

import {
  enrichCompanyPeople,
  nodeMxResolver,
  planEnrichmentWrite,
  profileFromBusiness,
  reacherVerify,
  scoreLead,
  type ExistingCompany,
  type ExistingContact,
  type ScoreProfile,
} from "@climbos/leads";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export const INLINE_ENRICH_MAX = 5;

export async function loadScoreProfile(supabase: Supabase, workspaceId: string): Promise<ScoreProfile> {
  const [{ data: s }, { data: bp }] = await Promise.all([
    supabase.from("lead_settings").select("target_categories, target_locations, target_tech, min_people, max_people").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("business_profiles").select("customers, locations").eq("workspace_id", workspaceId).maybeSingle(),
  ]);
  const hasTargets = s && (s.target_categories?.length || s.target_locations?.length || s.target_tech?.length);
  const base = hasTargets
    ? { categories: s.target_categories as string[], locations: s.target_locations as string[], tech: s.target_tech as string[] }
    : profileFromBusiness(bp as { customers: string | null; locations: string[] } | null);
  return { ...base, minPeople: s?.min_people ?? null, maxPeople: s?.max_people ?? null };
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

export type InlineResult = { ok: boolean; error?: string; summary?: { people_found: number; people_added: number; emails_found: number; verified: number; score: number } };

export async function enrichCompanyInline(
  supabase: Supabase,
  workspaceId: string,
  companyId: string,
  userId: string | null,
  trigger: "manual" | "bulk" = "manual",
): Promise<InlineResult> {
  const [{ data: company }, { data: contacts }, profile] = await Promise.all([
    supabase.from("companies").select("id, name, website, domain, email, phone, address, city, country, category, enrichment").eq("id", companyId).eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("contacts").select("id, full_name, email, email_status").eq("company_id", companyId).eq("workspace_id", workspaceId),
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

  const outcome = await enrichCompanyPeople(
    { name: company.name, website: company.website, domain: company.domain },
    { resolveMx: nodeMxResolver, reacher: reacherFromEnv(), allowPaid: false, maxPeople: 12 },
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
  for (const { key, ...c } of plan.inserts) {
    const row = { ...c, workspace_id: workspaceId, company_id: companyId, created_by: userId };
    let { data } = await supabase.from("contacts").insert(row).select("id").maybeSingle();
    // Email already used by another contact in the workspace: keep the person without it.
    if (!data && c.email) ({ data } = await supabase.from("contacts").insert({ ...row, email: null, email_status: null, email_check: null, email_checked_at: null }).select("id").maybeSingle());
    if (data) ids.set(key, data.id);
  }
  for (const u of plan.updates) {
    ids.set(u.key, u.id);
    if (Object.keys(u.patch).length) await supabase.from("contacts").update({ ...u.patch, updated_at: at }).eq("id", u.id).eq("workspace_id", workspaceId);
  }
  await supabase.from("enrichment_log").insert(plan.log.map((l) => logRow(l, l.contactKey ? (ids.get(l.contactKey) ?? null) : null)));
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

/** Re-scores companies from what is already stored (no fetching). */
export async function rescoreCompanies(supabase: Supabase, workspaceId: string, companyIds?: string[]): Promise<number> {
  const profile = await loadScoreProfile(supabase, workspaceId);
  let q = supabase
    .from("companies")
    .select("id, category, city, country, address, website, email, phone, tech, contacts(email_status)")
    .eq("workspace_id", workspaceId)
    .limit(1000);
  if (companyIds?.length) q = q.in("id", companyIds);
  const { data } = await q;
  const rank = { valid: 3, risky: 2, unverified: 1, invalid: 0 } as const;
  const at = new Date().toISOString();
  let n = 0;
  for (const c of data ?? []) {
    const people = (c.contacts as { email_status: keyof typeof rank | null }[] | null) ?? [];
    const best = people.map((p) => p.email_status).filter((s): s is keyof typeof rank => !!s).sort((a, b) => rank[b] - rank[a])[0] ?? null;
    const s = scoreLead(
      {
        category: c.category,
        city: c.city,
        country: c.country,
        address: c.address,
        website: c.website,
        email: c.email,
        phone: c.phone,
        tech: (c.tech as { name: string }[] | null) ?? [],
        peopleCount: people.length,
        bestEmailStatus: best ?? (c.email ? "unverified" : null),
      },
      profile,
    );
    const { error } = await supabase.from("companies").update({ fit_score: s.score, score_reasons: s.reasons, scored_at: at }).eq("id", c.id).eq("workspace_id", workspaceId);
    if (!error) n++;
  }
  return n;
}
