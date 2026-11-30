// Recipes for the landing page playbooks: one-clear-next-step,
// package-services-into-tiers, shorten-enquiry-form, show-a-starting-price and
// show-testimonials-where-people-decide.
//
// Each one plans from the website audit, the climbOS landing pages and the
// business profile, then (1) makes a new draft of each climbOS page it applies
// to and asks to publish it, and (2) reads the owner's own pages and writes a
// fix brief for them. Prices, tiers and quotes come only from what the owner
// entered or from Customer insights, never from the model.

import { z } from "zod";
import { PAGE_LIMITS, urlList } from "../actions/pages";
import { applyChange, asPuck, mainHref, pageButtons, parsePrices, parseTiers, type PageChange } from "../actions/pages-puck";
import { cleanText, ids, line, oneOf, phrases } from "../schemas";
import type { FeedbackQuote, InputSpec, LandingPage, PlanContext, PlanFacts, Recipe, AuditPageSummary, StepSpec } from "../types";
import { aiText, applyStrings, defineRecipe } from "./define";

// ---------------------------------------------------------------------------
// Shared: what planning read (kept in params so the run screen can show it)
// ---------------------------------------------------------------------------

type Option = { id: string; label: string; detail: string };

const options = (max: number) =>
  z.unknown().optional().transform((v): Option[] =>
    (Array.isArray(v) ? v : []).slice(0, max).flatMap((x) => {
      const o = (x ?? {}) as Record<string, unknown>;
      const id = typeof o.id === "string" ? o.id.slice(0, 500) : "";
      return id ? [{ id, label: cleanText(o.label, 120) || id, detail: cleanText(o.detail, 160) }] : [];
    }),
  );

const previews = z.unknown().optional().transform((v): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries((v && typeof v === "object" ? v : {}) as Record<string, unknown>).slice(0, PAGE_LIMITS.landing)) {
    const s = cleanText(val, 160);
    if (s) out[k.toLowerCase()] = s;
  }
  return out;
});

const base = {
  /** climbOS landing pages found while planning. */
  landing: options(10),
  pageIds: ids(PAGE_LIMITS.landing),
  /** Pages of the owner's own website, from the audit. */
  site: options(20),
  siteUrls: urlList(PAGE_LIMITS.site),
  publish: oneOf(["yes", "no"] as const, "yes"),
  preview: previews,
};

type Base = { landing: Option[]; pageIds: string[]; site: Option[]; siteUrls: string[]; publish: "yes" | "no"; preview: Record<string, string> };

const landingOption = (p: LandingPage, ws: string): Option => ({
  id: p.id,
  label: p.title,
  detail: [`/p/${ws}/${p.slug}`, p.status === "published" ? "live" : "draft", `${(p.views30 ?? 0).toLocaleString("en-US")} ${p.views30 === 1 ? "visit" : "visits"} in 30 days`].join(" · "),
});

const sitePath = (u: string) => {
  try {
    const x = new URL(u);
    return x.pathname === "/" ? "Home page" : x.pathname;
  } catch {
    return u;
  }
};

const siteOption = (p: AuditPageSummary): Option => ({ id: p.url, label: p.title || sitePath(p.url), detail: sitePath(p.url) });

/** The owner's pages worth changing for this playbook: matching URLs or titles first, then the home page. */
export function pickSitePages(pages: AuditPageSummary[], match: RegExp, max = 3): string[] {
  const home = pages.find((p) => {
    try {
      return new URL(p.url).pathname === "/";
    } catch {
      return false;
    }
  });
  const hits = pages.filter((p) => match.test(`${p.url} ${p.title ?? ""} ${p.h1 ?? ""}`));
  return [...new Set([...hits.map((p) => p.url), ...(home ? [home.url] : [])])].slice(0, max);
}

type Read = { landing: LandingPage[]; site: AuditPageSummary[]; quotes: FeedbackQuote[] };

async function read(ctx: PlanContext, quotes = false): Promise<Read> {
  const d = ctx.data.pages;
  const [landing, audit, q] = await Promise.all([d ? d.landing(10) : [], d ? d.audit() : null, d && quotes ? d.quotes(20) : []]);
  const site = audit?.pages.length ? audit.pages : ctx.facts.profile.website ? [{ url: ctx.facts.profile.website, title: null, h1: null, words: 0 }] : [];
  return { landing, site: site.slice(0, 20), quotes: q };
}

/** One preview line per page the change applies to, e.g. "Spring offer: 3 different buttons become one". */
function previewFor(landing: LandingPage[], pageIds: string[], change: PageChange | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!change) return out;
  for (const p of landing.filter((l) => pageIds.includes(l.id))) {
    const data = asPuck(p.data);
    if (!data) continue;
    const t = applyChange(data, change);
    out[p.id] = t.changed ? `${p.title}: ${t.changes.slice(0, 2).join(", ")}` : `${p.title}: no change needed`;
  }
  return out;
}

type Spec<P extends Base> = {
  key: string;
  title: string;
  /** Pages on the owner's site this applies to, by URL or title. */
  siteMatch: RegExp;
  quotes?: boolean;
  /** Extra params from what planning read. */
  extra(r: Read, ctx: PlanContext): Record<string, unknown>;
  /** The change for climbOS pages (null until the owner has entered what it needs). */
  change(p: P): PageChange | null;
  /** The change for the owner's site (defaults to the same). */
  siteChange?(p: P): PageChange | null;
  /** Which landing pages it applies to by default. */
  applies(page: LandingPage, p: P): boolean;
  inputs(p: P, facts: PlanFacts, guessed: readonly string[]): InputSpec[];
  planner?: Recipe<P>["planner"];
};

function pagesRecipe<P extends Base>(schema: z.ZodType<P>, s: Spec<P>): Recipe<P> {
  const finish = (p: P, landing: LandingPage[]): P => {
    const change = s.change(p);
    return schema.parse({ ...p, preview: previewFor(landing, p.pageIds, change) });
  };
  return defineRecipe<P>({
    key: s.key,
    title: s.title,
    params: schema,
    async defaults(ctx) {
      const r = await read(ctx, s.quotes);
      const draft = schema.parse({
        landing: r.landing.map((l) => landingOption(l, ctx.facts.workspace.slug)),
        site: r.site.map(siteOption),
        siteUrls: pickSitePages(r.site, s.siteMatch),
        ...s.extra(r, ctx),
      });
      const pageIds = r.landing.filter((l) => s.applies(l, draft)).slice(0, 3).map((l) => l.id);
      return finish(schema.parse({ ...draft, pageIds }), r.landing);
    },
    async refresh(p, ctx) {
      const d = ctx.data.pages;
      return finish(p, d ? await d.landing(10) : []);
    },
    ...(s.planner ? { planner: s.planner } : {}),
    inputs(p, facts, guessed) {
      const specs: InputSpec[] = [];
      if (p.landing.length)
        specs.push(
          {
            key: "pageIds",
            kind: "multi",
            label: "climbOS landing pages to change",
            help: "climbOS makes a new draft of each. The live page stays as it is until you approve.",
            options: p.landing.map((o) => ({ value: o.id, label: o.label, detail: p.preview[o.id] ?? o.detail })),
            max: PAGE_LIMITS.landing,
          },
          { key: "publish", kind: "choice", label: "When the drafts are ready", options: [{ value: "yes", label: "Send them to Approvals" }, { value: "no", label: "Keep them as drafts" }] },
        );
      specs.push({
        key: "siteUrls",
        kind: "multi",
        label: facts.profile.website ? "Pages on your website" : "Pages on your website (add their addresses)",
        help: "climbOS reads them and writes exact changes for your web person. It can't edit your site.",
        options: p.site.map((o) => ({ value: o.id, label: o.label, detail: o.detail })),
        allowAdd: true,
        max: PAGE_LIMITS.site,
        required: !p.landing.length,
      });
      return [...s.inputs(p, facts, guessed), ...specs];
    },
    steps(p) {
      const change = s.change(p);
      const siteChange = (s.siteChange ?? s.change)(p);
      const steps: StepSpec[] = [];
      if (change && p.pageIds.length) {
        steps.push(
          { id: "edit", action: "pages.edit", params: { pageIds: p.pageIds, change, preview: p.pageIds.map((id) => p.preview[id]).filter(Boolean) } },
          { id: "publish", action: "pages.publish", params: { from: "edit", enabled: p.publish === "yes" } },
        );
      }
      if (siteChange && (p.siteUrls.length || !steps.length)) {
        steps.push({ id: "inspect", action: "pages.inspect", params: { urls: p.siteUrls } }, { id: "brief", action: "pages.site_brief", params: { from: "inspect", change: siteChange } });
      }
      if (!steps.length) steps.push({ id: "inspect", action: "pages.inspect", params: { urls: [] } });
      return steps;
    },
  });
}

/** Text kept line by line (tiers, prices): markup and braces go, newlines stay. */
const lines = (max: number) =>
  z.unknown().optional().transform((v) =>
    typeof v === "string"
      ? v.replace(/[<>{}\\]/g, "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").split("\n").map((l) => l.trim()).filter(Boolean).join("\n").slice(0, max)
      : "",
  );

const offeringsHelp = (facts: PlanFacts) => (facts.profile.offerings ? ` Your profile lists: ${cleanText(facts.profile.offerings, 200)}.` : "");

// ---------------------------------------------------------------------------
// one-clear-next-step
// ---------------------------------------------------------------------------

const ctaParams = z.object({ ...base, ctaLabel: line(40), ctaHref: line(300, "#contact"), ctaHeading: line(80, "Ready when you are"), siteHref: line(300) });
export type CtaParams = z.output<typeof ctaParams>;

const anyHref = (h: string) => /^#[A-Za-z0-9_-]+$/.test(h) || /^(mailto:|tel:)\S+$/i.test(h) || /^https?:\/\/\S+$/i.test(h) || /^\/\S*$/.test(h);

export const oneClearNextStep = pagesRecipe(ctaParams, {
  key: "one-clear-next-step",
  title: "Give every page one clear next step",
  siteMatch: /book|contact|quote|enquir|get-in-touch|services?|pricing|shop|order/i,
  extra(r, ctx) {
    const top = r.landing[0] ? asPuck(r.landing[0].data) : null;
    const label = top ? pageButtons(top)[0]?.label : undefined;
    const contact = r.site.find((p) => /book|contact|quote|enquir|get-in-touch/i.test(p.url));
    return { ctaLabel: label ?? "", ctaHref: top ? mainHref(top) : "#contact", siteHref: contact?.url ?? ctx.facts.profile.website ?? "" };
  },
  change: (p) => (p.ctaLabel ? { kind: "cta", label: p.ctaLabel, href: anyHref(p.ctaHref) ? p.ctaHref : "#contact", heading: p.ctaHeading } : null),
  siteChange: (p) => (p.ctaLabel ? { kind: "cta", label: p.ctaLabel, href: anyHref(p.siteHref) ? p.siteHref : "/contact", heading: p.ctaHeading } : null),
  applies(page) {
    const d = asPuck(page.data);
    if (!d) return false;
    const b = pageButtons(d);
    const last = d.content[d.content.length - 1];
    return new Set(b.map((x) => `${x.label}|${x.href}`)).size !== 1 || !(last?.type === "CallToAction" || last?.type === "LeadForm");
  },
  planner: {
    schema: z.object({
      ctaLabel: aiText("The one action visitors should take, as a button label of two to four words that starts with a verb, e.g. 'Book a free check-up'. No prices or numbers."),
      ctaHeading: aiText("A short heading above the final button, under 50 characters, e.g. 'Ready to book?'. No prices, numbers or promises."),
    }),
    instructions: "Suggest the single main action for this business's pages: the button label and a short heading for the button at the end of each page.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["ctaLabel", "ctaHeading"]),
  },
  inputs: (p, _facts, guessed) => [
    { key: "ctaLabel", kind: "text", label: "The one thing visitors should do (button text)", help: "For example: Book a visit, Get a quote, Shop the range.", required: true, guessed: guessed.includes("ctaLabel") },
    { key: "ctaHref", kind: "text", label: "Where the button goes on climbOS pages", help: "#contact jumps to the page's form.", required: !!p.landing.length },
    { key: "siteHref", kind: "text", label: "Where the button goes on your website", help: "Your booking, contact or shop page." },
    { key: "ctaHeading", kind: "text", label: "Heading above the button at the end", guessed: guessed.includes("ctaHeading") },
  ],
});

// ---------------------------------------------------------------------------
// package-services-into-tiers
// ---------------------------------------------------------------------------

const tiersParams = z.object({ ...base, tiers: lines(1200), highlight: line(40), heading: line(80, "Packages") });
export type TiersParams = z.output<typeof tiersParams>;

const tierList = (p: TiersParams) => parseTiers(p.tiers);

export const packageServicesIntoTiers = pagesRecipe(tiersParams, {
  key: "package-services-into-tiers",
  title: "Package your services into clear tiers",
  siteMatch: /pric|packages?|plans?|services?|rates/i,
  extra: () => ({}),
  change(p) {
    const tiers = tierList(p);
    if (tiers.length < 2) return null;
    const h = tiers.findIndex((t) => t.name.toLowerCase() === p.highlight.toLowerCase());
    return { kind: "tiers", tiers, highlight: h >= 0 ? h : Math.floor((tiers.length - 1) / 2), heading: p.heading };
  },
  applies: (page, p) => p.landing[0]?.id === page.id || (asPuck(page.data)?.content.some((b) => b.type === "Pricing") ?? false),
  inputs(p, facts) {
    const tiers = tierList(p);
    return [
      {
        key: "tiers",
        kind: "longtext",
        label: "Your tiers, one per line: name, price, what's included",
        help: `For example: Starter, $499 a month, one page and a booking form. Two to four tiers. climbOS never makes up prices.${offeringsHelp(facts)}`,
        required: true,
      },
      ...(tiers.length >= 2
        ? [{ key: "highlight", kind: "choice" as const, label: "The tier most clients should pick", help: "It's highlighted and goes in the middle.", options: tiers.map((t) => ({ value: t.name, label: `${t.name} ${t.price}${t.period}` })) }]
        : []),
      { key: "heading", kind: "text", label: "Section heading" },
    ];
  },
});

// ---------------------------------------------------------------------------
// shorten-enquiry-form
// ---------------------------------------------------------------------------

const KEEP = ["name", "phone", "message"] as const;
const formParams = z.object({ ...base, keep: phrases(3, 20), replyTime: line(60) });
export type FormParams = z.output<typeof formParams>;

export const shortenEnquiryForm = pagesRecipe(formParams, {
  key: "shorten-enquiry-form",
  title: "Shorten the enquiry form to the fields you need",
  siteMatch: /contact|book|quote|enquir|get-in-touch|appointment/i,
  extra: (_r, ctx) => ({ keep: ctx.facts.profile.businessModel === "local_services" ? ["name", "phone", "message"] : ["name", "message"] }),
  change: (p) => ({ kind: "form", keepName: p.keep.includes("name"), keepPhone: p.keep.includes("phone"), keepMessage: p.keep.includes("message"), replyTime: p.replyTime }),
  applies: (page) => asPuck(page.data)?.content.some((b) => b.type === "LeadForm") ?? false,
  inputs: () => [
    {
      key: "keep",
      kind: "multi",
      label: "What you need to reply (email is always asked)",
      options: KEEP.map((k) => ({ value: k, label: { name: "Name", phone: "Phone number", message: "Their message" }[k] })),
      max: 3,
    },
    { key: "replyTime", kind: "text", label: "When people hear back", help: "For example: within one working day. Leave it empty if you'd rather not say." },
  ],
});

// ---------------------------------------------------------------------------
// show-a-starting-price
// ---------------------------------------------------------------------------

const priceParams = z.object({ ...base, prices: lines(1200) });
export type PriceParams = z.output<typeof priceParams>;

export const showAStartingPrice = pagesRecipe(priceParams, {
  key: "show-a-starting-price",
  title: "Add a clear price or starting price",
  siteMatch: /pric|services?|treatments?|menu|rates|offer/i,
  extra: () => ({}),
  change(p) {
    const items = parsePrices(p.prices);
    return items.length ? { kind: "price", items } : null;
  },
  applies: (page, p) => p.landing[0]?.id === page.id || (asPuck(page.data)?.content.some((b) => b.type === "Pricing" || b.type === "Features") ?? false),
  inputs: (_p, facts) => [
    {
      key: "prices",
      kind: "longtext",
      label: "Your starting prices, one per line: offering, price",
      help: `For example: Teeth whitening, from $250. Only prices you're happy to show; climbOS never guesses them.${offeringsHelp(facts)}`,
      required: true,
    },
  ],
});

// ---------------------------------------------------------------------------
// show-testimonials-where-people-decide
// ---------------------------------------------------------------------------

const quotesParams = z.object({ ...base, quotesAvail: options(20), quoteIds: ids(PAGE_LIMITS.quotes), permission: phrases(1, 3) });
export type QuotesParams = z.output<typeof quotesParams>;

const allowed = (p: QuotesParams) => p.permission.includes("yes");

export const showTestimonialsWherePeopleDecide = pagesRecipe(quotesParams, {
  key: "show-testimonials-where-people-decide",
  title: "Show testimonials where people decide",
  siteMatch: /pric|book|contact|quote|services?|checkout|shop/i,
  quotes: true,
  extra: (r) => ({
    quotesAvail: r.quotes.map((q) => ({ id: q.id, label: `“${cleanText(q.text, 110)}${q.text.length > 110 ? "…" : ""}”`, detail: [q.author ?? "No name", q.rating ? `${q.rating} stars` : null, q.source].filter(Boolean).join(" · ") })),
    quoteIds: r.quotes.slice(0, 2).map((q) => q.id),
  }),
  change: (p) => (p.quoteIds.length && allowed(p) ? { kind: "quotes", quotes: p.quoteIds.map((id) => ({ id, text: "", name: "", role: "" })), permission: true } : null),
  applies: (page) => asPuck(page.data)?.content.some((b) => ["Pricing", "LeadForm", "CallToAction"].includes(b.type)) ?? false,
  inputs: (p) => [
    {
      key: "quoteIds",
      kind: "multi",
      label: p.quotesAvail.length ? "Quotes to show (from Customer insights)" : "No customer feedback yet: add some in Customer insights first",
      help: "climbOS uses their words as they are, with their first name and initial.",
      options: p.quotesAvail.map((q) => ({ value: q.id, label: q.label, detail: q.detail })),
      max: PAGE_LIMITS.quotes,
      required: true,
    },
    {
      key: "permission",
      kind: "multi",
      label: "Permission",
      options: [{ value: "yes", label: "I have permission from each of these customers to quote them on my website" }],
      max: 1,
      required: true,
    },
  ],
});

export const pageRecipes = [oneClearNextStep, packageServicesIntoTiers, shortenEnquiryForm, showAStartingPrice, showTestimonialsWherePeopleDecide];
