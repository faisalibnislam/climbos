// Intelligence quality pass (step 6): the opportunity score's contradiction safeguard reads the words it
// was meant to, and not job titles or closing dates. Every company is a fixture.
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, scoreCompany, type Evidence } from "./index";

const NOW = new Date("2026-12-02T12:00:00Z");
let seq = 0;
const ev = (o: Partial<Evidence> & Pick<Evidence, "kind" | "title">): Evidence => ({
  id: `fixture-qa-signal-${++seq}`,
  reason: null,
  strength: null,
  confidence: null,
  relevance: 1,
  verification: "reported",
  status: "active",
  eventAt: new Date(NOW.getTime() - 3 * 86_400_000).toISOString(),
  detectedAt: new Date(NOW.getTime() - 3 * 86_400_000).toISOString(),
  sourceUrl: null,
  topicId: null,
  ...o,
});
const growth = ev({ kind: "funding", title: "Fixture Components Ltd raised a growth round" });
const flagged = (title: string, kind = "news") =>
  scoreCompany({ fit: null, evidence: [growth, ev({ kind, title, relevance: 0 })], history: [], hasOffers: true }, DEFAULT_SETTINGS, NOW).explanation.opportunity.flags.some((f) =>
    f.startsWith("Contradictory"),
  );

describe("contradictory evidence", () => {
  it.each([
    "Fixture Components announces 40 redundancies",
    "Fixture Components Ltd dissolved",
    "Fixture Components entered liquidation",
    "Insolvency notice for Fixture Components",
    "Fixture Components went into administration",
    "Administrators appointed at Fixture Components",
    "Fixture Components freezes hiring",
    "Fixture Components announces layoffs",
    "Fixture Components closing its Leeds plant",
  ])("are flagged: %s", (title) => {
    expect(flagged(title)).toBe(true);
  });

  it.each([
    ["Hiring an Office Administration Assistant", "hiring"],
    ["Site manager wanted, closing date 12 January", "hiring"],
    ["Hiring a freezer operative", "hiring"],
    ["Head of Business Administration joins", "leadership"],
  ])("aren't flagged: %s", (title, kind) => {
    expect(flagged(title, kind)).toBe(false);
  });
});
