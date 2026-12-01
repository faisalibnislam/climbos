// What the team sells (workspace_offers), how a signal relates to it, and who
// at a company would decide on it. Safe in the browser.

import { SIGNAL_KINDS, isSignalKind } from "../intent/kinds";
import { intentTerms, offeringsFrom, termMatches, type Term } from "../intent/terms";
import { categoryOf, isCategory } from "./taxonomy";
import { lineage, loose, type Topic } from "./topics";

export type Offer = {
  id: string;
  name: string;
  problems: string[];
  industries: string[];
  /** Signal kinds, signal categories, topic slugs or words that suggest a need. */
  signals: string[];
  buyerTitles: string[];
};

export type OfferDraft = Omit<Offer, "id"> & { origin: "profile" | "keywords" };

/**
 * Offers to start from when a workspace has none: one per offering in the
 * business profile, and one gathering the intent keywords (the problem words
 * the team typed). Nothing is invented: names and problems are the team's words.
 */
export function offersFromProfile(offerings: string | null | undefined, keywords: readonly string[] | null | undefined): OfferDraft[] {
  const out: OfferDraft[] = offeringsFrom(offerings).map((name) => ({ name, problems: [], industries: [], signals: [], buyerTitles: [], origin: "profile" as const }));
  const kw = [...new Set((keywords ?? []).map((k) => k.trim()).filter((k) => k.length >= 2))].slice(0, 10);
  if (kw.length) {
    if (out.length === 1) out[0]!.problems = kw;
    else out.push({ name: kw.length === 1 ? kw[0]! : "Your keywords", problems: kw, industries: [], signals: [], buyerTitles: [], origin: "keywords" });
  }
  return out.slice(0, 20);
}

/** The phrases that tie evidence to an offer: its name and the problems it solves, plus words in its signals list. */
export function offerTerms(o: Offer): Term[] {
  const words = o.signals.filter((s) => !isSignalKind(s) && !isCategory(s) && !/^[a-z0-9-]+$/.test(s));
  return intentTerms({ keywords: [...o.problems, ...words, o.name] });
}

export type EvidenceForOffer = { id: string; kind: string; text: string; topicId: string | null };

/**
 * How relevant one piece of evidence is to one offer (0..1), and why:
 *   1    its text names a problem the offer solves (or the offer itself)
 *   0.9  its topic (or a parent) is listed in the offer's signals by slug
 *   0.7  its kind or category is listed in the offer's signals
 *   0.5  its topic shares words with the offer's problems
 *   0    otherwise.
 */
export function offerRelevance(o: Offer, e: EvidenceForOffer, topicsById: ReadonlyMap<string, Topic>): { value: number; why: string } {
  const terms = offerTerms(o);
  const hit = terms.find((t) => termMatches(t, e.text));
  if (hit) return { value: 1, why: `mentions "${hit.phrase}"` };
  const chain = lineage(e.topicId, topicsById).map((id) => topicsById.get(id)!);
  const listed = new Set(o.signals.map((s) => s.toLowerCase()));
  const topic = chain.find((t) => listed.has(t.slug));
  if (topic) return { value: 0.9, why: `is about ${topic.name}` };
  if (listed.has(e.kind) || listed.has(categoryOf(e.kind))) return { value: 0.7, why: `is a ${e.kind.replace(/_/g, " ")} signal` };
  const own = chain[0];
  if (own && o.problems.some((p) => loose(p).split(" ").some((w) => w.length > 3 && loose(own.name).split(" ").includes(w)))) return { value: 0.5, why: `is about ${own.name}` };
  return { value: 0, why: "" };
}

/** Relevance to the team as a whole: the best over its offers (0 when it has none). */
export function relevanceToOffers(offers: readonly Offer[], e: EvidenceForOffer, topicsById: ReadonlyMap<string, Topic>): { value: number; offerId: string | null; why: string } {
  let best = { value: 0, offerId: null as string | null, why: "" };
  for (const o of offers) {
    const r = offerRelevance(o, e, topicsById);
    if (r.value > best.value) best = { value: r.value, offerId: o.id, why: r.why };
  }
  return best;
}

/** True when the offer is for this company's industry (any industry when it lists none). */
export function offerFitsIndustry(o: Offer, companyText: string): boolean {
  if (!o.industries.length) return true;
  return intentTerms({ keywords: o.industries }).some((t) => termMatches(t, companyText));
}

// ---------------------------------------------------------------------------
// Decision-makers
// ---------------------------------------------------------------------------

export type ContactLite = { id: string; name: string | null; role: string | null; seniority: string | null; email: string | null; emailStatus?: string | null };
export type DecisionMaker = { contactId: string; name: string; role: string | null; why: string };

const TOP = /\b(owner|founder|co-?founder|ceo|chief|president|managing director|proprietor|principal|partner|general manager)\b/i;
const SENIOR = /\b(vp|vice president|director|head of|head)\b/i;
const MIDDLE = /\b(manager|lead|supervisor|coordinator)\b/i;
const SENIORITY_RANK: Record<string, number> = { owner: 4, director: 3, manager: 2, staff: 1 };

/** 0 (unknown) to 4 (owner, founder, chief), from the stored seniority or the title. */
export function seniorityRank(c: Pick<ContactLite, "role" | "seniority">): number {
  const stored = c.seniority ? (SENIORITY_RANK[c.seniority] ?? 0) : 0;
  const role = c.role ?? "";
  const fromTitle = TOP.test(role) ? 4 : SENIOR.test(role) ? 3 : MIDDLE.test(role) ? 2 : role ? 1 : 0;
  return Math.max(stored, fromTitle);
}

/**
 * The person at the company most likely to decide on the offer: a title that
 * matches who usually buys it (the offer's buyer titles, else words from its
 * name and problems) counts most, then seniority, then a checked email.
 * Only the company's own people; nobody when none are on file.
 */
export function pickDecisionMaker(contacts: readonly ContactLite[], offer: Offer | null): DecisionMaker | null {
  const buyer = offer ? intentTerms({ keywords: offer.buyerTitles }) : [];
  const topic = offer ? intentTerms({ keywords: [offer.name, ...offer.problems] }) : [];
  let best: { c: ContactLite; s: number; why: string } | null = null;
  for (const c of contacts) {
    if (!c.name?.trim()) continue;
    const role = c.role ?? "";
    const rank = seniorityRank(c);
    const buyerHit = role ? buyer.find((t) => termMatches(t, role)) : undefined;
    const topicHit = !buyerHit && role ? topic.find((t) => termMatches(t, role)) : undefined;
    const s = (buyerHit ? 6 : topicHit ? 3 : 0) + rank + (c.emailStatus === "valid" ? 0.5 : c.email ? 0.25 : 0);
    const why = buyerHit
      ? `Title matches "${buyerHit.phrase}", who usually decides`
      : topicHit
        ? `Title mentions "${topicHit.phrase}"`
        : rank >= 3
          ? "The most senior person on file"
          : rank > 0
            ? "The most senior person on file, though not a decision-maker by title"
            : "The only person on file, role unknown";
    if (!best || s > best.s) best = { c, s, why };
  }
  return best ? { contactId: best.c.id, name: best.c.name!.trim(), role: best.c.role, why: best.why } : null;
}

/** Signal kinds the offers editor offers as "signals that suggest a need". */
export const OFFER_SIGNAL_CHOICES = SIGNAL_KINDS;
