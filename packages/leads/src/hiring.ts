// Hiring signals from a company's public job board.
//
// The website reader spots links (and embeds) to an applicant tracking
// system's hosted board: Greenhouse, Lever, Ashby, Workable, SmartRecruiters,
// Recruitee, Personio or Teamtailor. Each of these publishes the open roles of
// a board through a public, unauthenticated feed meant for careers pages
// (JSON, Personio's XML feed, Teamtailor's RSS feed), which is what we read
// here (no scraping). For the four newer providers the feed host's
// robots.txt is checked first and obeyed: SmartRecruiters' API host
// disallows general crawlers, so its boards are recognised but not read. The
// summary keeps counts, top departments and locations and a few titles.
//
// Added 2026-11-30: Workday (the "cxs" JSON its career sites call), BambooHR
// (/careers/list), Breezy (/json) and Pinpoint (/postings.json, documented at
// https://developers.pinpointhq.com/docs/jobs-json-endpoint), each only where
// the host's robots.txt allows the feed. Rippling, JazzHR and Homerun publish
// no documented feed, so their hosted board pages are read for schema.org
// JobPosting data instead, like any company's own careers page ("website").
// Indeed and LinkedIn Jobs are never read (their terms forbid it); they aren't
// recognised as boards at all.

import robotsParser from "robots-parser";
import { BOT_TOKEN, safeFetch, type FetchLike } from "./http";
import type { SignalKind } from "./intent/kinds";
import type { TermMatch } from "./intent/terms";

export type AtsProvider =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "workable"
  | "smartrecruiters"
  | "recruitee"
  | "personio"
  | "teamtailor"
  | "workday"
  | "bamboohr"
  | "breezy"
  | "pinpoint"
  | "rippling"
  | "jazzhr"
  | "homerun"
  /** schema.org JobPosting data on the company's own careers page. */
  | "website";

export type AtsBoard = { provider: AtsProvider; token: string; url: string; region?: "eu"; tld?: "de" | "com" };

export type HiringSummary = {
  provider: AtsProvider;
  board_url: string;
  open_roles: number;
  /** True when the board has more roles than one read returns (counts are a floor). */
  more: boolean;
  departments: { name: string; count: number }[];
  titles: string[];
  locations: { name: string; count: number }[];
  /** Every distinct location of the open roles (up to 30), to spot new cities. */
  cities?: string[];
  checked_at: string;
};

/** One open role. `text` is a short plain-text excerpt of the description, when the feed has one (never stored). */
export type Job = { title: string; department: string | null; location: string | null; text?: string | null; /** The post's own page, when the feed gives one (feat/ai-profiles cites it). */ url?: string | null };

export const PROVIDER_LABEL: Record<AtsProvider, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workable: "Workable",
  smartrecruiters: "SmartRecruiters",
  recruitee: "Recruitee",
  personio: "Personio",
  teamtailor: "Teamtailor",
  workday: "Workday",
  bamboohr: "BambooHR",
  breezy: "Breezy HR",
  pinpoint: "Pinpoint",
  rippling: "Rippling",
  jazzhr: "JazzHR",
  homerun: "Homerun",
  website: "their careers page",
};

const TOKEN = "[A-Za-z0-9][A-Za-z0-9_-]{0,79}";
const RESERVED = new Set(["embed", "api", "v0", "v1", "j", "jobs", "static", "assets", "careers", "apply", "favicon.ico", "robots.txt", "www", "app", "cdn", "help", "support", "status", "blog", "scripts", "widget"]);
const SUB = "[a-z0-9][a-z0-9-]{0,62}";

const PATTERNS: { provider: AtsProvider; re: RegExp; region?: "eu"; tld?: "de" | "com"; token?: (m: RegExpMatchArray) => string | null }[] = [
  // Embedded Greenhouse boards: .../embed/job_board?for=acme or .../embed/job_board/js?for=acme
  { provider: "greenhouse", re: new RegExp(`(?:job-)?boards(?:-api)?\\.greenhouse\\.io/embed/job_board(?:/js)?\\?(?:[^"'\\s<>]*?&)?for=(${TOKEN})`, "gi") },
  { provider: "greenhouse", re: new RegExp(`boards-api\\.greenhouse\\.io/v1/boards/(${TOKEN})`, "gi") },
  { provider: "greenhouse", re: new RegExp(`(?<![\\w.-])(?:job-)?boards\\.greenhouse\\.io/(${TOKEN})`, "gi") },
  { provider: "lever", re: new RegExp(`(?<![\\w.-])jobs\\.eu\\.lever\\.co/(${TOKEN})`, "gi"), region: "eu" },
  { provider: "lever", re: new RegExp(`(?<![\\w.-])jobs\\.lever\\.co/(${TOKEN})`, "gi") },
  { provider: "ashby", re: /(?<![\w.-])jobs\.ashbyhq\.com\/([A-Za-z0-9][A-Za-z0-9_.%-]{0,79})/gi },
  { provider: "workable", re: new RegExp(`(?<![\\w.-])apply\\.workable\\.com/(${TOKEN})`, "gi") },
  { provider: "smartrecruiters", re: new RegExp(`(?<![\\w.-])(?:jobs|careers)\\.smartrecruiters\\.com/(${TOKEN})`, "gi") },
  { provider: "recruitee", re: new RegExp(`(?<![\\w.-])(${SUB})\\.recruitee\\.com`, "gi") },
  { provider: "personio", re: new RegExp(`(?<![\\w.-])(${SUB})\\.jobs\\.personio\\.de`, "gi"), tld: "de" },
  { provider: "personio", re: new RegExp(`(?<![\\w.-])(${SUB})\\.jobs\\.personio\\.com`, "gi"), tld: "com" },
  { provider: "teamtailor", re: new RegExp(`(?<![\\w.-])(${SUB})\\.teamtailor\\.com`, "gi") },
  // Workday: https://acme.wd5.myworkdayjobs.com/en-US/External -> token "acme/wd5/External".
  {
    provider: "workday",
    re: /(?<![\w.-])([a-z0-9][a-z0-9-]{0,62})\.(wd\d{1,3})\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9][A-Za-z0-9_-]{0,79})/gi,
    token: (m) => (m[3]!.toLowerCase() === "wday" ? null : `${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}/${m[3]}`),
  },
  { provider: "bamboohr", re: new RegExp(`(?<![\\w.-])(${SUB})\\.bamboohr\\.com`, "gi") },
  { provider: "breezy", re: new RegExp(`(?<![\\w.-])(${SUB})\\.breezy\\.hr`, "gi") },
  { provider: "pinpoint", re: new RegExp(`(?<![\\w.-])(${SUB})\\.pinpointhq\\.com`, "gi") },
  { provider: "rippling", re: new RegExp(`(?<![\\w.-])ats\\.rippling\\.com/(?:[a-z]{2}-[A-Z]{2}/)?(${TOKEN})`, "gi") },
  { provider: "jazzhr", re: new RegExp(`(?<![\\w.-])(${SUB})\\.applytojob\\.com`, "gi") },
  { provider: "homerun", re: new RegExp(`(?<![\\w.-])(${SUB})\\.homerun\\.co(?![\\w-])`, "gi") },
];

/** Subdomain boards: always lower case. */
const SUBDOMAIN_PROVIDERS: ReadonlySet<AtsProvider> = new Set(["recruitee", "personio", "teamtailor", "bamboohr", "breezy", "pinpoint", "jazzhr", "homerun"]);
/** Host names that are the provider's own site, not a company's board. */
const PROVIDER_HOSTS = new Set(["www", "api", "app", "help", "support", "status", "blog", "jobs", "careers", "docs", "developers", "internal", "marketplace", "partners"]);

const boardUrl = (provider: AtsProvider, token: string, region?: "eu", tld?: "de" | "com"): string => {
  switch (provider) {
    case "greenhouse":
      return `https://job-boards.greenhouse.io/${token}`;
    case "lever":
      return `https://jobs.${region === "eu" ? "eu." : ""}lever.co/${token}`;
    case "ashby":
      return `https://jobs.ashbyhq.com/${encodeURIComponent(token)}`;
    case "workable":
      return `https://apply.workable.com/${token}/`;
    case "smartrecruiters":
      return `https://jobs.smartrecruiters.com/${token}`;
    case "recruitee":
      return `https://${token}.recruitee.com/`;
    case "personio":
      return `https://${token}.jobs.personio.${tld ?? "de"}/`;
    case "teamtailor":
      return `https://${token}.teamtailor.com/jobs`;
    case "workday": {
      const [tenant, wd, site] = token.split("/");
      return `https://${tenant}.${wd}.myworkdayjobs.com/${site}`;
    }
    case "bamboohr":
      return `https://${token}.bamboohr.com/careers`;
    case "breezy":
      return `https://${token}.breezy.hr/`;
    case "pinpoint":
      return `https://${token}.pinpointhq.com/`;
    case "rippling":
      return `https://ats.rippling.com/${token}/jobs`;
    case "jazzhr":
      return `https://${token}.applytojob.com/apply`;
    case "homerun":
      return `https://${token}.homerun.co/`;
    case "website":
      return token;
  }
};

/**
 * Job boards linked or embedded in a page's HTML (links, iframes, scripts,
 * JSON). One board per provider and token, in the order they appear.
 */
export function detectAtsBoards(html: string): AtsBoard[] {
  const text = html.replace(/\\\//g, "/").replace(/&amp;/gi, "&");
  const found: { at: number; board: AtsBoard }[] = [];
  const seen = new Set<string>();
  for (const p of PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      const custom = p.token ? p.token(m) : undefined;
      if (custom === null) continue;
      let token = custom ?? m[1]!.replace(/[.%-]+$/, "");
      if (p.provider === "ashby") {
        try {
          token = decodeURIComponent(token);
        } catch {
          continue;
        }
      }
      // Subdomain boards are lower case; path tokens keep their case.
      if (SUBDOMAIN_PROVIDERS.has(p.provider)) {
        token = token.toLowerCase();
        if (PROVIDER_HOSTS.has(token)) continue;
      }
      if (!token || RESERVED.has(token.toLowerCase())) continue;
      const key = `${p.provider}:${token.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        at: m.index ?? 0,
        board: { provider: p.provider, token, url: boardUrl(p.provider, token, p.region, p.tld), ...(p.region ? { region: p.region } : {}), ...(p.tld ? { tld: p.tld } : {}) },
      });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.board);
}

// ---------- parsers (one per provider's public API) ----------

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, 120) : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITY[e.toLowerCase()] ?? m;
  });

const withText = (text: string | null): { text?: string } => (text ? { text } : {});
/** The post's own page, when it is an http(s) link. */
const withUrl = (v: unknown): { url?: string } => (typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? { url: v.trim().slice(0, 500) } : {});

/** Plain text from a description (HTML, possibly entity-escaped), capped. */
export function plainText(v: unknown, max = 1500): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const once = decodeEntities(v);
  const text = decodeEntities(once.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

/** Greenhouse: GET /v1/boards/{token}/jobs, plus /departments to name each job's department. */
export function parseGreenhouse(jobsBody: unknown, departmentsBody?: unknown): Job[] {
  const deptOf = new Map<number, string>();
  for (const d of arr(rec(departmentsBody).departments)) {
    const name = str(rec(d).name);
    if (!name) continue;
    for (const j of arr(rec(d).jobs)) {
      const id = rec(j).id;
      if (typeof id === "number" && !deptOf.has(id)) deptOf.set(id, name);
    }
  }
  return arr(rec(jobsBody).jobs)
    .map((j): Job | null => {
      const r = rec(j);
      const title = str(r.title);
      if (!title) return null;
      const dept = typeof r.id === "number" ? (deptOf.get(r.id) ?? null) : null;
      return { title, department: dept && dept !== "No Department" ? dept : null, location: str(rec(r.location).name), ...withText(plainText(r.content)), ...withUrl(r.absolute_url) };
    })
    .filter((j): j is Job => !!j);
}

/** Lever: GET /v0/postings/{site}?mode=json (an array of postings). */
export function parseLever(body: unknown): Job[] {
  return arr(body)
    .map((p): Job | null => {
      const r = rec(p);
      const c = rec(r.categories);
      const title = str(r.text);
      return title ? { title, department: str(c.department) ?? str(c.team), location: str(c.location), ...withText(plainText(r.descriptionPlain)), ...withUrl(r.hostedUrl) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Ashby: GET /posting-api/job-board/{name}. Unlisted postings are skipped. */
export function parseAshby(body: unknown): Job[] {
  return arr(rec(body).jobs)
    .map((p): Job | null => {
      const r = rec(p);
      if (r.isListed === false) return null;
      const title = str(r.title);
      return title ? { title, department: str(r.department) ?? str(r.team), location: str(r.location), ...withText(plainText(r.descriptionPlain)), ...withUrl(r.jobUrl) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Workable: GET /api/v1/widget/accounts/{subdomain}. */
export function parseWorkable(body: unknown): Job[] {
  return arr(rec(body).jobs)
    .map((p): Job | null => {
      const r = rec(p);
      const title = str(r.title);
      const place = [str(r.city), str(r.state), str(r.country)].filter(Boolean).join(", ") || (r.telecommuting === true ? "Remote" : null);
      return title ? { title, department: str(r.department), location: place, ...withUrl(r.url ?? r.shortlink) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** SmartRecruiters Posting API: GET /v1/companies/{id}/postings (content[], totalFound). */
export function parseSmartRecruiters(body: unknown): { jobs: Job[]; total: number } {
  const b = rec(body);
  const jobs = arr(b.content)
    .map((p): Job | null => {
      const r = rec(p);
      const title = str(r.name);
      const loc = rec(r.location);
      const place = [str(loc.city), str(loc.region), str(loc.country)?.toUpperCase()].filter(Boolean).join(", ") || (loc.remote === true ? "Remote" : null);
      return title ? { title, department: str(rec(r.department).label) ?? str(rec(r.function).label), location: place } : null;
    })
    .filter((j): j is Job => !!j);
  return { jobs, total: typeof b.totalFound === "number" ? b.totalFound : jobs.length };
}

/** Recruitee Careers Site API: GET https://{company}.recruitee.com/api/offers/ (offers[]). */
export function parseRecruitee(body: unknown): Job[] {
  return arr(rec(body).offers)
    .map((p): Job | null => {
      const r = rec(p);
      if (r.status !== undefined && r.status !== "published") return null;
      const title = str(r.title) ?? str(r.sharing_title);
      const place = str(r.location) ?? ([str(r.city), str(r.country)].filter(Boolean).join(", ") || (r.remote === true ? "Remote" : null));
      return title ? { title, department: str(r.department), location: place, ...withText(plainText(r.description)), ...withUrl(r.careers_url) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** The text inside the first <tag>...</tag> of an XML fragment (CDATA and entities decoded). */
function xmlText(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return null;
  const v = decodeEntities(m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).replace(/\s+/g, " ").trim();
  return v || null;
}

const xmlBlocks = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi"))].map((m) => m[1]!);

/** Personio's public XML feed: GET https://{company}.jobs.personio.de/xml (<position> elements). */
export function parsePersonioXml(xml: string): Job[] {
  return xmlBlocks(xml, "position")
    .map((p): Job | null => {
      const title = str(xmlText(p, "name"));
      const descriptions = xmlBlocks(p, "value").map((v) => plainText(v.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"), 800) ?? "").join(" ");
      return title ? { title, department: str(xmlText(p, "department")), location: str(xmlText(p, "office")), ...withText(descriptions.trim() ? descriptions.slice(0, 1500) : null) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Teamtailor's public jobs RSS feed: GET https://{company}.teamtailor.com/jobs.rss (<item> elements). */
export function parseTeamtailorRss(xml: string): Job[] {
  return xmlBlocks(xml, "item")
    .map((item): Job | null => {
      const title = str(xmlText(item, "title"));
      const city = str(xmlText(item, "tt:city")) ?? str(xmlText(item, "tt:name"));
      const remote = xmlText(item, "remoteStatus") === "fully" ? "Remote" : null;
      return title ? { title, department: str(xmlText(item, "tt:department")), location: city ?? remote, text: plainText(xmlText(item, "description")), ...withUrl(xmlText(item, "link")) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Workday's cxs search: POST .../wday/cxs/{tenant}/{site}/jobs -> { total, jobPostings[] }. */
export function parseWorkday(body: unknown): { jobs: Job[]; total: number } {
  const b = rec(body);
  const jobs = arr(b.jobPostings)
    .map((p): Job | null => {
      const r = rec(p);
      const title = str(r.title);
      return title ? { title, department: null, location: str(r.locationsText) } : null;
    })
    .filter((j): j is Job => !!j);
  return { jobs, total: typeof b.total === "number" ? b.total : jobs.length };
}

/** BambooHR's careers list: GET https://{company}.bamboohr.com/careers/list -> { result[] }. */
export function parseBambooHr(body: unknown): Job[] {
  return arr(rec(body).result)
    .map((p): Job | null => {
      const r = rec(p);
      const title = str(r.jobOpeningName) ?? str(r.title);
      const loc = rec(r.location);
      const ats = rec(r.atsLocation);
      const place = [str(loc.city) ?? str(ats.city), str(loc.state) ?? str(ats.state), str(ats.country)].filter(Boolean).join(", ") || (r.isRemote === true ? "Remote" : null);
      return title ? { title, department: str(r.departmentLabel), location: place } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Breezy HR's public board feed: GET https://{company}.breezy.hr/json -> [ ... ]. */
export function parseBreezy(body: unknown): Job[] {
  return arr(body)
    .map((p): Job | null => {
      const r = rec(p);
      const title = str(r.name);
      const loc = rec(r.location);
      const place = str(loc.name) ?? ([str(loc.city), str(rec(loc.country).name) ?? str(loc.country)].filter(Boolean).join(", ") || (loc.is_remote === true ? "Remote" : null));
      const dept = typeof r.department === "string" ? str(r.department) : str(rec(r.department).name);
      return title ? { title, department: dept, location: place } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Pinpoint's postings feed: GET https://{company}.pinpointhq.com/postings.json -> { data[] }. */
export function parsePinpoint(body: unknown): Job[] {
  return arr(rec(body).data)
    .map((p): Job | null => {
      const r = rec(p);
      const title = str(r.title);
      const dept = str(rec(r.department).name) ?? str(rec(rec(r.job).department).name);
      return title ? { title, department: dept, location: str(rec(r.location).name), ...withText(plainText(r.description)), ...withUrl(r.url) } : null;
    })
    .filter((j): j is Job => !!j);
}

const types = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []);

function jsonLdNodes(v: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (depth > 4 || !v || typeof v !== "object") return;
  if (Array.isArray(v)) {
    for (const x of v) jsonLdNodes(x, out, depth + 1);
    return;
  }
  const r = v as Record<string, unknown>;
  if (types(r["@type"]).includes("JobPosting")) out.push(r);
  if (r["@graph"]) jsonLdNodes(r["@graph"], out, depth + 1);
  if (r.itemListElement) jsonLdNodes(arr(r.itemListElement).map((e) => rec(e).item ?? e), out, depth + 1);
}

function postingPlace(r: Record<string, unknown>): string | null {
  const places = Array.isArray(r.jobLocation) ? r.jobLocation : r.jobLocation ? [r.jobLocation] : [];
  for (const pl of places) {
    const a = rec(rec(pl).address);
    const country = typeof a.addressCountry === "string" ? a.addressCountry : str(rec(a.addressCountry).name);
    const place = [str(a.addressLocality), str(a.addressRegion), str(country)].filter(Boolean).join(", ");
    if (place) return place;
  }
  return types(r.jobLocationType).some((t) => /telecommute/i.test(t)) ? "Remote" : null;
}

/**
 * Open roles from a page's schema.org JobPosting data (JSON-LD), the way
 * search engines read careers pages: covers many sites with no applicant
 * tracking system. Postings whose validThrough has passed are left out. Null
 * when the page has no JobPosting data at all.
 */
export function parseJobPostingsJsonLd(html: string, now: Date = new Date()): Job[] | null {
  const nodes: Record<string, unknown>[] = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = m[1]!.replace(/^\s*<!--|-->\s*$/g, "").trim();
    if (!raw) continue;
    try {
      jsonLdNodes(JSON.parse(raw), nodes);
    } catch {
      // A broken block: skip it, keep the others.
    }
  }
  if (!nodes.length) return null;
  const jobs: Job[] = [];
  const seen = new Set<string>();
  for (const r of nodes) {
    const title = str(typeof r.title === "string" ? decodeEntities(r.title) : r.title) ?? str(r.name);
    if (!title) continue;
    const until = typeof r.validThrough === "string" ? Date.parse(r.validThrough) : NaN;
    if (Number.isFinite(until) && until < now.getTime()) continue;
    const location = postingPlace(r);
    const key = `${title.toLowerCase()}|${location ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const department = str(r.department) ?? str(rec(r.hiringOrganization).department) ?? (typeof r.occupationalCategory === "string" ? str(r.occupationalCategory) : null);
    jobs.push({ title, department, location, ...withText(plainText(r.description)), ...withUrl(r.url) });
  }
  return jobs;
}

/** A company's own careers page as a board (its JobPosting data). */
export function websiteBoard(url: string): AtsBoard {
  return { provider: "website", token: url, url };
}

function top(values: (string | null)[], n: number): { name: string; count: number }[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const v of values) {
    if (!v) continue;
    const k = v.toLowerCase();
    const prev = counts.get(k);
    counts.set(k, { name: prev?.name ?? v, count: (prev?.count ?? 0) + 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, n);
}

export function summariseJobs(jobs: Job[], board: AtsBoard, at: string, more = false, total?: number): HiringSummary {
  return {
    provider: board.provider,
    board_url: board.url,
    open_roles: Math.max(jobs.length, total ?? 0),
    more,
    departments: top(jobs.map((j) => j.department), 5),
    titles: [...new Set(jobs.map((j) => j.title))].slice(0, 6),
    locations: top(jobs.map((j) => j.location), 5),
    cities: top(jobs.map((j) => j.location), 30).map((l) => l.name),
    checked_at: at,
  };
}

// ---------- fetching ----------

export type HiringOptions = {
  fetch?: FetchLike;
  timeoutMs?: number;
  now?: () => Date;
  /** Whether a feed URL may be read (robots.txt); defaults to reading the host's robots.txt, cached for the process. */
  allowed?: (url: string) => Promise<boolean>;
};

/** Most roles read from a Lever board in one request (the count is a floor beyond this). */
export const LEVER_PAGE = 250;
/** Most roles read from a SmartRecruiters board in one request. */
export const SMARTRECRUITERS_PAGE = 100;
const MAX_API_BYTES = 12_000_000;

async function getText(url: string, opts: HiringOptions, accept: string): Promise<{ status: number; body: string }> {
  const res = await safeFetch(url, { fetch: opts.fetch, trustedEndpoint: true, timeoutMs: opts.timeoutMs ?? 15_000, maxBytes: MAX_API_BYTES, accept });
  return { status: res.status, body: res.status === 200 ? res.body : "" };
}

async function getJson(url: string, opts: HiringOptions): Promise<{ status: number; body: unknown }> {
  const res = await getText(url, opts, "application/json");
  if (res.status !== 200) return { status: res.status, body: null };
  try {
    return { status: 200, body: JSON.parse(res.body) };
  } catch {
    throw new Error(`The ${new URL(url).hostname} job board couldn't be read (too large or not JSON).`);
  }
}

const robotsCache = new Map<string, { at: number; allows: Promise<(url: string) => boolean> }>();

/** robots.txt for a feed host, read at most once a day per process. Unreadable (5xx, network) means not allowed. */
export function robotsAllowed(url: string, opts: { fetch?: FetchLike; timeoutMs?: number } = {}): Promise<boolean> {
  const origin = new URL(url).origin;
  let hit = robotsCache.get(origin);
  if (!hit || Date.now() - hit.at > 86_400_000) {
    const allows = (async () => {
      const robotsUrl = `${origin}/robots.txt`;
      try {
        const res = await safeFetch(robotsUrl, { fetch: opts.fetch, trustedEndpoint: true, timeoutMs: opts.timeoutMs ?? 10_000, maxBytes: 500_000, accept: "text/plain,*/*;q=0.5" });
        if (res.status >= 400 && res.status < 500) return () => true;
        if (res.status >= 500) return () => false;
        // Some hosts answer robots.txt with an HTML page: no rules.
        if (/^\s*</.test(res.body)) return () => true;
        const robots = robotsParser(robotsUrl, res.body);
        return (u: string) => robots.isAllowed(u, BOT_TOKEN) === true;
      } catch {
        return () => false;
      }
    })();
    hit = { at: Date.now(), allows };
    robotsCache.set(origin, hit);
  }
  return hit.allows.then((f) => f(url));
}

/** Providers whose feeds are read only where robots.txt allows (the first four have long been read as documented public APIs). */
const ROBOTS_CHECKED: ReadonlySet<AtsProvider> = new Set([
  "smartrecruiters",
  "recruitee",
  "personio",
  "teamtailor",
  "workday",
  "bamboohr",
  "breezy",
  "pinpoint",
  "rippling",
  "jazzhr",
  "homerun",
  "website",
]);
/** Boards read from their HTML page's schema.org JobPosting data (no documented feed). */
const JSONLD_BOARDS: ReadonlySet<AtsProvider> = new Set(["rippling", "jazzhr", "homerun", "website"]);
/** Most roles read from a Workday board in one request (Workday's own page size). */
export const WORKDAY_PAGE = 20;

/** The feed URL climbOS reads for a board. */
export function feedUrl(board: AtsBoard): string {
  const t = encodeURIComponent(board.token);
  switch (board.provider) {
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=true`;
    case "lever":
      return `https://${board.region === "eu" ? "api.eu.lever.co" : "api.lever.co"}/v0/postings/${t}?mode=json&limit=${LEVER_PAGE}`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${t}`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${t}`;
    case "smartrecruiters":
      return `https://api.smartrecruiters.com/v1/companies/${t}/postings?limit=${SMARTRECRUITERS_PAGE}`;
    case "recruitee":
      return `https://${board.token}.recruitee.com/api/offers/`;
    case "personio":
      return `https://${board.token}.jobs.personio.${board.tld ?? "de"}/xml`;
    case "teamtailor":
      return `https://${board.token}.teamtailor.com/jobs.rss`;
    case "workday": {
      const [tenant, wd, site] = board.token.split("/");
      return `https://${tenant}.${wd}.myworkdayjobs.com/wday/cxs/${tenant}/${encodeURIComponent(site ?? "")}/jobs`;
    }
    case "bamboohr":
      return `https://${board.token}.bamboohr.com/careers/list`;
    case "breezy":
      return `https://${board.token}.breezy.hr/json`;
    case "pinpoint":
      return `https://${board.token}.pinpointhq.com/postings.json`;
    case "rippling":
    case "jazzhr":
    case "homerun":
    case "website":
      return board.url;
  }
}

/** The roles read, whether the board has more than were read, and its own total when it says. */
export type BoardJobs = { jobs: Job[]; more: boolean; total?: number };

/** Reads one board's open roles. Null when the board doesn't exist (any more) or its robots.txt says no. */
export async function fetchJobs(board: AtsBoard, opts: HiringOptions = {}): Promise<BoardJobs | null> {
  const url = feedUrl(board);
  if (ROBOTS_CHECKED.has(board.provider) && !(await (opts.allowed ?? ((u: string) => robotsAllowed(u, opts)))(url))) return null;
  // A board that doesn't exist (any more) is null; any other answer is an error.
  const missing = (status: number): null => {
    if (status === 404 || status === 410) return null;
    throw new Error(`The ${PROVIDER_LABEL[board.provider]} job board answered ${status}.`);
  };
  switch (board.provider) {
    case "greenhouse": {
      const jobs = await getJson(url, opts);
      if (jobs.status !== 200) return missing(jobs.status);
      const departments = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.token)}/departments`, opts).catch(() => ({ status: 0, body: null }));
      return { jobs: parseGreenhouse(jobs.body, departments.body), more: false };
    }
    case "lever": {
      const r = await getJson(url, opts);
      if (r.status !== 200) return missing(r.status);
      const jobs = parseLever(r.body);
      return { jobs, more: jobs.length >= LEVER_PAGE };
    }
    case "ashby": {
      const r = await getJson(url, opts);
      if (r.status !== 200) return missing(r.status);
      return { jobs: parseAshby(r.body), more: false };
    }
    case "workable": {
      const r = await getJson(url, opts);
      if (r.status !== 200) return missing(r.status);
      return { jobs: parseWorkable(r.body), more: false };
    }
    case "smartrecruiters": {
      const r = await getJson(url, opts);
      if (r.status !== 200) return missing(r.status);
      const { jobs, total } = parseSmartRecruiters(r.body);
      // SmartRecruiters answers 200 with no roles for an unknown company: no board.
      if (!total && !jobs.length) return null;
      return { jobs, more: total > jobs.length };
    }
    case "recruitee": {
      const r = await getJson(url, opts);
      if (r.status !== 200) return missing(r.status);
      return { jobs: parseRecruitee(r.body), more: false };
    }
    case "personio": {
      const r = await getText(url, opts, "application/xml,text/xml");
      if (r.status !== 200) return missing(r.status);
      if (!/<workzag-jobs[\s>]/i.test(r.body)) return null;
      return { jobs: parsePersonioXml(r.body), more: false };
    }
    case "teamtailor": {
      const r = await getText(url, opts, "application/rss+xml,application/xml,text/xml");
      if (r.status !== 200) return missing(r.status);
      if (!/<rss[\s>]/i.test(r.body)) return null;
      return { jobs: parseTeamtailorRss(r.body), more: false };
    }
    case "workday": {
      const res = await safeFetch(url, {
        fetch: opts.fetch,
        method: "POST",
        body: JSON.stringify({ appliedFacets: {}, limit: WORKDAY_PAGE, offset: 0, searchText: "" }),
        contentType: "application/json",
        accept: "application/json",
        trustedEndpoint: true,
        timeoutMs: opts.timeoutMs ?? 15_000,
        maxBytes: MAX_API_BYTES,
      });
      if (res.status !== 200) return missing(res.status === 422 || res.status === 400 ? 404 : res.status);
      let body: unknown;
      try {
        body = JSON.parse(res.body);
      } catch {
        throw new Error("The Workday job board couldn't be read (not JSON).");
      }
      const { jobs, total } = parseWorkday(body);
      return { jobs, more: total > jobs.length, total };
    }
    case "bamboohr":
    case "breezy":
    case "pinpoint": {
      const r = await getJson(url, opts);
      if (r.status !== 200) return missing(r.status);
      const jobs = board.provider === "bamboohr" ? parseBambooHr(r.body) : board.provider === "breezy" ? parseBreezy(r.body) : parsePinpoint(r.body);
      return { jobs, more: false };
    }
    case "rippling":
    case "jazzhr":
    case "homerun":
    case "website": {
      const r = await getText(url, opts, "text/html,application/xhtml+xml");
      if (r.status !== 200) return missing(r.status);
      const jobs = parseJobPostingsJsonLd(r.body, opts.now?.() ?? new Date());
      // A page without JobPosting data says nothing about how many roles are open.
      return jobs === null ? null : { jobs, more: false };
    }
  }
}

/** Reads one board. Null when the board doesn't exist (any more). */
export async function fetchHiring(board: AtsBoard, opts: HiringOptions = {}): Promise<HiringSummary | null> {
  const at = (opts.now?.() ?? new Date()).toISOString();
  const r = await fetchJobs(board, opts);
  return r ? summariseJobs(r.jobs, board, at, r.more, r.total) : null;
}

/** The first of a company's boards that answers (at most two are tried), with its roles. */
export async function findHiringJobs(boards: AtsBoard[], opts: HiringOptions = {}): Promise<{ summary: HiringSummary; jobs: Job[] } | null> {
  const at = (opts.now?.() ?? new Date()).toISOString();
  for (const b of boards.slice(0, 2)) {
    const r = await fetchJobs(b, opts);
    if (r) return { summary: summariseJobs(r.jobs, b, at, r.more, r.total), jobs: r.jobs };
  }
  return null;
}

/** The first of a company's boards that answers (at most two are tried). */
export async function findHiring(boards: AtsBoard[], opts: HiringOptions = {}): Promise<HiringSummary | null> {
  return (await findHiringJobs(boards, opts))?.summary ?? null;
}

// ---------- signals ----------

/**
 * A signal a detector found (the detector contract, after Signal Prospector's
 * prospector/signals/base.py, MIT): a kind, a title and plain one-line reason,
 * structured detail, and, for the intent score, its strength (null: the kind's
 * default), when the event happened, where it came from, and a key that is the
 * same each time the same event is seen. Nothing is invented: a field that
 * isn't known stays empty.
 */
export type SignalDraft = {
  kind: SignalKind;
  title: string;
  detail: Record<string, unknown>;
  reason?: string;
  strength?: number | null;
  eventAt?: string | null;
  source?: string;
  sourceUrl?: string | null;
  dedupeKey?: string;
  /** Engagement signals name the person. */
  contactId?: string | null;
};

const roles = (n: number, more: boolean) => `${n}${more ? "+" : ""} open role${n === 1 && !more ? "" : "s"}`;

/** "12 open roles on Greenhouse (Engineering, Sales)." */
export function describeHiring(h: HiringSummary): string {
  if (!h.open_roles) return `No open roles on their ${PROVIDER_LABEL[h.provider]} job board.`;
  const depts = h.departments.slice(0, 3).map((d) => d.name);
  return `${roles(h.open_roles, h.more)} on ${PROVIDER_LABEL[h.provider]}${depts.length ? ` (${depts.join(", ")})` : ""}.`;
}

/** "Hiring 3 sales roles" when one department has most of the roles, else "Hiring: 12 open roles". */
export function hiringReason(h: HiringSummary): string {
  const d = h.departments[0];
  if (d && d.count >= 2 && d.count * 2 >= h.open_roles && d.name.length <= 40) return `Hiring ${d.count} ${d.name.toLowerCase()} roles`;
  return `Hiring: ${roles(h.open_roles, h.more)}`;
}

const isoDay = (at: string) => at.slice(0, 10);

/**
 * A hiring signal when a company starts hiring (no roles before, some now)
 * or clearly hires more (at least 3 more roles and a quarter more); a surge
 * (at least 5 more and half as many again) is stronger. Null otherwise: an
 * unchanged board isn't news.
 */
export function hiringSignal(prev: HiringSummary | null | undefined, next: HiringSummary | null | undefined): SignalDraft | null {
  if (!next || next.open_roles <= 0) return null;
  const before = prev?.open_roles ?? 0;
  const detail = {
    provider: next.provider,
    board_url: next.board_url,
    open_roles: next.open_roles,
    previous_open_roles: prev ? before : null,
    departments: next.departments.slice(0, 3),
    titles: next.titles.slice(0, 5),
    locations: next.locations.slice(0, 3),
  };
  const common = { source: next.provider, sourceUrl: next.board_url, eventAt: next.checked_at, dedupeKey: `hiring:${next.provider}:${isoDay(next.checked_at)}:${next.open_roles}` };
  if (before <= 0) return { kind: "hiring", title: `Hiring: ${describeHiring(next).replace(/\.$/, "")}`, detail, reason: hiringReason(next), strength: 0.7, ...common };
  if (next.open_roles >= before + Math.max(5, Math.ceil(before * 0.5))) {
    return { kind: "hiring", title: `Hiring surge: ${roles(next.open_roles, next.more)}, up from ${before}`, detail, reason: `Hiring surge: ${next.open_roles} open roles, up from ${before}`, strength: 0.8, ...common };
  }
  if (next.open_roles >= before + Math.max(3, Math.ceil(before * 0.25))) {
    return { kind: "hiring", title: `Hiring more: ${roles(next.open_roles, next.more)}, up from ${before}`, detail, reason: `Hiring more: ${next.open_roles} open roles, up from ${before}`, strength: 0.7, ...common };
  }
  return null;
}

/**
 * Job posts in cities the company didn't hire in before: an expansion signal
 * per new city (at most 3). Only when last time's cities are known; remote
 * roles don't count.
 */
export function newCitySignals(prev: HiringSummary | null | undefined, next: HiringSummary | null | undefined): SignalDraft[] {
  if (!prev?.cities?.length || !next?.cities?.length) return [];
  const known = new Set(prev.cities.map((c) => c.toLowerCase()));
  return next.cities
    .filter((c) => !known.has(c.toLowerCase()) && !/\b(remote|anywhere|hybrid|worldwide)\b/i.test(c))
    .slice(0, 3)
    .map((city) => ({
      kind: "expansion" as const,
      title: `Job posts in a new city: ${city}`,
      reason: `Hiring in a new city: ${city}`,
      detail: { city, board_url: next.board_url, provider: next.provider },
      strength: 0.75,
      eventAt: next.checked_at,
      source: next.provider,
      sourceUrl: next.board_url,
      dedupeKey: `jobs_city:${city.toLowerCase().slice(0, 120)}`,
    }));
}

/**
 * Job posts that mention the problem the workspace solves ("payroll" in a
 * Payroll Specialist post): one hiring signal per matching term (at most 3),
 * the same roles never twice.
 */
export function problemMatchSignals(matches: readonly TermMatch[], next: HiringSummary | null | undefined): SignalDraft[] {
  if (!next) return [];
  return [...matches]
    .sort((a, b) => b.inTitle - a.inTitle || b.roles - a.roles)
    .slice(0, 3)
    .map((m) => {
      const n = m.roles;
      const shown = m.titles.slice(0, 2).join(", ");
      return {
        kind: "hiring" as const,
        title: `Hiring for ${m.term}: ${n} role${n === 1 ? "" : "s"} (${shown}${m.titles.length > 2 ? ", …" : ""})`.slice(0, 300),
        reason: `Hiring for ${m.term}: ${n} role${n === 1 ? "" : "s"}`.slice(0, 200),
        detail: { term: m.term, titles: m.titles, roles: n, in_title: m.inTitle, board_url: next.board_url, provider: next.provider },
        strength: m.inTitle ? 0.85 : 0.7,
        eventAt: next.checked_at,
        source: next.provider,
        sourceUrl: next.board_url,
        dedupeKey: `hiring_match:${m.term.toLowerCase().slice(0, 60)}:${[...m.titles].sort().join("|").toLowerCase().slice(0, 200)}`,
      };
    });
}
