// Website intent's pure parts: page kinds (defaults and the team's rules),
// relay events checked again on the Mac, folding into aggregates and
// sessions, and the signals with their bands (configurable, careers ignored,
// generic visits only when nothing stronger happened).
import { describe, expect, it } from "vitest";
import {
  BAND_STRENGTH,
  DEFAULT_SITE_BANDS,
  SITE_SIGNALS,
  cleanPageRules,
  cleanSiteBands,
  countSessions,
  foldEvents,
  normalisePath,
  pageKindOf,
  parseRelayEvent,
  siteSignalKey,
  siteSignalsForVisitor,
  siteSnippet,
  type VisitorAction,
  type VisitorDayView,
} from "./index";

describe("page kinds", () => {
  it("places common URLs by default", () => {
    const cases: [string, string][] = [
      ["/pricing", "pricing"],
      ["/en/plans/", "pricing"],
      ["/book-a-demo", "demo"],
      ["/contact-us?x=1", "contact"],
      ["/get-a-quote", "contact"],
      ["/compare/acme-vs-globex", "comparison"],
      ["/hubspot-alternatives", "comparison"],
      ["/integrations/slack", "integrations"],
      ["/trust-center", "security"],
      ["/customers/acme", "case_study"],
      ["/docs/getting-started", "docs"],
      ["/webinars/q3", "webinar"],
      ["/careers/engineer", "careers"],
      ["/features/reports", "product"],
      ["/", "other"],
      ["/blog/why-us", "other"],
    ];
    for (const [path, kind] of cases) expect([path, pageKindOf(path)]).toEqual([path, kind]);
  });

  it("puts the team's rules first, longest prefix winning", () => {
    const rules = cleanPageRules([
      { prefix: "/offer", kind: "pricing" },
      { prefix: "/offer/talk", kind: "contact" },
      { prefix: "nope", kind: "pricing" },
      { prefix: "/x", kind: "nonsense" },
    ]);
    expect(rules).toHaveLength(2);
    expect(pageKindOf("/offer", rules)).toBe("pricing");
    expect(pageKindOf("/offer/talk/now", rules)).toBe("contact");
    expect(pageKindOf("/offerings", rules)).toBe("other");
    expect(pageKindOf("/pricing", rules)).toBe("pricing");
  });

  it("normalises paths", () => {
    expect(normalisePath("/a//b/?q=1#x")).toBe("/a/b");
    expect(normalisePath("")).toBe("/");
    expect(normalisePath("/" + "x".repeat(400))).toHaveLength(300);
  });
});

describe("relay events on the Mac", () => {
  it("keeps valid fields only", () => {
    expect(parseRelayEvent({ id: 3, at: 1, t: "pv", p: "/a?b", a: "abcdefghij0123456789", country: "GB", ip: "1.2.3.4" })).toEqual({ id: 3, at: 1, t: "pv", p: "/a", a: "abcdefghij0123456789", country: "GB" });
    expect(parseRelayEvent({ id: 3, at: 1, t: "fm", p: "/demo" })).toBeNull();
    expect(parseRelayEvent({ id: 3, at: 1, t: "fm", p: "/demo", a: "abcdefghij0123456789", em: "JO@Acme.test" })!.em).toBe("jo@acme.test");
    expect(parseRelayEvent({ id: 0, at: 1, t: "pv", p: "/" })).toBeNull();
    expect(parseRelayEvent({ id: 1, at: 1, t: "pv", p: "/", cid: "0123456789abcdef01234567" })!.cid).toBeUndefined();
  });

  it("folds events into views per visitor, day and page, actions, identities and anonymous counts", () => {
    const t0 = Date.parse("2026-12-03T09:00:00Z");
    const a = "abcdefghij0123456789";
    const f = foldEvents([
      { id: 1, at: t0, t: "pv", p: "/pricing", a, cid: "0123456789abcdef01234567" },
      { id: 2, at: t0 + 60_000, t: "lv", p: "/pricing", a, ms: 59_000 },
      { id: 3, at: t0 + 90_000, t: "pv", p: "/pricing", a },
      { id: 4, at: t0 + 120_000, t: "fm", p: "/demo", a, em: "jo@acme.test", l: "Demo" },
      { id: 5, at: t0 + 130_000, t: "ct", p: "/demo", a, l: "Talk to us" },
      { id: 6, at: t0, t: "pv", p: "/" },
      { id: 7, at: t0, t: "pv", p: "/careers" },
    ]);
    expect(f.upto).toBe(7);
    expect(f.views).toEqual([{ visitor: a, day: "2026-12-03", path: "/pricing", page_kind: "pricing", views: 2, seconds: 59, first_at: new Date(t0).toISOString(), last_at: new Date(t0 + 90_000).toISOString() }]);
    expect(f.actions.map((x) => [x.kind, x.page_kind, x.label])).toEqual([
      ["form", "demo", "Demo"],
      ["cta", "demo", "Talk to us"],
    ]);
    expect(f.identifications.map((i) => [i.by, i.email ?? i.clickId])).toEqual([
      ["click", "0123456789abcdef01234567"],
      ["form", "jo@acme.test"],
    ]);
    expect(f.anonymous.sort((x, y) => x.page_kind.localeCompare(y.page_kind))).toEqual([
      { day: "2026-12-03", page_kind: "careers", views: 1 },
      { day: "2026-12-03", page_kind: "other", views: 1 },
    ]);
  });

  it("counts sessions by 30-minute gaps", () => {
    const m = 60_000;
    expect(countSessions([0, 10 * m, 50 * m], null)).toBe(2);
    expect(countSessions([40 * m], 0)).toBe(1);
    expect(countSessions([20 * m], 0)).toBe(0);
  });
});

const v = (day: string, path: string, page_kind: VisitorDayView["page_kind"], views = 1): VisitorDayView => ({ day, path, page_kind, views, seconds: 30 * views, last_at: `${day}T10:00:00.000Z` });
const act = (day: string, kind: "form" | "cta", page_kind: VisitorAction["page_kind"], path = "/demo"): VisitorAction => ({ kind, path, page_kind, label: null, occurred_at: `${day}T11:00:00.000Z` });

describe("signals and bands", () => {
  it("follows the spec's bands", () => {
    const sig = siteSignalsForVisitor([v("2026-12-01", "/pricing", "pricing", 3), v("2026-12-01", "/docs/a", "docs"), v("2026-12-01", "/careers", "careers")], [act("2026-12-01", "form", "demo")]);
    const by = Object.fromEntries(sig.map((s) => [s.signal, s.band]));
    expect(by).toEqual({ demo_request: "very_high", pricing_visit: "high", docs_visit: "medium" });
    expect(sig.find((s) => s.signal === "pricing_visit")).toMatchObject({ strength: 0.8, path: "/pricing", views: 3, title: "Looked at your pricing" });
    expect(BAND_STRENGTH.very_high).toBe(1);
  });

  it("quote and contact forms are Very High; other forms High; a view of the demo page without the form High", () => {
    const sig = siteSignalsForVisitor([v("2026-12-01", "/demo", "demo")], [act("2026-12-01", "form", "contact", "/contact"), act("2026-12-02", "form", "other", "/newsletter")]);
    expect(sig.map((s) => [s.day, s.signal, s.band])).toEqual([
      ["2026-12-01", "contact_request", "very_high"],
      ["2026-12-01", "demo_page_visit", "high"],
      ["2026-12-02", "form_submit", "high"],
    ]);
  });

  it("a single generic visit is Very Low; general content Low only when nothing stronger happened; careers say nothing", () => {
    expect(siteSignalsForVisitor([v("2026-12-01", "/", "other")], []).map((s) => [s.signal, s.band])).toEqual([["single_visit", "very_low"]]);
    expect(siteSignalsForVisitor([v("2026-12-01", "/blog/a", "other", 2)], []).map((s) => s.signal)).toEqual(["content_visit"]);
    expect(siteSignalsForVisitor([v("2026-12-01", "/features", "product"), v("2026-12-01", "/pricing", "pricing")], []).map((s) => s.signal)).toEqual(["pricing_visit"]);
    expect(siteSignalsForVisitor([v("2026-12-01", "/careers", "careers", 5)], [])).toEqual([]);
  });

  it("repeat visits within two weeks and returns after a month away", () => {
    const views = [v("2026-10-01", "/", "other"), v("2026-11-05", "/blog", "other"), v("2026-11-10", "/blog", "other"), v("2026-11-12", "/features", "product")];
    const sig = siteSignalsForVisitor(views, []);
    expect(sig.map((s) => [s.day, s.signal])).toEqual([
      ["2026-10-01", "content_visit"],
      ["2026-11-05", "return_visit"],
      ["2026-11-10", "content_visit"],
      ["2026-11-12", "repeat_visits"],
    ]);
    expect(siteSignalsForVisitor(views, [], { only: new Set(["2026-11-12"]) }).map((s) => s.day)).toEqual(["2026-11-12"]);
  });

  it("a workspace can move a signal to another band or turn it off", () => {
    const bands = cleanSiteBands({ pricing_visit: "very_high", docs_visit: "off", made_up: "high", case_study_visit: "loud" });
    expect(bands).toEqual({ pricing_visit: "very_high", docs_visit: "off" });
    const sig = siteSignalsForVisitor([v("2026-12-01", "/pricing", "pricing"), v("2026-12-01", "/docs", "docs")], [], { bands });
    expect(sig.map((s) => [s.signal, s.band, s.strength])).toEqual([["pricing_visit", "very_high", 1]]);
  });

  it("has a default band for every signal, and keys per site, visitor, day and signal", () => {
    expect(Object.keys(DEFAULT_SITE_BANDS).sort()).toEqual([...SITE_SIGNALS].sort());
    expect(siteSignalKey("1234567890ab", "abcdefghij0123456789", "2026-12-01", "pricing_visit")).toBe("site:12345678:abcdefghij0123456789:2026-12-01:pricing_visit");
  });

  it("builds the snippet", () => {
    expect(siteSnippet("cs_" + "a".repeat(32))).toContain('src="https://sync.climbos.app/site/cs_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.js"');
  });
});
