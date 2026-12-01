// Free website enrichment: the first step of the enrichment waterfall.
//
// Crawls a company's homepage plus a few likely pages on the same site and
// records the business contact routes it publishes. Guardrails:
// - identifies itself as ClimbosBot and obeys robots.txt;
// - stays on the company's own host; never fetches social networks (profile
//   URLs are only recorded);
// - blocks private and internal addresses, caps sizes, times and page count;
// - only business facts: emails and phones the business publishes, staff the
//   business lists. Reviewers and article authors in markup are ignored.

import robotsParser from "robots-parser";
import { detectTech } from "./tech";
import { classifyEmail } from "./emails";
import { countryFromHost, extractPage, type PageLink } from "./extract";
import { detectAtsBoards, parseJobPostingsJsonLd, type AtsBoard, type Job } from "./hiring";
import { feedLinksFromHtml } from "./feeds";
import { looksClientRendered, type PageRenderer } from "./render";
import { BOT_TOKEN, BlockedUrlError, assertPublicUrl, safeFetch, type FetchLike } from "./http";
import type { DetectedToolLike, Tech, WebsiteFacts } from "./types";

/** Detects a page's technology: the shared detector (tools.ts detectStack) in the worker and the web app. */
export type StackDetector = (html: string, headers: Record<string, string>) => { tech: Tech[]; tools?: DetectedToolLike[] };

/** Most pages one crawl renders in a browser. */
export const MAX_RENDERS_PER_SITE = 3;

const LIKELY_PATHS = ["/contact", "/about", "/team", "/our-team", "/people", "/staff", "/impressum"];
// A page is "likely" when one of its path segments IS one of these words (or starts
// "about-…"/"contact-…"), so "/team" counts but a product page "/team-thrive-bundles" doesn't.
const LIKELY_SEGMENT =
  /^(contact|contact-us|contacts|kontakt|get-in-touch|reach-us|about|about-us|aboutus|our-story|story|who-we-are|company|team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|founders?|management|impressum|imprint)$/i;
const LIKELY_TEXT = /^\s*(contact( us)?|get in touch|about( us)?|our story|who we are|(meet )?(the |our )?team|our people|people|leadership|founders?|impressum|imprint)\s*$/i;
// Pages that often carry the company's email or a named owner, read last: legal pages and help.
const LEGAL_SEGMENT = /^(terms|terms-and-conditions|terms-conditions|terms-of-service|tos|privacy|privacy-policy|legal|legal-notice|faq|faqs|support|help)$/i;
const CONTACT_LINK = /\b(contact|kontakt|get-in-touch|impressum|imprint)\b/i;
// Pages the signal watch compares week to week, and where a job board is usually linked.
const CAREERS_SEGMENT = /^(careers?|jobs|join-us|join-our-team|work-with-us|work-for-us|vacancies|hiring|open-positions)$/i;
const CAREERS_TEXT = /^\s*(careers?|jobs|join (us|our team)|work with us|we'?re hiring|vacancies|open (positions|roles))\s*$/i;
const PRICING_SEGMENT = /^(pricing|prices|plans|plans-and-pricing|plans-pricing|price-list|pricelist|fees|our-fees|rates|tariffs?)$/i;
const PRICING_TEXT = /^\s*(pricing|prices|plans( (and|&) pricing)?|price list|fees|our fees|rates)\s*$/i;
// Team and about pages, for the Wayback Machine's history of them (wayback.ts).
const TEAM_SEGMENT = /^(team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|founders?|management)$/i;
const TEAM_TEXT = /^\s*((meet )?(the |our )?team|our people|people|leadership|founders?|staff)\s*$/i;
const ABOUT_SEGMENT = /^(about|about-us|aboutus|our-story|story|who-we-are|company)$/i;
const ABOUT_TEXT = /^\s*(about( us)?|our story|who we are|company)\s*$/i;

const segments = (path: string) => path.split("/").filter(Boolean).map((s) => s.replace(/\.(html?|php|aspx?)$/i, ""));
const isLikelyPath = (path: string) => segments(path).some((s) => LIKELY_SEGMENT.test(s));
const isLegalPath = (path: string) => segments(path).some((s) => LEGAL_SEGMENT.test(s));
const PER_REQUEST_TIMEOUT_MS = 8_000;
const MAX_PAGE_BYTES = 1_500_000;
const MAX_CRAWL_DELAY_S = 2;

function pageKind(path: string): string {
  if (/contact|kontakt|get-in-touch/i.test(path)) return "contact";
  if (/impressum|imprint/i.test(path)) return "impressum";
  if (/team|people|staff|meet|leadership/i.test(path)) return "team";
  if (/about|who-we-are/i.test(path)) return "about";
  return path;
}

/**
 * The site's own pricing and careers pages among a page's links (first match
 * wins; only pages on the same site).
 */
export function watchPagesFromLinks(links: PageLink[], home: URL): { pricing: string | null; careers: string | null; team: string | null; about: string | null } {
  let pricing: string | null = null;
  let careers: string | null = null;
  let team: string | null = null;
  let about: string | null = null;
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !sameSite(u, home) || u.pathname === "/") continue;
    const segs = segments(u.pathname);
    const at = `${home.origin}${u.pathname}`;
    if (!pricing && (segs.some((s) => PRICING_SEGMENT.test(s)) || PRICING_TEXT.test(l.text))) pricing = at;
    if (!careers && (segs.some((s) => CAREERS_SEGMENT.test(s)) || CAREERS_TEXT.test(l.text))) careers = at;
    // The page itself must be the team or about page (its last segment), not a page under it ("/team/jobs").
    const last = segs[segs.length - 1] ?? "";
    if (!team && (TEAM_SEGMENT.test(last) || TEAM_TEXT.test(l.text))) team = at;
    if (!about && (ABOUT_SEGMENT.test(last) || ABOUT_TEXT.test(l.text))) about = at;
  }
  return { pricing, careers, team, about };
}

export type Robots = {
  isAllowed: (url: string) => boolean;
  crawlDelayMs: number;
  /** Set when everything is disallowed only because robots.txt couldn't be read (the site is down or turning bots away), not by its rules. */
  unavailable?: "down" | "blocked";
};

const ALLOW_ALL: Robots = { isAllowed: () => true, crawlDelayMs: 0 };
const DISALLOW_ALL: Robots = { isAllowed: () => false, crawlDelayMs: 0 };

export async function loadRobots(origin: string, fetchImpl: FetchLike | undefined, timeoutMs: number): Promise<Robots> {
  const robotsUrl = `${origin}/robots.txt`;
  try {
    const res = await safeFetch(robotsUrl, { fetch: fetchImpl, timeoutMs, maxBytes: 500_000, accept: "text/plain,*/*;q=0.5" });
    // RFC 9309: 4xx means no rules; 5xx means assume everything is disallowed.
    if (res.status >= 400 && res.status < 500) return ALLOW_ALL;
    if (res.status >= 500) return { ...DISALLOW_ALL, unavailable: res.status === 503 ? "blocked" : "down" };
    const robots = robotsParser(robotsUrl, res.body);
    const delay = Math.min(MAX_CRAWL_DELAY_S, robots.getCrawlDelay(BOT_TOKEN) ?? 0);
    return {
      // A URL robots-parser can't judge (other origin) is treated as disallowed.
      isAllowed: (url) => robots.isAllowed(url, BOT_TOKEN) === true,
      crawlDelayMs: delay * 1000,
    };
  } catch (err) {
    if (err instanceof BlockedUrlError) throw err;
    return { ...DISALLOW_ALL, unavailable: "down" }; // unreachable robots.txt: be conservative
  }
}

export function sameSite(a: URL, b: URL): boolean {
  const strip = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return strip(a.hostname) === strip(b.hostname);
}

export function normaliseStart(raw: string): string {
  const s = raw.trim();
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

function pageKey(u: URL): string {
  return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "") || "/"}`;
}

function emptyFacts(url: string): WebsiteFacts {
  return { url, title: null, description: null, emails: [], phones: [], socials: [], people: [], tech: [], contactPage: null, address: null, atsBoards: [], careersPage: null, pricingPage: null };
}

/**
 * Same-site pages listed in /sitemap.xml (one level of sitemap index), so the
 * reader visits pages that exist instead of guessing. Empty when there's none.
 */
async function sitemapPages(home: URL, fetchImpl: FetchLike | undefined, timeoutMs: number): Promise<URL[]> {
  const read = async (u: string) => {
    try {
      const r = await safeFetch(u, { fetch: fetchImpl, timeoutMs, maxBytes: 2_000_000, accept: "application/xml,text/xml,*/*;q=0.5" });
      return r.status === 200 ? [...r.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, "&")) : [];
    } catch {
      return [];
    }
  };
  let locs = await read(`${home.origin}/sitemap.xml`);
  const nested = locs.filter((l) => /\.xml(\?|$)/i.test(l)).slice(0, 2);
  if (nested.length) locs = [...locs.filter((l) => !/\.xml(\?|$)/i.test(l)), ...(await Promise.all(nested.map(read))).flat()];
  const out: URL[] = [];
  for (const l of locs.slice(0, 5000)) {
    try {
      const u = new URL(l);
      if ((u.protocol === "https:" || u.protocol === "http:") && sameSite(u, home)) out.push(new URL(`${home.origin}${u.pathname}`));
    } catch {
      // not a URL: skip
    }
  }
  return out;
}

export function isHtml(headers: Record<string, string>, body: string): boolean {
  const ct = headers["content-type"];
  if (ct) return /html|xml/i.test(ct);
  return /<html|<body|<!doctype html/i.test(body.slice(0, 2000));
}

/** A firewall's challenge page in place of the site ("Just a moment...", "Attention Required!", a captcha), which holds no facts. */
export function looksLikeBotWall(status: number, html: string): boolean {
  if (html.length > 60_000) return false;
  const head = html.slice(0, 6_000);
  return /<title>\s*(just a moment|attention required|access denied|checking your browser|please wait|security check|ddos-guard)/i.test(head) || (status === 202 && /captcha|challenge/i.test(head)) || /cf-browser-verification|_cf_chl_opt|perimeterx|px-captcha|datadome/i.test(head);
}

export async function enrichFromWebsite(
  url: string,
  opts: {
    fetch?: typeof fetch;
    maxPages?: number;
    timeBudgetMs?: number;
    onPage?: (info: { url: string; pages: number; maxPages: number }) => void;
    /** A browser for pages built by scripts (see render.ts); without one the plain page is read. */
    render?: PageRenderer | null;
    /** The technology detector (default: climbOS's own rules only; the worker passes detectStack). */
    detectStack?: StackDetector;
    /** Keep the home, team and about pages' HTML in facts.pages for the local models (stage 2b). */
    keepPages?: boolean;
  } = {},
): Promise<WebsiteFacts> {
  const start = await assertPublicUrl(normaliseStart(url), false); // DNS is checked inside safeFetch
  const maxPages = Math.max(1, Math.min(20, Math.floor(opts.maxPages ?? 8)));
  const deadline = Date.now() + Math.max(1000, opts.timeBudgetMs ?? 20_000);
  const remaining = () => deadline - Date.now();
  const timeout = () => Math.max(1, Math.min(PER_REQUEST_TIMEOUT_MS, remaining()));

  const facts = emptyFacts(start.href);
  let robots = await loadRobots(start.origin, opts.fetch, timeout());
  if (!robots.isAllowed(start.href)) {
    if (robots.unavailable) facts.unreachable = robots.unavailable;
    return facts;
  }

  // Homepage first; its redirects decide the canonical host (http -> https, apex <-> www).
  let home;
  try {
    home = await safeFetch(start.href, { fetch: opts.fetch, timeoutMs: timeout(), maxBytes: MAX_PAGE_BYTES });
  } catch (err) {
    if (err instanceof BlockedUrlError) throw err;
    facts.unreachable = "down";
    return facts;
  }
  const homeUrl = new URL(home.url);
  if (!sameSite(homeUrl, start)) return facts; // redirected off-site: not this company's site
  if (homeUrl.origin !== start.origin) {
    robots = await loadRobots(homeUrl.origin, opts.fetch, timeout());
    if (!robots.isAllowed(homeUrl.href)) return facts;
  }
  facts.url = homeUrl.href;
  if (home.status >= 400 || !isHtml(home.headers, home.body) || looksLikeBotWall(home.status, home.body)) {
    facts.unreachable = home.status >= 500 && home.status !== 503 ? "down" : "blocked";
    return facts;
  }

  const country = countryFromHost(homeUrl.hostname);
  const emails = new Map<string, WebsiteFacts["emails"][number]>();
  const phones = new Map<string, WebsiteFacts["phones"][number]>();
  const socials = new Map<string, WebsiteFacts["socials"][number]>();
  const people = new Map<string, WebsiteFacts["people"][number]>();
  const tech = new Map<string, Tech>();
  const boards = new Map<string, AtsBoard>();
  const tools = new Map<string, DetectedToolLike>();
  let jobPostings: { url: string; jobs: Job[] } | null = null;
  let pageCountry: string | null = null;
  let renders = 0;
  // A page that builds itself in the browser: read it as a browser shows it, within the caps.
  const rendered = async (pageUrl: string, html: string): Promise<string> => {
    if (!opts.render || renders >= MAX_RENDERS_PER_SITE || remaining() < 3000) return html;
    if (!looksClientRendered(html).clientRendered) return html;
    renders++;
    try {
      const r = await opts.render(pageUrl);
      if (r?.html && sameSite(new URL(r.url), new URL(pageUrl))) return r.html;
    } catch {
      // No browser, a timeout or a crash: the plain page it is.
    }
    return html;
  };

  const kept: { url: string; html: string }[] = [];
  // github.com links (profiles and repositories), for finding their GitHub account later.
  const githubLinks = new Set<string>();
  let absorbed = 0;
  const absorb = (pageUrl: string, html: string, headers: Record<string, string>) => {
    absorbed++;
    if (opts.keepPages && kept.length < 6) {
      const kind = pageKind(new URL(pageUrl).pathname);
      if (pageUrl === homeUrl.href || kind === "team" || kind === "about" || kind === "impressum") kept.push({ url: pageUrl, html: html.slice(0, 600_000) });
    }
    const page = extractPage(html, pageUrl, pageCountry ?? country);
    for (const l of page.links) if (githubLinks.size < 20 && /^https?:\/\/(www\.)?github\.com\/[^/?#]+/i.test(l.href)) githubLinks.add(l.href);
    pageCountry ??= page.country;
    if (!facts.title && page.title) facts.title = page.title;
    if (!facts.description && page.description) facts.description = page.description;
    if (!facts.address && page.address) facts.address = page.address;
    for (const address of page.emails) {
      if (!emails.has(address)) emails.set(address, { address, kind: classifyEmail(address), foundOn: pageUrl });
    }
    for (const number of page.phones) if (!phones.has(number)) phones.set(number, { number, foundOn: pageUrl });
    for (const s of page.socials) if (!socials.has(s.url.toLowerCase())) socials.set(s.url.toLowerCase(), s);
    for (const p of page.people) {
      const key = p.name.toLowerCase();
      const prev = people.get(key);
      people.set(
        key,
        prev
          ? { name: prev.name, role: prev.role ?? p.role, foundOn: prev.foundOn, email: prev.email ?? p.email, linkedin: prev.linkedin ?? p.linkedin }
          : { name: p.name, role: p.role, foundOn: pageUrl, email: p.email, linkedin: p.linkedin },
      );
    }
    const stack = opts.detectStack ? opts.detectStack(html, headers) : { tech: detectTech(html, headers) };
    for (const t of stack.tech) if (!tech.has(t.name)) tech.set(t.name, t);
    for (const t of stack.tools ?? []) if (!tools.has(t.name.toLowerCase())) tools.set(t.name.toLowerCase(), t);
    if (!jobPostings) {
      const jobs = parseJobPostingsJsonLd(html);
      if (jobs) jobPostings = { url: pageUrl, jobs };
    }
    for (const b of detectAtsBoards(html)) if (!boards.has(`${b.provider}:${b.token.toLowerCase()}`)) boards.set(`${b.provider}:${b.token.toLowerCase()}`, b);
    return page.links;
  };

  const homeHtml = await rendered(homeUrl.href, home.body);
  const homeLinks = absorb(homeUrl.href, homeHtml, home.headers);
  facts.feeds = feedLinksFromHtml(homeHtml, homeUrl.href);

  // Pick the next pages: linked likely pages first, then the standard guesses.
  const visited = new Set<string>([pageKey(homeUrl)]);
  const queue: URL[] = [];
  const queued = new Set<string>();
  const enqueue = (u: URL) => {
    u.hash = "";
    const k = pageKey(u);
    if (visited.has(k) || queued.has(k)) return;
    queued.add(k);
    queue.push(u);
  };
  const sameSiteLinks = (links: PageLink[]) =>
    links
      .map((l) => {
        try {
          return { url: new URL(l.href), text: l.text };
        } catch {
          return null;
        }
      })
      .filter((l): l is { url: URL; text: string } => !!l && (l.url.protocol === "https:" || l.url.protocol === "http:") && sameSite(l.url, homeUrl));

  const legal: URL[] = [];
  for (const l of sameSiteLinks(homeLinks)) {
    if (!facts.contactPage && (CONTACT_LINK.test(l.url.pathname) || /^\s*contact/i.test(l.text))) facts.contactPage = `${l.url.origin}${l.url.pathname}`;
    if (isLikelyPath(l.url.pathname) || LIKELY_TEXT.test(l.text)) enqueue(new URL(`${homeUrl.origin}${l.url.pathname}`));
    else if (isLegalPath(l.url.pathname)) legal.push(new URL(`${homeUrl.origin}${l.url.pathname}`));
  }
  const watch = watchPagesFromLinks(homeLinks, homeUrl);
  facts.pricingPage = watch.pricing;
  facts.careersPage = watch.careers;
  facts.teamPage = watch.team;
  facts.aboutPage = watch.about;
  // The careers page, when the homepage doesn't link a job board itself: that's where one usually is.
  if (watch.careers && !boards.size) enqueue(new URL(watch.careers));
  // Guess the standard paths only for page kinds the homepage doesn't already link to,
  // and only when the sitemap doesn't say what exists.
  const linkedKinds = new Set(queue.map((u) => pageKind(u.pathname)));
  const listed = maxPages > 1 ? await sitemapPages(homeUrl, opts.fetch, Math.min(timeout(), 5_000)) : [];
  for (const u of listed) {
    if (isLikelyPath(u.pathname)) enqueue(u);
    else if (isLegalPath(u.pathname)) legal.push(u);
  }
  if (!listed.length) for (const p of LIKELY_PATHS) if (!linkedKinds.has(pageKind(p))) enqueue(new URL(p, homeUrl.origin));
  // Legal and help pages last: they often list the company's email or the owner's name.
  for (const u of legal.slice(0, 3)) enqueue(u);

  let fetched = 1;
  while (queue.length && fetched < maxPages && remaining() > 500) {
    const next = queue.shift()!;
    visited.add(pageKey(next));
    if (!robots.isAllowed(next.href)) continue;
    if (robots.crawlDelayMs) await new Promise((r) => setTimeout(r, Math.min(robots.crawlDelayMs, remaining())));
    fetched++;
    try {
      opts.onPage?.({ url: next.href, pages: fetched, maxPages });
    } catch {
      // A progress callback must never break the reader.
    }
    let res;
    try {
      res = await safeFetch(next.href, { fetch: opts.fetch, timeoutMs: timeout(), maxBytes: MAX_PAGE_BYTES });
    } catch {
      continue; // blocked redirect, timeout or network error: skip the page
    }
    const finalUrl = new URL(res.url);
    if (res.status >= 400 || !sameSite(finalUrl, homeUrl) || !isHtml(res.headers, res.body)) continue;
    if (finalUrl.href !== next.href) {
      if (!robots.isAllowed(finalUrl.href) || visited.has(pageKey(finalUrl))) continue;
      visited.add(pageKey(finalUrl));
    }
    if (!facts.contactPage && CONTACT_LINK.test(finalUrl.pathname)) facts.contactPage = `${finalUrl.origin}${finalUrl.pathname}`;
    const links = absorb(finalUrl.href, await rendered(finalUrl.href, res.body), res.headers);
    for (const l of sameSiteLinks(links)) {
      if (segments(l.url.pathname).some((s) => /^(team|our-team|the-team|meet-the-team|people|our-people|staff|leadership|founders?)$/i.test(s))) {
        enqueue(new URL(`${homeUrl.origin}${l.url.pathname}`));
      }
    }
  }

  facts.emails = [...emails.values()].sort((a, b) => Number(a.kind === "personal") - Number(b.kind === "personal"));
  facts.phones = [...phones.values()];
  facts.socials = [...socials.values()];
  facts.people = [...people.values()];
  // No team page linked from the home page: the team-like page where most people were listed.
  if (!facts.teamPage) {
    const counts = new Map<string, number>();
    for (const p of facts.people) if (segments(new URL(p.foundOn).pathname).some((s) => TEAM_SEGMENT.test(s))) counts.set(p.foundOn, (counts.get(p.foundOn) ?? 0) + 1);
    const best = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= 2) facts.teamPage = best[0];
  }
  facts.tech = [...tech.values()];
  facts.atsBoards = [...boards.values()];
  if (githubLinks.size) facts.githubLinks = [...githubLinks];
  if (opts.detectStack) facts.tools = [...tools.values()];
  if (jobPostings) facts.jobPostings = jobPostings;
  if (renders) facts.rendered = renders;
  if (opts.keepPages) facts.pages = kept;
  facts.pagesRead = absorbed;
  return facts;
}
