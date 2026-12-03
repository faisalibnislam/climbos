// Parity fixtures for the site and Measure parts of @climbos/runs (runs-site.json): the helpers in site/*, the actions'
// pure parts, @climbos/seo's PageSpeed findings, and the website part of the scenario world (testing-site.ts).

import { vi } from "vitest";
import { actionFor } from "../../../../../packages/runs/src/actions/index";
import { lostQueries, loserFix, type Loser } from "../../../../../packages/runs/src/actions/measure";
import { contactItems, speedCandidates } from "../../../../../packages/runs/src/actions/site";
import { contactIssues, sameAddress, siteContacts, type Official } from "../../../../../packages/runs/src/site/contact";
import { guessBusinessType, jsonLdScript, localBusinessJsonLd, openingHours, parseAddress, typeLabel, validateLocalBusiness, type LocalBusinessInput } from "../../../../../packages/runs/src/site/jsonld";
import { landingLinks, replaceLinks } from "../../../../../packages/runs/src/site/landing";
import { linkChanges, shortUrl, statusText, suggestReplacement } from "../../../../../packages/runs/src/site/links";
import { comparePages, pct, totals, windows } from "../../../../../packages/runs/src/site/search";
import { speedBrief } from "../../../../../packages/runs/src/site/speed";
import { checkTitles, fit, templateTitles } from "../../../../../packages/runs/src/site/titles";
import { landingPage, sampleAudit, speedReport } from "../../../../../packages/runs/src/testing-site";
import type { LandingPage, SearchQuery, SearchRow, SiteAudit, SitePage, SpeedReport, TitleInput } from "../../../../../packages/runs/src/types";
import { parsePageSpeedReport } from "../../../../../packages/seo/src/pagespeed-report";
import { pickSearchSite } from "../../../../worker/src/playbook-site";
import { EMPTY_FACTS, RUNS_FUNCTIONS, type Fake, type Seed } from "./index";

type Rule = { dimension?: string; start?: string; pageIncludes?: string; rows: [string, number, number, number][] };
type SiteSeed = {
  business?: Fake["world"]["site"]["business"];
  audits?: unknown[];
  nextAudit?: unknown;
  speed?: Record<string, "error" | { performance: number; lcpMs: number }>;
  links?: Record<string, number>;
  landing?: unknown[];
  titles?: "ok" | "fail" | "credits";
  history?: Fake["world"]["site"]["history"];
  searchConsole?: { site?: string | null; reason?: string; rules?: Rule[] };
};

/** An audit as seeded: { sample: overrides } (sampleAudit with id "audit-1") or the audit itself. */
const seededAudit = (a: unknown): SiteAudit => {
  const x = a as { sample?: Partial<SiteAudit> };
  return x && typeof x === "object" && "sample" in x ? sampleAudit({ id: "audit-1", ...x.sample }) : structuredClone(a as SiteAudit);
};

const row = (key: string, clicks: number, impressions: number, position: number): SearchRow => ({ keys: [key], clicks, impressions, ctr: impressions ? clicks / impressions : 0, position });

/** The rows the first matching rule gives. */
export const searchRows = (rules: Rule[], q: SearchQuery): SearchRow[] => {
  const r = rules.find((x) => (!x.dimension || x.dimension === q.dimensions[0]) && (!x.start || x.start === q.start) && (!x.pageIncludes || (q.page ?? "").includes(x.pageIncludes)));
  return r ? r.rows.map(([k, c, i, p]) => row(k, c, i, p)) : [];
};

/** Sets the website part of the fake world from the JSON seed (in place: its services hold the object). */
export function seedSite(f: Fake, s: Seed): void {
  const seed = (s.site ?? {}) as SiteSeed;
  const w = f.world.site;
  if (seed.business) w.business = seed.business;
  if (seed.audits) w.audits = seed.audits.map(seededAudit);
  w.nextAudit = seed.nextAudit ? () => seededAudit(seed.nextAudit) : () => sampleAudit({ id: "audit-fresh", finishedAt: "2026-11-30T11:00:00.000Z" });
  const speed = seed.speed ?? {};
  w.speed = (u) => {
    const e = speed[u] ?? speed["*"];
    if (e === undefined) return speedReport(u, u.endsWith("/") ? 61 : u.includes("whitening") ? 38 : 55, u.includes("whitening") ? 7200 : 4100);
    if (e === "error") return new Error("PageSpeed Insights failed (500)");
    return speedReport(u, e.performance, e.lcpMs);
  };
  if (seed.links) w.links = seed.links;
  for (const p of seed.landing ?? []) {
    const x = p as { sample?: Partial<LandingPage> };
    const page = x && typeof x === "object" && "sample" in x ? landingPage(x.sample) : (structuredClone(p) as LandingPage);
    w.landing.set(page.id, page);
  }
  if (seed.titles) w.titles = seed.titles;
  if (seed.history) w.history = seed.history;
  if (seed.searchConsole) {
    const sc = seed.searchConsole;
    const rules = sc.rules ?? [];
    w.searchConsole = { site: sc.site ?? null, reason: sc.reason ?? "Connect Google Search Console first.", rows: (q) => searchRows(rules, q) };
  }
}

/** The website part of the world after a scenario. */
export function snapshotSite(f: Fake, out: Record<string, unknown>): void {
  const w = f.world.site;
  // updatedAt left out: the fake's edit counter is shared by every world in the process.
  out.site = { log: w.log, landing: [...w.landing.values()].map(({ updatedAt: _u, ...p }) => p), publishRequests: w.publishRequests, titleInputs: w.titleInputs.length, searchQueries: w.searchQueries, audits: w.audits.length };
}

const pages = (i: { pages?: SitePage[] }) => i.pages ?? sampleAudit().pages;
const shared = (name: string) => (i: never) => RUNS_FUNCTIONS[name]!(i);

export const FUNCTIONS: Record<string, (input: never) => unknown> = {
  steps: shared("steps"),
  estimate: shared("estimate"),
  scenario: shared("scenario"),
  /** measure.compare_pages's estimate on a given day (it reads today's date). */
  estimateCompareAt: (i: { params: unknown; now: string }) => {
    vi.useFakeTimers({ now: new Date(i.now), toFake: ["Date"] });
    try {
      const a = actionFor("measure.compare_pages");
      return a.estimate(a.params.parse(i.params), { facts: EMPTY_FACTS });
    } finally {
      vi.useRealTimers();
    }
  },
  suggestReplacement: (i: { to: string; text: string | null; pages?: SitePage[] }) => suggestReplacement({ to: i.to, text: i.text }, pages(i)),
  linkChanges: (i: { previous: { from: string; to: string }[]; now: { from: string; to: string }[] }) => linkChanges(i.previous, i.now),
  shortUrl: (i: { u: string; origin?: string }) => shortUrl(i.u, i.origin),
  statusText: (n: number) => statusText(n),
  siteContacts: (i: { pages?: SitePage[] }) => siteContacts(pages(i)),
  contactIssues: (i: { pages?: SitePage[]; official: Official }) => contactIssues(siteContacts(pages(i)), i.official),
  contactItems: (i: { pages?: SitePage[]; official: Official; origin: string }) => contactItems(contactIssues(siteContacts(pages(i)), i.official), i.official, i.origin),
  sameAddress: (i: { official: string; shown: string }) => sameAddress(i.official, i.shown),
  parseAddress: (line: string | null) => parseAddress(line),
  openingHours: (text: string | null) => openingHours(text),
  guessBusinessType: (text: string | null) => guessBusinessType(text),
  typeLabel: (t: string) => typeLabel(t),
  jsonLd: (i: LocalBusinessInput) => {
    const data = localBusinessJsonLd(i);
    return { data, script: jsonLdScript(data), problems: validateLocalBusiness(data) };
  },
  validateLocalBusiness: (o: unknown) => validateLocalBusiness(o),
  landingLinks: (data: unknown) => landingLinks(data),
  replaceLinks: (i: { data: unknown; swap: [string, string][] }) => replaceLinks(i.data, new Map(i.swap)),
  windows: (i: { now: string; days?: number }) => windows(new Date(i.now), i.days),
  comparePages: (i: { current: SearchRow[]; previous: SearchRow[]; minClicks?: number }) => comparePages(i.current, i.previous, i.minClicks),
  totals: (rows: SearchRow[]) => totals(rows),
  pct: (xs: number[]) => xs.map(pct),
  lostQueries: (i: { now: SearchRow[]; before: SearchRow[]; max?: number }) => lostQueries(i.now, i.before, i.max),
  loserFix: (i: { loser: Loser; audit: SiteAudit | null }) => loserFix(i.loser, i.audit),
  checkTitles: (i: { raw: { title: string; description: string }; input: TitleInput }) => checkTitles(i.raw, i.input),
  templateTitles: (i: TitleInput) => templateTitles(i),
  fit: (i: { s: string; max: number }) => fit(i.s, i.max),
  speedCandidates: (i: { pages?: SitePage[]; site: string; max: number }) => speedCandidates(pages(i), i.site, i.max),
  speedBrief: (i: { report: SpeedReport; previous: { performance: number | null; lcpMs: number | null } | null }) => speedBrief(i.report, i.previous),
  speedReport: (i: { url: string; performance: number; lcpMs: number }) => speedReport(i.url, i.performance, i.lcpMs),
  parsePageSpeedReport: (i: { body: unknown; url: string }) => parsePageSpeedReport(i.body, i.url),
  pickSearchSite: (i: { settings: { searchConsoleSite?: unknown; searchConsoleSites?: unknown }; website: string | null }) => pickSearchSite(i.settings, i.website),
};
