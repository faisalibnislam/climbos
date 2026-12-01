// The intelligence engine on the worker (docs/intelligence-plan.md, step 1).
// Per workspace, in this order, each in small pages:
//
//   1. mapTopics: signals not looked at yet get an intent topic (keyword
//      rules; e5 on the Mac where the rules only found a broad category and
//      the local model is on) and their relevance to the team's offers.
//   2. refreshScores: companies with new evidence (or new details, or a day
//      older for decay) get their four scores and explanations
//      (packages/leads/src/intel/scores.ts), written with apply_company_scores().
//   3. generateOpportunities: for the companies just scored, candidate problems
//      by rules (and local Qwen when on), matched to offers, with a
//      decision-maker; one row per company and problem. Status, assignee and
//      notes are the team's and never touched here.
//   4. explainTop (daily only): a cloud AI run explains the top unexplained
//      open opportunities, at most opportunity_weekly_cap per workspace in any
//      7 days (packages/runs/src/ai/opportunity-explain.ts). This supersedes
//      intent_match's "Likely need".
//
// Runs hourly (intel_refresh, new evidence only), in the daily intent pass
// (decay and AI) and in the rescore_companies job (a person asked).

import { scoreStoredCompany, type StoredCompany } from "@climbos/leads";
import { intentTerms, termMatches, cleanWeights, DEFAULT_STRENGTH, isSignalKind } from "@climbos/leads/intent";
import {
  buildCandidates,
  candidateScore,
  cleanBands,
  cleanProfiles,
  cleanScoreWeights,
  signalFreshness,
  keepCited,
  matchTopicRules,
  nearestTopic,
  parseDetails,
  pickDecisionMaker,
  problemKey,
  profileFor,
  relevanceToOffers,
  ruleDetails,
  scoreCompany,
  signalQuery,
  topicPassage,
  type Candidate,
  type ContactLite,
  type Evidence,
  type Offer,
  type OppEvidence,
  type ScoreSettings,
  type Topic,
  type TopicKind,
} from "@climbos/leads/intel";
import type { LocalProblem } from "@climbos/leads/models";
import { readLookalike } from "@climbos/leads/topics";
import { profileMatchText, type CompanyProfile } from "@climbos/leads/profile";
import { runAiWith, type CreateModelOptions, type LanguageModel } from "@climbos/plan/ai";
import { explainOpportunity, type ExplainEvidence } from "@climbos/runs/ai";
import { workspaceAiPorts } from "../ai";
import type { Database, Queryable } from "../db";
import { stopping, type JobContext } from "./context";
import { LOOKALIKE_SQL } from "./rescore";
import { buyerFitForOpportunities, signalRelevance, PAIN_OFFER_ID } from "@climbos/leads/business-profile";
import { COMPANY_PROFILE_SQL, loadTargets } from "../business-profile";
import { isUuid } from "../db";

export type IntelDeps = {
  db: Database;
  env?: NodeJS.ProcessEnv;
  createModel?: (o: CreateModelOptions) => LanguageModel;
  now?: () => Date;
  /** e5 vectors on the Mac (texts carry e5's "query: "/"passage: " prefixes); null when the step is off or the model isn't there. */
  embed?: (texts: string[]) => Promise<number[][] | null>;
  /** Qwen's candidate problems on the Mac; null when the step is off. */
  localProblems?: (input: { company: string; evidence: { id: string; text: string; date: string }[]; offers: string[] }) => Promise<LocalProblem[] | null>;
};

const MAP_PAGE = 400;
const MAP_PAGES = 5;
const SCORE_PAGE = 200;
const MAX_SCORED = 2000;

type TopicRow = { id: string; parent_id: string | null; kind: TopicKind; slug: string; name: string; keywords: string[]; workspace_id: string | null };
type OfferRow = { id: string; name: string; problems: string[]; industries: string[]; signals: string[]; buyer_titles: string[] };

export async function loadTopics(q: Queryable, ws: string): Promise<Topic[]> {
  const { rows } = await q.query<TopicRow>(
    "select id, parent_id, kind, slug, name, keywords, workspace_id from public.intent_topics where (workspace_id is null or workspace_id = $1) and archived_at is null",
    [ws],
  );
  return rows.map((t) => ({ id: t.id, parentId: t.parent_id, kind: t.kind, slug: t.slug, name: t.name, keywords: t.keywords ?? [], workspaceId: t.workspace_id }));
}

export async function loadOffers(q: Queryable, ws: string): Promise<Offer[]> {
  const { rows } = await q.query<OfferRow>(
    "select id, name, problems, industries, signals, buyer_titles from public.workspace_offers where workspace_id = $1 and archived_at is null order by position, created_at",
    [ws],
  );
  return rows.map((o) => ({ id: o.id, name: o.name, problems: o.problems, industries: o.industries, signals: o.signals, buyerTitles: o.buyer_titles }));
}

type SettingsRow = { weights: unknown; learned: { weights?: unknown } | null; score_weights: unknown; decay_profiles: unknown; bands: unknown; keywords: string[] | null; opportunity_ai: boolean | null; offerings: string | null };

export async function loadSettings(q: Queryable, ws: string): Promise<{ settings: ScoreSettings; keywords: string[]; offerings: string | null; ai: boolean }> {
  const r = (
    await q.query<SettingsRow>(
      `select s.weights, s.learned, s.score_weights, s.decay_profiles, s.bands, s.keywords, s.opportunity_ai, b.offerings
       from (select 1) one
       left join public.intent_settings s on s.workspace_id = $1
       left join public.business_profiles b on b.workspace_id = $1`,
      [ws],
    )
  ).rows[0];
  return {
    settings: {
      weights: cleanScoreWeights(r?.score_weights),
      profiles: cleanProfiles(r?.decay_profiles),
      bands: cleanBands(r?.bands),
      manual: cleanWeights(r?.weights),
      learned: cleanWeights(r?.learned?.weights),
    },
    keywords: r?.keywords ?? [],
    offerings: r?.offerings ?? null,
    ai: r?.opportunity_ai ?? true,
  };
}

// ---------------------------------------------------------------------------
// 1. Topics and relevance
// ---------------------------------------------------------------------------

export async function mapTopics(deps: IntelDeps, ws: string): Promise<{ mapped: number; byE5: number }> {
  // The business profile (profileTargets): offers, pains, keywords, triggers, competitors and exclusions.
  const { topics, targets } = await deps.db.asService(async (q) => ({ topics: await loadTopics(q, ws), targets: await loadTargets(q, ws) }));
  const byId = new Map(topics.map((t) => [t.id, t]));
  const specific = topics.filter((t) => t.kind !== "category");
  let topicVectors: { id: string; vector: number[] }[] | null | undefined;
  let mapped = 0;
  let byE5 = 0;
  for (let page = 0; page < MAP_PAGES; page++) {
    const rows = await deps.db.asService(async (q) =>
      (
        await q.query<{ id: string; kind: string; title: string; reason: string | null; excluded: string | null }>(
          `select s.id, s.kind, s.title, s.reason, c.profile_excluded as excluded
           from public.company_signals s left join public.companies c on c.id = s.company_id
           where s.workspace_id = $1 and s.relevance is null order by s.detected_at limit $2`,
          [ws, MAP_PAGE],
        )
      ).rows,
    );
    if (!rows.length) break;
    const out = rows.map((s) => {
      const text = [s.title, s.reason].filter(Boolean).join(". ");
      const m = matchTopicRules(text, topics, s.kind);
      return { s, text, m };
    });
    // e5 where the rules found only a broad category (by the signal's kind or by a category's own
    // keywords) or nothing, when the Mac's model is on.
    const weak = out.filter((x) => !x.m || x.m.by === "kind" || byId.get(x.m.topicId)?.kind === "category");
    if (weak.length && deps.embed && specific.length) {
      if (topicVectors === undefined) {
        const v = await deps.embed(specific.map(topicPassage)).catch(() => null);
        topicVectors = v && v.length === specific.length ? specific.map((t, i) => ({ id: t.id, vector: v[i]! })) : null;
      }
      if (topicVectors) {
        const vecs = await deps.embed(weak.map((x) => signalQuery(x.text))).catch(() => null);
        if (vecs && vecs.length === weak.length) {
          weak.forEach((x, i) => {
            const near = nearestTopic(vecs[i]!, topicVectors!);
            if (near) {
              x.m = near;
              byE5 += 1;
            }
          });
        }
      }
    }
    const updates = out.map(({ s, text, m }) => {
      const topicId = m?.topicId ?? null;
      // A company the profile excludes is never relevant; otherwise offers, pains, keywords, competitors, weighted by the triggers.
      let relevance = s.excluded ? 0 : signalRelevance(targets, { id: s.id, kind: s.kind, text, topicId }, byId).value;
      // Without offers or pains, the first profile's offerings text stands in.
      if (!s.excluded && !targets.offers.length && relevance < 1 && targets.terms.some((t) => termMatches(t, text))) relevance = 1;
      return { id: s.id, topic_id: topicId, relevance, by: m?.by ?? null };
    });
    await deps.db.asService((q) =>
      q.query(
        `update public.company_signals s set topic_id = u.topic_id, relevance = u.relevance,
           detail = case when u.by is null then s.detail else s.detail || jsonb_build_object('topic_by', u.by) end
         from jsonb_to_recordset($2::jsonb) as u(id uuid, topic_id uuid, relevance real, by text)
         where s.id = u.id and s.workspace_id = $1`,
        [ws, JSON.stringify(updates)],
      ),
    );
    mapped += updates.length;
    if (rows.length < MAP_PAGE) break;
  }
  return { mapped, byE5 };
}

// ---------------------------------------------------------------------------
// 2. Scores
// ---------------------------------------------------------------------------

type CompanyRow = StoredCompany & { id: string };
type SignalRow = {
  id: string;
  company_id: string;
  kind: string;
  title: string;
  reason: string | null;
  strength: number | null;
  confidence: number | null;
  relevance: number | null;
  verification: string;
  status: string;
  event_at: string | null;
  detected_at: string;
  source_url: string | null;
  topic_id: string | null;
  fresh_until?: string | null;
};

const toEvidence = (s: SignalRow): Evidence => ({
  id: s.id,
  kind: s.kind,
  title: s.title,
  reason: s.reason,
  strength: s.strength,
  confidence: s.confidence,
  relevance: s.relevance,
  verification: s.verification,
  status: s.status,
  eventAt: s.event_at,
  detectedAt: s.detected_at,
  sourceUrl: s.source_url,
  topicId: s.topic_id,
  freshUntil: s.fresh_until ?? null,
});

/** Scores the companies given (or those due) and returns the ids scored. */
export async function refreshScores(deps: IntelDeps, ws: string, opts: { companyIds?: string[] | null; daily?: boolean } = {}): Promise<string[]> {
  const now = deps.now?.() ?? new Date();
  const setup = await deps.db.asService(async (q) => {
    const s = await loadSettings(q, ws);
    const targets = await loadTargets(q, ws);
    return { ...s, profile: targets.score, hasOffers: targets.offers.length > 0 || targets.terms.length > 0 };
  });
  const ids =
    opts.companyIds ??
    (await deps.db.asService(async (q) => (await q.query<{ company_id: string }>("select company_id from public.intel_due_companies($1, $2, $3)", [ws, MAX_SCORED, !!opts.daily])).rows.map((r) => r.company_id)));
  const scored: string[] = [];
  for (let i = 0; i < ids.length; i += SCORE_PAGE) {
    const chunk = ids.slice(i, i + SCORE_PAGE);
    await deps.db.asService(async (q) => {
      const [companies, signals, history] = await Promise.all([
        q.query<CompanyRow>(
          `select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, ${COMPANY_PROFILE_SQL},
             coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status)) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
             ${LOOKALIKE_SQL}
           from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])`,
          [ws, chunk],
        ),
        q.query<SignalRow>(
          `select id, company_id, kind, title, reason, strength, confidence, relevance, verification, status, event_at::text, detected_at::text, source_url, topic_id,
             case when kind = 'tender' then detail ->> 'deadline' end as fresh_until
           from public.company_signals where workspace_id = $1 and company_id = any($2::uuid[]) and status = 'active'`,
          [ws, chunk],
        ),
        q.query<{ company_id: string; day: string; intent: number | null; signal: number | null }>(
          "select company_id, day::text, intent, signal from public.company_score_history where workspace_id = $1 and company_id = any($2::uuid[]) and day > current_date - 60",
          [ws, chunk],
        ),
      ]);
      const bySignal = new Map<string, Evidence[]>();
      for (const s of signals.rows) bySignal.set(s.company_id, [...(bySignal.get(s.company_id) ?? []), toEvidence(s)]);
      const byHistory = new Map<string, { day: string; intent: number | null; signal: number | null }[]>();
      for (const h of history.rows) byHistory.set(h.company_id, [...(byHistory.get(h.company_id) ?? []), h]);
      const rows = companies.rows.map((c) => {
        const fit = scoreStoredCompany({ ...c, lookalike: readLookalike((c as { lookalike_row?: unknown }).lookalike_row) }, setup.profile);
        const s = scoreCompany({ fit, evidence: bySignal.get(c.id) ?? [], history: byHistory.get(c.id) ?? [], hasOffers: setup.hasOffers }, setup.settings, now);
        // The profile excludes it: never suggested, so no intent and no opportunity (the explanation says why).
        if (fit.excluded) {
          s.intent = s.intent === null ? null : 0;
          s.opportunity = 0;
          s.band = null;
          s.explanation.opportunity = { ...s.explanation.opportunity, score: 0, calculation: `${fit.excluded.text} (your business profile), so it isn't suggested.` };
        }
        return {
          company_id: c.id,
          fit: s.fit,
          intent: s.intent,
          signal: s.signal,
          timing: s.timing,
          opportunity: s.opportunity,
          band: s.band,
          trend: s.trend,
          confidence: s.confidence,
          topic_ids: s.topicIds,
          explanation: s.explanation,
          evidence_at: s.evidenceAt,
        };
      });
      if (rows.length) await q.query("select public.apply_company_scores($1, $2::jsonb)", [ws, JSON.stringify(rows)]);
      scored.push(...rows.map((r) => r.company_id));
    });
  }
  return scored;
}

// ---------------------------------------------------------------------------
// 3. Opportunities
// ---------------------------------------------------------------------------

type OppSignal = { id: string; company_id: string; kind: string; title: string; reason: string | null; verification: string; confidence: number | null; strength: number | null; at: string; source_url: string | null; topic_id: string | null; fresh_until?: string | null; gap?: unknown };

/** A gap signal's offers, problem and label, read defensively. */
function gapOf(raw: unknown): OppEvidence["gap"] {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as { offer_ids?: unknown; problem?: unknown; label?: unknown };
  const offerIds = Array.isArray(g.offer_ids) ? g.offer_ids.filter((x): x is string => typeof x === "string") : [];
  if (!offerIds.length || typeof g.problem !== "string" || !g.problem.trim()) return null;
  return { offerIds, problem: g.problem.trim().slice(0, 300), label: g.label === "AI-inferred problem" ? "AI-inferred problem" : "Observed signal" };
}

const strengthOf = (kind: string, s: number | null) => s ?? (isSignalKind(kind) ? DEFAULT_STRENGTH[kind] : 0.5);

/** Candidates for the companies given (only those with an opportunity score), written one row per company and problem. */
export async function generateOpportunities(deps: IntelDeps, ws: string, companyIds: readonly string[]): Promise<{ created: number; updated: number; local: number }> {
  const now = deps.now?.() ?? new Date();
  const tally = { created: 0, updated: 0, local: 0 };
  if (!companyIds.length) return tally;
  const { topics, targets, settings } = await deps.db.asService(async (q) => ({ topics: await loadTopics(q, ws), targets: await loadTargets(q, ws), settings: (await loadSettings(q, ws)).settings }));
  // Offers as the profile fills them in (who buys, triggers), or one made from the pains when there are none.
  const offers = targets.offers;
  const topicsById = new Map(topics.map((t) => [t.id, t]));
  // Companies the profile excludes: no candidates, and their untouched new ones go (status, notes and tasks the team set stay).
  await deps.db.asService((q) =>
    q.query(
      `delete from public.opportunities o using public.companies c
       where c.id = o.company_id and o.workspace_id = $1 and o.company_id = any($2::uuid[]) and c.profile_excluded is not null
         and o.status = 'new' and o.assignee is null and coalesce(o.notes, '') = ''
         and not exists (select 1 from public.opportunity_tasks t where t.opportunity_id = o.id)`,
      [ws, companyIds],
    ),
  );
  for (let i = 0; i < companyIds.length; i += SCORE_PAGE) {
    const chunk = companyIds.slice(i, i + SCORE_PAGE);
    const data = await deps.db.asService(async (q) => {
      const [companies, signals, contacts] = await Promise.all([
        q.query<{ id: string; name: string; category: string | null; city: string | null; country: string | null; address: string | null; employees: number | null; industries: unknown; profile: CompanyProfile | null; opportunity: number | null }>(
          `select c.id, c.name, c.category, c.city, c.country, c.address,
             case when (c.facts -> 'employees' ->> 'count') ~ '^[0-9]{1,9}([.][0-9]+)?$' then (c.facts -> 'employees' ->> 'count')::numeric::integer end as employees,
             c.enrichment -> 'industries' as industries, c.profile, cs.opportunity
           from public.companies c join public.company_scores cs on cs.company_id = c.id
           where c.workspace_id = $1 and c.id = any($2::uuid[]) and cs.opportunity is not null and c.profile_excluded is null`,
          [ws, chunk],
        ),
        q.query<OppSignal>(
          `select id, company_id, kind, title, reason, verification, confidence, strength, coalesce(event_at, detected_at)::text as at, source_url, topic_id,
             case when kind = 'tender' then detail ->> 'deadline' end as fresh_until,
             -- A technology gap (gaps.ts): the offers it was matched to, its problem and label.
             case when kind = 'tool_change' and detail ->> 'change' = 'gap' then jsonb_build_object('offer_ids', detail -> 'offer_ids', 'problem', detail ->> 'problem', 'label', detail ->> 'problem_label') end as gap
           from public.company_signals
           where workspace_id = $1 and company_id = any($2::uuid[]) and status = 'active' and coalesce(event_at, detected_at) > now() - interval '180 days'`,
          [ws, chunk],
        ),
        q.query<{ id: string; company_id: string; full_name: string | null; role: string | null; seniority: string | null; email: string | null; email_status: string | null }>(
          "select id, company_id, full_name, role, seniority, email, email_status from public.contacts where workspace_id = $1 and company_id = any($2::uuid[])",
          [ws, chunk],
        ),
      ]);
      return { companies: companies.rows, signals: signals.rows, contacts: contacts.rows };
    });
    // The profile's "buyers only" switch: outside its places or sizes, no candidates and untouched new ones go.
    const outside = data.companies.filter((c) => !buyerFitForOpportunities(targets, { city: c.city, country: c.country, address: c.address, employees: c.employees }).ok).map((c) => c.id);
    if (outside.length) {
      await deps.db.asService((q) =>
        q.query(
          `delete from public.opportunities o where o.workspace_id = $1 and o.company_id = any($2::uuid[]) and o.status = 'new' and o.assignee is null and coalesce(o.notes, '') = ''
             and not exists (select 1 from public.opportunity_tasks t where t.opportunity_id = o.id)`,
          [ws, outside],
        ),
      );
    }
    for (const c of data.companies) {
      if (outside.includes(c.id)) continue;
      const evidence: OppEvidence[] = data.signals
        .filter((s) => s.company_id === c.id)
        .map((s) => ({
          id: s.id,
          kind: s.kind,
          text: (s.reason?.trim() || s.title).trim(),
          verification: s.verification,
          confidence: s.confidence,
          at: s.at,
          url: s.source_url,
          topicId: s.topic_id,
          weight: strengthOf(s.kind, s.strength) * signalFreshness(s.at, now, profileFor(s.kind, settings.profiles), s.fresh_until),
          gap: gapOf(s.gap),
        }))
        .sort((a, b) => b.weight - a.weight);
      if (!evidence.length) continue;
      const contacts: ContactLite[] = data.contacts.filter((p) => p.company_id === c.id).map((p) => ({ id: p.id, name: p.full_name, role: p.role, seniority: p.seniority, email: p.email, emailStatus: p.email_status }));
      // feat/ai-profiles: the profile's business model, industries served and what they sell count for an offer's industries too.
      const industryText = [c.category, ...(Array.isArray(c.industries) ? (c.industries as { name?: string }[]).map((x) => x?.name ?? "") : []), profileMatchText(c.profile)].filter(Boolean).join(" ");
      const company = { name: c.name, category: c.category, city: c.city, industryText };
      const candidates: Candidate[] = buildCandidates({ company, evidence, offers, topicsById, contacts }, now);
      // Local Qwen's problems, next to the rules' (each cites evidence; checked in suggestProblems).
      if (deps.localProblems) {
        const local = await deps
          .localProblems({ company: c.name, evidence: evidence.slice(0, 10).map((e) => ({ id: e.id, text: e.text, date: e.at.slice(0, 10) })), offers: offers.map((o) => o.name) })
          .catch(() => null);
        for (const p of local ?? []) {
          const offer = offers.find((o) => o.name === p.offer) ?? null;
          const key = problemKey(offer?.id ?? null, p.problem);
          if (candidates.some((x) => x.problemKey === key)) continue;
          const used = evidence.filter((e) => p.evidenceIds.includes(e.id));
          if (!used.length) continue;
          const dm = pickDecisionMaker(contacts, offer);
          const details = ruleDetails(company, offer, p.problem, used, dm, topicsById);
          details.problem = { ...details.problem, label: "AI-inferred problem" };
          candidates.push({ offerId: offer?.id ?? null, problem: p.problem, problemKey: key, evidenceIds: used.map((e) => e.id), topicIds: [...new Set(used.map((e) => e.topicId).filter((x): x is string => !!x))], contact: dm, match: 0.6, confidence: 0.5, details, generatedBy: "local" });
          tally.local += 1;
        }
      }
      if (!candidates.length) continue;
      const rows = candidates.map((k) => ({
        company_id: c.id,
        // The pains' stand-in offer (business-profile/targets.ts) isn't a stored offer.
        offer_id: k.offerId && k.offerId !== PAIN_OFFER_ID && isUuid(k.offerId) ? k.offerId : null,
        contact_id: k.contact?.contactId ?? null,
        problem: k.problem.slice(0, 300),
        problem_key: k.problemKey,
        details: k.details,
        evidence_ids: k.evidenceIds.slice(0, 30),
        topic_ids: k.topicIds,
        score: candidateScore(c.opportunity, k.match),
        confidence: k.confidence,
        generated_by: k.generatedBy,
      }));
      const r = await deps.db.asService((q) =>
        q.query<{ inserted: boolean }>(
          `insert into public.opportunities (workspace_id, company_id, offer_id, contact_id, problem, problem_key, details, evidence_ids, topic_ids, score, confidence, generated_by)
           select $1, x.company_id, x.offer_id, x.contact_id, x.problem, x.problem_key, x.details, x.evidence_ids, coalesce(x.topic_ids, '{}'), x.score, x.confidence, x.generated_by
           from jsonb_to_recordset($2::jsonb) as x(company_id uuid, offer_id uuid, contact_id uuid, problem text, problem_key text, details jsonb, evidence_ids uuid[], topic_ids uuid[], score integer, confidence real, generated_by text)
           on conflict (workspace_id, company_id, problem_key) do update set
             offer_id = excluded.offer_id,
             contact_id = coalesce(excluded.contact_id, opportunities.contact_id),
             topic_ids = excluded.topic_ids,
             score = excluded.score,
             confidence = excluded.confidence,
             -- New evidence: the rules' version replaces an older explanation, which is written again.
             details = case when opportunities.evidence_ids is distinct from excluded.evidence_ids or opportunities.generated_by <> 'ai' then excluded.details else opportunities.details end,
             generated_by = case when opportunities.evidence_ids is distinct from excluded.evidence_ids or opportunities.generated_by <> 'ai' then excluded.generated_by else opportunities.generated_by end,
             explained_at = case when opportunities.evidence_ids is distinct from excluded.evidence_ids then null else opportunities.explained_at end,
             evidence_ids = excluded.evidence_ids,
             last_updated_at = case when opportunities.evidence_ids is distinct from excluded.evidence_ids or opportunities.score is distinct from excluded.score then now() else opportunities.last_updated_at end
           returning (xmax = 0) as inserted`,
          [ws, JSON.stringify(rows)],
        ),
      );
      for (const x of r.rows) {
        if (x.inserted) tally.created += 1;
        else tally.updated += 1;
      }
    }
  }
  return tally;
}

// ---------------------------------------------------------------------------
// 4. Cloud explanations for the top opportunities
// ---------------------------------------------------------------------------

const MESSAGES = {
  off: "AI isn't set up for this workspace.",
  unavailable: "AI isn't available right now.",
  notSaved: "The AI run couldn't be recorded.",
  failure: () => "The AI answer didn't pass climbOS's checks.",
};

export async function explainTop(
  deps: IntelDeps,
  ws: string,
  ctx: JobContext,
  opts: { companyIds?: readonly string[] } = {},
): Promise<{ explained: number; failed: number; capReached?: boolean; aiOff?: boolean }> {
  const tally: { explained: number; failed: number; capReached?: boolean; aiOff?: boolean } = { explained: 0, failed: 0 };
  const setup = await deps.db.asService(async (q) =>
    (
      await q.query<{ ai: boolean | null; left: number; actor: string | null }>(
        `select s.opportunity_ai as ai, public.opportunity_runs_left($1) as left,
           (select m.user_id from public.workspace_members m where m.workspace_id = $1 and m.role in ('owner', 'editor') order by (m.role = 'owner') desc, m.created_at limit 1) as actor
         from (select 1) one left join public.intent_settings s on s.workspace_id = $1`,
        [ws],
      )
    ).rows[0],
  );
  if (setup?.ai === false || !setup?.actor) return { ...tally, aiOff: true };
  // The weekly cap (opportunity_weekly_cap): manual runs say so instead of writing.
  if (!setup.left) return { ...tally, capReached: true };
  const top = await deps.db.asService(async (q) =>
    (
      await q.query<{ id: string; company_id: string; name: string; category: string | null; city: string | null; problem: string; details: unknown; evidence_ids: string[]; offer_name: string | null; offer_problems: string[] | null; dm_name: string | null; dm_role: string | null }>(
        `select o.id, o.company_id, c.name, c.category, c.city, o.problem, o.details, o.evidence_ids, w.name as offer_name, w.problems as offer_problems, p.full_name as dm_name, p.role as dm_role
         from public.opportunities o
         join public.companies c on c.id = o.company_id
         left join public.workspace_offers w on w.id = o.offer_id
         left join public.contacts p on p.id = o.contact_id
         where o.workspace_id = $1 and o.explained_at is null and o.status in ('new', 'saved', 'reviewed')
           and ($3::uuid[] is null or o.company_id = any($3::uuid[]))
         order by o.score desc nulls last, o.first_detected_at
         limit $2`,
        [ws, Math.min(setup.left, 25), opts.companyIds ? [...opts.companyIds] : null],
      )
    ).rows,
  );
  const ports = workspaceAiPorts({ db: deps.db, workspaceId: ws, actor: setup.actor, ...(deps.env ? { env: deps.env } : {}), ...(deps.createModel ? { createModel: deps.createModel } : {}) });
  for (const o of top) {
    if (stopping(ctx)) break;
    const evidence = await deps.db.asService(async (q) =>
      (
        await q.query<ExplainEvidence>(
          `select id::text, kind, left(coalesce(nullif(reason, '') || ': ', '') || title, 300) as text, to_char(coalesce(event_at, detected_at), 'YYYY-MM-DD') as date, verification, source_url as url
           from public.company_signals where workspace_id = $1 and id = any($2::uuid[]) and status = 'active'`,
          [ws, o.evidence_ids],
        )
      ).rows,
    );
    if (!evidence.length) continue;
    let creditsOut = false;
    const result = await runAiWith(
      {
        ...ports,
        start: async (run) => {
          const r = await ports.start(run);
          if ("error" in r && /credits|daily AI limit|paused/i.test(r.error)) creditsOut = true;
          return r;
        },
      },
      {
        feature: "opportunity_explain",
        target: o.id,
        tier: "analysis",
        messages: MESSAGES,
        call: async (model) => {
          const r = await explainOpportunity(
            {
              company: { name: o.name, category: o.category, city: o.city },
              problem: o.problem,
              offer: o.offer_name ? { name: o.offer_name, problems: o.offer_problems ?? [] } : null,
              decisionMaker: o.dm_name ? { name: o.dm_name, role: o.dm_role } : null,
              evidence,
            },
            model,
          );
          return r.ok ? { ok: true, output: r, usage: r.usage } : { ok: false, reason: r.reason, usage: r.usage, failure: r.failure };
        },
      },
    );
    if (!result.ok) {
      tally.failed += 1;
      if (creditsOut) break;
      continue;
    }
    const rules = parseDetails(o.details);
    const ai = result.output.details;
    // Belt and braces: nothing uncited reaches the row, whatever the checks above did.
    const known = new Set(evidence.map((e) => e.id));
    const sections = keepCited([ai.problem, ...ai.evidence, ai.solution, ai.why, ai.approach, ai.next_action], known);
    if (!sections.kept.length) continue;
    const details = {
      ...(rules ?? {}),
      problem: ai.problem,
      evidence: ai.evidence.length ? ai.evidence : (rules?.evidence ?? []),
      solution: ai.solution,
      why: ai.why,
      approach: ai.approach ?? rules?.approach ?? null,
      next_action: ai.next_action ?? rules?.next_action ?? null,
      dropped: ai.dropped,
    };
    await deps.db.asService((q) =>
      q.query("update public.opportunities set details = $3::jsonb, generated_by = 'ai', explained_at = now(), ai_run_id = $4, last_updated_at = now() where id = $1 and workspace_id = $2", [
        o.id,
        ws,
        JSON.stringify(details),
        result.runId,
      ]),
    );
    tally.explained += 1;
  }
  if (top.length) ctx.log.info("opportunity explanations done", { workspace_id: ws, ...tally });
  return tally;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/** One workspace's pass: topics, scores (due companies, or those given), opportunities, and (daily) explanations. */
export async function refreshWorkspace(deps: IntelDeps, ws: string, ctx: JobContext, opts: { companyIds?: string[] | null; daily?: boolean; explain?: boolean } = {}) {
  const topics = await mapTopics(deps, ws);
  const scored = await refreshScores(deps, ws, opts);
  const opportunities = await generateOpportunities(deps, ws, scored);
  const explained = opts.explain ? await explainTop(deps, ws, ctx) : { explained: 0, failed: 0 };
  return { ...topics, scored: scored.length, ...opportunities, ...explained };
}

/** Hourly: new evidence only, no AI. */
export function makeIntelRefresh(deps: IntelDeps) {
  return async (_payload: unknown, ctx: JobContext) => {
    const workspaces = await deps.db.asService(
      async (q) =>
        (
          await q.query<{ workspace_id: string }>(
            "select w.workspace_id from public.intent_workspaces() w union select distinct o.workspace_id from public.workspace_offers o join public.workspaces x on x.id = o.workspace_id and x.suspended_at is null",
          )
        ).rows,
    );
    for (const { workspace_id } of workspaces) {
      if (stopping(ctx)) break;
      try {
        const r = await refreshWorkspace(deps, workspace_id, ctx);
        if (r.mapped || r.scored) ctx.log.info("intel refresh", { workspace_id, ...r });
      } catch (e) {
        ctx.log.warn("intel refresh failed", { workspace_id, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
      }
    }
  };
}

/** The daily intent pass's step: decay for every scored company, then the capped AI explanations. */
export function makeIntelDailyStep(deps: IntelDeps) {
  return async (ws: string, ctx: JobContext) => {
    const r = await refreshWorkspace(deps, ws, ctx, { daily: true, explain: true });
    ctx.log.info("intel daily", { workspace_id: ws, ...r });
    return r;
  };
}
