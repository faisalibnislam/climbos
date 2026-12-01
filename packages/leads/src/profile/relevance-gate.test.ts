// The profile relevance gate: for eight fixture sellers in eight industries,
// the precision of what climbOS suggests, before (the first profile's free
// text and intent keywords, as the paths read them until 1.1.03) and after
// (the v2 profile through profileTargets), per path: leads by fit, signals by
// relevance, opportunities by score, tenders by match, and Leads › Find's
// default filters. Exclusions must never appear after.
//
// Precision is R-precision: the share of the top k that are right, with k the
// smaller of 20 and the number of right answers in the pool, so a seller with
// few buyers isn't marked down for a short list. Labels are each item's hidden
// truth (relevance-gate.fixtures.ts). PROFILE_GATE=1 prints the table.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreLead, scoreProfileFrom, type ScoreInput, type ScoreProfile } from "../score";
import { standardIndustry } from "../clean/industries";
import { intentTerms, termMatches } from "../intent/terms";
import { buildCandidates, candidateScore, cleanBands, cleanProfiles, cleanScoreWeights, offersFromProfile, scoreCompany, type Evidence, type Offer, type ScoreSettings } from "../intel";
import { matchTender, type Tender } from "../intel-sources/tenders";
import { placeMatches } from "../score";
import { buyerFitForOpportunities, profileTargets, signalRelevance } from "./targets";
import { companyPool, signalPool, SELLERS, TENDERS, type PoolCompany, type PoolSignal, type Seller } from "./relevance-gate.fixtures";

const NOW = new Date("2026-12-01T12:00:00Z");
const pool = companyPool();
const signals = signalPool(pool);
const byId = new Map(pool.map((c) => [c.id, c]));
const SETTINGS: ScoreSettings = { weights: cleanScoreWeights(null), profiles: cleanProfiles(null), bands: cleanBands(null), manual: {}, learned: {} };

const input = (c: PoolCompany): ScoreInput => ({
  category: c.category,
  city: null,
  country: c.country,
  address: `${c.address}, ${c.country}`,
  website: "https://fixture.example.test",
  email: "hello@fixture.example.test",
  phone: "+1 555 0100",
  tech: [],
  peopleCount: 0,
  bestEmailStatus: "valid",
  employees: c.employees,
  name: c.name,
});

type Mode = {
  /** The offers opportunities are matched to. */
  offers: Offer[];
  /** The profile's "buyers only" switch for opportunities (true: everyone may get one). */
  oppAllowed: (c: PoolCompany) => boolean;
  fit: (c: PoolCompany) => { score: number; excluded: boolean };
  relevance: (s: PoolSignal) => number;
  terms: ReturnType<typeof intentTerms>;
  find: { category: string | null; place: string | null };
};

function before(s: Seller): Mode {
  const profile: ScoreProfile = scoreProfileFrom(null, { customers: s.v1.customers, locations: s.v1.locations });
  const terms = intentTerms({ offerings: s.v1.offerings, keywords: s.v1.keywords });
  return {
    // Generous to the old way: the team pressed "Add from your profile", so its offerings and keywords became offers.
    offers: offersFromProfile(s.v1.offerings, s.v1.keywords).map((o, i) => ({ ...o, id: `o${i}` })),
    oppAllowed: () => true,
    fit: (c) => ({ score: scoreLead(input(c), profile).score, excluded: false }),
    // mapTopics before: no offers, so the offerings and keywords stand in (1 on a match, else 0).
    relevance: (sig) => (terms.some((t) => termMatches(t, sig.text)) ? 1 : 0),
    terms,
    // Leads › Find had no defaults: generic placeholders.
    find: { category: null, place: null },
  };
}

function after(s: Seller, buyersOnly = true): Mode {
  const t = profileTargets({ profile: { ...s.v2, requireBuyerFit: buyersOnly }, legacy: s.v1, intentKeywords: s.v1.keywords });
  const fit = (c: PoolCompany) => {
    const r = scoreLead(input(c), t.score);
    return { score: r.score, excluded: !!r.excluded };
  };
  return {
    offers: t.offers,
    oppAllowed: (c) => buyerFitForOpportunities(t, { country: c.country, address: c.address, employees: c.employees }).ok,
    fit,
    relevance: (sig) => (fit(byId.get(sig.companyId)!).excluded ? 0 : signalRelevance(t, { id: sig.id, kind: sig.kind, text: sig.text, topicId: null }, new Map()).value),
    terms: t.terms,
    find: { category: t.find.category, place: t.find.place },
  };
}

type PathResult = { k: number; right: number; violations: number };
const rPrecision = <T,>(ranked: readonly T[], isRight: (x: T) => boolean, rightInPool: number, isExcluded: (x: T) => boolean): PathResult => {
  const k = Math.min(20, rightInPool);
  const top = ranked.slice(0, k);
  return { k, right: top.filter(isRight).length, violations: top.filter(isExcluded).length };
};

function evaluate(s: Seller, m: Mode, hardFilter: boolean) {
  const buyer = (c: PoolCompany) => s.buyer(c.truth) && !s.excluded(c.truth);
  const excluded = (c: PoolCompany) => s.excluded(c.truth);
  const tie = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

  // Leads: companies by fit.
  const fits = pool.map((c) => ({ c, id: c.id, ...m.fit(c) })).filter((x) => !(hardFilter && x.excluded));
  fits.sort((a, b) => b.score - a.score || tie(a, b));
  const leads = rPrecision(fits, (x) => buyer(x.c), pool.filter(buyer).length, (x) => excluded(x.c));

  // Signals: by relevance (zero isn't suggested), then freshness.
  const rel = signals.map((sig) => ({ sig, id: sig.id, r: m.relevance(sig) })).filter((x) => x.r > 0);
  rel.sort((a, b) => b.r - a.r || a.sig.daysAgo - b.sig.daysAgo || tie(a, b));
  const relevantSignal = (sig: PoolSignal) => s.needs.includes(sig.need) && !excluded(byId.get(sig.companyId)!);
  const sigs = rPrecision(rel, (x) => relevantSignal(x.sig), signals.filter(relevantSignal).length, (x) => excluded(byId.get(x.sig.companyId)!));

  // Opportunities: companies with evidence, by the opportunity score (fit, intent from relevance, signal, timing).
  const evidenceOf = new Map<string, Evidence[]>();
  for (const sig of signals) {
    const at = new Date(NOW.getTime() - sig.daysAgo * 86_400_000).toISOString();
    const e: Evidence = { id: sig.id, kind: sig.kind, title: sig.text, reason: null, strength: null, confidence: 0.9, relevance: m.relevance(sig), verification: "verified", status: "active", eventAt: at, detectedAt: at, sourceUrl: `https://news.example.test/${sig.id}`, topicId: null, freshUntil: null };
    evidenceOf.set(sig.companyId, [...(evidenceOf.get(sig.companyId) ?? []), e]);
  }
  // The pipeline's candidates (buildCandidates: evidence relevant to an offer for the company's industry), ranked by
  // candidateScore (the company's opportunity score scaled by the match), as the Opportunities list orders them.
  const sigsOf = new Map<string, PoolSignal[]>();
  for (const sig of signals) sigsOf.set(sig.companyId, [...(sigsOf.get(sig.companyId) ?? []), sig]);
  const opp: { c: PoolCompany; id: string; score: number; evidence: string[] }[] = [];
  for (const c of pool) {
    const f = m.fit(c);
    if ((hardFilter && f.excluded) || !m.oppAllowed(c)) continue;
    const ev = evidenceOf.get(c.id) ?? [];
    const sc = scoreCompany({ fit: { score: f.score, reasons: [] }, evidence: ev, history: [], hasOffers: true }, SETTINGS, NOW);
    const evidence = (sigsOf.get(c.id) ?? []).map((sig) => ({ id: sig.id, kind: sig.kind, text: sig.text, verification: "verified", confidence: 0.9, at: new Date(NOW.getTime() - sig.daysAgo * 86_400_000).toISOString(), url: null, topicId: null, weight: 1 - sig.daysAgo / 100 }));
    for (const k of buildCandidates({ company: { name: c.name, category: c.category, city: null, industryText: c.category }, evidence, offers: m.offers, topicsById: new Map(), contacts: [] }, NOW)) {
      opp.push({ c, id: `${c.id}:${k.problemKey}`, score: candidateScore(sc.opportunity, k.match) ?? 0, evidence: k.evidenceIds });
    }
  }
  opp.sort((a, b) => b.score - a.score || tie(a, b));
  const needOf = new Map(signals.map((sig) => [sig.id, sig.need]));
  const hasNeed = (c: PoolCompany) => signals.some((sig) => sig.companyId === c.id && s.needs.includes(sig.need));
  const opportunities = rPrecision(opp, (x) => buyer(x.c) && x.evidence.some((id) => s.needs.includes(needOf.get(id)!)), pool.filter((c) => buyer(c) && hasNeed(c)).length, (x) => excluded(x.c));

  // Tenders: by match score.
  const tender = (t: (typeof TENDERS)[number]): Tender => ({ source: "ted", noticeId: t.id, title: t.title, description: null, buyer: null, buyerId: null, country: null, location: null, cpv: [], naics: [], categories: [], procedure: null, noticeType: null, requirements: null, budget: { amount: null, max: null, currency: null }, publishedAt: null, deadlineAt: null, status: "open", url: `https://tenders.example.test/${t.id}` });
  const tm = TENDERS.map((t) => ({ t, id: t.id, m: matchTender(tender(t), m.terms) })).filter((x) => x.m);
  tm.sort((a, b) => b.m!.score - a.m!.score || tie(a, b));
  const tenders = rPrecision(tm, (x) => s.needs.includes(x.t.need), TENDERS.filter((t) => s.needs.includes(t.need)).length, () => false);

  // Leads › Find's default filters: does the default kind and place describe this seller's buyers?
  const anyBuyer = pool.find((c) => buyer(c))!;
  const findRight = !!m.find.category && !!m.find.place && standardIndustry(m.find.category)?.group === standardIndustry(anyBuyer.category)?.group && placeMatches(m.find.place, anyBuyer.country, anyBuyer.address);
  return { leads, signals: sigs, opportunities, tenders, find: { k: 1, right: findRight ? 1 : 0, violations: 0 } };
}

const PATHS = ["leads", "signals", "opportunities", "tenders", "find"] as const;
type Report = Record<(typeof PATHS)[number], PathResult>;
const pct = (r: PathResult) => (r.k ? r.right / r.k : 0);
// "after" is the default: opportunities need the buyers' industry, place and size (requireBuyerFit on).
const results = SELLERS.map((s) => ({ seller: s.key, before: evaluate(s, before(s), false) as Report, after: evaluate(s, after(s), true) as Report, industryOnly: evaluate(s, after(s, false), true) as Report }));
/** Opportunities with the switch turned off (industry only). */
const industryOnlyOpp = results.reduce((n, r) => n + pct(r.industryOnly.opportunities), 0) / results.length;
const macro = (which: "before" | "after", path: (typeof PATHS)[number]) => results.reduce((n, r) => n + pct(r[which][path]), 0) / results.length;

if (process.env.PROFILE_GATE) {
  // Vitest hides a passing test's console; PROFILE_GATE=<file> writes the table there too.
  const rows = results.map((r) => ({ seller: r.seller, ...Object.fromEntries(PATHS.map((p) => [p, `${Math.round(pct(r.before[p]) * 100)} → ${Math.round(pct(r.after[p]) * 100)}% (k=${r.after[p].k}, excl ${r.before[p].violations}→${r.after[p].violations})`])) }));
  console.table(rows);
  const summary: { path: string; before: string; after: string; exclusionsBefore: number; exclusionsAfter: number }[] = PATHS.map((p) => ({ path: p, before: `${(macro("before", p) * 100).toFixed(1)}%`, after: `${(macro("after", p) * 100).toFixed(1)}%`, exclusionsBefore: results.reduce((n, r) => n + r.before[p].violations, 0), exclusionsAfter: results.reduce((n, r) => n + r.after[p].violations, 0) }));
  summary.push({ path: "opportunities, switch off (industry only)", before: `${(macro("before", "opportunities") * 100).toFixed(1)}%`, after: `${(industryOnlyOpp * 100).toFixed(1)}%`, exclusionsBefore: 0, exclusionsAfter: results.reduce((n, r) => n + r.industryOnly.opportunities.violations, 0) });
  console.table(summary);
  if (process.env.PROFILE_GATE !== "1") writeFileSync(process.env.PROFILE_GATE, JSON.stringify({ sellers: rows, summary }, null, 2));
}

describe("profile relevance gate", () => {
  it("has a pool big enough to judge (8 industries, 1,080 companies, signals and tenders)", () => {
    expect(SELLERS).toHaveLength(8);
    expect(pool).toHaveLength(1080);
    expect(signals.length).toBeGreaterThan(1500);
    for (const s of SELLERS) expect(pool.filter((c) => s.buyer(c.truth) && !s.excluded(c.truth)).length, s.key).toBeGreaterThanOrEqual(3);
  });

  it("never suggests anything the profile excludes, on any path", () => {
    for (const r of results) for (const p of PATHS) expect(r.after[p].violations, `${r.seller} ${p}`).toBe(0);
    for (const r of results) expect(r.industryOnly.opportunities.violations, r.seller).toBe(0);
  });

  it("by default (industry, place and size) opportunities are more precise than with the switch off (industry only)", () => {
    expect(macro("after", "opportunities")).toBeGreaterThanOrEqual(industryOnlyOpp);
  });

  it("is clearly more precise after, on every path (macro average over the eight sellers)", () => {
    // Tenders: three per seller in the pool and short pains ("maintenance") also match unrelated notices, so the
    // gain is smaller (29 → 42%); every other path gains far more than 15 points.
    for (const p of PATHS) expect(macro("after", p), p).toBeGreaterThan(macro("before", p) + (p === "tenders" ? 0.1 : 0.15));
    // And for each seller, the leads and opportunities never get worse.
    for (const r of results) {
      expect(pct(r.after.leads), r.seller).toBeGreaterThanOrEqual(pct(r.before.leads));
      expect(pct(r.after.opportunities), r.seller).toBeGreaterThanOrEqual(pct(r.before.opportunities));
    }
  });
});
