// Gap candidates (gaps.ts and opportunities.ts): only when an offer matches,
// never for an unread site, with the evidence and the right label.
import { describe, expect, it } from "vitest";
import { offersForGap, techGapSignals, TECH_GAPS } from "./gaps";
import { buildCandidates, type OppEvidence } from "./opportunities";
import type { Offer } from "./offers";

const offer = (id: string, name: string, extra: Partial<Offer> = {}): Offer => ({ id, name, problems: [], industries: [], signals: [], buyerTitles: [], ...extra });
const analytics = offer("o1", "Analytics setup");
const rebuild = offer("o2", "Website rebuild or maintenance");
const payroll = offer("o3", "Payroll outsourcing", { signals: ["technology", "tool_change"] });
const base = { readAt: "2026-11-30T09:00:00Z", pages: 6, url: "https://acme.test/", groups: ["cms", "consent"], outdated: [] };

describe("gap signals", () => {
  it("only for offers that name the gap", () => {
    expect(offersForGap("analytics", [analytics, rebuild, payroll]).map((o) => o.id)).toEqual(["o1"]);
    expect(offersForGap("outdated", [analytics, rebuild, payroll]).map((o) => o.id)).toEqual(["o2"]);
    expect(offersForGap("crm", [analytics, rebuild, payroll])).toEqual([]);
    // A word inside another word doesn't count ("ads" in "leads").
    expect(offersForGap("advertising", [offer("o4", "More leads")])).toEqual([]);
  });

  it("the evidence says what was read, when and how much; none for an unread site or without offers", () => {
    const s = techGapSignals({ ...base, offers: [analytics, payroll] });
    expect(s.map((x) => [x.detail.gap, x.reason, x.detail.problem_label, x.dedupeKey])).toEqual([
      ["analytics", "climbOS read the site on 2026-11-30 and found no analytics tag on 6 pages", "Observed signal", "tech:gap:analytics"],
    ]);
    expect(techGapSignals({ ...base, readAt: null, offers: [analytics] })).toEqual([]);
    expect(techGapSignals({ ...base, offers: [] })).toEqual([]);
    expect(techGapSignals({ ...base, groups: ["analytics"], offers: [analytics] })).toEqual([]);
    expect(TECH_GAPS).toContain("consent");
  });

  it("an outdated version is an AI-inferred problem for a rebuild offer", () => {
    const s = techGapSignals({ ...base, groups: ["analytics", "cms"], outdated: [{ name: "WordPress", version: "6.4.2", status: "outdated", why: null, evidence: 'meta generator="WordPress 6.4.2"', confidence: 0.95 }], offers: [rebuild] });
    expect(s).toHaveLength(1);
    expect(s[0]!.detail).toMatchObject({ gap: "outdated", tool: "WordPress", version: "6.4.2", problem_label: "AI-inferred problem", offer_ids: ["o2"] });
  });
});

describe("gap candidates through buildCandidates", () => {
  const gapEvidence = (offerIds: string[]): OppEvidence => ({
    id: "e1",
    kind: "tool_change",
    text: "climbOS read the site on 2026-11-30 and found no analytics tag on 6 pages",
    verification: "verified",
    confidence: 0.8,
    at: "2026-11-30T09:00:00Z",
    url: "https://acme.test/",
    topicId: null,
    weight: 0.4,
    gap: { offerIds, problem: "No analytics on their website", label: "Observed signal" },
  });
  const input = (evidence: OppEvidence[], offers: Offer[]) => ({ company: { name: "Acme", category: null, city: null, industryText: "" }, evidence, offers, topicsById: new Map(), contacts: [] });

  it("a candidate only for the offer the gap matched, citing it and labelled as observed", () => {
    const c = buildCandidates(input([gapEvidence(["o1"])], [analytics, payroll]), new Date("2026-12-01"));
    expect(c.map((x) => [x.offerId, x.problem])).toEqual([["o1", "No analytics on their website"]]);
    expect(c[0]!.details.problem.label).toBe("Observed signal");
    expect(c[0]!.details.evidence[0]).toMatchObject({ label: "Observed signal", evidence_ids: ["e1"] });
    // Payroll lists "technology" and tool_change signals, but a gap never matches by kind or category.
    expect(c.some((x) => x.offerId === "o3")).toBe(false);
  });

  it("no matching offer: no candidate", () => {
    expect(buildCandidates(input([gapEvidence(["o9"])], [analytics, payroll]), new Date("2026-12-01"))).toEqual([]);
  });
});
