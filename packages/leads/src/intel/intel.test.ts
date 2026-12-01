// The intelligence engine's pure parts with fixtures from several industries.
// Every fixture is named for what it is; none reaches a real screen.
import { describe, expect, it } from "vitest";
import { scoreLead, type ScoreInput } from "../score";
import {
  bandOf,
  buildCandidates,
  candidateScore,
  cleanBands,
  cleanProfiles,
  cleanScoreWeights,
  decayFactor,
  DEFAULT_SETTINGS,
  keepCited,
  matchTopicRules,
  nearestTopic,
  offersFromProfile,
  pickDecisionMaker,
  problemKey,
  relevanceToOffers,
  scoreCompany,
  trendOf,
  type Evidence,
  type Offer,
  type OppEvidence,
  type Topic,
} from "./index";

const NOW = new Date("2026-12-02T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

let seq = 0;
const ev = (o: Partial<Evidence> & Pick<Evidence, "kind" | "title">): Evidence => ({
  id: `fixture-signal-${++seq}`,
  reason: null,
  strength: null,
  confidence: null,
  relevance: null,
  verification: "verified",
  status: "active",
  eventAt: daysAgo(3),
  detectedAt: daysAgo(3),
  sourceUrl: null,
  topicId: null,
  ...o,
});

const company = (o: Partial<ScoreInput> = {}): ScoreInput => ({
  category: "Manufacturing",
  city: "Leeds",
  country: "GB",
  address: null,
  website: "https://fixture.example.test",
  email: "info@fixture.example.test",
  phone: "+44 113 000 0000",
  tech: [],
  peopleCount: 12,
  bestEmailStatus: "valid",
  ...o,
});
const profile = { categories: ["manufacturing", "logistics"], locations: ["Leeds"], tech: [] };

describe("decay profiles", () => {
  it("defaults to 100/85/65/40/20/5 across 0-7, 8-30, 31-60, 61-90, 91-180 and 180+ days", () => {
    expect([1, 7, 8, 30, 31, 60, 61, 90, 91, 180, 181, 900].map((d) => decayFactor(daysAgo(d), NOW))).toEqual([1, 1, 0.85, 0.85, 0.65, 0.65, 0.4, 0.4, 0.2, 0.2, 0.05, 0.05]);
    expect(decayFactor(null, NOW)).toBe(0.5);
    expect(decayFactor(daysAgo(-5), NOW)).toBe(0.05);
  });
  it("keeps only valid, never-rising profiles", () => {
    expect(cleanProfiles({ default: [100, 90, 80, 70, 60, 50], hiring: [100, 90, 95, 0, 0, 0], "bad key": [100, 0, 0, 0, 0, 0], funding: ["100", "80", "60", "40", "20", "0"] })).toEqual({
      default: [100, 90, 80, 70, 60, 50],
      funding: [100, 80, 60, 40, 20, 0],
    });
  });
  it("a per-kind profile changes only that kind", () => {
    const s = { ...DEFAULT_SETTINGS, profiles: { hiring: [100, 100, 100, 100, 100, 100] } };
    const old = [ev({ kind: "hiring", title: "Fixture hiring 4 roles", eventAt: daysAgo(150) })];
    expect(scoreCompany({ fit: null, evidence: old, history: [], hasOffers: false }, s, NOW).signal).toBeGreaterThan(
      scoreCompany({ fit: null, evidence: old, history: [], hasOffers: false }, DEFAULT_SETTINGS, NOW).signal!,
    );
  });
});

describe("bands and trends", () => {
  it("maps scores to Very High … Very Low with configurable thresholds", () => {
    expect([95, 80, 79, 60, 40, 20, 19, 0].map((s) => bandOf(s))).toEqual(["very_high", "very_high", "high", "high", "medium", "low", "very_low", "very_low"]);
    expect(bandOf(70, cleanBands({ very_high: 70, high: 50, medium: 30, low: 10 }))).toBe("very_high");
    expect(cleanBands({ very_high: 10, high: 50 })).toEqual({ very_high: 80, high: 60, medium: 40, low: 20 });
    expect(bandOf(null)).toBeNull();
  });
  it("reads new, renewed, spike, rising, falling and stable from the history", () => {
    const h = (pairs: [number, number | null][]) => pairs.map(([d, v]) => ({ day: daysAgo(d).slice(0, 10), intent: v }));
    expect(trendOf([], 40, NOW)).toBe("new");
    expect(trendOf(h([[90, 50], [60, 0], [40, null]]), 30, NOW)).toBe("renewed");
    expect(trendOf(h([[20, 20], [5, 20]]), 50, NOW)).toBe("spike");
    expect(trendOf(h([[15, 30], [8, 33]]), 40, NOW)).toBe("rising");
    expect(trendOf(h([[15, 60], [3, 55]]), 50, NOW)).toBe("falling");
    expect(trendOf(h([[15, 50], [3, 52]]), 52, NOW)).toBe("stable");
    expect(trendOf(h([[15, 50]]), null, NOW)).toBeNull();
  });
});

describe("the four scores across industries", () => {
  it("manufacturing: funding and relevant hiring make a strong, explained opportunity", () => {
    const fit = scoreLead(company(), profile);
    const evidence = [
      ev({ kind: "funding", title: "Fixture Mfg raised £3M", strength: 0.95, relevance: 0.7, sourceUrl: "https://register.example.test/f1" }),
      ev({ kind: "hiring", title: "Hiring 3 production engineers", reason: "Hiring 3 production engineers", relevance: 1, eventAt: daysAgo(10) }),
    ];
    const s = scoreCompany({ fit, evidence, history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect(s.fit).toBe(fit.score);
    expect(s.signal).toBeGreaterThan(80);
    expect(s.intent).toBeGreaterThan(60);
    expect(s.timing).toBe(100);
    const x = s.explanation.opportunity;
    // 30 fit + 30 intent + 25 signal + 15 timing, as the calculation line says.
    expect(s.opportunity).toBe(Math.round((30 * s.fit! + 30 * s.intent! + 25 * s.signal! + 15 * s.timing!) / 100));
    expect(x.calculation).toContain("30% × ");
    expect(x.factors.map((f) => f.key)).toEqual(["fit", "intent", "signal", "timing"]);
    expect(x.reliability.verified).toBe(2);
    expect(x.confidence_label).toBe("High");
    expect(s.trend).toBe("new");
    expect(s.band).toBe(s.intent! >= 80 ? "very_high" : "high");
    for (const k of ["fit", "intent", "signal", "timing", "opportunity"] as const) {
      expect(s.explanation[k]).toHaveProperty("calculation");
      expect(s.explanation[k]).toHaveProperty("missing");
      expect(s.explanation[k]).toHaveProperty("freshness");
    }
  });

  it("healthcare: signals that don't touch the offers give a signal score but no intent", () => {
    const fit = scoreLead(company({ category: "Dental clinic", city: "York" }), { categories: ["dental"], locations: [], tech: [] });
    const evidence = [ev({ kind: "registry", title: "New director at Fixture Dental", relevance: 0 }), ev({ kind: "news", title: "Fixture Dental in local paper", verification: "reported", relevance: 0, eventAt: daysAgo(40) })];
    const s = scoreCompany({ fit, evidence, history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect(s.signal).toBeGreaterThan(0);
    expect(s.intent).toBeNull();
    expect(s.band).toBeNull();
    expect(s.explanation.opportunity.missing.some((m) => m.startsWith("Intent not available"))).toBe(true);
  });

  it("retail: first-party engagement is intent in full, even without offers", () => {
    const evidence = [ev({ kind: "engagement", title: "Opened your pricing page", strength: 0.7 })];
    const s = scoreCompany({ fit: null, evidence, history: [], hasOffers: false }, DEFAULT_SETTINGS, NOW);
    // 0.7 strength x 100% fresh x (0.5 + 0.5 x 0.9 confidence) = 0.665.
    expect(s.intent).toBe(67);
    expect(s.signal).toBeNull();
    expect(s.explanation.intent.missing[0]).toMatch(/Add your offers/);
  });

  it("logistics: no evidence at all is 'not available', never zero", () => {
    const s = scoreCompany({ fit: scoreLead(company({ category: "Haulage" }), profile), evidence: [], history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect([s.intent, s.signal, s.timing, s.opportunity]).toEqual([null, null, null, null]);
    expect(s.explanation.opportunity.missing[0]).toMatch(/needs evidence/);
  });

  it("construction: duplicate reports count once and are flagged", () => {
    const one = [ev({ kind: "budget", title: "Won a £1.2M council framework", sourceUrl: "https://tenders.example.test/1", relevance: 1 })];
    const three = [...one, ev({ kind: "budget", title: "Framework win reported", sourceUrl: "https://www.tenders.example.test/1/", relevance: 1 }), ev({ kind: "budget", title: "Won a £1.2M council framework", relevance: 1 })];
    const a = scoreCompany({ fit: null, evidence: one, history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    const b = scoreCompany({ fit: null, evidence: three, history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect(b.signal).toBe(a.signal);
    expect(b.explanation.opportunity.flags.join(" ")).toMatch(/duplicate/);
  });

  it("hospitality: contradictory evidence and low confidence pull the opportunity down", () => {
    const growth = [ev({ kind: "expansion", title: "Fixture Hotel opens second site", relevance: 1, verification: "reported" })];
    const mixed = [...growth, ev({ kind: "news", title: "Fixture Hotel announces layoffs", verification: "reported", relevance: 0 })];
    const a = scoreCompany({ fit: null, evidence: growth, history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    const b = scoreCompany({ fit: null, evidence: mixed, history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect(b.explanation.opportunity.flags.some((f) => f.startsWith("Contradictory"))).toBe(true);
    expect(b.opportunity!).toBeLessThan(a.opportunity! + 1);
    const shaky = scoreCompany({ fit: null, evidence: [ev({ kind: "expansion", title: "Maybe expanding", verification: "unverified", relevance: 1 })], history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect(shaky.explanation.opportunity.flags.some((f) => f.startsWith("Low confidence"))).toBe(true);
  });

  it("education: missing fit data is listed and pulls the opportunity down", () => {
    const fit = scoreLead(company({ category: null, city: null, country: null, email: null, phone: null, peopleCount: 0, bestEmailStatus: null }), { categories: ["school"], locations: ["Leeds"], tech: [] });
    const s = scoreCompany({ fit, evidence: [ev({ kind: "hiring", title: "Hiring a bursar", relevance: 1 })], history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect(s.explanation.fit.missing.length).toBeGreaterThanOrEqual(3);
    expect(s.explanation.opportunity.flags.some((f) => f.startsWith("Missing data"))).toBe(true);
  });

  it("dismissed signals don't count", () => {
    const s = scoreCompany({ fit: null, evidence: [ev({ kind: "funding", title: "Wrong company raised money", status: "dismissed" })], history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW);
    expect(s.signal).toBeNull();
  });

  it("weights are configurable and must add to 100", () => {
    expect(cleanScoreWeights({ fit: 50, intent: 20, signal: 20, timing: 10 })).toEqual({ fit: 50, intent: 20, signal: 20, timing: 10 });
    expect(cleanScoreWeights({ fit: 50, intent: 50, signal: 50, timing: 10 })).toEqual({ fit: 30, intent: 30, signal: 25, timing: 15 });
  });
});

const T = (o: Partial<Topic> & Pick<Topic, "id" | "slug" | "name" | "kind">): Topic => ({ parentId: null, keywords: [], workspaceId: null, ...o });
const topics: Topic[] = [
  T({ id: "t-hiring", slug: "hiring", name: "Hiring and talent", kind: "category", keywords: ["hiring", "recruiting"] }),
  T({ id: "t-tech", slug: "technology", name: "Technology change", kind: "category", keywords: ["software", "migration"] }),
  T({ id: "t-legacy", slug: "replacing-legacy-system", name: "Replacing a legacy system", kind: "problem", parentId: "t-tech", keywords: ["legacy", "replacing", "migration"] }),
  T({ id: "t-mfg", slug: "manufacturing", name: "Manufacturing", kind: "industry", keywords: ["factory", "production"] }),
  T({ id: "t-downtime", slug: "mfg-downtime", name: "Production downtime", kind: "problem", parentId: "t-mfg", keywords: ["downtime", "production line"] }),
  T({ id: "t-rival", slug: "rival-x", name: "Fixture Rival ERP", kind: "competitor", parentId: "t-tech", keywords: ["Fixture Rival"], workspaceId: "ws" }),
];
const byId = new Map(topics.map((t) => [t.id, t]));

describe("topics", () => {
  it("places a signal by keyword rules, most specific first, with the category as fallback", () => {
    expect(matchTopicRules("Migrating off a legacy ERP", topics, "tool_change")?.topicId).toBe("t-legacy");
    expect(matchTopicRules("Stopped using Fixture Rival on their site", topics, "tool_change")?.topicId).toBe("t-rival");
    expect(matchTopicRules("Production line downtime after a fire", topics, "news")?.topicId).toBe("t-downtime");
    expect(matchTopicRules("Three new roles in Leeds", topics, "hiring")).toEqual({ topicId: "t-hiring", by: "kind", score: 0.4 });
    expect(matchTopicRules("Something unrelated", topics, "news")).toBeNull();
  });
  it("uses e5 only when the nearest topic is close and clear", () => {
    expect(nearestTopic([1, 0], [{ id: "a", vector: [0.99, 0.1] }, { id: "b", vector: [0, 1] }])?.topicId).toBe("a");
    expect(nearestTopic([1, 0], [{ id: "a", vector: [0.5, 0.5] }])).toBeNull();
    expect(nearestTopic([1, 0], [{ id: "a", vector: [1, 0.01] }, { id: "b", vector: [1, 0.012] }])).toBeNull();
  });
});

const offer: Offer = { id: "o-erp", name: "ERP implementation", problems: ["Replacing a legacy system", "manual processes"], industries: ["manufacturing", "logistics"], signals: ["tool_change", "replacing-legacy-system"], buyerTitles: ["Operations Director", "Finance Director"] };

describe("offers", () => {
  it("starts from the business profile and the keywords, in the team's own words", () => {
    expect(offersFromProfile("ERP implementation, Payroll software", ["month-end close"])).toEqual([
      { name: "ERP implementation", problems: [], industries: [], signals: [], buyerTitles: [], origin: "profile" },
      { name: "Payroll software", problems: [], industries: [], signals: [], buyerTitles: [], origin: "profile" },
      { name: "month-end close", problems: ["month-end close"], industries: [], signals: [], buyerTitles: [], origin: "keywords" },
    ]);
    expect(offersFromProfile("", [])).toEqual([]);
  });
  it("rates relevance by words, listed topics and kinds", () => {
    expect(relevanceToOffers([offer], { id: "1", kind: "news", text: "Fixture Mfg replacing a legacy system next year", topicId: null }, byId).value).toBe(1);
    expect(relevanceToOffers([offer], { id: "2", kind: "news", text: "Moves to cloud", topicId: "t-legacy" }, byId).value).toBe(0.9);
    expect(relevanceToOffers([offer], { id: "3", kind: "tool_change", text: "Added a chat widget", topicId: null }, byId).value).toBe(0.7);
    expect(relevanceToOffers([offer], { id: "4", kind: "funding", text: "Raised money", topicId: null }, byId).value).toBe(0);
  });
  it("picks a decision-maker by buyer title, then seniority; nobody when there are no people", () => {
    const people = [
      { id: "p1", name: "Fixture Person A", role: "Marketing Assistant", seniority: "staff", email: null },
      { id: "p2", name: "Fixture Person B", role: "Managing Director", seniority: "owner", email: "b@x.test" },
      { id: "p3", name: "Fixture Person C", role: "Operations Director", seniority: "director", email: "c@x.test" },
    ];
    expect(pickDecisionMaker(people, offer)).toMatchObject({ contactId: "p3", why: expect.stringContaining("Operations Director") });
    expect(pickDecisionMaker(people, null)).toMatchObject({ contactId: "p2", why: "The most senior person on file" });
    expect(pickDecisionMaker([], offer)).toBeNull();
  });
});

describe("opportunity candidates", () => {
  const oe = (o: Partial<OppEvidence> & Pick<OppEvidence, "id" | "kind" | "text">): OppEvidence => ({ verification: "verified", confidence: 0.9, at: daysAgo(5), url: null, topicId: null, weight: 0.8, ...o });
  const input = {
    company: { name: "Fixture Mfg Ltd", category: "Manufacturing", city: "Leeds", industryText: "Manufacturing factory" },
    offers: [offer],
    topicsById: byId,
    contacts: [{ id: "p3", name: "Fixture Person C", role: "Operations Director", seniority: "director", email: "c@x.test" }],
  };

  it("links each candidate to its evidence, offer and decision-maker, with labelled statements", () => {
    const c = buildCandidates({ ...input, evidence: [oe({ id: "s1", kind: "tool_change", text: "Stopped using Fixture Rival ERP", topicId: "t-legacy", url: "https://fixture.example.test" }), oe({ id: "s2", kind: "funding", text: "Raised £3M" })] }, NOW);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ offerId: "o-erp", problem: "Replacing a legacy system", evidenceIds: ["s1"], contact: { contactId: "p3" } });
    const d = c[0]!.details;
    expect(d.evidence[0]).toEqual({ text: expect.stringContaining("Stopped using Fixture Rival ERP"), label: "Verified fact", evidence_ids: ["s1"] });
    expect(d.approach?.label).toBe("Recommended action");
    expect(d.solution?.label).toBe("Potential opportunity");
    expect(d.evidence_urls).toEqual(["https://fixture.example.test"]);
    for (const st of [d.problem, ...d.evidence, d.solution, d.why, d.approach, d.next_action]) expect(st!.evidence_ids.length).toBeGreaterThan(0);
  });

  it("skips offers for other industries, stale evidence, and companies without matching evidence", () => {
    expect(buildCandidates({ ...input, company: { ...input.company, industryText: "Dental clinic" }, evidence: [oe({ id: "s1", kind: "tool_change", text: "Replacing a legacy system" })] }, NOW)).toEqual([]);
    expect(buildCandidates({ ...input, evidence: [oe({ id: "s1", kind: "tool_change", text: "Replacing a legacy system", at: daysAgo(400) })] }, NOW)).toEqual([]);
    expect(buildCandidates({ ...input, evidence: [oe({ id: "s2", kind: "funding", text: "Raised £3M" })] }, NOW)).toEqual([]);
  });

  it("asks for a decision-maker when there are no people (missing data), and still cites evidence", () => {
    const [c] = buildCandidates({ ...input, contacts: [], evidence: [oe({ id: "s1", kind: "tool_change", text: "Replacing a legacy system" })] }, NOW);
    expect(c!.contact).toBeNull();
    expect(c!.details.next_action?.text).toMatch(/Find the person who decides/);
  });

  it("without offers, groups evidence by problem topic", () => {
    const c = buildCandidates({ ...input, offers: [], evidence: [oe({ id: "s1", kind: "news", text: "Line stopped", topicId: "t-downtime" })] }, NOW);
    expect(c.map((x) => [x.offerId, x.problem])).toEqual([[null, "Production downtime"]]);
  });

  it("drops uncited claims and unknown ids in code", () => {
    const known = new Set(["s1", "s2"]);
    const r = keepCited([{ text: "Cited", evidence_ids: ["s1", "nope"] }, { text: "Uncited", evidence_ids: [] }, { text: "Invented", evidence_ids: ["made-up"] }, null], known);
    expect(r.kept).toEqual([{ text: "Cited", evidence_ids: ["s1"] }]);
    expect(r.dropped).toBe(2);
  });

  it("keys one opportunity per company, offer and problem, and scales its score by the match", () => {
    expect(problemKey("o-erp", "Replacing a legacy system!")).toBe(problemKey("o-erp", "replacing  a LEGACY system"));
    expect(candidateScore(80, 1)).toBe(80);
    expect(candidateScore(80, 0.5)).toBe(68);
    expect(candidateScore(null, 1)).toBeNull();
  });
});
