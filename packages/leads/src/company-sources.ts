// The free public sources around a company, run together: DNS records
// (dns-tools.ts), its blog and press feeds (feeds.ts), the Wayback Machine's
// history of its team, about, careers and pricing pages (wayback.ts) and new
// subdomains in certificate logs (crtsh.ts); and (batch 2) government
// contracts and grants (gov-awards.ts), the company's public GitHub
// (github-org.ts) and Hacker News (hackernews.ts).
//
// Enrichment runs them alongside the people search (enrichCompanyPeople), with
// what it already read from the site (the feeds and pages it links); the
// weekly intent watch runs each as a detector with readSitePages() instead.
// Both keep each source's state in public.company_intent_checks (what it saw
// last time), so a change is a signal once, whichever job sees it first.
// Every source records itself in the log, with its own time limit; one that
// fails leaves its state alone so it's tried again next time.

import { describeCrtSh, crtShSignals, crtShState, readCrtSh, type CrtShDeps, type CrtShState } from "./crtsh";
import { describeGov, govNames, govSignals, govState, readGovAwards, type GovState } from "./gov-awards";
import { describeGitHub, githubSignals, githubState, githubTech, readGitHub, type GitHubState } from "./github-org";
import { describeHackerNews, hackerNewsSignals, hackerNewsState, readHackerNews, type HnState } from "./hackernews";
import { describeDnsTools, dnsToolSignals, readDnsTools, type DnsResolver, type DnsTool } from "./dns-tools";
import { extractPage } from "./extract";
import { describeFeeds, discoverFeeds, feedLinksFromHtml, feedSignals, feedState, type FeedState } from "./feeds";
import { safeFetch, BlockedUrlError, type FetchLike } from "./http";
import type { SignalDraft } from "./hiring";
import { bareDomain, cachedLookup, DAY_MS, withTimeout, type SourceCache } from "./source-cache";
import type { Tech } from "./types";
import type { StepLog } from "./waterfall";
import { describeHistories, readWayback, waybackSignals, waybackState, type WatchedPage, type WaybackState } from "./wayback";
import { isHtml, loadRobots, sameSite, watchPagesFromLinks } from "./website";
import { teamExecs, type TeamExec } from "./intel-sources/leadership";

export const SOURCE_IDS = ["dns", "feeds", "wayback", "crtsh", "gov_contracts", "github", "hackernews"] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

/** The per-source switches (platform settings, default on). Phones are checked locally, in the same set. */
export type SourceFlags = Record<SourceId | "phones", boolean>;
export const ALL_SOURCES_ON: SourceFlags = { dns: true, phones: true, feeds: true, wayback: true, crtsh: true, gov_contracts: true, github: true, hackernews: true };

/** The platform setting that turns each source on or off. */
export const SOURCE_SETTING: Record<keyof SourceFlags, string> = {
  dns: "source_dns_records",
  phones: "source_phone_numbers",
  feeds: "source_rss_feeds",
  wayback: "source_wayback_machine",
  crtsh: "source_certificate_logs",
  gov_contracts: "source_government_contracts",
  github: "source_github",
  hackernews: "source_hacker_news",
};

/** What each source saw last time (company_intent_checks.state); absent means never checked. */
export type SourceStates = Partial<Record<SourceId, Record<string, unknown>>>;

/** What a company's site says about where to look: its domain, home page and the pages and feeds it links. */
export type SiteInfo = {
  domain: string;
  homeUrl: string | null;
  homeHtml?: string | null;
  feeds?: string[];
  pages: Partial<Record<WatchedPage, string | null>>;
  /** People listed on the team page today (for "team page grew"). */
  teamPeopleNow?: number | null;
  /** Executives on the team page today, names hashed (leadership changes; intel-sources/leadership.ts). Undefined when the page wasn't read. */
  teamExecs?: TeamExec[];
  /** robots.txt's answer for the company's own site. */
  isAllowed?: (url: string) => boolean;
  /** github.com links on their site (profiles and repositories), for finding their GitHub account. */
  githubLinks?: string[];
  /** The company itself, for the sources that search by name (government awards, Hacker News). */
  company?: { name: string | null; legalName?: string | null; country?: string | null };
};

export type SourceDeps = {
  cache?: SourceCache | null;
  fetch?: FetchLike;
  resolver?: DnsResolver;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Waits between requests to the archive and to crt.sh. */
  pace?: Partial<Record<SourceId, () => Promise<void>>>;
  crtshRetries?: number;
};

export type SourceRun = { signals: SignalDraft[]; state: Record<string, unknown>; log: StepLog; dnsTools?: DnsTool[]; dnsRecords?: number; githubTech?: Tech[] };

const ok = (source: SourceId, ms: number, fields: string[], note: string, signals: number): StepLog => ({
  source,
  ok: true,
  fields: signals ? [...fields, "signals"] : fields,
  confidence: null,
  costCredits: 0,
  ms,
  note: signals ? `${note} ${signals} new signal${signals === 1 ? "" : "s"}.` : note,
});

export async function runDnsSource(site: SiteInfo, prev: Record<string, unknown> | undefined, deps: SourceDeps = {}): Promise<SourceRun> {
  const t0 = (deps.now ?? Date.now)();
  await deps.pace?.dns?.();
  const reading = await readDnsTools(site.domain, { resolver: deps.resolver, cache: deps.cache });
  const at = new Date((deps.now ?? Date.now)()).toISOString();
  const before = Array.isArray(prev?.tools) ? (prev!.tools as unknown[]).filter((x): x is string => typeof x === "string") : null;
  const signals = dnsToolSignals(before, reading, { at, domain: reading.domain });
  return {
    signals,
    // A reading with no records keeps the last set (a lookup that came back empty isn't news).
    state: { tools: reading.records > 0 || !before ? reading.tools.map((t) => t.name) : before, at, ...(reading.hosts?.length ? { hosts: reading.hosts } : {}) },
    dnsTools: reading.tools,
    dnsRecords: reading.records,
    log: ok("dns", (deps.now ?? Date.now)() - t0, reading.tools.length ? ["tech"] : [], describeDnsTools(reading.tools), signals.length),
  };
}

export async function runFeedsSource(site: SiteInfo, prev: Record<string, unknown> | undefined, deps: SourceDeps = {}): Promise<SourceRun> {
  const t0 = (deps.now ?? Date.now)();
  const known = Array.isArray(prev?.feeds) ? (prev!.feeds as unknown[]).filter((x): x is string => typeof x === "string") : [];
  // A site with no feed is looked at again after a month, not every week.
  const recentlyNone = prev && !known.length && typeof prev.at === "string" && (deps.now ?? Date.now)() - Date.parse(prev.at) < 30 * DAY_MS;
  if (!site.homeUrl || recentlyNone) {
    return { signals: [], state: prev ?? { feeds: [], latest: null, recent: [], at: new Date((deps.now ?? Date.now)()).toISOString() }, log: ok("feeds", 0, [], "No blog or press feed found on their site.", 0) };
  }
  await deps.pace?.feeds?.();
  const linked = [...known, ...(site.feeds ?? [])];
  // Common paths are only tried where robots.txt allows (read here when the caller hasn't).
  let isAllowed = site.isAllowed;
  if (!isAllowed && !linked.length && !(site.homeHtml && feedLinksFromHtml(site.homeHtml, site.homeUrl).length)) {
    isAllowed = (await loadRobots(new URL(site.homeUrl).origin, deps.fetch, 5_000)).isAllowed;
  }
  const feeds = await discoverFeeds({ url: site.homeUrl, html: site.homeHtml ?? null, linked }, { fetch: deps.fetch, cache: deps.cache, isAllowed });
  const now = (deps.now ?? Date.now)();
  const signals = feedSignals(feeds, prev ? { latest: typeof prev.latest === "string" ? prev.latest : null } : null, { now });
  const state: FeedState = feedState(feeds, new Date(now).toISOString());
  return { signals, state, log: ok("feeds", now - t0, [], describeFeeds(feeds), signals.length) };
}

export async function runWaybackSource(site: SiteInfo, prev: Record<string, unknown> | undefined, deps: SourceDeps = {}): Promise<SourceRun> {
  const t0 = (deps.now ?? Date.now)();
  const { histories, team } = await readWayback(site.pages, {
    fetch: deps.fetch,
    cache: deps.cache,
    pace: deps.pace?.wayback,
    now: deps.now,
    teamPeopleNow: site.teamPeopleNow ?? null,
    prev: prev && typeof prev.pages === "object" ? (prev as Partial<WaybackState>) : null,
  });
  const now = (deps.now ?? Date.now)();
  const signals = waybackSignals(histories, { now, team });
  return {
    signals,
    state: waybackState(histories, team, new Date(now).toISOString()),
    log: ok("wayback", now - t0, [], describeHistories(histories), signals.length),
  };
}

export async function runCrtShSource(site: SiteInfo, prev: Record<string, unknown> | undefined, deps: SourceDeps = {}): Promise<SourceRun> {
  const t0 = (deps.now ?? Date.now)();
  const opts: CrtShDeps = { fetch: deps.fetch, cache: deps.cache, pace: deps.pace?.crtsh, ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(deps.crtshRetries !== undefined ? { retries: deps.crtshRetries } : {}) };
  const names = await readCrtSh(site.domain, opts);
  const now = (deps.now ?? Date.now)();
  const before: CrtShState | null = Array.isArray(prev?.names) ? { names: (prev!.names as unknown[]).filter((x): x is string => typeof x === "string"), at: String(prev!.at ?? "") } : null;
  const signals = crtShSignals(names, before, { domain: site.domain, now });
  const fresh = before ? names.filter((n) => !before.names.includes(n.name)).length : 0;
  return { signals, state: crtShState(names, before, new Date(now).toISOString()), log: ok("crtsh", now - t0, [], describeCrtSh(names, fresh), signals.length) };
}

export async function runGovSource(site: SiteInfo, prev: Record<string, unknown> | undefined, deps: SourceDeps = {}): Promise<SourceRun> {
  const t0 = (deps.now ?? Date.now)();
  const company = { name: site.company?.name ?? null, legalName: site.company?.legalName ?? null, country: site.company?.country ?? null, domain: site.domain };
  const before = prev && Array.isArray(prev.awards) ? (prev as unknown as GovState) : null;
  const { awards, us, checked } = await readGovAwards(company, before, { fetch: deps.fetch, cache: deps.cache, pace: deps.pace?.gov_contracts, now: deps.now });
  const now = (deps.now ?? Date.now)();
  const signals = govSignals(awards, before, { now });
  return {
    signals,
    state: govState(awards, before, us ?? before?.us ?? null, new Date(now).toISOString()),
    log: ok("gov_contracts", now - t0, [], describeGov(awards, checked, us ?? null), signals.length),
  };
}

export async function runGitHubSource(site: SiteInfo, prev: Record<string, unknown> | undefined, deps: SourceDeps = {}): Promise<SourceRun> {
  const t0 = (deps.now ?? Date.now)();
  const links = site.githubLinks ?? [];
  const reading = links.length ? await readGitHub(links, { domain: site.domain, name: site.company?.name ?? null }, { fetch: deps.fetch, cache: deps.cache, pace: deps.pace?.github, now: deps.now }) : null;
  const now = (deps.now ?? Date.now)();
  const before = prev && "login" in prev ? (prev as unknown as GitHubState) : null;
  const signals = reading ? githubSignals(reading, before, { now }) : [];
  return {
    signals,
    state: githubState(reading, before, new Date(now).toISOString()),
    ...(reading ? { githubTech: githubTech(reading) } : {}),
    log: ok("github", now - t0, reading?.languages.length ? ["tech"] : [], describeGitHub(reading, links.length > 0), signals.length),
  };
}

export async function runHackerNewsSource(site: SiteInfo, prev: Record<string, unknown> | undefined, deps: SourceDeps = {}): Promise<SourceRun> {
  const t0 = (deps.now ?? Date.now)();
  const names = govNames({ name: site.company?.name ?? null, legalName: site.company?.legalName ?? null });
  const reading = await readHackerNews({ domain: site.domain, names }, { fetch: deps.fetch, cache: deps.cache, pace: deps.pace?.hackernews, now: deps.now });
  const now = (deps.now ?? Date.now)();
  const before = prev && Array.isArray(prev.seen) ? (prev as unknown as HnState) : null;
  const signals = hackerNewsSignals(reading, before, { now });
  return { signals, state: hackerNewsState(reading, before, new Date(now).toISOString()), log: ok("hackernews", now - t0, [], describeHackerNews(reading), signals.length) };
}

export const RUNNERS: Record<SourceId, (site: SiteInfo, prev: Record<string, unknown> | undefined, deps?: SourceDeps) => Promise<SourceRun>> = {
  dns: runDnsSource,
  feeds: runFeedsSource,
  wayback: runWaybackSource,
  crtsh: runCrtShSource,
  gov_contracts: runGovSource,
  github: runGitHubSource,
  hackernews: runHackerNewsSource,
};

/** Time each source may take inside an enrichment (it runs alongside the people search, so it rarely adds a wait). */
export const ENRICH_SOURCE_LIMIT_MS: Record<SourceId, number> = { dns: 10_000, feeds: 25_000, wayback: 45_000, crtsh: 60_000, gov_contracts: 45_000, github: 30_000, hackernews: 25_000 };

export type SourcesOutcome = {
  log: StepLog[];
  signals: SignalDraft[];
  /** New state per source that ran (failed ones are left out, so their last state stays). */
  states: SourceStates;
  /** The DNS reading's tools (null when DNS wasn't read). */
  dnsTools: DnsTool[] | null;
  /** The languages on their GitHub as tech (null when GitHub wasn't read or no account was found). */
  githubTech?: Tech[] | null;
};

/** Runs the switched-on sources side by side, each within its time limit. Never throws. */
export async function runCompanySources(
  site: SiteInfo,
  opts: { enabled: Partial<SourceFlags>; prev: SourceStates; deps?: SourceDeps; limits?: Partial<Record<SourceId, number>> },
): Promise<SourcesOutcome> {
  const now = opts.deps?.now ?? Date.now;
  const out: SourcesOutcome = { log: [], signals: [], states: {}, dnsTools: null };
  const ids = SOURCE_IDS.filter((id) => opts.enabled[id] !== false && applies(id, site));
  const runs = await Promise.all(
    ids.map(async (id) => {
      const t0 = now();
      try {
        const r = await withTimeout(RUNNERS[id](site, opts.prev[id], opts.deps), opts.limits?.[id] ?? ENRICH_SOURCE_LIMIT_MS[id], `${LABEL[id]} took too long; tried again next time.`);
        return { id, r };
      } catch (e) {
        return { id, error: { source: id, ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - t0, error: e instanceof Error ? e.message.slice(0, 300) : "Failed" } satisfies StepLog };
      }
    }),
  );
  for (const x of runs) {
    if ("error" in x) {
      out.log.push(x.error!);
      continue;
    }
    out.log.push(x.r.log);
    out.signals.push(...x.r.signals);
    out.states[x.id] = x.r.state;
    if (x.id === "dns") out.dnsTools = x.r.dnsTools ?? [];
    if (x.id === "github") out.githubTech = x.r.githubTech ?? null;
  }
  return out;
}

/** Whether a source has what it needs: pages to look up, a home page, links to GitHub, a name to search. */
export function applies(id: SourceId, site: SiteInfo): boolean {
  switch (id) {
    case "wayback":
      return Object.values(site.pages).some(Boolean);
    case "feeds":
      return !!site.homeUrl;
    case "github":
      return !!site.githubLinks?.length;
    case "gov_contracts":
      return govNames({ name: site.company?.name ?? null, legalName: site.company?.legalName ?? null }).length > 0;
    default:
      return true;
  }
}

const LABEL: Record<SourceId, string> = {
  dns: "The DNS lookup",
  feeds: "Reading their feeds",
  wayback: "The Wayback Machine",
  crtsh: "crt.sh",
  gov_contracts: "The government awards search",
  github: "GitHub",
  hackernews: "Hacker News search",
};

/**
 * For the weekly watch (no enrichment at hand): the company's home page, the
 * team, about, careers and pricing pages it links, its feed links and how many
 * people its team page lists today, within robots.txt. Cached a week, so the
 * feed and Wayback detectors read the site once between them.
 */
export async function readSitePages(website: string, deps: { fetch?: FetchLike; cache?: SourceCache | null; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<SiteInfo> {
  const domain = bareDomain(website);
  if (!domain) throw new Error("No website to read.");
  const timeoutMs = deps.timeoutMs ?? 10_000;
  // v3: the team page's executives too (hashed names and roles).
  const { value } = await cachedLookup(deps.cache, `site:v3:${domain}`, 7 * DAY_MS, async () => {
    const start = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    let robots = await loadRobots(start.origin, deps.fetch, timeoutMs);
    const empty = { homeUrl: null as string | null, homeHtml: null as string | null, feeds: [] as string[], pages: {} as SiteInfo["pages"], teamPeopleNow: null as number | null, teamExecs: null as TeamExec[] | null, disallowed: [] as string[], github: [] as string[] };
    if (!robots.isAllowed(start.href)) return empty;
    let home;
    try {
      home = await safeFetch(start.href, { fetch: deps.fetch, timeoutMs, maxBytes: 1_500_000 });
    } catch (e) {
      if (e instanceof BlockedUrlError) throw e;
      return empty;
    }
    const homeUrl = new URL(home.url);
    if (!sameSite(homeUrl, start) || home.status >= 400 || !isHtml(home.headers, home.body)) return empty;
    if (homeUrl.origin !== start.origin) robots = await loadRobots(homeUrl.origin, deps.fetch, timeoutMs);
    const page = extractPage(home.body, homeUrl.href, null);
    const w = watchPagesFromLinks(page.links, homeUrl);
    const pages: SiteInfo["pages"] = { pricing: w.pricing, careers: w.careers, team: w.team, about: w.about };
    let teamPeopleNow: number | null = null;
    let execs: TeamExec[] | null = null;
    if (w.team && robots.isAllowed(w.team)) {
      await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(Math.max(1_000, robots.crawlDelayMs));
      try {
        const t = await safeFetch(w.team, { fetch: deps.fetch, timeoutMs, maxBytes: 1_500_000 });
        if (t.status < 400 && isHtml(t.headers, t.body)) {
          const people = extractPage(t.body, t.url, null).people;
          teamPeopleNow = people.length;
          execs = teamExecs(people, domain);
        }
      } catch {
        // The team page didn't answer: no growth comparison this time.
      }
    }
    // Common feed paths robots.txt disallows, remembered so the cached answer can still say no.
    const disallowed = ["/feed", "/rss.xml", "/feed.xml", "/blog/feed", "/atom.xml"].filter((p) => !robots.isAllowed(`${homeUrl.origin}${p}`));
    // Only the head of the home page is kept: enough for its feed links.
    return { homeUrl: homeUrl.href, homeHtml: home.body.slice(0, 20_000), feeds: feedLinksFromHtml(home.body, homeUrl.href), pages, teamPeopleNow, teamExecs: execs, disallowed, github: githubLinksIn(page.links) };
  });
  const origin = value.homeUrl ? new URL(value.homeUrl).origin : null;
  return {
    domain,
    homeUrl: value.homeUrl,
    homeHtml: value.homeHtml,
    feeds: value.feeds,
    pages: value.pages,
    teamPeopleNow: value.teamPeopleNow,
    ...(value.teamExecs ? { teamExecs: value.teamExecs } : {}),
    githubLinks: value.github ?? [],
    isAllowed: (url) => !origin || !url.startsWith(origin) || !value.disallowed.some((p) => url === `${origin}${p}`),
  };
}

/** The site info enrichment already has: what the website reader found. */
export function siteInfoFromFacts(
  facts: { url: string; feeds?: string[]; teamPage?: string | null; aboutPage?: string | null; careersPage?: string | null; pricingPage?: string | null; githubLinks?: string[]; people: { foundOn: string }[] },
  domain: string,
  company?: SiteInfo["company"],
): SiteInfo {
  const team = facts.teamPage ?? null;
  const key = (u: string) => u.replace(/[?#].*$/, "").replace(/\/$/, "").toLowerCase();
  return {
    domain,
    homeUrl: facts.url,
    feeds: facts.feeds ?? [],
    pages: { team, about: facts.aboutPage ?? null, careers: facts.careersPage ?? null, pricing: facts.pricingPage ?? null },
    teamPeopleNow: team ? facts.people.filter((p) => key(p.foundOn) === key(team)).length || null : null,
    githubLinks: facts.githubLinks ?? [],
    ...(company ? { company } : {}),
  };
}

/** github.com links among a page's links (at most 20). */
export function githubLinksIn(links: readonly { href: string }[]): string[] {
  const out: string[] = [];
  for (const l of links) {
    if (/^https?:\/\/(www\.)?github\.com\/[^/?#]+/i.test(l.href) && !out.includes(l.href)) out.push(l.href);
    if (out.length >= 20) break;
  }
  return out;
}
