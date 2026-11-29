// buildPlan: turns a site audit, the business profile and (optionally)
// PageSpeed results into a ranked growth plan. Pure and deterministic:
// the same input always gives the same plan. No AI, no network.

import {
  CREDITS_PER_PAGE,
  EFFORT_PAGE_LIMITS,
  IMPACT,
  MODULE_ORDER,
  PAGESPEED_LIMITS,
  PRODUCT_PATH,
  coverageFactor,
  round1,
  scoreOf,
  type ImpactRange,
} from "./constants";
import { ISSUE_GROUPS, PRODUCT_PAGE_CODES, SPEED_CODES, type EffortKind } from "./groups";
import type {
  BuildPlanInput,
  BusinessProfile,
  Confidence,
  Effort,
  Evidence,
  Issue,
  PageSpeed,
  Plan,
  PlanItem,
  SiteAudit,
} from "./types";

type Draft = Omit<PlanItem, "score" | "needsApproval">;

export function buildPlan(input: BuildPlanInput): Plan {
  const { audit, profile } = input;
  const pageSpeed = input.pageSpeed ?? null;
  const now = input.now ?? new Date();

  const issues = mergeIssues(audit.issues);
  const sitePages = Math.max(audit.stats.pagesCrawled, audit.pages.length, 0);
  const drafts: Draft[] = [];
  const handled = new Set<string>([...SPEED_CODES]);

  for (const group of ISSUE_GROUPS) {
    for (const code of group.codes) handled.add(code);
    const found = group.codes.map((c) => issues.get(c)).filter((i): i is Issue => i !== undefined);
    if (found.length === 0) continue;
    const pages = affectedPages(found);
    const n = pages.length || 1;
    const phrase = pagesPhrase(n, sitePages);
    drafts.push({
      key: group.key,
      module: group.module,
      title: group.title,
      why: group.why(phrase.text, phrase.plural),
      steps: [...group.steps],
      evidence: found.map(issueEvidence),
      effort: effortFor(group.effortKind, n),
      impact: scaledImpact(IMPACT[group.impact], group.metric, coverageFactor(n, sitePages)),
      confidence: group.confidence,
      costCredits: group.creditsPerPage * n,
    });
  }

  const speed = speedItem(issues, pageSpeed, sitePages);
  if (speed) drafts.push(speed);
  const shift = layoutShiftItem(pageSpeed);
  if (shift) drafts.push(shift);

  for (const issue of [...issues.values()].sort((a, b) => a.code.localeCompare(b.code))) {
    if (!handled.has(issue.code)) drafts.push(unknownIssueItem(issue, sitePages));
  }

  const local = businessProfileItem(profile);
  if (local) drafts.push(local);
  const product = productPagesItem(profile, audit, issues);
  if (product) drafts.push(product);

  const items = drafts.map(finish).sort(byRank);

  return {
    generatedAt: now.toISOString(),
    summary: summaryFor(audit, sitePages, items),
    items,
    notes: notesFor(audit, profile, pageSpeed, sitePages, issues),
  };
}

// ---------------------------------------------------------------- helpers

/** Combines issues that share a code, so each code is counted once. */
export function mergeIssues(list: readonly Issue[]): Map<string, Issue> {
  const out = new Map<string, Issue>();
  for (const issue of list) {
    if (issue.count <= 0 && issue.pages.length === 0) continue;
    const prev = out.get(issue.code);
    if (!prev) {
      out.set(issue.code, { ...issue, pages: uniqueSorted(issue.pages) });
      continue;
    }
    out.set(issue.code, {
      ...prev,
      severity: worse(prev.severity, issue.severity),
      pages: uniqueSorted([...prev.pages, ...issue.pages]),
      count: prev.count + issue.count,
    });
  }
  return out;
}

function worse(a: Issue["severity"], b: Issue["severity"]): Issue["severity"] {
  const rank = { critical: 0, warning: 1, notice: 2 } as const;
  return rank[a] <= rank[b] ? a : b;
}

function uniqueSorted(pages: readonly string[]): string[] {
  return [...new Set(pages)].sort();
}

function affectedPages(issues: readonly Issue[]): string[] {
  return uniqueSorted(issues.flatMap((i) => i.pages));
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

function pagesPhrase(n: number, sitePages: number): { text: string; plural: boolean } {
  if (sitePages > 1 && n <= sitePages) {
    return { text: `${n} of the ${sitePages} pages we checked`, plural: n !== 1 };
  }
  return { text: plural(n, "page", "pages"), plural: n !== 1 };
}

function issueEvidence(issue: Issue): Evidence {
  const n = issue.pages.length || issue.count;
  const where = issue.pages.length > 0 ? plural(n, "page", "pages") : plural(n, "place", "places");
  return {
    kind: "issue",
    ref: issue.code,
    detail: `${issue.title} on ${where}`,
    figures: [n],
    ...(issue.pages.length > 0 ? { pages: [...issue.pages] } : {}),
  };
}

function effortFor(kind: EffortKind, pages: number): Effort {
  if (kind === "quick") return "low";
  if (kind === "technical") return pages > EFFORT_PAGE_LIMITS.medium ? "high" : "medium";
  if (pages <= EFFORT_PAGE_LIMITS.low) return "low";
  if (pages <= EFFORT_PAGE_LIMITS.medium) return "medium";
  return "high";
}

function scaledImpact(range: ImpactRange, metric: string, factor: number): PlanItem["impact"] {
  return { metric, low: round1(range.low * factor), high: round1(range.high * factor), unit: "%" };
}

function finish(d: Draft): PlanItem {
  return {
    ...d,
    score: scoreOf(d.impact.low, d.impact.high, d.confidence, d.effort),
    // Anything that spends credits (AI drafting) waits for the owner's OK.
    needsApproval: d.costCredits > 0,
  };
}

function byRank(a: PlanItem, b: PlanItem): number {
  if (b.score !== a.score) return b.score - a.score;
  const m = MODULE_ORDER.indexOf(a.module) - MODULE_ORDER.indexOf(b.module);
  if (m !== 0) return m;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function seconds(ms: number): string {
  return `${round1(ms / 1000)} seconds`;
}

function deviceWord(strategy: PageSpeed["strategy"]): string {
  return strategy === "mobile" ? "phones" : "computers";
}

// ------------------------------------------------------------- speed items

function speedItem(issues: Map<string, Issue>, ps: PageSpeed | null, sitePages: number): Draft | null {
  const evidence: Evidence[] = [];
  const reasons: string[] = [];
  const device = ps ? deviceWord(ps.strategy) : "";

  if (ps?.lcpMs != null && ps.lcpMs > PAGESPEED_LIMITS.lcpMs) {
    evidence.push({
      kind: "pagespeed",
      ref: "lcpMs",
      detail: `Main content appears after ${seconds(ps.lcpMs)} on ${device} (good is under ${seconds(PAGESPEED_LIMITS.lcpMs)})`,
      figures: [round1(ps.lcpMs / 1000), round1(PAGESPEED_LIMITS.lcpMs / 1000)],
    });
    reasons.push(`Your main content takes ${seconds(ps.lcpMs)} to appear on ${device}; under ${seconds(PAGESPEED_LIMITS.lcpMs)} is good.`);
  }
  if (ps?.performance != null && ps.performance < PAGESPEED_LIMITS.performance) {
    evidence.push({
      kind: "pagespeed",
      ref: "performance",
      detail: `Google speed score ${ps.performance} out of 100 on ${device}`,
      figures: [ps.performance, 100],
    });
    reasons.push(`Google scores your speed on ${device} at ${ps.performance} out of 100.`);
  }
  if (ps?.inpMs != null && ps.inpMs > PAGESPEED_LIMITS.inpMs) {
    evidence.push({
      kind: "pagespeed",
      ref: "inpMs",
      detail: `Pages take ${ps.inpMs} ms to react to a tap or click (good is under ${PAGESPEED_LIMITS.inpMs} ms)`,
      figures: [ps.inpMs, PAGESPEED_LIMITS.inpMs],
    });
    reasons.push(`Pages take ${ps.inpMs} ms to react when someone taps or clicks.`);
  }
  const fromPageSpeed = evidence.length > 0;
  const slow = issues.get("slow-response");
  let n = 0;
  if (slow) {
    evidence.push(issueEvidence(slow));
    n = slow.pages.length || 1;
    reasons.push(`${capitalise(pagesPhrase(n, sitePages).text)} took a long time to start loading.`);
  }
  if (evidence.length === 0) return null;

  // PageSpeed measures the site's template, so a failure there affects every page.
  const factor = fromPageSpeed ? 1 : coverageFactor(n, sitePages);
  return {
    key: "cro-page-speed",
    module: "cro",
    title: "Make your pages load faster",
    why: `${reasons.join(" ")} Slow pages lose visitors before they see what you offer.`,
    steps: [
      "Shrink large images and use modern formats such as WebP.",
      "Remove apps, plugins and scripts you no longer use.",
      "Ask your web host or developer to turn on caching and a content delivery network.",
    ],
    evidence,
    effort: "medium",
    impact: scaledImpact(IMPACT.speed, "sales or enquiries", factor),
    confidence: "medium",
    costCredits: 0,
  };
}

function layoutShiftItem(ps: PageSpeed | null): Draft | null {
  if (ps?.cls == null || ps.cls <= PAGESPEED_LIMITS.cls) return null;
  const device = deviceWord(ps.strategy);
  return {
    key: "cro-layout-shift",
    module: "cro",
    title: "Stop your pages jumping while they load",
    why: `Things on your pages move around as they load on ${device} (a shift score of ${ps.cls}; under ${PAGESPEED_LIMITS.cls} is good). People tap the wrong thing and lose trust.`,
    steps: [
      "Set a fixed width and height for images, videos and ads.",
      "Don't push content down with banners that appear after the page loads.",
      "Check the page again with Google PageSpeed Insights after each change.",
    ],
    evidence: [
      {
        kind: "pagespeed",
        ref: "cls",
        detail: `Layout shift score ${ps.cls} on ${device} (good is under ${PAGESPEED_LIMITS.cls})`,
        figures: [ps.cls, PAGESPEED_LIMITS.cls],
      },
    ],
    effort: "medium",
    impact: scaledImpact(IMPACT.layoutShift, "sales or enquiries", 1),
    confidence: "medium",
    costCredits: 0,
  };
}

// -------------------------------------------------------- unknown issues

function slug(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

function unknownIssueItem(issue: Issue, sitePages: number): Draft {
  const n = issue.pages.length || 1;
  const phrase = pagesPhrase(n, sitePages);
  const confidence: Confidence = issue.severity === "critical" ? "medium" : "low";
  const description = issue.description.trim();
  return {
    key: `issue-${slug(issue.code)}`,
    module: "seo",
    title: issue.title.trim() || `Fix "${issue.code}"`,
    why: `We found this on ${phrase.text}.${description ? ` ${description}` : ""}`,
    steps: issue.howToFix.trim() ? [issue.howToFix.trim()] : ["Open the pages listed and fix the problem described."],
    evidence: [issueEvidence(issue)],
    effort: effortFor("perPage", n),
    impact: scaledImpact(IMPACT.unknown, "visits from search", coverageFactor(n, sitePages)),
    confidence,
    costCredits: 0,
  };
}

// ------------------------------------------------- business-model items

function businessProfileItem(profile: BusinessProfile): Draft | null {
  if (profile.businessModel !== "local_services") return null;
  const evidence: Evidence[] = [
    { kind: "profile", ref: "businessModel", detail: "You told us you run a local service business", figures: [] },
  ];
  const places = profile.locations.map((l) => l.trim()).filter(Boolean);
  if (places.length > 0) {
    // Place names are the owner's own text, so their numbers are never figures.
    evidence.push({ kind: "profile", ref: "locations", detail: `You serve ${listOf(places)}`, figures: [] });
  }
  const where = places.length > 0 ? ` in ${listOf(places)}` : "";
  return {
    key: "local-google-business-profile",
    module: "local",
    title: "Complete your Google Business Profile",
    why: `Many people looking for a local service${where} start on Google Maps and in local search results. A complete profile with hours, photos and services gets more calls and visits.`,
    steps: [
      "Claim or sign in to your profile at business.google.com.",
      "Fill in your category, services, opening hours, service area and phone number.",
      "Add recent photos of your work, your team and your premises.",
      "Ask a few happy customers to leave a review.",
    ],
    evidence,
    effort: "low",
    impact: scaledImpact(IMPACT.businessProfile, "calls and enquiries", 1),
    confidence: "medium",
    costCredits: 0,
  };
}

function productPagesItem(profile: BusinessProfile, audit: SiteAudit, issues: Map<string, Issue>): Draft | null {
  if (profile.businessModel !== "ecommerce") return null;
  const productUrls = productPages(audit);
  if (productUrls.size === 0) return null;

  const evidence: Evidence[] = [];
  const affected = new Set<string>();
  for (const code of PRODUCT_PAGE_CODES) {
    const issue = issues.get(code);
    if (!issue) continue;
    const pages = issue.pages.filter((p) => productUrls.has(p));
    if (pages.length === 0) continue;
    pages.forEach((p) => affected.add(p));
    evidence.push({
      kind: "issue",
      ref: issue.code,
      detail: `${issue.title} on ${plural(pages.length, "product page", "product pages")}`,
      figures: [pages.length],
      pages,
    });
  }
  // Only suggest this when the audit actually found problems on product pages.
  if (evidence.length === 0) return null;

  const n = affected.size;
  const total = productUrls.size;
  const phrase = n <= total && total > 1 ? `${n} of your ${total} product pages` : plural(n, "product page", "product pages");
  return {
    key: "cro-product-pages",
    module: "cro",
    title: "Improve your product pages",
    why: `${capitalise(phrase)} ${n === 1 ? "is" : "are"} missing text, image descriptions or headings. Shoppers decide on these pages, so fuller ones sell more.`,
    steps: [
      "Write a description that answers what it is, who it's for, sizes or options, and delivery.",
      "Describe each product photo in a few words.",
      "Give each product page a clear heading with the product name.",
    ],
    evidence,
    effort: effortFor("perPage", n),
    impact: scaledImpact(IMPACT.productPages, "online sales", coverageFactor(n, total)),
    confidence: "medium",
    costCredits: CREDITS_PER_PAGE.productPages * n,
  };
}

function productPages(audit: SiteAudit): Set<string> {
  const out = new Set<string>();
  for (const page of audit.pages) {
    if (page.status >= 200 && page.status < 400 && PRODUCT_PATH.test(pathOf(page.url))) out.add(page.url);
  }
  return out;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ------------------------------------------------------ summary and notes

function summaryFor(audit: SiteAudit, sitePages: number, items: readonly PlanItem[]): string {
  const host = hostOf(audit.url);
  if (sitePages === 0) {
    return items.length === 0
      ? `We couldn't check any pages on ${host} yet, so there is nothing to fix so far.`
      : `We couldn't check any pages on ${host} yet, so this plan starts with ${plural(items.length, "step", "steps")} from your business profile.`;
  }
  const checked = `We checked ${plural(sitePages, "page", "pages")} on ${host}`;
  const top = items[0];
  if (!top) return `${checked} and found nothing that needs fixing right now.`;
  return `${checked} and found ${plural(items.length, "thing", "things")} worth doing. Start with "${top.title}".`;
}

function notesFor(
  audit: SiteAudit,
  profile: BusinessProfile,
  pageSpeed: PageSpeed | null,
  sitePages: number,
  issues: Map<string, Issue>,
): string[] {
  const notes: string[] = [];
  if (sitePages === 0) {
    const why = audit.stats.stoppedBecause.trim();
    notes.push(`We couldn't read any pages on your site${why ? ` (the check stopped because: ${why})` : ""}. Check the address and try again.`);
  }
  if (!profile.goal?.trim()) {
    notes.push("You haven't told us your main goal yet. Add it to your business profile so we can rank the plan around it.");
  }
  if (!profile.businessModel) {
    notes.push("Tell us what kind of business you run so we can add steps that fit it, such as local listings or product pages.");
  }
  if (profile.businessModel === "ecommerce" && sitePages > 0 && productPages(audit).size === 0) {
    notes.push("We didn't find any product pages in this check, so product page advice isn't included yet.");
  }
  if (!pageSpeed) {
    notes.push("We haven't measured your page speed yet, so speed fixes may be missing from this plan.");
  }
  const unknown = [...issues.keys()].filter((c) => !ISSUE_GROUPS.some((g) => g.codes.includes(c)) && !SPEED_CODES.includes(c));
  if (unknown.length > 0) {
    notes.push("Some problems are new to us, so their estimates are rough.");
  }
  notes.push("All impact figures are estimates for a site like yours. They get more accurate once you connect your traffic and sales data.");
  return notes;
}

