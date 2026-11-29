import { describe, expect, it } from "vitest";
import { IMPACT, buildPlan, validatePlan, type Plan, type PlanItem, type SiteAudit } from "./index";
import {
  NOW,
  emptyAudit,
  localAudit,
  localProfile,
  localSpeed,
  storeAudit,
  storeProfile,
  storeSpeed,
} from "./test/fixtures";

const item = (plan: Plan, key: string): PlanItem => {
  const found = plan.items.find((i) => i.key === key);
  if (!found) throw new Error(`no item ${key}; have ${plan.items.map((i) => i.key).join(", ")}`);
  return found;
};

const localPlan = () => buildPlan({ audit: localAudit, profile: localProfile, pageSpeed: localSpeed, now: NOW });
const storePlan = () => buildPlan({ audit: storeAudit, profile: storeProfile, pageSpeed: storeSpeed, now: NOW });

describe("buildPlan: local business", () => {
  const plan = localPlan();

  it("groups all title and description issues into one item listing the pages", () => {
    const titles = item(plan, "seo-titles-descriptions");
    expect(titles.title).toBe("Fix page titles and descriptions");
    expect(titles.evidence.map((e) => e.ref)).toEqual(["title-too-long", "duplicate-title", "missing-meta-description"]);
    const pages = new Set(titles.evidence.flatMap((e) => e.pages ?? []));
    expect(pages.size).toBe(7);
    expect(titles.why).toContain("7 of the 12 pages we checked");
    expect(plan.items.filter((i) => i.evidence.some((e) => e.ref === "duplicate-title"))).toHaveLength(1);
  });

  it("puts broken pages and broken links together", () => {
    const broken = item(plan, "seo-broken-pages");
    expect(broken.evidence.map((e) => e.ref)).toEqual(["broken-page", "broken-internal-link"]);
    expect(broken.confidence).toBe("high");
  });

  it("adds a Google Business Profile item backed by the profile", () => {
    const gbp = item(plan, "local-google-business-profile");
    expect(gbp.module).toBe("local");
    expect(gbp.evidence.every((e) => e.kind === "profile")).toBe(true);
    expect(gbp.evidence.map((e) => e.ref)).toEqual(["businessModel", "locations"]);
    expect(gbp.why).toContain("Leeds and York");
    expect(gbp.effort).toBe("low");
  });

  it("adds a speed item from PageSpeed with the measured values", () => {
    const speed = item(plan, "cro-page-speed");
    expect(speed.evidence.map((e) => `${e.kind}:${e.ref}`)).toEqual(["pagespeed:lcpMs", "pagespeed:performance"]);
    expect(speed.why).toContain("4.1 seconds");
    expect(speed.why).toContain("42 out of 100");
    expect(plan.items.some((i) => i.key === "cro-layout-shift")).toBe(false);
  });

  it("ranks by score, highest first, and passes validation", () => {
    const scores = plan.items.map((i) => i.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(validatePlan(plan, localAudit, { pageSpeed: localSpeed, profile: localProfile })).toEqual({ ok: true, problems: [] });
    expect(plan.items[0]?.key).toBe("local-google-business-profile");
  });

  it("builds the summary from numbers and names the top item", () => {
    expect(plan.summary).toBe(
      `We checked 12 pages on brightplumbing.example and found ${plan.items.length} things worth doing. Start with "${plan.items[0]?.title}".`,
    );
    expect(plan.generatedAt).toBe(NOW.toISOString());
  });

  it("charges credits only for AI drafting, and asks for approval then", () => {
    for (const i of plan.items) expect(i.needsApproval).toBe(i.costCredits > 0);
    expect(item(plan, "seo-titles-descriptions").costCredits).toBe(7);
    expect(item(plan, "seo-broken-pages").costCredits).toBe(0);
  });
});

describe("buildPlan: online store", () => {
  const plan = storePlan();

  it("adds a product page item only from issues found on product pages", () => {
    const product = item(plan, "cro-product-pages");
    const pages = product.evidence.flatMap((e) => e.pages ?? []);
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.every((p) => p.includes("/products/"))).toBe(true);
    expect(product.why).toContain("10 of your 12 product pages");
  });

  it("does not add a product item when product pages are clean", () => {
    const clean: SiteAudit = {
      ...storeAudit,
      issues: storeAudit.issues.filter((i) => !["thin-content", "images-missing-alt", "duplicate-meta-description"].includes(i.code)),
    };
    const p = buildPlan({ audit: clean, profile: storeProfile, now: NOW });
    expect(p.items.some((i) => i.key === "cro-product-pages")).toBe(false);
  });

  it("does not add local or product items for the wrong business model", () => {
    const local = localPlan();
    expect(local.items.some((i) => i.key === "cro-product-pages")).toBe(false);
    expect(plan.items.some((i) => i.key === "local-google-business-profile")).toBe(false);
  });

  it("adds layout shift and folds slow responses into the speed item", () => {
    expect(item(plan, "cro-layout-shift").evidence[0]).toMatchObject({ kind: "pagespeed", ref: "cls" });
    const speed = item(plan, "cro-page-speed");
    expect(speed.evidence.map((e) => e.ref)).toEqual(["slow-response"]);
    expect(speed.impact.high).toBeLessThan(IMPACT.speed.high);
  });

  it("notes the missing goal", () => {
    expect(plan.notes.some((n) => n.includes("main goal"))).toBe(true);
    expect(localPlan().notes.some((n) => n.includes("main goal"))).toBe(false);
  });

  it("passes validation", () => {
    expect(validatePlan(plan, storeAudit, { pageSpeed: storeSpeed, profile: storeProfile })).toEqual({ ok: true, problems: [] });
  });
});

describe("buildPlan: properties", () => {
  it("is deterministic, whatever the order of the issues", () => {
    const a = localPlan();
    const b = localPlan();
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    const shuffled = {
      ...localAudit,
      issues: [...localAudit.issues].reverse().map((i) => ({ ...i, pages: [...i.pages].reverse() })),
    };
    const c = buildPlan({ audit: shuffled, profile: localProfile, pageSpeed: localSpeed, now: NOW });
    expect(JSON.stringify(c)).toBe(JSON.stringify(a));
  });

  it("keeps impact ranges conservative and within the documented constants", () => {
    const ceiling = Math.max(...Object.values(IMPACT).map((r) => r.high));
    for (const plan of [localPlan(), storePlan()]) {
      for (const i of plan.items) {
        expect(i.impact.low).toBeGreaterThanOrEqual(0);
        expect(i.impact.low).toBeLessThanOrEqual(i.impact.high);
        expect(i.impact.high).toBeLessThanOrEqual(ceiling);
        expect(i.impact.unit).toBe("%");
      }
    }
  });

  it("scales impact by the share of pages affected", () => {
    const pages = Array.from({ length: 100 }, (_, n) => ({ url: `https://big.example/p${n}`, status: 200 }));
    const one: SiteAudit = {
      ...emptyAudit,
      url: "https://big.example/",
      pages,
      stats: { pagesCrawled: 100, pagesWithIssues: 1, score: 90, stoppedBecause: "done" },
      issues: [{ code: "missing-title", severity: "warning", title: "Missing title", description: "", howToFix: "", pages: ["https://big.example/p1"], count: 1 }],
    };
    const all: SiteAudit = {
      ...one,
      issues: [{ ...one.issues[0]!, pages: pages.map((p) => p.url), count: 100 }],
    };
    const small = item(buildPlan({ audit: one, profile: localProfile, now: NOW }), "seo-titles-descriptions");
    const big = item(buildPlan({ audit: all, profile: localProfile, now: NOW }), "seo-titles-descriptions");
    expect(small.impact.high).toBeLessThan(big.impact.high);
    expect(big.impact).toMatchObject({ low: IMPACT.titles.low, high: IMPACT.titles.high });
    expect(small.effort).toBe("low");
    expect(big.effort).toBe("high");
  });

  it("handles unknown issue codes generically", () => {
    const audit: SiteAudit = {
      ...localAudit,
      issues: [
        ...localAudit.issues,
        { code: "hreflang_error", severity: "warning", title: "Language tags don't match", description: "Language tags point to missing pages.", howToFix: "Fix the language tags.", pages: [localAudit.pages[0]!.url], count: 1 },
      ],
    };
    const plan = buildPlan({ audit, profile: localProfile, pageSpeed: localSpeed, now: NOW });
    const unknown = item(plan, "issue-hreflang-error");
    expect(unknown.title).toBe("Language tags don't match");
    expect(unknown.steps).toEqual(["Fix the language tags."]);
    expect(unknown.confidence).toBe("low");
    expect(unknown.evidence[0]).toMatchObject({ kind: "issue", ref: "hreflang_error" });
    expect(plan.notes.some((n) => n.includes("new to us"))).toBe(true);
    expect(validatePlan(plan, audit, { pageSpeed: localSpeed, profile: localProfile }).ok).toBe(true);
  });

  it("handles an empty audit", () => {
    const plan = buildPlan({ audit: emptyAudit, profile: { ...storeProfile, businessModel: "other", goal: "Grow" }, now: NOW });
    expect(plan.items).toEqual([]);
    expect(plan.summary).toBe("We couldn't check any pages on empty.example yet, so there is nothing to fix so far.");
    expect(plan.notes.some((n) => n.includes("site did not respond"))).toBe(true);
    expect(validatePlan(plan, emptyAudit).ok).toBe(true);

    const local = buildPlan({ audit: emptyAudit, profile: localProfile, now: NOW });
    expect(local.items.map((i) => i.key)).toEqual(["local-google-business-profile"]);
    expect(local.summary).toContain("1 step from your business profile");
  });
});

describe("validatePlan", () => {
  const good = () => structuredClone(localPlan());

  it("rejects evidence that isn't in the audit", () => {
    const plan = good();
    plan.items[1]!.evidence.push({ kind: "issue", ref: "made-up", detail: "x" });
    const result = validatePlan(plan, localAudit);
    expect(result.ok).toBe(false);
    expect(result.problems.join()).toContain('"made-up" is not in the audit');
  });

  it("rejects pages the issue didn't list, and items with no evidence", () => {
    const plan = good();
    plan.items[1]!.evidence[0] = { ...plan.items[1]!.evidence[0]!, kind: "issue", ref: "broken-page", pages: ["https://nope.example/"] };
    plan.items[2]!.evidence = [];
    const problems = validatePlan(plan, localAudit).problems.join("\n");
    expect(problems).toContain("is not listed for issue");
    expect(problems).toContain("cites no evidence");
  });

  it("rejects pagespeed or profile evidence that wasn't measured or filled in", () => {
    const plan = good();
    expect(validatePlan(plan, localAudit, { pageSpeed: { ...localSpeed, lcpMs: null } }).problems.join()).toContain('"lcpMs" was not measured');
    expect(validatePlan(plan, localAudit, { profile: { ...localProfile, locations: [] } }).problems.join()).toContain('"locations" is empty');
    expect(validatePlan(plan, localAudit, { pageSpeed: null }).ok).toBe(false);
  });

  it("rejects bad ranges, unsorted scores and duplicate keys", () => {
    const plan = good();
    plan.items[0]!.impact = { ...plan.items[0]!.impact, low: 9, high: 1 };
    plan.items[2]!.score = 999;
    plan.items[3]!.key = plan.items[4]!.key;
    const problems = validatePlan(plan, localAudit).problems.join("\n");
    expect(problems).toContain("is above high");
    expect(problems).toContain("not sorted by score");
    expect(problems).toContain("duplicate key");
  });
});
