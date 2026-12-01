// The scorer's maths. The first block ports Signal Prospector's
// tests/test_scoring.py (MIT, thomasproject-stack/signal-prospector).
import { describe, expect, it } from "vitest";
import { DEFAULT_STRENGTH, cleanWeights, weightFor, type SignalKind } from "./kinds";
import { learnWeights, MIN_DEALS, type ClosedDeal, type PastSignal } from "./learn";
import {
  ageText,
  effectiveStrength,
  formatReasons,
  parseReasons,
  priorityScore,
  recencyFactor,
  scoreIntent,
  signalComponent,
  tierOf,
  type IntentSignal,
} from "./score";

const NOW = new Date("2026-06-02T00:00:00Z");
let n = 0;
const sig = (kind: SignalKind, strength: number | null, date = "2026-06-01", reason?: string): IntentSignal => ({
  id: `s${++n}`,
  kind,
  strength,
  eventAt: `${date}T00:00:00Z`,
  detectedAt: "2026-06-01T00:00:00Z",
  reason: reason ?? `${kind} event`,
  title: `${kind} event`,
});
const score = (signals: IntentSignal[]) => scoreIntent(signals, { now: NOW });

describe("Signal Prospector's scoring cases", () => {
  it("a single signal is strength x recency", () => {
    const s = score([sig("funding", 0.9)]);
    expect(s.signalScore).toBeGreaterThanOrEqual(0.85);
    expect(s.signalScore).toBeLessThanOrEqual(0.95);
    expect(s.top[0]!.kind).toBe("funding");
  });

  it("several signals outrank one", () => {
    const one = score([sig("funding", 0.9)]).signalScore;
    const many = score([sig("funding", 0.9), sig("hiring", 0.8), sig("expansion", 0.7)]).signalScore;
    expect(many).toBeGreaterThan(one);
    expect(many).toBeLessThanOrEqual(1);
  });

  it("the second signal's strength matters, not just the count", () => {
    const weak2 = score([sig("funding", 0.9), sig("news", 0.2)]).signalScore;
    const strong2 = score([sig("funding", 0.9), sig("leadership", 0.85)]).signalScore;
    expect(strong2).toBeGreaterThan(weak2);
  });

  it("the top signal is the strongest recent one", () => {
    expect(score([sig("news", 0.45), sig("funding", 0.95)]).top[0]!.kind).toBe("funding");
  });

  it("no signals is no score (not zero)", () => {
    const s = score([]);
    expect(s.signalScore).toBe(0);
    expect(s.score).toBeNull();
    expect(s.top).toEqual([]);
  });
});

describe("signalComponent", () => {
  it("is best + 0.35 second + 0.12 third, clamped", () => {
    expect(signalComponent([0.5, 0.4, 0.3, 0.9])).toBeCloseTo(0.9 + 0.35 * 0.5 + 0.12 * 0.4 > 1 ? 1 : 0.9 + 0.35 * 0.5 + 0.12 * 0.4);
    expect(signalComponent([0.4, 0.2])).toBeCloseTo(0.4 + 0.07);
    expect(signalComponent([0.3, 0.2, 0.1])).toBeCloseTo(0.3 + 0.07 + 0.012);
    expect(signalComponent([])).toBe(0);
    expect(signalComponent([-1, Number.NaN])).toBe(0);
  });
});

describe("recency decay", () => {
  const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
  it("steps down with age", () => {
    expect(recencyFactor(at(0), NOW)).toBe(1);
    expect(recencyFactor(at(7), NOW)).toBe(1);
    expect(recencyFactor(at(8), NOW)).toBe(0.85);
    expect(recencyFactor(at(30), NOW)).toBe(0.85);
    expect(recencyFactor(at(31), NOW)).toBe(0.65);
    expect(recencyFactor(at(60), NOW)).toBe(0.65);
    expect(recencyFactor(at(61), NOW)).toBe(0.4);
    expect(recencyFactor(at(90), NOW)).toBe(0.4);
    expect(recencyFactor(at(91), NOW)).toBe(0.2);
    expect(recencyFactor(at(180), NOW)).toBe(0.2);
    expect(recencyFactor(at(181), NOW)).toBe(0.05);
    expect(recencyFactor(at(2000), NOW)).toBe(0.05);
  });
  it("a future date is stale, except clock skew", () => {
    expect(recencyFactor(at(-0.5), NOW)).toBe(1);
    expect(recencyFactor(at(-3), NOW)).toBe(0.05);
  });
  it("an unknown date is neutral", () => {
    expect(recencyFactor(null, NOW)).toBe(0.5);
    expect(recencyFactor("not a date", NOW)).toBe(0.5);
  });
  it("an old funding round counts less than a fresh hire", () => {
    const old = score([sig("funding", null, "2025-06-01")]).score!;
    const fresh = score([sig("hiring", null, "2026-05-30")]).score!;
    expect(fresh).toBeGreaterThan(old);
  });
});

describe("weights", () => {
  it("a workspace weight scales the kind from its default", () => {
    expect(effectiveStrength({ kind: "hiring", strength: null })).toBe(DEFAULT_STRENGTH.hiring);
    expect(effectiveStrength({ kind: "hiring", strength: 0.35 }, { manual: { hiring: 0.35 } })).toBeCloseTo(0.175);
    expect(effectiveStrength({ kind: "news", strength: 0.45 }, { manual: { news: 0.9 } })).toBeCloseTo(0.9);
    expect(effectiveStrength({ kind: "news", strength: 0.9 }, { manual: { news: 0.9 } })).toBe(1);
  });
  it("manual beats learned beats default", () => {
    expect(weightFor("hiring", { hiring: 0.2 }, { hiring: 0.9 })).toBe(0.2);
    expect(weightFor("hiring", {}, { hiring: 0.9 })).toBe(0.9);
    expect(weightFor("hiring", null, null)).toBe(0.7);
  });
  it("a kind weighted 0 doesn't count", () => {
    const s = scoreIntent([sig("news", null)], { now: NOW, manual: { news: 0 } });
    expect(s.score).toBeNull();
  });
  it("cleans stored weights", () => {
    expect(cleanWeights({ hiring: "0.456", news: 2, nope: 1, funding: "x" })).toEqual({ hiring: 0.46, news: 1 });
    expect(cleanWeights(null)).toEqual({});
  });
});

describe("reasons", () => {
  it("groups the same reason and says how often and when", () => {
    const s = score([
      sig("funding", 0.95, "2026-05-21", "Raised $5M"),
      sig("hiring", 0.7, "2026-05-30", "Hiring 3 sales roles"),
      sig("engagement", 0.7, "2026-06-01", "Opened your pricing page"),
      sig("engagement", 0.7, "2026-05-31", "Opened your pricing page"),
    ]);
    expect(s.reasons.map((r) => r.text)).toEqual(["Raised $5M", "Opened your pricing page", "Hiring 3 sales roles"]);
    expect(s.reasons[1]!.count).toBe(2);
    expect(formatReasons(s.reasons, NOW)).toBe("Raised $5M 12 days ago · Opened your pricing page twice yesterday · Hiring 3 sales roles 3 days ago");
  });
  it("ages read naturally", () => {
    expect(ageText("2026-06-01T12:00:00Z", NOW)).toBe("today");
    expect(ageText("2026-05-20T00:00:00Z", NOW)).toBe("13 days ago");
    expect(ageText("2026-05-01T00:00:00Z", NOW)).toBe("4 weeks ago");
    expect(ageText("2026-01-01T00:00:00Z", NOW)).toBe("5 months ago");
  });
  it("parses stored reasons defensively", () => {
    expect(parseReasons([{ text: "x", kind: "news", at: "2026-01-01" }, { nope: 1 }, "x"])).toEqual([{ signal_id: "", kind: "news", text: "x", count: 1, at: "2026-01-01" }]);
    expect(parseReasons(null)).toEqual([]);
  });
});

describe("priority and tiers", () => {
  it("is 100 x (0.55 signal + 0.45 fit), with missing fit neutral", () => {
    expect(priorityScore(1, 100)).toBe(100);
    expect(priorityScore(0, 0)).toBe(0);
    expect(priorityScore(0.5, 80)).toBe(Math.round(100 * (0.55 * 0.5 + 0.45 * 0.8)));
    expect(priorityScore(0.5, null)).toBe(Math.round(100 * (0.55 * 0.5 + 0.45 * 0.5)));
    expect(priorityScore(null, 60)).toBe(27);
  });
  it("has Hot, Warm and Cold", () => {
    expect(tierOf(95)).toBe("hot");
    expect(tierOf(60)).toBe("hot");
    expect(tierOf(59)).toBe("warm");
    expect(tierOf(30)).toBe("warm");
    expect(tierOf(29)).toBe("cold");
    expect(tierOf(null)).toBeNull();
  });
});

describe("learning from deals", () => {
  const deals = (won: number, lost: number, prefix = "c"): ClosedDeal[] => [
    ...Array.from({ length: won }, (_, i) => ({ companyId: `${prefix}w${i}`, won: true, closedAt: "2026-05-01T00:00:00Z" })),
    ...Array.from({ length: lost }, (_, i) => ({ companyId: `${prefix}l${i}`, won: false, closedAt: "2026-05-01T00:00:00Z" })),
  ];

  it("needs enough deals", () => {
    const r = learnWeights(deals(5, 5), [], NOW);
    expect(r.ok).toBe(false);
    expect(r.ok ? 0 : r.deals).toBe(10);
    expect(learnWeights(deals(MIN_DEALS - 1, 1), [], NOW).ok).toBe(false);
  });

  it("raises a kind that comes before wins and lowers one that comes before losses", () => {
    const d = deals(12, 12);
    const signals: PastSignal[] = [
      // Funding before 10 of the wins and 1 loss.
      ...Array.from({ length: 10 }, (_, i) => ({ companyId: `cw${i}`, kind: "funding", at: "2026-04-01T00:00:00Z" })),
      { companyId: "cl0", kind: "funding", at: "2026-04-01T00:00:00Z" },
      // News before 8 losses and 1 win.
      ...Array.from({ length: 8 }, (_, i) => ({ companyId: `cl${i}`, kind: "news", at: "2026-04-15T00:00:00Z" })),
      { companyId: "cw0", kind: "news", at: "2026-04-15T00:00:00Z" },
      // Hiring on only 2 deals: too few to learn from.
      { companyId: "cw1", kind: "hiring", at: "2026-04-15T00:00:00Z" },
      { companyId: "cw2", kind: "hiring", at: "2026-04-15T00:00:00Z" },
      // After the deal closed, or long before: ignored.
      { companyId: "cl5", kind: "funding", at: "2026-05-10T00:00:00Z" },
      { companyId: "cl6", kind: "funding", at: "2025-01-01T00:00:00Z" },
    ];
    const r = learnWeights(d, signals, NOW);
    if (!r.ok) throw new Error(r.reason);
    expect(r.learned.deals).toBe(24);
    expect(r.learned.kinds.funding).toMatchObject({ deals: 11, won: 10 });
    expect(r.learned.weights.funding).toBeGreaterThan(DEFAULT_STRENGTH.funding);
    expect(r.learned.weights.funding).toBeLessThanOrEqual(1);
    expect(r.learned.weights.news).toBeLessThan(DEFAULT_STRENGTH.news);
    expect(r.learned.weights.news).toBeGreaterThanOrEqual(DEFAULT_STRENGTH.news * 0.5);
    expect(r.learned.weights.hiring).toBeUndefined();
    // Transparent: the lift is the stated ratio, shrunk and clamped.
    const base = 13 / 26;
    const raw = 11 / 13 / base;
    expect(r.learned.kinds.funding!.lift).toBeCloseTo(Math.min(1.5, 1 + (raw - 1) * (11 / 16)), 2);
  });
});
