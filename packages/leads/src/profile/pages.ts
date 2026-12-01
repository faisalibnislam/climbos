import { extractPage, type PageLink } from "../extract";
import { BlockedUrlError, safeFetch, type FetchLike } from "../http";
import { pageText } from "../models/text";
import { isHtml, loadRobots, looksLikeBotWall, normaliseStart, sameSite } from "../website";
import type { ProfilePage, ProfilePageKind } from "./types";

// The pages a profile reads: the home page, then a few same-site pages chosen
// by their link text or path (products, services, solutions, industries,
// customers, locations, contact, about, certifications), in that order of
// preference, one per kind. Polite like the website reader: robots.txt and
// its crawl delay (at least half a second between pages), the site's own host
// only, size and time caps, ClimbosBot's user agent (http.ts).

/** Link text or path segment -> page kind, in the order the profile wants them. Several languages. */
const KIND_RULES: { kind: ProfilePageKind; re: RegExp }[] = [
  { kind: "products", re: /^(our[- ]?)?products?$|^produ(kte|its?|ctos|tti|ten|kter)$|^shop$|^catalog(ue)?$|^sortiment$|^range$/i },
  { kind: "services", re: /^(our[- ]?)?services?$|^what[- ]we[- ]do$|^leistungen$|^dienstleistungen$|^unsere[- ]leistungen$|^servic(es|ios|i|os)$|^nos[- ]services$|^diensten$|^expertise$|^practice[- ]areas$|^capabilities$|^rechtsgebiete$|^treatments?$|^behandlungen$/i },
  { kind: "solutions", re: /^(our[- ]?)?solutions?$|^l[öo]sungen$|^solu(ciones|zioni|tions)$|^oplossingen$|^platform$|^features$/i },
  { kind: "industries", re: /^(industries|sectors|markets|who[- ]we[- ]serve|branchen|secteurs|sectores|settori|branches|industrie[ën]n?)$/i },
  { kind: "customers", re: /^(customers|clients|case[- ]studies|references|referenzen|kunden|r[ée]f[ée]rences|clientes|klanten|casos[- ]de[- ][ée]xito|our[- ]work|portfolio|projects|projekte|projets)$/i },
  { kind: "locations", re: /^(locations?|offices?|our[- ]offices|where[- ]we[- ]are|standorte?|implantations|agences|sedi|oficinas|vestigingen|kontor|stores?|find[- ]a[- ]store|branches[- ]locator)$/i },
  { kind: "contact", re: /^(contact([- ]us)?|kontakt|get[- ]in[- ]touch|nous[- ]contacter|contacto|contatti|contacteer[- ]ons|impressum|imprint)$/i },
  { kind: "about", re: /^(about([- ]us)?|who[- ]we[- ]are|our[- ]story|company|über[- ]uns|ueber[- ]uns|unternehmen|qui[- ]sommes[- ]nous|[àa][- ]propos|sobre[- ]nosotros|chi[- ]siamo|over[- ]ons|om[- ]oss)$/i },
  { kind: "certifications", re: /^(certifications?|accreditations?|quality|qualit[äa]t|zertifi(kate|zierungen)|certificats?|certificaciones|compliance|trust|security)$/i },
];

const ORDER: ProfilePageKind[] = KIND_RULES.map((r) => r.kind);

const lastSegment = (path: string) => (path.split("/").filter(Boolean).pop() ?? "").replace(/\.(html?|php|aspx?)$/i, "");

/** The kind a link points at, by its text first, then its path's last segment; null when it's none of them. */
export function linkKind(l: { href: string; text: string }): ProfilePageKind | null {
  const text = l.text.replace(/\s+/g, " ").trim().replace(/[›»→>]+$/, "").trim();
  let path = "";
  try {
    path = lastSegment(new URL(l.href).pathname);
  } catch {
    return null;
  }
  for (const r of KIND_RULES) if (text.length <= 40 && r.re.test(text)) return r.kind;
  for (const r of KIND_RULES) if (r.re.test(path.replace(/_/g, "-"))) return r.kind;
  return null;
}

/** Up to `max` same-site pages to read for a profile, one per kind, in the profile's order of preference. */
export function pickProfileLinks(links: readonly PageLink[], home: URL, max = 4, skip: ReadonlySet<string> = new Set()): { url: string; kind: ProfilePageKind }[] {
  const byKind = new Map<ProfilePageKind, string>();
  const homeKey = `${home.hostname.replace(/^www\./, "")}${home.pathname.replace(/\/+$/, "")}`;
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l.href, home);
    } catch {
      continue;
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !sameSite(u, home)) continue;
    const key = `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
    if (key === homeKey || u.pathname === "/" || skip.has(key)) continue;
    const kind = linkKind({ href: u.href, text: l.text });
    if (kind && !byKind.has(kind)) byKind.set(kind, `${home.origin}${u.pathname}`);
  }
  const picked = ORDER.filter((k) => byKind.has(k)).map((kind) => ({ url: byKind.get(kind)!, kind }));
  // Distinct URLs only.
  const seen = new Set<string>();
  return picked.filter((p) => (seen.has(p.url) ? false : (seen.add(p.url), true))).slice(0, max);
}

const attr = (html: string, re: RegExp) => html.match(re)?.[1]?.trim() ?? null;

/** A page as the profile steps read it (no network). */
export function profilePage(url: string, html: string, kind: ProfilePageKind): ProfilePage & { links: PageLink[] } {
  const t = pageText(html);
  const foot = [...html.matchAll(/<footer\b[^>]*>([\s\S]*?)<\/footer>/gi)].map((m) => m[1]!).join("<br>");
  const footer = foot ? pageText(`<div>${foot.slice(0, 200_000)}</div>`).lines.slice(0, 200) : [];
  const facts = extractPage(html, url, null);
  const head = html.slice(0, 200_000);
  const lang = attr(head, /<html\b[^>]*\blang\s*=\s*["']?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?)/i);
  const hreflang = [...head.matchAll(/<link\b[^>]*\bhreflang\s*=\s*["']?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?|x-default)/gi)].map((m) => m[1]!);
  return {
    url,
    kind,
    lines: t.lines.slice(0, 1500),
    headings: t.headings.slice(0, 300),
    footer,
    title: facts.title,
    description: facts.description,
    lang,
    hreflang: [...new Set(hreflang)],
    address: facts.address,
    links: facts.links,
  };
}

export type ReadPagesOptions = {
  fetch?: FetchLike;
  /** Extra pages after the home page (default 4, at most 6). */
  maxExtra?: number;
  timeBudgetMs?: number;
  signal?: AbortSignal;
  onPage?: (info: { url: string; done: number; total: number }) => void;
  /** Smallest gap between two pages on the site (default 500 ms; robots.txt's crawl delay wins when longer). */
  minGapMs?: number;
};

export type ReadPages = { pages: ProfilePage[]; url: string; unreachable?: "down" | "blocked" | "robots" };

/** Reads the home page and the profile pages it links, politely. */
export async function readProfilePages(website: string, opts: ReadPagesOptions = {}): Promise<ReadPages> {
  const start = new URL(normaliseStart(website));
  const deadline = Date.now() + (opts.timeBudgetMs ?? 25_000);
  const timeout = () => Math.max(1, Math.min(8_000, deadline - Date.now()));
  const robots = await loadRobots(start.origin, opts.fetch, timeout());
  if (!robots.isAllowed(start.href)) return { pages: [], url: start.href, unreachable: robots.unavailable ?? "robots" };
  let home;
  try {
    home = await safeFetch(start.href, { fetch: opts.fetch, timeoutMs: timeout(), maxBytes: 1_500_000 });
  } catch (e) {
    if (e instanceof BlockedUrlError) throw e;
    return { pages: [], url: start.href, unreachable: "down" };
  }
  const homeUrl = new URL(home.url);
  if (!sameSite(homeUrl, start) || home.status >= 400 || !isHtml(home.headers, home.body) || looksLikeBotWall(home.status, home.body)) {
    return { pages: [], url: homeUrl.href, unreachable: home.status >= 500 ? "down" : "blocked" };
  }
  const first = profilePage(homeUrl.href, home.body, "home");
  const pages: ProfilePage[] = [stripLinks(first)];
  const picks = pickProfileLinks(first.links, homeUrl, Math.max(0, Math.min(6, opts.maxExtra ?? 4)));
  const gap = Math.max(opts.minGapMs ?? 500, robots.crawlDelayMs);
  let done = 0;
  for (const p of picks) {
    if (opts.signal?.aborted || deadline - Date.now() < 1000) break;
    if (!robots.isAllowed(p.url)) continue;
    await new Promise((r) => setTimeout(r, Math.min(gap, Math.max(0, deadline - Date.now()))));
    try {
      opts.onPage?.({ url: p.url, done: ++done, total: picks.length });
    } catch {
      // progress must never break the reader
    }
    try {
      const res = await safeFetch(p.url, { fetch: opts.fetch, timeoutMs: timeout(), maxBytes: 1_500_000 });
      const final = new URL(res.url);
      if (res.status >= 400 || !sameSite(final, homeUrl) || !isHtml(res.headers, res.body) || !robots.isAllowed(final.href)) continue;
      pages.push(stripLinks(profilePage(final.href, res.body, p.kind)));
    } catch {
      // a page that fails is skipped
    }
  }
  return { pages, url: homeUrl.href };
}

function stripLinks(p: ProfilePage & { links?: PageLink[] }): ProfilePage {
  const { links: _links, ...rest } = p;
  return rest;
}
