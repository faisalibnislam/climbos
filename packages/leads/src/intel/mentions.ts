// Reddit and LinkedIn mentions through Google search (Serper), the owner's
// decision for step 2 (docs/intelligence-plan.md): `site:reddit.com` and
// `site:linkedin.com` queries, keeping only each result's title, snippet,
// link and the date the search engine shows. Reddit's API is never used and
// LinkedIn pages are never fetched (http.ts refuses linkedin.com anyway).
//
// Two uses:
//   - per watched company (the weekly intent watch): Reddit posts naming the
//     company (complaints called out), LinkedIn job posts by the company,
//     LinkedIn appointment posts, and appointment news. These become company
//     signals (mention, hiring, leadership), each an observed signal with its
//     source link.
//   - per workspace topic (mention_watch): people on Reddit or LinkedIn
//     asking for a provider in the team's category, or talking about
//     switching away from a competitor (third-party intent). Not tied to a
//     company; kept in market_mentions.
//
// Budget: every query goes through the one web-search service (cache shared
// by all workspaces, the monthly meter), under purpose "mentions", which also
// has a per-workspace daily cap (lead_settings.mention_searches_daily_cap).

import type { SignalDraft } from "../hiring";
import { filerKey } from "../signals-registers";
import { headlineNames, newsDate, type NewsArticle } from "../signals-news";
import type { SearchResult } from "../profile-search";
import { termMatches, type Term } from "../intent/terms";

export type MentionPlatform = "reddit" | "linkedin";
export type MarketMentionKind = "switching" | "looking";

export const SERPER_INFO = {
  id: "serper",
  name: "Serper (Google search)",
  homepage: "https://serper.dev",
  cost: "Pay per query: 2,500 free, then $1.00 per 1,000 (50k pack) down to $0.30 per 1,000; one query = one credit",
  rateLimit: "50 to 300 queries a second by pack; climbOS also caps searches per workspace per month and, for mentions, per day",
  terms: "Serper's terms forbid mirroring results as-is and getting around key limits; they say nothing about caching. climbOS keeps only titles, snippets, links and dates, with the link back.",
  attribution: "Found through Google search (Serper)",
  checked: "2026-12-01",
} as const;

const quote = (s: string) => `"${s.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim()}"`;
/** The `after:` date: the first day of the month `days` ago, so a query stays the same (and cached) for weeks. */
export function afterDate(now: number, days = 90): string {
  const d = new Date(now - days * 86_400_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export type CompanyQuery = { use: "reddit" | "linkedin_jobs" | "linkedin_posts" | "news"; kind: "web" | "news"; query: string };

/** The (at most four) searches for one company: Reddit, LinkedIn jobs, LinkedIn appointment posts, appointment news. */
export function companyMentionQueries(name: string, opts: { now: number; uses?: readonly CompanyQuery["use"][] }): CompanyQuery[] {
  const n = quote(name);
  const after = `after:${afterDate(opts.now)}`;
  const all: CompanyQuery[] = [
    { use: "reddit", kind: "web", query: `site:reddit.com ${n} ${after}` },
    { use: "linkedin_jobs", kind: "web", query: `site:linkedin.com/jobs ${n} ${after}` },
    { use: "linkedin_posts", kind: "web", query: `site:linkedin.com/posts ${n} (appointed OR "joins as" OR "joined" OR "new role" OR "excited to announce") ${after}` },
    { use: "news", kind: "news", query: `${n} (appoints OR appointed OR names OR hires) (CEO OR CFO OR CTO OR COO OR CMO OR chief OR president OR "vice president")` },
  ];
  return opts.uses ? all.filter((q) => opts.uses!.includes(q.use)) : all;
}

export type TopicQuery = { platform: MentionPlatform; kind: MarketMentionKind; topic: string; query: string };

/** "hubspot.com" -> "HubSpot"-ish search name: the domain's first label. */
export const competitorName = (domain: string) => domain.replace(/^www\./, "").split(".")[0]!.replace(/-/g, " ");

/**
 * The workspace's topic searches: switching away from each competitor
 * (Reddit), and asking for a provider of each offer term (Reddit and
 * LinkedIn posts). Topics are capped so the volume stays small.
 */
export function topicQueries(input: { competitors: readonly string[]; terms: readonly Term[]; now: number; maxCompetitors?: number; maxTerms?: number }): TopicQuery[] {
  const after = `after:${afterDate(input.now, 60)}`;
  const out: TopicQuery[] = [];
  for (const c of input.competitors.slice(0, input.maxCompetitors ?? 5)) {
    const q = quote(c).slice(1, -1);
    if (q.length < 3) continue;
    out.push({ platform: "reddit", kind: "switching", topic: c, query: `site:reddit.com ("alternative to ${q}" OR "switching from ${q}" OR "${q} alternatives" OR "moving away from ${q}" OR "replace ${q}") ${after}` });
  }
  for (const t of input.terms.slice(0, input.maxTerms ?? 4)) {
    out.push({ platform: "reddit", kind: "looking", topic: t.phrase, query: `site:reddit.com ("looking for" OR "recommend" OR "recommendations" OR "any suggestions") ${quote(t.phrase)} ${after}` });
    out.push({ platform: "linkedin", kind: "looking", topic: t.phrase, query: `site:linkedin.com/posts ("looking for" OR "recommendations for" OR "can anyone recommend") ${quote(t.phrase)} ${after}` });
  }
  return out;
}

/** A result's link without tracking parts, for de-duplication. */
export function mentionUrlKey(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^(www|old|new|[a-z]{2})\.(reddit\.com|linkedin\.com)$/, "$2");
    if (!/(^|\.)(reddit\.com|linkedin\.com)$/.test(host)) return null;
    return `${host}${u.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return null;
  }
}

const platformOf = (url: string): MentionPlatform | null => {
  const k = mentionUrlKey(url);
  return k?.startsWith("reddit.com") ? "reddit" : k?.startsWith("linkedin.com") ? "linkedin" : null;
};

/** Words that make a post a complaint about the company. */
const COMPLAINT = /\b(scam|terrible|awful|worst|horrible|nightmare|complain(t|ts|ed|ing)?|disappointed|frustrat(ed|ing)|avoid|rip[- ]?off|refund|cancel(l?ed|l?ing)? (my|our) (subscription|account|plan)|support (is|was) (useless|terrible|awful|non[- ]existent)|outage|down again|switching (from|away)|alternative to|moving away from|leaving)\b/i;
const APPOINTMENT = /\b(appoint(s|ed|ment)?|names?|named|hires?|hired|joins? as|joined .* as|welcomes?|promoted|new (ceo|cfo|cto|coo|cmo|chief|president))\b/i;
const EXEC = /\b(ceo|cfo|cto|coo|cmo|cro|cio|ciso|chief|president|vice[- ]president|vp|managing director|head of|director)\b/i;
const MAX_AGE_DAYS = 180;

const snippetOf = (r: SearchResult) => r.snippet.slice(0, 300);
const recent = (iso: string | null, now: number) => !iso || now - Date.parse(iso) <= MAX_AGE_DAYS * 86_400_000;

/** True when a result names the company (in the title or snippet), and its name is distinctive enough to trust. */
export function namesCompany(r: { title: string; snippet: string }, name: string): boolean {
  const key = filerKey(name);
  if (!key || key.replace(/ /g, "").length < 4) return false;
  return headlineNames(r.title, { name }) || headlineNames(r.snippet, { name });
}

/**
 * Company signals from the results of companyMentionQueries(). Every signal
 * is an observed mention: the search result's title, snippet and link, with
 * the date the engine shows. Nothing is fetched from Reddit or LinkedIn.
 */
export function companyMentionSignals(
  name: string,
  results: { use: CompanyQuery["use"]; query: string; results: (SearchResult | NewsArticle)[] }[],
  opts: { now: number; terms?: readonly Term[] },
): SignalDraft[] {
  const out: SignalDraft[] = [];
  const seen = new Set<string>();
  for (const batch of results) {
    for (const raw of batch.results) {
      const r = raw as SearchResult & Partial<NewsArticle>;
      const url = r.url;
      const date = newsDate(r.date ?? r.at ?? null, opts.now);
      if (!url || !recent(date, opts.now)) continue;
      const text = { title: r.title ?? "", snippet: r.snippet ?? "" };
      const detail = { title: text.title.slice(0, 200), snippet: snippetOf(r as SearchResult), result_date: r.date ?? null, query: batch.query.slice(0, 300), verification: "observed" };
      if (batch.use === "news") {
        if (!headlineNames(text.title, { name }) || !APPOINTMENT.test(text.title) || !EXEC.test(text.title)) continue;
        const key = `news:${url.toLowerCase().replace(/[?#].*$/, "")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: "leadership", title: `Appointment news: ${text.title}`.slice(0, 300), reason: "Leadership appointment in the news", detail: { ...detail, platform: "news", publisher: r.publisher ?? null }, strength: 0.75, eventAt: date, source: "serper_news", sourceUrl: url, dedupeKey: key.slice(0, 300) });
        continue;
      }
      const platform = platformOf(url);
      const key = mentionUrlKey(url);
      if (!platform || !key || seen.has(key) || !namesCompany(text, name)) continue;
      if (batch.use === "reddit") {
        if (platform !== "reddit") continue;
        const complaint = COMPLAINT.test(`${text.title} ${text.snippet}`);
        seen.add(key);
        out.push({
          kind: "mention",
          title: `${complaint ? "Complaint on Reddit" : "Mentioned on Reddit"}: ${text.title}`.slice(0, 300),
          reason: complaint ? "Complaint about them on Reddit" : "Discussed on Reddit",
          detail: { ...detail, platform, complaint },
          strength: complaint ? 0.55 : 0.35,
          eventAt: date,
          source: "serper_reddit",
          sourceUrl: url,
          dedupeKey: `mention:${key}`.slice(0, 300),
        });
      } else if (batch.use === "linkedin_jobs") {
        // "Acme hiring Product Manager in London | LinkedIn"
        const m = /^(.{2,120}?)\s+hiring\s+(.{2,140}?)(?:\s+in\s+(.{2,120}?))?\s*(?:\|\s*LinkedIn)?$/i.exec(text.title);
        if (platform !== "linkedin" || !m || !headlineNames(m[1]!, { name })) continue;
        const role = m[2]!.trim();
        const fits = (opts.terms ?? []).filter((t) => termMatches(t, `${role} ${text.snippet}`)).map((t) => t.phrase);
        seen.add(key);
        out.push({
          kind: "hiring",
          title: `LinkedIn job post: ${role}${m[3] ? ` (${m[3].trim()})` : ""}`.slice(0, 300),
          reason: fits.length ? `Hiring for a role that mentions ${fits.slice(0, 2).join(", ")}` : `Hiring: ${role}`.slice(0, 200),
          detail: { ...detail, platform, role, location: m[3]?.trim() ?? null, matched_terms: fits },
          strength: fits.length ? 0.75 : 0.55,
          eventAt: date,
          source: "serper_linkedin",
          sourceUrl: url,
          dedupeKey: `linkedin_job:${key}`.slice(0, 300),
        });
      } else if (batch.use === "linkedin_posts") {
        const all = `${text.title} ${text.snippet}`;
        if (platform !== "linkedin" || !APPOINTMENT.test(all) || !EXEC.test(all)) continue;
        seen.add(key);
        out.push({
          kind: "leadership",
          title: `Appointment post on LinkedIn: ${text.title}`.slice(0, 300),
          reason: "Leadership appointment posted on LinkedIn",
          detail: { ...detail, platform },
          strength: 0.6,
          eventAt: date,
          source: "serper_linkedin",
          sourceUrl: url,
          dedupeKey: `linkedin_post:${key}`.slice(0, 300),
        });
      }
    }
  }
  return out;
}

export type MarketMention = { platform: MentionPlatform; kind: MarketMentionKind; topic: string; title: string; snippet: string; url: string; urlKey: string; postedAt: string | null; query: string };

const SWITCHING = /\b(alternative(s)? to|alternatives\b|switch(ing|ed)? (from|away)|moving (away )?from|migrat(e|ing) (from|away)|replace|replacing|leaving|ditch(ing)?|cancel(l?ing|l?ed))\b/i;
const LOOKING = /\b(looking for|recommend(ation|ations|ed)?|any suggestions|suggest(ions)?|can anyone|who do you use|what do you use|need (a|an)|searching for|in the market for)\b/i;

/** The posts in a topic search that really are about switching or looking for a provider. */
export function marketMentions(q: TopicQuery, results: readonly SearchResult[], opts: { now: number; terms: readonly Term[] }): MarketMention[] {
  const out: MarketMention[] = [];
  for (const r of results) {
    const platform = platformOf(r.url);
    const urlKey = mentionUrlKey(r.url);
    const postedAt = newsDate(r.date ?? null, opts.now);
    if (!platform || platform !== q.platform || !urlKey || !recent(postedAt, opts.now)) continue;
    const all = `${r.title} ${r.snippet}`;
    if (q.kind === "switching") {
      if (!SWITCHING.test(all) || !new RegExp(`\\b${q.topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(all)) continue;
    } else {
      const term = opts.terms.find((t) => t.phrase === q.topic);
      if (!LOOKING.test(all) || !term || !termMatches(term, all)) continue;
    }
    out.push({ platform, kind: q.kind, topic: q.topic.slice(0, 120), title: r.title.slice(0, 300), snippet: r.snippet.slice(0, 500), url: r.url.slice(0, 2000), urlKey, postedAt, query: q.query.slice(0, 500) });
  }
  return out;
}
