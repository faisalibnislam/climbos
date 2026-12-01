// "Why suggested" lines for lists and detail views: which parts of the
// business profile a company or a signal matches (packages/leads/src/business-profile/
// why.ts), worked out on the server (or in the desktop window) for the rows on
// screen only: one read of the profile, one of the rows' facts, titles and
// relevant signals.

import { whyCompany, whySignal, type ProfileTargets } from "@climbos/leads/business-profile";
import type { ScoreReason } from "@climbos/leads";
import type { createClient } from "@/lib/supabase/server";
import { loadProfileTargets } from "@/lib/business-profile-targets";

type Supabase = Awaited<ReturnType<typeof createClient>>;

type CompanyFacts = { id: string; category: string | null; city: string | null; country: string | null; address: string | null; facts: { employees?: { count?: number | null } } | null; score_reasons: ScoreReason[] | null; industries: { name?: string }[] | null };

/** Each company's line (empty when nothing in the profile matches). At most 100 ids. */
export async function whyForCompanies(supabase: Supabase, workspaceId: string, ids: readonly string[], targets?: ProfileTargets): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const some = [...new Set(ids)].slice(0, 100);
  if (!some.length) return out;
  const [t, companies, contacts, signals] = await Promise.all([
    targets ?? loadProfileTargets(supabase, workspaceId),
    supabase.from("companies").select("id, category, city, country, address, facts, score_reasons, industries:enrichment->industries").eq("workspace_id", workspaceId).in("id", some),
    supabase.from("contacts").select("company_id, role").eq("workspace_id", workspaceId).in("company_id", some).not("role", "is", null).limit(1000),
    supabase.from("company_signals").select("company_id, id, kind, title, reason, topic_id").eq("workspace_id", workspaceId).in("company_id", some).eq("status", "active").gt("relevance", 0).order("relevance", { ascending: false }).limit(400),
  ]);
  if (t.empty) return out;
  const titles = new Map<string, string[]>();
  for (const c of (contacts.data ?? []) as { company_id: string; role: string }[]) titles.set(c.company_id, [...(titles.get(c.company_id) ?? []), c.role]);
  const sigs = new Map<string, { id: string; kind: string; text: string; topicId: string | null }[]>();
  for (const s of (signals.data ?? []) as { company_id: string; id: string; kind: string; title: string; reason: string | null; topic_id: string | null }[]) {
    sigs.set(s.company_id, [...(sigs.get(s.company_id) ?? []), { id: s.id, kind: s.kind, text: [s.title, s.reason].filter(Boolean).join(". "), topicId: s.topic_id }]);
  }
  for (const c of (companies.data ?? []) as CompanyFacts[]) {
    const why = whyCompany(
      t,
      {
        category: c.category,
        industryText: Array.isArray(c.industries) ? c.industries.map((x) => x?.name ?? "").filter(Boolean).join(" · ") : null,
        city: c.city,
        country: c.country,
        address: c.address,
        employees: c.facts?.employees?.count ?? null,
        titles: titles.get(c.id) ?? [],
        reasons: c.score_reasons ?? null,
      },
      sigs.get(c.id) ?? [],
    );
    if (why.text) out.set(c.id, why.text);
  }
  return out;
}

/** Each signal's line (what it matches: a trigger, a pain, an offer, a competitor). */
export async function whyForSignals(supabase: Supabase, workspaceId: string, signals: readonly { id: string; kind: string; title: string; reason?: string | null; topic_id?: string | null }[], targets?: ProfileTargets): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!signals.length) return out;
  const t = targets ?? (await loadProfileTargets(supabase, workspaceId));
  if (t.empty) return out;
  for (const s of signals) {
    const why = whySignal(t, { id: s.id, kind: s.kind, text: [s.title, s.reason].filter(Boolean).join(". "), topicId: s.topic_id ?? null });
    if (why.text) out.set(s.id, why.text);
  }
  return out;
}
