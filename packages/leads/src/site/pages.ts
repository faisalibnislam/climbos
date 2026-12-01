// Which kind of page a path on the team's own website is: pricing, demo,
// contact or quote, and so on. The team's own rules (prefixes set in
// Admin › Websites) come first, then the defaults below by URL pattern.
// Safe in the browser.
//
// Keep PAGE_KINDS in step with public.site_page_kinds() in
// supabase/migrations/20261203100000_site_intent.sql.

export const PAGE_KINDS = [
  "pricing",
  "demo",
  "contact",
  "product",
  "case_study",
  "docs",
  "integrations",
  "security",
  "comparison",
  "careers",
  "webinar",
  "other",
] as const;
export type PageKind = (typeof PAGE_KINDS)[number];
export const isPageKind = (v: unknown): v is PageKind => typeof v === "string" && (PAGE_KINDS as readonly string[]).includes(v);

export const PAGE_KIND_LABEL: Record<PageKind, string> = {
  pricing: "Pricing",
  demo: "Demo",
  contact: "Contact or quote",
  product: "Product",
  case_study: "Case studies",
  docs: "Docs",
  integrations: "Integrations",
  security: "Security",
  comparison: "Comparison",
  careers: "Careers",
  webinar: "Webinars and events",
  other: "Other pages",
};

/** The default rules, most specific first: a path matches a kind when any of its segments does. */
export const DEFAULT_PAGE_PATTERNS: readonly { kind: Exclude<PageKind, "other">; pattern: RegExp; example: string }[] = [
  { kind: "demo", pattern: /^(demo|demos|book-a-demo|book-demo|request-a-demo|request-demo|get-a-demo|schedule-a-demo|free-trial|trial)$/, example: "/demo" },
  { kind: "contact", pattern: /^(contact|contact-us|contact-sales|talk-to-sales|sales|quote|get-a-quote|request-a-quote|enquiry|enquiries|enquire|inquiry)$/, example: "/contact" },
  { kind: "pricing", pattern: /^(pricing|plans|prices|price|plans-and-pricing|cost|costs)$/, example: "/pricing" },
  { kind: "comparison", pattern: /^(compare|comparison|comparisons|vs|alternative|alternatives)$|-vs-|-alternatives?$/, example: "/compare" },
  { kind: "integrations", pattern: /^(integrations?|apps|marketplace|connectors?|plugins?|partners)$/, example: "/integrations" },
  { kind: "security", pattern: /^(security|trust|trust-center|compliance|gdpr|soc-?2|iso-?27001)$/, example: "/security" },
  { kind: "case_study", pattern: /^(case-stud(y|ies)|customers|customer-stories|success-stories|testimonials|reviews)$/, example: "/customers" },
  { kind: "webinar", pattern: /^(webinars?|events?|workshops?|live)$/, example: "/webinars" },
  { kind: "docs", pattern: /^(docs|documentation|help|help-center|support|guides?|api|developers?|knowledge-base|kb|faq)$/, example: "/docs" },
  { kind: "careers", pattern: /^(careers|jobs|join-us|work-with-us|vacancies|hiring)$/, example: "/careers" },
  { kind: "product", pattern: /^(products?|features?|solutions?|platform|services?|how-it-works|tour)$/, example: "/features" },
];

export type PageRule = { prefix: string; kind: PageKind };

/** A team's rules from a form or the database: valid ones only, at most 50. */
export function cleanPageRules(raw: unknown): PageRule[] {
  if (!Array.isArray(raw)) return [];
  const out: PageRule[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const prefix = String((r as Record<string, unknown>).prefix ?? "").trim();
    const kind = (r as Record<string, unknown>).kind;
    if (/^\/[A-Za-z0-9._~/%-]{0,199}$/.test(prefix) && isPageKind(kind)) out.push({ prefix, kind });
    if (out.length >= 50) break;
  }
  return out;
}

/** A path as climbOS keeps it: no query or fragment, no trailing slash (but "/"), at most 300 characters. */
export function normalisePath(path: string): string {
  let p = path.split(/[?#]/, 1)[0] ?? "/";
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p.slice(0, 300) || "/";
}

/** The kind of page a path is: the longest matching team prefix, else the first default pattern a segment matches, else "other". */
export function pageKindOf(path: string, rules: readonly PageRule[] = []): PageKind {
  const p = normalisePath(path).toLowerCase();
  let best: PageRule | null = null;
  for (const r of rules) {
    const prefix = r.prefix.toLowerCase().replace(/\/+$/, "") || "/";
    const hit = prefix === "/" ? true : p === prefix || p.startsWith(`${prefix}/`);
    if (hit && (!best || prefix.length > best.prefix.length)) best = { prefix, kind: r.kind };
  }
  if (best) return best.kind;
  const segments = p.split("/").filter(Boolean);
  for (const { kind, pattern } of DEFAULT_PAGE_PATTERNS) if (segments.some((s) => pattern.test(s))) return kind;
  return "other";
}
