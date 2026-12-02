import "server-only";
// Re-scoring for the web app: the fit score from what is already stored, through the signed-in
// user's Supabase client so row-level security applies. Enrichment itself runs as a manual run
// (Enrich, components/manual-run) on the worker; the inline path for a few companies went with
// the old "Find people and emails" button (UX audit, 2026-12-02).

import { scoreStoredCompany, type ScoreProfile, type StoredCompany } from "@climbos/leads";
import type { createClient } from "@/lib/supabase/server";
import { loadProfileTargets } from "@/lib/business-profile-targets";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The fit score's targets: the business profile's who-buys and exclusions (profileTargets), older lead targets where it's empty. */
export async function loadScoreProfile(supabase: Supabase, workspaceId: string): Promise<ScoreProfile> {
  return (await loadProfileTargets(supabase, workspaceId)).score;
}

const RESCORE_PAGE = 1000;
const ID_CHUNK = 100;
const COMPANY_COLUMNS = "id, name, domain, category, city, country, address, website, email, phone, tech, facts, hiring, tech_read_at, contacts(email_status)";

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
      const s = scoreStoredCompany({ ...c, tech_read: !!(c as { tech_read_at?: string | null }).tech_read_at }, profile);
      return { id: c.id, score: s.score, reasons: s.reasons, excluded: s.excluded?.text ?? null };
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
