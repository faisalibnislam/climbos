// The in-memory website, landing pages and Search Console behind the site
// and Measure fakes in ./testing.ts. Not for production.

import type { BusinessDetails, LandingPage, RunHistory, SearchConsoleService, SearchQuery, SearchRow, SiteAudit, SitePage, SiteService, SpeedReport, TitleInput } from "./types";

export type FakeSiteWorld = {
  business: BusinessDetails;
  /** Finished audits, oldest first. */
  audits: SiteAudit[];
  /** What a fresh audit finds. */
  nextAudit: () => SiteAudit;
  /** PageSpeed per page (an Error when Google fails for it). */
  speed: (url: string) => SpeedReport | Error;
  /** Link check answers (anything else answers 200). */
  links: Record<string, number>;
  landing: Map<string, LandingPage>;
  /** Pages whose publish was requested. */
  publishRequests: string[];
  /** ok: AI titles; fail: they fail the checks; credits: the reservation ran out. */
  titles: "ok" | "fail" | "credits";
  titleInputs: TitleInput[];
  history: Record<string, RunHistory>;
  searchConsole: { site: string | null; reason?: string; rows: (q: SearchQuery) => SearchRow[] };
  searchQueries: SearchQuery[];
  log: string[];
};

export const SITE = "https://brightsmile.example";

export function page(path: string, over: Partial<SitePage> = {}): SitePage {
  const url = `${SITE}${path}`;
  return { url, status: 200, finalUrl: url, title: `${path === "/" ? "Home" : path.slice(1)} | Bright Smile`, metaDescription: null, h1: [], wordCount: 300, noindex: false, responseMs: 200, inSitemap: true, ...over };
}

/** A small site: a broken link on two pages, a phone missing on one, a second number on another. */
export function sampleAudit(over: Partial<SiteAudit> = {}): SiteAudit {
  const contact = (phones: string[]) => ({ phones, emails: ["hello@brightsmile.example"], addresses: [], names: [], schemaTypes: [] });
  const pages: SitePage[] = [
    page("/", { h1: ["Dental care in Austin"], contact: contact(["+1 512-555-0100"]), responseMs: 300 }),
    page("/services/teeth-whitening", { title: "Teeth whitening | Bright Smile", contact: contact(["+1 512-555-0100"]), responseMs: 900 }),
    page("/contact", { title: "Contact us", contact: contact(["(512) 555-0199"]) }),
    page("/about", { contact: { phones: [], emails: [], addresses: [], names: [], schemaTypes: [] } }),
    page("/whitening", { status: 404, wordCount: 0, inSitemap: false }),
    page("/old-blog", { status: 410, wordCount: 0, inSitemap: false }),
  ];
  return {
    id: `audit-${Math.random().toString(16).slice(2, 10)}`,
    url: SITE,
    finishedAt: "2026-11-28T10:00:00.000Z",
    pages,
    issues: [
      {
        code: "broken-internal-link",
        severity: "critical",
        title: "Broken internal link",
        pages: [`${SITE}/`, `${SITE}/about`],
        count: 3,
        links: [
          { from: `${SITE}/`, to: `${SITE}/whitening`, text: "Teeth whitening", status: 404 },
          { from: `${SITE}/about`, to: `${SITE}/whitening`, text: "Whitening", status: 404 },
          { from: `${SITE}/about`, to: `${SITE}/old-blog`, text: "Our blog", status: 410 },
        ],
      },
    ],
    mobile: { performance: 52, lcpMs: 4800 },
    stoppedBecause: "done",
    ...over,
  };
}

export function speedReport(url: string, performance: number, lcpMs: number): SpeedReport {
  return {
    url,
    performance,
    lcpMs,
    fcpMs: 2000,
    cls: 0.01,
    totalBytes: 3_200_000,
    serverMs: 400,
    lcpElement: '<img src="/img/hero.jpg">',
    findings: [
      { id: "image-delivery-insight", category: "images", savingsMs: 2100, savingsBytes: 900_000, items: [{ url: `${SITE}/img/hero.jpg`, totalBytes: 1_200_000, wastedBytes: 900_000, wastedMs: null }] },
      { id: "render-blocking-insight", category: "render-blocking", savingsMs: 700, savingsBytes: null, items: [{ url: `${SITE}/css/site.css`, totalBytes: 90_000, wastedBytes: null, wastedMs: 650 }, { url: `${SITE}/js/slider.js`, totalBytes: 120_000, wastedBytes: null, wastedMs: 400 }] },
      { id: "third-parties-insight", category: "third-party", savingsMs: 300, savingsBytes: null, items: [{ url: "Chat widget", totalBytes: 420_000, wastedBytes: null, wastedMs: 380 }] },
    ],
  };
}

export function landingPage(over: Partial<LandingPage> = {}): LandingPage {
  return {
    id: "00000000-0000-4000-8000-0000000000a1",
    slug: "spring-offer",
    title: "Spring whitening offer",
    status: "published",
    seoTitle: null,
    seoDescription: null,
    data: { root: { props: {} }, content: [{ type: "Hero", props: { heading: "Whiter teeth for spring", primaryHref: `${SITE}/whitening`, secondaryHref: "https://partner.example/gone" } }] },
    updatedAt: "2026-11-20T10:00:00.000Z",
    publicUrl: "https://climbos.app/p/clinic/spring-offer",
    ...over,
  };
}

export function fakeSiteWorld(seed: Partial<FakeSiteWorld> = {}): FakeSiteWorld {
  return {
    business: { name: "Bright Smile Dental", website: SITE, address: "1 Congress Ave, Austin, TX 78701", locations: ["Austin, TX"], offerings: "teeth whitening, check-ups", customers: "families", businessModel: "local_services" },
    audits: [],
    nextAudit: () => sampleAudit({ finishedAt: "2026-11-30T11:00:00.000Z" }),
    speed: (url) => speedReport(url, url.endsWith("/") ? 61 : url.includes("whitening") ? 38 : 55, url.includes("whitening") ? 7200 : 4100),
    links: {},
    landing: new Map(),
    publishRequests: [],
    titles: "ok",
    titleInputs: [],
    history: {},
    searchConsole: { site: null, reason: "Connect Google Search Console first.", rows: () => [] },
    searchQueries: [],
    log: [],
    ...seed,
  };
}

let edits = 0;

export function fakeSiteServices(w: FakeSiteWorld): { site: SiteService; searchConsole: SearchConsoleService } {
  return {
    site: {
      business: async () => w.business,
      latestAudit: async () => w.audits[w.audits.length - 1] ?? null,
      runAudit: async (onProgress) => {
        w.log.push("audit");
        onProgress?.("page 3 of up to 30", 40);
        const a = w.nextAudit();
        w.audits.push(a);
        return a;
      },
      pageSpeed: async (url) => {
        w.log.push(`speed:${url}`);
        const r = w.speed(url);
        if (r instanceof Error) throw r;
        return r;
      },
      checkLinks: async (urls) => Object.fromEntries(urls.map((u) => [u, w.links[u] ?? 200])),
      landingPages: async () => [...w.landing.values()],
      updateLandingPage: async (id, change, expect) => {
        const p = w.landing.get(id);
        if (!p || p.updatedAt !== expect) throw new Error("This page changed while the run was working. Run it again.");
        const updatedAt = new Date(Date.parse("2026-11-30T12:00:00Z") + ++edits * 1000).toISOString();
        w.landing.set(id, { ...p, ...(change.data !== undefined ? { data: change.data } : {}), ...(change.seoTitle !== undefined ? { seoTitle: change.seoTitle } : {}), ...(change.seoDescription !== undefined ? { seoDescription: change.seoDescription } : {}), updatedAt });
        return { updatedAt };
      },
      requestPublish: async (id) => {
        w.publishRequests.push(id);
        return { approvalId: `approval-${id}` };
      },
      writeTitles: async (input) => {
        w.titleInputs.push(input);
        if (w.titles === "credits") return { ok: false, reason: "The credits reserved for this run are used up.", credits: true };
        if (w.titles === "fail") return { ok: false, reason: "title is 70 characters" };
        const topic = input.queries[0]?.query ?? input.current.h1 ?? "Dental care";
        const title = `${topic} in Austin | Bright Smile Dental`.padEnd(52, " ").slice(0, 60).trim();
        return { ok: true, title, description: `Bright Smile Dental offers ${topic.toLowerCase()} for families in Austin. See what a visit involves and book a time that suits you online.` };
      },
      lastRun: async (key) => w.history[key] ?? null,
    },
    searchConsole: {
      status: async () => (w.searchConsole.site ? { ok: true, site: w.searchConsole.site } : { ok: false, reason: w.searchConsole.reason ?? "Connect Google Search Console first." }),
      query: async (q) => {
        w.searchQueries.push(q);
        return w.searchConsole.rows(q);
      },
    },
  };
}
