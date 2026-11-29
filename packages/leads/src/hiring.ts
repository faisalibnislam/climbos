// Hiring signals from a company's public job board.
//
// The website reader spots links (and embeds) to an applicant tracking
// system's hosted board: Greenhouse, Lever, Ashby or Workable. Each of these
// publishes the open roles of a board through a public, unauthenticated JSON
// API meant for careers pages, which is what we read here (no scraping). The
// summary keeps counts, top departments and locations and a few titles.

import { safeFetch, type FetchLike } from "./http";

export type AtsProvider = "greenhouse" | "lever" | "ashby" | "workable";

export type AtsBoard = { provider: AtsProvider; token: string; url: string; region?: "eu" };

export type HiringSummary = {
  provider: AtsProvider;
  board_url: string;
  open_roles: number;
  /** True when the board has more roles than one read returns (counts are a floor). */
  more: boolean;
  departments: { name: string; count: number }[];
  titles: string[];
  locations: { name: string; count: number }[];
  checked_at: string;
};

export type Job = { title: string; department: string | null; location: string | null };

export const PROVIDER_LABEL: Record<AtsProvider, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workable: "Workable" };

const TOKEN = "[A-Za-z0-9][A-Za-z0-9_-]{0,79}";
const RESERVED = new Set(["embed", "api", "v0", "v1", "j", "jobs", "static", "assets", "careers", "apply", "favicon.ico", "robots.txt"]);

const PATTERNS: { provider: AtsProvider; re: RegExp; region?: "eu" }[] = [
  // Embedded Greenhouse boards: .../embed/job_board?for=acme or .../embed/job_board/js?for=acme
  { provider: "greenhouse", re: new RegExp(`(?:job-)?boards(?:-api)?\\.greenhouse\\.io/embed/job_board(?:/js)?\\?(?:[^"'\\s<>]*?&)?for=(${TOKEN})`, "gi") },
  { provider: "greenhouse", re: new RegExp(`boards-api\\.greenhouse\\.io/v1/boards/(${TOKEN})`, "gi") },
  { provider: "greenhouse", re: new RegExp(`(?<![\\w.-])(?:job-)?boards\\.greenhouse\\.io/(${TOKEN})`, "gi") },
  { provider: "lever", re: new RegExp(`(?<![\\w.-])jobs\\.eu\\.lever\\.co/(${TOKEN})`, "gi"), region: "eu" },
  { provider: "lever", re: new RegExp(`(?<![\\w.-])jobs\\.lever\\.co/(${TOKEN})`, "gi") },
  { provider: "ashby", re: /(?<![\w.-])jobs\.ashbyhq\.com\/([A-Za-z0-9][A-Za-z0-9_.%-]{0,79})/gi },
  { provider: "workable", re: new RegExp(`(?<![\\w.-])apply\\.workable\\.com/(${TOKEN})`, "gi") },
];

const boardUrl = (provider: AtsProvider, token: string, region?: "eu") =>
  provider === "greenhouse"
    ? `https://job-boards.greenhouse.io/${token}`
    : provider === "lever"
      ? `https://jobs.${region === "eu" ? "eu." : ""}lever.co/${token}`
      : provider === "ashby"
        ? `https://jobs.ashbyhq.com/${encodeURIComponent(token)}`
        : `https://apply.workable.com/${token}/`;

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
      let token = m[1]!.replace(/[.%-]+$/, "");
      if (p.provider === "ashby") {
        try {
          token = decodeURIComponent(token);
        } catch {
          continue;
        }
      }
      if (!token || RESERVED.has(token.toLowerCase())) continue;
      const key = `${p.provider}:${token.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ at: m.index ?? 0, board: { provider: p.provider, token, url: boardUrl(p.provider, token, p.region), ...(p.region ? { region: p.region } : {}) } });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.board);
}

// ---------- parsers (one per provider's public API) ----------

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, 120) : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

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
    .map((j) => {
      const r = rec(j);
      const title = str(r.title);
      if (!title) return null;
      const dept = typeof r.id === "number" ? (deptOf.get(r.id) ?? null) : null;
      return { title, department: dept && dept !== "No Department" ? dept : null, location: str(rec(r.location).name) };
    })
    .filter((j): j is Job => !!j);
}

/** Lever: GET /v0/postings/{site}?mode=json (an array of postings). */
export function parseLever(body: unknown): Job[] {
  return arr(body)
    .map((p) => {
      const r = rec(p);
      const c = rec(r.categories);
      const title = str(r.text);
      return title ? { title, department: str(c.department) ?? str(c.team), location: str(c.location) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Ashby: GET /posting-api/job-board/{name}. Unlisted postings are skipped. */
export function parseAshby(body: unknown): Job[] {
  return arr(rec(body).jobs)
    .map((p) => {
      const r = rec(p);
      if (r.isListed === false) return null;
      const title = str(r.title);
      return title ? { title, department: str(r.department) ?? str(r.team), location: str(r.location) } : null;
    })
    .filter((j): j is Job => !!j);
}

/** Workable: GET /api/v1/widget/accounts/{subdomain}. */
export function parseWorkable(body: unknown): Job[] {
  return arr(rec(body).jobs)
    .map((p) => {
      const r = rec(p);
      const title = str(r.title);
      const place = [str(r.city), str(r.state), str(r.country)].filter(Boolean).join(", ") || (r.telecommuting === true ? "Remote" : null);
      return title ? { title, department: str(r.department), location: place } : null;
    })
    .filter((j): j is Job => !!j);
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

export function summariseJobs(jobs: Job[], board: AtsBoard, at: string, more = false): HiringSummary {
  return {
    provider: board.provider,
    board_url: board.url,
    open_roles: jobs.length,
    more,
    departments: top(jobs.map((j) => j.department), 5),
    titles: [...new Set(jobs.map((j) => j.title))].slice(0, 6),
    locations: top(jobs.map((j) => j.location), 5),
    checked_at: at,
  };
}

// ---------- fetching ----------

export type HiringOptions = { fetch?: FetchLike; timeoutMs?: number; now?: () => Date };

/** Most roles read from a Lever board in one request (the count is a floor beyond this). */
export const LEVER_PAGE = 250;
const MAX_API_BYTES = 12_000_000;

async function getJson(url: string, opts: HiringOptions): Promise<{ status: number; body: unknown }> {
  const res = await safeFetch(url, { fetch: opts.fetch, trustedEndpoint: true, timeoutMs: opts.timeoutMs ?? 15_000, maxBytes: MAX_API_BYTES, accept: "application/json" });
  if (res.status !== 200) return { status: res.status, body: null };
  try {
    return { status: 200, body: JSON.parse(res.body) };
  } catch {
    throw new Error(`The ${new URL(url).hostname} job board couldn't be read (too large or not JSON).`);
  }
}

/** Reads one board. Null when the board doesn't exist (any more). */
export async function fetchHiring(board: AtsBoard, opts: HiringOptions = {}): Promise<HiringSummary | null> {
  const at = (opts.now?.() ?? new Date()).toISOString();
  const t = encodeURIComponent(board.token);
  // A board that doesn't exist (any more) is null; any other answer is an error.
  const missing = (status: number): null => {
    if (status === 404 || status === 410) return null;
    throw new Error(`The ${PROVIDER_LABEL[board.provider]} job board answered ${status}.`);
  };
  switch (board.provider) {
    case "greenhouse": {
      const jobs = await getJson(`https://boards-api.greenhouse.io/v1/boards/${t}/jobs`, opts);
      if (jobs.status !== 200) return missing(jobs.status);
      const departments = await getJson(`https://boards-api.greenhouse.io/v1/boards/${t}/departments`, opts).catch(() => ({ status: 0, body: null }));
      return summariseJobs(parseGreenhouse(jobs.body, departments.body), board, at);
    }
    case "lever": {
      const host = board.region === "eu" ? "api.eu.lever.co" : "api.lever.co";
      const r = await getJson(`https://${host}/v0/postings/${t}?mode=json&limit=${LEVER_PAGE}`, opts);
      if (r.status !== 200) return missing(r.status);
      const jobs = parseLever(r.body);
      return summariseJobs(jobs, board, at, jobs.length >= LEVER_PAGE);
    }
    case "ashby": {
      const r = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${t}`, opts);
      if (r.status !== 200) return missing(r.status);
      return summariseJobs(parseAshby(r.body), board, at);
    }
    case "workable": {
      const r = await getJson(`https://apply.workable.com/api/v1/widget/accounts/${t}`, opts);
      if (r.status !== 200) return missing(r.status);
      return summariseJobs(parseWorkable(r.body), board, at);
    }
  }
}

/** The first of a company's boards that answers (at most two are tried). */
export async function findHiring(boards: AtsBoard[], opts: HiringOptions = {}): Promise<HiringSummary | null> {
  for (const b of boards.slice(0, 2)) {
    const s = await fetchHiring(b, opts);
    if (s) return s;
  }
  return null;
}

// ---------- signals ----------

export type SignalDraft = { kind: "hiring" | "website_change" | "registry"; title: string; detail: Record<string, unknown> };

const roles = (n: number, more: boolean) => `${n}${more ? "+" : ""} open role${n === 1 && !more ? "" : "s"}`;

/** "12 open roles on Greenhouse (Engineering, Sales)." */
export function describeHiring(h: HiringSummary): string {
  if (!h.open_roles) return `No open roles on their ${PROVIDER_LABEL[h.provider]} job board.`;
  const depts = h.departments.slice(0, 3).map((d) => d.name);
  return `${roles(h.open_roles, h.more)} on ${PROVIDER_LABEL[h.provider]}${depts.length ? ` (${depts.join(", ")})` : ""}.`;
}

/**
 * A hiring signal when a company starts hiring (no roles before, some now)
 * or clearly hires more (at least 3 more roles and a quarter more). Null
 * otherwise: an unchanged board isn't news.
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
  if (before <= 0) return { kind: "hiring", title: `Hiring: ${describeHiring(next).replace(/\.$/, "")}`, detail };
  if (next.open_roles >= before + Math.max(3, Math.ceil(before * 0.25))) {
    return { kind: "hiring", title: `Hiring more: ${roles(next.open_roles, next.more)}, up from ${before}`, detail };
  }
  return null;
}
