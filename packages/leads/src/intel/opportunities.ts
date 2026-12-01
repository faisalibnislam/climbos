// Opportunities: candidate problems from a company's fresh evidence, matched
// to the team's offers, with a decision-maker and statements that each cite
// evidence and carry a label. Rules write the first version; local Qwen can
// add candidates; a cloud AI run rewrites the top ones
// (packages/runs/src/ai/opportunity-explain.ts). Whoever writes them, a
// statement without evidence is dropped here, in code. Safe in the browser.

import { categoryOf } from "./taxonomy";
import { offerFitsIndustry, offerRelevance, pickDecisionMaker, type ContactLite, type DecisionMaker, type Offer } from "./offers";
import { lineage, type Topic } from "./topics";

export const LABELS = ["Verified fact", "Observed signal", "AI-inferred problem", "Potential opportunity", "Recommended action"] as const;
export type Label = (typeof LABELS)[number];
export const isLabel = (v: unknown): v is Label => typeof v === "string" && (LABELS as readonly string[]).includes(v);

export type Statement = { text: string; label: Label; evidence_ids: string[] };

export type OpportunityDetails = {
  problem: Statement;
  evidence: Statement[];
  solution: Statement | null;
  why: Statement | null;
  approach: Statement | null;
  next_action: Statement | null;
  decision_maker: (DecisionMaker & { label: Label }) | null;
  topics: { id: string; name: string }[];
  signals: string[];
  evidence_urls: string[];
  /** Statements dropped for citing no (or unknown) evidence. */
  dropped: number;
};

export const OPPORTUNITY_STATUSES = ["new", "saved", "reviewed", "dismissed", "won", "lost"] as const;
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];
export const OPPORTUNITY_STATUS_LABEL: Record<OpportunityStatus, string> = { new: "New", saved: "Saved", reviewed: "Reviewed", dismissed: "Dismissed", won: "Won", lost: "Lost" };
export const isOpportunityStatus = (v: unknown): v is OpportunityStatus => typeof v === "string" && (OPPORTUNITY_STATUSES as readonly string[]).includes(v);

export type OppEvidence = {
  id: string;
  kind: string;
  text: string;
  verification: string;
  confidence: number | null;
  at: string;
  url: string | null;
  topicId: string | null;
  /** The value it adds to the scores (strength x freshness), for ordering. */
  weight: number;
  /**
   * A technology gap (gaps.ts): relevant only to the offers it names, with its own problem and label
   * ("Observed signal" for a missing category, "AI-inferred problem" for a need read from a version).
   */
  gap?: { offerIds: string[]; problem: string; label: Label } | null;
};

/** Evidence statements are facts when verified at the source, otherwise observed signals. */
export const evidenceLabel = (e: Pick<OppEvidence, "verification">): Label => (e.verification === "verified" ? "Verified fact" : "Observed signal");

/**
 * Keeps only statements that cite evidence, and only evidence that exists.
 * Ids not in `known` are removed from a statement; a statement left citing
 * nothing is dropped. Returns what's kept and how many were dropped.
 */
export function keepCited<T extends { text: string; evidence_ids: readonly string[] }>(statements: readonly (T | null | undefined)[], known: ReadonlySet<string>): { kept: T[]; dropped: number } {
  const kept: T[] = [];
  let dropped = 0;
  for (const s of statements) {
    if (!s) continue;
    const ids = [...new Set(s.evidence_ids.map((x) => String(x).trim()))].filter((id) => known.has(id));
    if (!s.text?.trim() || !ids.length) {
      dropped += 1;
      continue;
    }
    kept.push({ ...s, text: s.text.replace(/\s+/g, " ").trim(), evidence_ids: ids });
  }
  return { kept, dropped };
}

/** One opportunity per company and problem: the offer and the problem's words. */
export function problemKey(offerId: string | null, problem: string): string {
  const words = problem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 2)
    .slice(0, 10)
    .join("-");
  return `${offerId ?? "none"}:${words || "problem"}`.slice(0, 200);
}

export type Candidate = {
  offerId: string | null;
  problem: string;
  problemKey: string;
  evidenceIds: string[];
  topicIds: string[];
  contact: DecisionMaker | null;
  /** How well the evidence matches (0..1). */
  match: number;
  confidence: number;
  details: OpportunityDetails;
  generatedBy: "rules" | "local";
};

export type CandidateInput = {
  company: { name: string; category: string | null; city: string | null; industryText: string };
  /** Active evidence, freshest and strongest first. */
  evidence: readonly OppEvidence[];
  offers: readonly Offer[];
  topicsById: ReadonlyMap<string, Topic>;
  contacts: readonly ContactLite[];
};

/** Evidence counts towards a candidate only while it is reasonably fresh. */
export const CANDIDATE_MAX_DAYS = 180;
/** At most this many candidates per company. */
export const MAX_CANDIDATES = 3;

const day = (iso: string) => iso.slice(0, 10);
const evidenceLine = (e: OppEvidence) => `${e.text.replace(/[.\s]+$/, "")} (${day(e.at)})`;

/** The rules' statements for a candidate (each cites the evidence it rests on). */
export function ruleDetails(
  company: CandidateInput["company"],
  offer: Offer | null,
  problem: string,
  used: readonly OppEvidence[],
  dm: DecisionMaker | null,
  topicsById: ReadonlyMap<string, Topic>,
  problemLabel: Label = "Potential opportunity",
): OpportunityDetails {
  const ids = used.map((e) => e.id);
  const top = used[0]!;
  const topics = [...new Map(used.filter((e) => e.topicId && topicsById.has(e.topicId)).map((e) => [e.topicId!, { id: e.topicId!, name: topicsById.get(e.topicId!)!.name }])).values()];
  return {
    problem: { text: problem, label: problemLabel, evidence_ids: ids },
    // A gap is what climbOS saw (or didn't see) on the site: an observed signal, not a verified fact.
    evidence: used.map((e) => ({ text: evidenceLine(e), label: e.gap ? "Observed signal" : evidenceLabel(e), evidence_ids: [e.id] })),
    solution: offer ? { text: `${offer.name}${offer.problems.length ? `, which solves ${offer.problems.slice(0, 2).join(" and ").toLowerCase()}` : ""}.`, label: "Potential opportunity", evidence_ids: ids } : null,
    why: offer ? { text: `${top.text.replace(/[.\s]+$/, "")} suggests ${company.name} may need ${offer.name.toLowerCase()}.`, label: "Potential opportunity", evidence_ids: [top.id] } : null,
    approach: { text: `Open with what you saw: ${top.text.replace(/[.\s]+$/, "").toLowerCase()}, and ask how they are handling ${problem.toLowerCase().replace(/[.\s]+$/, "")}.`, label: "Recommended action", evidence_ids: [top.id] },
    next_action: dm
      ? { text: `Create an outreach task for ${dm.name}${dm.role ? ` (${dm.role})` : ""}.`, label: "Recommended action", evidence_ids: ids.slice(0, 1) }
      : { text: `Find the person who decides at ${company.name}: enrich the company for its people.`, label: "Recommended action", evidence_ids: ids.slice(0, 1) },
    decision_maker: dm ? { ...dm, label: "Verified fact" } : null,
    topics,
    signals: [...new Set(used.map((e) => e.kind))],
    evidence_urls: [...new Set(used.map((e) => e.url).filter((u): u is string => !!u && /^https?:\/\//.test(u)))].slice(0, 10),
    dropped: 0,
  };
}

/**
 * Candidate problems by rules. With offers: per offer for this company's
 * industry, the fresh evidence relevant to it (its problems, listed topics,
 * kinds or words); the problem is the offer's problem the evidence names, else
 * the evidence's problem topic when the offer is for it, else "A possible need
 * for <offer>". Without offers: per problem topic with evidence. Strongest
 * matches first.
 */
export function buildCandidates(input: CandidateInput, now: Date): Candidate[] {
  const fresh = input.evidence.filter((e) => (now.getTime() - Date.parse(e.at)) / 86_400_000 <= CANDIDATE_MAX_DAYS);
  if (!fresh.length) return [];
  const out: Candidate[] = [];
  const problemTopic = (e: OppEvidence) =>
    lineage(e.topicId, input.topicsById)
      .map((id) => input.topicsById.get(id)!)
      .find((t) => t.kind === "problem");

  if (input.offers.length) {
    for (const offer of input.offers) {
      if (!offerFitsIndustry(offer, input.company.industryText)) continue;
      const scored = fresh
        .map((e) => ({
          e,
          // A gap counts only for the offers it was matched to, never by its kind or category.
          r: e.gap ? (e.gap.offerIds.includes(offer.id) ? { value: 1, why: "the site lacks what it offers" } : { value: 0, why: "" }) : offerRelevance(offer, { id: e.id, kind: e.kind, text: e.text, topicId: e.topicId }, input.topicsById),
        }))
        .filter((x) => x.r.value >= 0.5)
        .sort((a, b) => b.r.value * b.e.weight - a.r.value * a.e.weight);
      if (!scored.length) continue;
      const used = scored.slice(0, 5).map((x) => x.e);
      const named = offer.problems.find((p) => used.some((e) => e.text.toLowerCase().includes(p.toLowerCase())));
      // The evidence's problem topic, only when the offer is for it (listed, or sharing words with its
      // problems): a hiring signal about fraud checks doesn't make "Fraud and risk" a problem recruitment solves.
      const topic = used
        .map(problemTopic)
        .find((t) => t && offerRelevance(offer, { id: t.id, kind: "", text: "", topicId: t.id }, input.topicsById).value >= 0.5);
      const gap = used.find((e) => e.gap)?.gap ?? null;
      const problem = named ?? topic?.name ?? gap?.problem ?? `A possible need for ${offer.name}`;
      const dm = pickDecisionMaker(input.contacts, offer);
      const match = Math.max(...scored.map((x) => x.r.value));
      out.push(candidate(input, offer, problem, used, dm, match, !named && !topic && gap ? gap.label : undefined));
    }
  } else {
    const byTopic = new Map<string, OppEvidence[]>();
    for (const e of fresh) {
      const t = problemTopic(e);
      if (t) byTopic.set(t.id, [...(byTopic.get(t.id) ?? []), e]);
    }
    for (const [id, used] of byTopic) {
      const dm = pickDecisionMaker(input.contacts, null);
      out.push(candidate(input, null, input.topicsById.get(id)!.name, used.slice(0, 5), dm, 0.5));
    }
  }
  return out.sort((a, b) => b.match * b.confidence - a.match * a.confidence).slice(0, MAX_CANDIDATES);
}

function candidate(input: CandidateInput, offer: Offer | null, problem: string, used: OppEvidence[], dm: DecisionMaker | null, match: number, problemLabel?: Label): Candidate {
  const confs = used.map((e) => e.confidence ?? 0.5);
  const confidence = Math.round((confs.reduce((n, c) => n + c, 0) / confs.length) * match * 1000) / 1000;
  return {
    offerId: offer?.id ?? null,
    problem,
    problemKey: problemKey(offer?.id ?? null, problem),
    evidenceIds: used.map((e) => e.id),
    topicIds: [...new Set(used.map((e) => e.topicId).filter((x): x is string => !!x))],
    contact: dm,
    match,
    confidence,
    details: ruleDetails(input.company, offer, problem, used, dm, input.topicsById, problemLabel),
    generatedBy: "rules",
  };
}

/** A candidate's score: the company's opportunity score, scaled by how well the evidence matches the offer. */
export function candidateScore(companyOpportunity: number | null, match: number): number | null {
  if (companyOpportunity === null) return null;
  return Math.max(0, Math.min(100, Math.round(companyOpportunity * (0.7 + 0.3 * match))));
}

/** Reads stored details defensively (old or partial rows). */
export function parseDetails(raw: unknown): OpportunityDetails | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const st = (v: unknown): Statement | null => {
    if (!v || typeof v !== "object") return null;
    const s = v as Record<string, unknown>;
    if (typeof s.text !== "string" || !isLabel(s.label)) return null;
    return { text: s.text, label: s.label, evidence_ids: Array.isArray(s.evidence_ids) ? s.evidence_ids.filter((x): x is string => typeof x === "string") : [] };
  };
  const problem = st(d.problem);
  if (!problem) return null;
  const dm = d.decision_maker && typeof d.decision_maker === "object" ? (d.decision_maker as Record<string, unknown>) : null;
  return {
    problem,
    evidence: Array.isArray(d.evidence) ? d.evidence.map(st).filter((x): x is Statement => !!x) : [],
    solution: st(d.solution),
    why: st(d.why),
    approach: st(d.approach),
    next_action: st(d.next_action),
    decision_maker:
      dm && typeof dm.contactId === "string" && typeof dm.name === "string"
        ? { contactId: dm.contactId, name: dm.name, role: typeof dm.role === "string" ? dm.role : null, why: typeof dm.why === "string" ? dm.why : "", label: isLabel(dm.label) ? dm.label : "Verified fact" }
        : null,
    topics: Array.isArray(d.topics) ? (d.topics as { id: string; name: string }[]).filter((t) => t && typeof t.id === "string" && typeof t.name === "string") : [],
    signals: Array.isArray(d.signals) ? d.signals.filter((x): x is string => typeof x === "string") : [],
    evidence_urls: Array.isArray(d.evidence_urls) ? d.evidence_urls.filter((x): x is string => typeof x === "string" && /^https?:\/\//.test(x)) : [],
    dropped: typeof d.dropped === "number" ? d.dropped : 0,
  };
}

/** Signal kinds grouped by category, for summaries ("2 hiring, 1 funding"). */
export function categoriesOf(kinds: readonly string[]): string[] {
  return [...new Set(kinds.map(categoryOf))];
}
