// Shared worker helpers for buying intent: writing detector signals (each
// event once), and a workspace's intent settings (watched kinds, the words
// for its offer).

import type { SignalDraft } from "@climbos/leads";
import { intentTerms, isSignalKind, type SignalKind, type Term } from "@climbos/leads/intent";
import type { ProfileTargets } from "@climbos/leads/business-profile";
import type { Queryable } from "./db";
import { loadTargets } from "./business-profile";

export type IntentContext = {
  /** Kinds the workspace turned off. */
  off: Set<SignalKind>;
  terms: Term[];
  keywords: string[];
  offerings: string | null;
  aiMatch: boolean;
  /** The business profile's targets (profileTargets): terms come from them. */
  targets: ProfileTargets;
};

export async function loadIntentContext(q: Queryable, workspaceId: string): Promise<IntentContext> {
  const row = (
    await q.query<{ watch: Record<string, unknown> | null; keywords: string[] | null; offerings: string | null; ai_match: boolean | null }>(
      `select s.watch, s.keywords, b.offerings, s.ai_match
       from (select 1) one
       left join public.intent_settings s on s.workspace_id = $1
       left join public.business_profiles b on b.workspace_id = $1`,
      [workspaceId],
    )
  ).rows[0];
  const off = new Set<SignalKind>();
  for (const [k, v] of Object.entries(row?.watch ?? {})) if (isSignalKind(k) && v === false) off.add(k);
  const keywords = row?.keywords ?? [];
  // The words for what the team sells: the profile's keywords and pains, its offers and their problems, the
  // intent keywords and the first profile's offerings (tenders, mentions, news and job posts match on them).
  const targets = await loadTargets(q, workspaceId);
  const terms = targets.terms.length ? targets.terms : intentTerms({ offerings: row?.offerings, keywords });
  return { off, keywords, offerings: row?.offerings ?? null, terms, aiMatch: row?.ai_match ?? true, targets };
}

/**
 * Inserts signals for a company (or a person), skipping any event already
 * recorded (same kind and dedupe key for the same company or person) and any
 * kind the workspace turned off. Returns the signals actually added.
 */
export async function insertSignals(
  q: Queryable,
  target: { workspaceId: string; companyId: string | null; contactId?: string | null },
  drafts: readonly SignalDraft[],
  off: ReadonlySet<SignalKind> = new Set(),
): Promise<SignalDraft[]> {
  const added: SignalDraft[] = [];
  for (const s of drafts) {
    if (off.has(s.kind)) continue;
    const contact = s.contactId ?? target.contactId ?? null;
    const params = [
      target.workspaceId,
      target.companyId,
      contact,
      s.kind,
      s.title.slice(0, 300) || s.kind,
      JSON.stringify(s.detail ?? {}).length <= 8000 ? JSON.stringify(s.detail ?? {}) : "{}",
      s.strength ?? null,
      s.eventAt ?? null,
      s.source ?? null,
      s.sourceUrl && /^https?:\/\//.test(s.sourceUrl) ? s.sourceUrl.slice(0, 2000) : null,
      s.reason?.slice(0, 200) || null,
      s.dedupeKey?.slice(0, 300) || null,
    ];
    const r = await q.query<{ id: string }>(
      `insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, detail, strength, event_at, source, source_url, reason, dedupe_key)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)
       on conflict (workspace_id, kind, dedupe_key, coalesce(contact_id, company_id)) where dedupe_key is not null do nothing
       returning id`,
      params,
    );
    if (r.rows.length) added.push(s);
  }
  return added;
}

/** Records that a detector looked at a company (with what it learned for next time, or why it failed). */
export async function markChecked(q: Queryable, t: { workspaceId: string; companyId: string }, detector: string, state: Record<string, unknown> = {}, error: string | null = null) {
  await q.query(
    `insert into public.company_intent_checks (company_id, workspace_id, detector, checked_at, state, error)
     values ($1, $2, $3, now(), $4::jsonb, $5)
     on conflict (company_id, detector) do update set checked_at = now(), state = excluded.state, error = excluded.error`,
    [t.companyId, t.workspaceId, detector, JSON.stringify(state), error?.slice(0, 300) ?? null],
  );
}
