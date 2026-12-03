// Recipes for the growth plan's website playbooks:
// fix-broken-links-and-contact-details, fix-slowest-mobile-page,
// local-search-basics and rewrite-titles-for-searchers. climbOS can't edit
// the owner's own site, so each ends in a fix brief to email to their web
// person; climbOS landing pages are changed as drafts with approval.

import { z } from "zod";
import { TITLE_CREDITS } from "../actions/site";
import { BUSINESS_TYPES, guessBusinessType, parseAddress, typeLabel } from "../site/jsonld";
import { issueLabel } from "../site/issues";
import { count, line, oneOf, phrases, prose, url } from "../schemas";
import type { InputSpec, PlanFacts } from "../types";
import { defineRecipe, optionsOf } from "./define";

const YES_NO = ["yes", "no"] as const;
const nameOf = (f: PlanFacts) => f.profile.name?.trim() || f.workspace.name;

const SEARCH_CONSOLE: InputSpec = {
  key: "searchConsole",
  kind: "connection",
  label: "Connect Google Search Console",
  help: "Read-only. climbOS uses it to see which searches show your pages and how many people click.",
  providers: ["search_console"],
};

// ---------------------------------------------------------------------------
// fix-broken-links-and-contact-details
// ---------------------------------------------------------------------------

const KEY_LINKS = "fix-broken-links-and-contact-details";

const linksParams = z.object({
  maxAgeDays: count(0, 30, 7),
  fresh: oneOf(YES_NO, "no"),
  name: line(120, ""),
  phone: line(40, ""),
  email: line(120, ""),
  address: prose(300, ""),
  fixLanding: oneOf(YES_NO, "yes"),
});
export type LinksParams = z.output<typeof linksParams>;

export const fixBrokenLinks = defineRecipe<LinksParams>({
  key: KEY_LINKS,
  title: "Repair broken links and missing contact details",
  params: linksParams,
  defaults: async ({ facts }) => linksParams.parse({ name: nameOf(facts), address: facts.profile.address ?? "" }),
  inputs(p, facts) {
    return [
      { key: "maxAgeDays", kind: "number", label: "Reuse a website audit up to", min: 0, max: 30, unit: "days old", help: facts.audit ? `Your latest audit finished ${facts.audit.finishedAt.slice(0, 10)}. Older than this, climbOS runs a fresh one first.` : "You have no audit yet, so climbOS runs one first." },
      { key: "name", kind: "text", label: "Business name", required: true },
      { key: "phone", kind: "text", label: "Main phone number (optional)", help: "Leave it empty and climbOS asks which number your site shows is the right one." },
      { key: "email", kind: "text", label: "Main email (optional)" },
      { key: "address", kind: "longtext", label: "Address (optional)", help: "From your Business profile. Pages are checked against it." },
      { key: "fixLanding", kind: "choice", label: "climbOS landing pages", options: [{ value: "yes", label: "Fix broken links on them as drafts", detail: "Live pages change only after you approve." }, { value: "no", label: "Leave them as they are" }] },
    ];
  },
  steps: (p) => [
    { id: "audit", action: "site.audit", params: { maxAgeDays: p.maxAgeDays, fresh: p.fresh === "yes" } },
    { id: "broken", action: "site.broken_links", params: { from: "audit", playbook: KEY_LINKS } },
    { id: "contact", action: "site.contact_check", params: { name: p.name, phone: p.phone, email: p.email, address: p.address } },
    { id: "landing", action: "site.fix_landing_links", params: { from: "audit", enabled: p.fixLanding === "yes" } },
    { id: "brief", action: "site.links_brief", params: { links: "broken", contact: "contact", landing: "landing" } },
  ],
  repeatable: true,
  // Every week: crawl again and report what's fixed since.
  weekly: (p) => ({ ...p, fresh: "yes" }),
  weeklyNote: "Every week, a fresh crawl of your site and what's fixed since the last one.",
});

// ---------------------------------------------------------------------------
// fix-slowest-mobile-page
// ---------------------------------------------------------------------------

const KEY_SPEED = "fix-slowest-mobile-page";

const speedParams = z.object({
  candidates: count(1, 8, 5),
  pageUrl: url(),
  repeat: oneOf(YES_NO, "no"),
});
export type SpeedParams = z.output<typeof speedParams>;

export const fixSlowestMobilePage = defineRecipe<SpeedParams>({
  key: KEY_SPEED,
  title: "Fix the slowest page on phones",
  params: speedParams,
  defaults: async () => speedParams.parse({}),
  inputs(p, facts) {
    const home = facts.audit?.mobile;
    return [
      { key: "candidates", kind: "number", label: "Pages to measure", min: 1, max: 8, help: `PageSpeed Insights measures each page on a phone, about 40 seconds each.${home?.performance !== undefined && home?.performance !== null ? ` Your home page scored ${home.performance} of 100 last time.` : ""}` },
      { key: "pageUrl", kind: "text", label: "Or measure one page (optional)", help: "Paste a page address to skip the search for the slowest." },
    ];
  },
  steps: (p) => [
    { id: "audit", action: "site.audit", params: { maxAgeDays: 30 } },
    { id: "speed", action: "site.speed_check", params: { from: "audit", candidates: p.candidates, pageUrl: p.pageUrl, playbook: KEY_SPEED, repeat: p.repeat === "yes" } },
    { id: "brief", action: "site.speed_brief", params: { from: "speed" } },
  ],
  repeatable: true,
  // Every week: measure the same page again and report the change.
  weekly: (p) => ({ ...p, repeat: "yes" }),
  weeklyNote: "Every week, the same page measured again on a phone, with the change since last time.",
});

// ---------------------------------------------------------------------------
// local-search-basics
// ---------------------------------------------------------------------------

const localParams = z.object({
  name: line(120, ""),
  type: oneOf(BUSINESS_TYPES, "LocalBusiness"),
  street: line(160, ""),
  locality: line(80, ""),
  region: line(80, ""),
  postcode: line(20, ""),
  country: line(2, ""),
  phone: line(40, ""),
  email: line(120, ""),
  website: url(),
  hours: prose(200, ""),
  areas: phrases(5, 80),
  /** "yes" once the owner confirmed the details climbOS read from the profile. */
  confirmed: line(3, ""),
});
export type LocalParams = z.output<typeof localParams>;

const LOCAL_GUESSES = ["type", "street", "locality", "region", "postcode", "country"];

export const localSearchBasics = defineRecipe<LocalParams>({
  key: "local-search-basics",
  title: "Get the basics right for local search",
  params: localParams,
  async defaults({ facts }) {
    const a = parseAddress(facts.profile.address);
    return localParams.parse({
      name: nameOf(facts),
      type: guessBusinessType([facts.profile.offerings, facts.profile.customers].filter(Boolean).join(" ")),
      street: a.streetAddress,
      locality: a.addressLocality,
      region: a.addressRegion,
      postcode: a.postalCode,
      country: a.addressCountry,
      website: facts.profile.website,
      areas: facts.profile.locations,
    });
  },
  inputs(p, facts, guessed) {
    // What climbOS read from the profile is a guess until the owner confirms it.
    const g = (k: string) => guessed.includes(k) || (p.confirmed !== "yes" && LOCAL_GUESSES.includes(k) && !!(p as Record<string, unknown>)[k]);
    return [
      { key: "name", kind: "text", label: "Business name", help: "Exactly as on your sign and your Google listing.", required: true },
      { key: "type", kind: "choice", label: "Kind of business", options: BUSINESS_TYPES.map((t) => ({ value: t, label: typeLabel(t) })), required: true, guessed: g("type") },
      { key: "street", kind: "text", label: "Street address", required: true, guessed: g("street") },
      { key: "locality", kind: "text", label: "Town or city", required: true, guessed: g("locality") },
      { key: "region", kind: "text", label: "State, county or region (optional)", guessed: g("region") },
      { key: "postcode", kind: "text", label: "Postcode or ZIP (optional)", guessed: g("postcode") },
      { key: "country", kind: "text", label: "Country code (optional)", help: "Two letters, like US or GB.", guessed: g("country") },
      { key: "phone", kind: "text", label: "Main phone number (optional)", help: "Leave it empty and climbOS asks which number your site shows is the right one." },
      { key: "email", kind: "text", label: "Main email (optional)" },
      { key: "hours", kind: "longtext", label: "Opening hours (optional)", help: "Like: Mon-Fri 9am-5pm; Sat 10am-2pm" },
      { key: "areas", kind: "multi", label: "Areas you serve", options: optionsOf(p.areas, facts.profile.locations), allowAdd: true, max: 5 },
      { key: "confirmed", kind: "choice", label: "Are these details right?", help: "They go into your structured data exactly as written.", options: [{ value: "yes", label: "Yes, use them" }], required: true },
    ];
  },
  steps: (p) => [
    { id: "audit", action: "site.audit", params: { maxAgeDays: 14 } },
    { id: "local", action: "site.local_schema", params: { name: p.name, type: p.type, street: p.street, locality: p.locality, region: p.region, postcode: p.postcode, country: p.country, phone: p.phone, email: p.email, website: p.website, hours: p.hours, areas: p.areas } },
  ],
});

// ---------------------------------------------------------------------------
// rewrite-titles-for-searchers
// ---------------------------------------------------------------------------

const titleParams = z.object({
  pages: count(1, 20, 10),
  landing: count(0, 10, 3),
  fixLanding: oneOf(YES_NO, "yes"),
});
export type TitleParams = z.output<typeof titleParams>;

export const rewriteTitles = defineRecipe<TitleParams>({
  key: "rewrite-titles-for-searchers",
  title: "Rewrite page titles so searchers see what you offer",
  params: titleParams,
  defaults: async () => titleParams.parse({}),
  inputs(p, facts) {
    const connected = facts.connections.search_console === "connected";
    return [
      { ...SEARCH_CONSOLE, help: connected ? "Connected: titles use the searches that really show each page." : "Optional. With it, titles use the searches that really show each page; without it, climbOS works from your pages and business profile." },
      { key: "pages", kind: "number", label: "Pages on your website to retitle", min: 1, max: 20, help: `One AI credit each (${p.pages * TITLE_CREDITS} in all). Unused credits come back.` },
      { key: "fixLanding", kind: "choice", label: "climbOS landing pages", options: [{ value: "yes", label: "Retitle them too, as drafts", detail: "Live pages change only after you approve." }, { value: "no", label: "Leave them as they are" }] },
      { key: "landing", kind: "number", label: "Landing pages to retitle, at most", min: 0, max: 10 },
    ];
  },
  steps: (p) => [
    { id: "audit", action: "site.audit", params: { maxAgeDays: 30 } },
    { id: "queries", action: "measure.page_queries", params: { from: "audit", pages: p.pages, useSearch: true } },
    { id: "write", action: "site.write_titles", params: { from: "queries", max: p.pages } },
    { id: "landing", action: "site.landing_titles", params: { max: p.landing, enabled: p.fixLanding === "yes" } },
  ],
});

// ---------------------------------------------------------------------------
// fix-what-the-site-check-found (growth plan items no other recipe covers)
// ---------------------------------------------------------------------------

export const KEY_ISSUES = "fix-what-the-site-check-found";

const issuesParams = z.object({
  maxAgeDays: count(0, 30, 7),
  fresh: oneOf(YES_NO, "no"),
  title: line(120, ""),
  codes: phrases(12, 60),
  pages: phrases(60, 300),
  tasks: phrases(6, 200),
});
export type IssuesParams = z.output<typeof issuesParams>;

export const fixSiteCheckFindings = defineRecipe<IssuesParams>({
  key: KEY_ISSUES,
  title: "Fix what the website check found",
  params: issuesParams,
  defaults: async ({ facts }) => {
    const item = facts.planItem;
    return issuesParams.parse(item ? { title: item.title, codes: item.codes, pages: item.pages, tasks: item.codes.length ? [] : item.steps } : {});
  },
  inputs(p, facts) {
    const choices = optionsOf(p.codes, facts.planItem?.codes ?? []).map((o) => o.value);
    const age = facts.audit ? `Your latest check finished ${facts.audit.finishedAt.slice(0, 10)}. Older than this, climbOS checks your website again first.` : "You have no website check yet, so climbOS runs one first.";
    return [
      { key: "maxAgeDays", kind: "number", label: "Reuse a website check up to", min: 0, max: 30, unit: "days old", help: age },
      ...(choices.length
        ? [{ key: "codes", kind: "multi" as const, label: "Problems to brief", help: "Each one becomes exact changes, page by page, for your web person.", options: choices.map((c) => ({ value: c, label: issueLabel(c) })), max: 12 }]
        : []),
    ];
  },
  steps: (p) => [
    { id: "audit", action: "site.audit", params: { maxAgeDays: p.maxAgeDays, fresh: p.fresh === "yes" } },
    { id: "brief", action: "site.issues_brief", params: { from: "audit", title: p.title, codes: p.codes, pages: p.pages, tasks: p.tasks } },
  ],
  repeatable: true,
  // Every week: a fresh check, and the brief for what is still open.
  weekly: (p) => ({ ...p, fresh: "yes" }),
  weeklyNote: "Every week, a fresh website check and a brief for what is still open.",
});

export const siteRecipes = [fixBrokenLinks, fixSlowestMobilePage, localSearchBasics, rewriteTitles, fixSiteCheckFindings];
export { SEARCH_CONSOLE };
