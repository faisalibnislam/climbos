// Public job boards as hiring signals (1.1.02): Remote OK and USAJOBS. Postings
// are matched to the workspace's companies conservatively and go through the
// same hiring signals as job boards climbOS reads on company sites; a posting
// whose title is already on the company's own careers board (companies.hiring)
// isn't counted again.
//
// Remote OK, checked 2026-12-01 (https://remoteok.com/api, its "legal" element,
// https://remoteok.com/legal, robots.txt):
//   - GET https://remoteok.com/api: the newest ~100 jobs, an array whose first
//     element is {last_updated, legal}. No key, no published rate limit;
//     robots.txt allows /api with Crawl-delay 1. climbOS reads it once a day.
//   - Terms: link back to the job's URL on Remote OK and name Remote OK as the
//     source (every signal links the Remote OK page and says "Remote OK"); the
//     logo isn't used. Its content signals forbid AI training (climbOS trains
//     nothing). Descriptions aren't kept, only the title, location and tags.
//   - Employer by name only (no website): a posting counts for a company only
//     when its name, without legal forms, is exactly the company's, the name is
//     at least 5 letters, and no other company in the workspace has that name.
//     Such a match is marked ambiguous (shown as Unverified), never as certain.
// Arbeitnow (commercial use needs a paid arrangement) and The Muse (its API
// answers server clients with a bot challenge; terms unreadable) aren't read.
//
// USAJOBS, checked 2026-12-01 (https://developer.usajobs.gov/api-reference/get-api-search,
// /guides/rate-limiting, /guides/terms-of-service):
//   - GET https://data.usajobs.gov/api/Search with headers Host (set by fetch), User-Agent (the
//     email the key was requested with) and Authorization-Key; free key (admin
//     slot "usajobs", pasted as email:key). Up to 500 rows a page, 10,000 a query;
//     no published request limit (OPM may limit without notice).
//   - Terms: public data under an open licence, commercial use allowed without
//     approval; don't imply OPM endorsement; verify with the official announcement
//     (every signal links it). Employers are federal agencies only.
//   - A posting counts for a company whose website is a .gov or .mil domain and
//     whose name is the posting's organisation, department or sub-agency.

import { SourceError, sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./intel-sources/adapter";
import { legalNameKey } from "./gleif";
import type { SignalDraft } from "./hiring";

export type BoardPosting = {
  board: "remoteok" | "usajobs";
  id: string;
  company: string;
  /** Other names the employer goes by on the board (USAJOBS: department, sub-agency). */
  alsoNamed?: string[];
  title: string;
  location: string | null;
  url: string;
  posted: string | null;
  tags?: string[];
};

export const BOARD_LABEL: Record<BoardPosting["board"], string> = { remoteok: "Remote OK", usajobs: "USAJOBS" };

// ---------------------------------------------------------------- Remote OK

export const REMOTE_OK: SourceAdapterInfo = {
  id: "remoteok",
  name: "Remote OK",
  homepage: "https://remoteok.com/api",
  auth: { kind: "none" },
  rateLimit: { requests: 1, perMs: 2_000, published: "No published limit; robots.txt asks a second between requests. climbOS reads the feed once a day." },
  retry: { attempts: 2, baseMs: 5_000, maxWaitMs: 30_000 },
  cost: "Free, no key.",
  terms: "Link back to the job on Remote OK and name Remote OK as the source; no logo. Titles, locations and tags only.",
  attribution: "Jobs from Remote OK (remoteok.com)",
  checked: "2026-12-01",
};
export const REMOTE_OK_API = "https://remoteok.com/api";
export const remoteOkClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(REMOTE_OK, deps);

type RemoteOkJob = { id?: string | number; company?: string; position?: string; location?: string; url?: string; date?: string; tags?: string[]; legal?: string };

export function parseRemoteOk(body: unknown): BoardPosting[] {
  if (!Array.isArray(body)) throw new SourceError("Remote OK sent an answer that isn't its job list.");
  return (body as RemoteOkJob[])
    .filter((j) => !j.legal && j.id && j.company?.trim() && j.position?.trim() && j.url)
    .map((j) => ({
      board: "remoteok" as const,
      id: String(j.id),
      company: j.company!.trim(),
      title: j.position!.trim().slice(0, 200),
      location: j.location?.trim() || null,
      // Remote OK's own page for the job: the link its terms ask for.
      url: j.url!.replace(/^https:\/\/remoteOK\.com/i, "https://remoteok.com"),
      posted: j.date ?? null,
      tags: (j.tags ?? []).slice(0, 8),
    }));
}

export async function readRemoteOk(opts: { client?: SourceClient } = {}): Promise<BoardPosting[]> {
  const client = opts.client ?? remoteOkClient();
  const { body } = await client.json({ url: REMOTE_OK_API });
  return parseRemoteOk(body);
}

// ---------------------------------------------------------------- USAJOBS

export const USAJOBS: SourceAdapterInfo = {
  id: "usajobs",
  name: "USAJOBS",
  homepage: "https://developer.usajobs.gov",
  auth: { kind: "key", provider: "usajobs" },
  rateLimit: { requests: 1, perMs: 2_000, published: "No published limit; up to 500 rows a page and 10,000 a query. OPM may limit without notice." },
  retry: { attempts: 2, baseMs: 5_000, maxWaitMs: 30_000 },
  cost: "Free with a USAJOBS API key.",
  terms: "Public data, commercial use allowed without approval; no implied OPM endorsement; verify with the official announcement.",
  attribution: "Federal job postings from USAJOBS (data.usajobs.gov)",
  checked: "2026-12-01",
};
export const USAJOBS_API = "https://data.usajobs.gov/api/Search";
export const usajobsClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(USAJOBS, deps);

/** "you@example.com:KEY" from the admin slot. */
export function parseUsajobsKey(raw: string | null | undefined): { email: string; key: string } | null {
  const s = (raw ?? "").trim();
  const i = s.lastIndexOf(":");
  if (i < 1) return null;
  const email = s.slice(0, i).trim();
  const key = s.slice(i + 1).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && key.length >= 8 ? { email, key } : null;
}

type UsaJobsItem = {
  MatchedObjectId?: string;
  MatchedObjectDescriptor?: {
    PositionID?: string;
    PositionTitle?: string;
    PositionURI?: string;
    PositionLocationDisplay?: string;
    OrganizationName?: string;
    DepartmentName?: string;
    PublicationStartDate?: string;
    UserArea?: { Details?: { SubAgencyName?: string } };
  };
};

export function parseUsajobs(body: unknown): BoardPosting[] {
  const items = (body as { SearchResult?: { SearchResultItems?: UsaJobsItem[] } })?.SearchResult?.SearchResultItems ?? [];
  return items
    .map((i) => i.MatchedObjectDescriptor && { id: i.MatchedObjectId ?? i.MatchedObjectDescriptor.PositionID ?? "", d: i.MatchedObjectDescriptor })
    .filter((x): x is { id: string; d: NonNullable<UsaJobsItem["MatchedObjectDescriptor"]> } => !!x && !!x.id && !!x.d.PositionTitle && !!x.d.PositionURI && !!(x.d.OrganizationName || x.d.DepartmentName))
    .map(({ id, d }) => ({
      board: "usajobs" as const,
      id,
      company: (d.OrganizationName ?? d.DepartmentName)!.trim(),
      alsoNamed: [d.DepartmentName, d.UserArea?.Details?.SubAgencyName].filter((x): x is string => !!x?.trim()),
      title: d.PositionTitle!.trim().slice(0, 200),
      location: d.PositionLocationDisplay?.trim() || null,
      url: d.PositionURI!,
      posted: d.PublicationStartDate ?? null,
    }));
}

/** Postings from the last `days` days whose text names the agency (one page of up to 100). */
export async function searchUsajobs(agency: string, opts: { auth: { email: string; key: string }; client?: SourceClient; days?: number }): Promise<BoardPosting[]> {
  const client = opts.client ?? usajobsClient();
  const p = new URLSearchParams({ Keyword: agency.slice(0, 120), DatePosted: String(opts.days ?? 7), ResultsPerPage: "100", Fields: "Min" });
  const { body } = await client.json({ url: `${USAJOBS_API}?${p}`, headers: { "Authorization-Key": opts.auth.key }, userAgent: opts.auth.email });
  return parseUsajobs(body);
}

// ---------------------------------------------------------------- matching and signals

export type BoardCompany = { id: string; name: string; domain: string | null; hiring?: { titles?: string[] } | null };

const titleKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const isGov = (domain: string | null) => !!domain && /\.(gov|mil)$/i.test(domain.trim().replace(/\.$/, ""));

/**
 * Which company each posting is for (conservative, see the file header), with whether the match is
 * by name only (Remote OK: marked ambiguous). A posting already on the company's careers board is dropped.
 */
export function matchPostings(postings: readonly BoardPosting[], companies: readonly BoardCompany[]): Map<string, { posting: BoardPosting; byNameOnly: boolean }[]> {
  const byKey = new Map<string, BoardCompany[]>();
  for (const c of companies) {
    const k = legalNameKey(c.name);
    if (k) byKey.set(k, [...(byKey.get(k) ?? []), c]);
  }
  const out = new Map<string, { posting: BoardPosting; byNameOnly: boolean }[]>();
  for (const p of postings) {
    let company: BoardCompany | null = null;
    let byNameOnly = true;
    if (p.board === "usajobs") {
      // A federal agency: its .gov or .mil website and its name.
      const names = [p.company, ...(p.alsoNamed ?? [])].map(legalNameKey).filter(Boolean);
      const hits = names.flatMap((k) => byKey.get(k) ?? []).filter((c) => isGov(c.domain));
      const unique = [...new Map(hits.map((c) => [c.id, c])).values()];
      if (unique.length === 1) {
        company = unique[0]!;
        byNameOnly = false;
      }
    } else {
      const k = legalNameKey(p.company);
      const hits = byKey.get(k) ?? [];
      if (k.replace(/ /g, "").length >= 5 && hits.length === 1) company = hits[0]!;
    }
    if (!company) continue;
    const onBoard = new Set((company.hiring?.titles ?? []).map(titleKey));
    if (onBoard.has(titleKey(p.title))) continue;
    out.set(company.id, [...(out.get(company.id) ?? []), { posting: p, byNameOnly }]);
  }
  return out;
}

/** One hiring signal per posting (at most `max` a company a run), linking the board's own page. */
export function boardSignals(matches: readonly { posting: BoardPosting; byNameOnly: boolean }[], opts: { at: string; max?: number }): SignalDraft[] {
  return matches.slice(0, opts.max ?? 3).map(({ posting: p, byNameOnly }) => ({
    kind: "hiring" as const,
    title: `Hiring: ${p.title}${p.location ? `, ${p.location}` : ""} (${BOARD_LABEL[p.board]})`.slice(0, 300),
    reason: `Job posted on ${BOARD_LABEL[p.board]}: ${p.title}`.slice(0, 200),
    detail: {
      board: BOARD_LABEL[p.board],
      title: p.title,
      location: p.location,
      tags: p.tags ?? [],
      posted: p.posted,
      employer: p.company,
      matched_by: byNameOnly ? "name" : "name_and_gov_domain",
      ...(byNameOnly ? { ambiguous: true } : {}),
    },
    strength: 0.6,
    eventAt: p.posted && !Number.isNaN(Date.parse(p.posted)) ? new Date(p.posted).toISOString() : opts.at,
    source: p.board,
    sourceUrl: p.url,
    dedupeKey: `job_board:${p.board}:${p.id}`.slice(0, 300),
  }));
}
