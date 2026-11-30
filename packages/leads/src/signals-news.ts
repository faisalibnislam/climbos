// News signals from the GDELT Project's DOC 2.0 API (free and open; GDELT
// asks to be credited: "Source: The GDELT Project, https://www.gdeltproject.org").
// One request per company: its name as a phrase, English, the last three
// months, newest first. GDELT asks for no more than one request every five
// seconds, which callers keep (pace).
//
// Company names are ambiguous ("Notion", "Apple"), so an article counts only
// when it is on the company's own domain, or its headline names the company
// and something else ties it to the company: a distinctive multi-word name
// with the company's city, state, industry word or domain in the headline.
// No match beats a wrong one.
//
// Headlines are classified with cheap rules first (after Signal Prospector's
// prospector/signals/news.py, MIT): funding, expansion, leadership, launch,
// partnership. One clear class becomes that kind of signal; none or several
// stay generic news, marked ambiguous so AI can classify them later within
// credits.

import { createHash } from "node:crypto";
import { Agent, fetch as undiciFetch } from "undici";
import { domainLabel } from "./company-names";
import type { SignalDraft } from "./hiring";
import { safeFetch, type FetchLike } from "./http";
import { filerKey, usStateOf, type RegisterCompany } from "./signals-registers";
import { US_STATES } from "./us-states";

const STATE_NAME = new Map(Object.entries(US_STATES).map(([name, code]) => [code, name]));

export const GDELT_DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc";
export const GDELT_ATTRIBUTION = "Source: The GDELT Project (gdeltproject.org)";
/** At least this long between two GDELT requests. */
export const GDELT_GAP_MS = 5_500;

export type NewsClass = "funding" | "expansion" | "leadership" | "launch" | "partnership";

const RULES: [NewsClass, RegExp][] = [
  ["funding", /\b(raises?|raised|raising|funding round|funding|series [a-f]\b|seed round|pre-seed|secures \$|closes \$|valuation|backed by|investment from)\b/i],
  ["expansion", /\b(opens?|opening|expands?|expanding|expansion|new (?:office|offices|location|locations|store|stores|headquarters|hq|plant|factory|facility|warehouse|clinic|branch)|enters? (?:the )?[\w\s-]{0,30}market|acquires?|acquired|acquisition of)\b/i],
  ["leadership", /\b(appoints?|appointed|names? (?:new )?[\w\s-]{0,30}(?:ceo|cfo|cto|coo|cmo|cro|president|chief|chair)|new (?:ceo|cfo|cto|coo|cmo|president|chief executive)|hires? [\w\s-]{0,30}(?:ceo|chief|president)|steps? down|to step down|joins as|promoted to)\b/i],
  ["launch", /\b(launch(?:es|ed|ing)?|unveils?|unveiled|introduces?|introduced|debuts?|rolls? out|releases? new)\b/i],
  ["partnership", /\b(partners? with|partnered with|partnership|teams? up|collaborat\w+ with|alliance|joins forces|signs? (?:a )?(?:deal|agreement))\b/i],
];

/** The classes a headline matches (empty when none). */
export function classifyHeadline(title: string): NewsClass[] {
  return RULES.filter(([, re]) => re.test(title)).map(([c]) => c);
}

const CLASS_TO: Record<NewsClass, { kind: SignalDraft["kind"]; strength: number; label: string }> = {
  funding: { kind: "funding", strength: 0.75, label: "In the news: raised money" },
  expansion: { kind: "expansion", strength: 0.7, label: "In the news: expanding" },
  leadership: { kind: "leadership", strength: 0.7, label: "In the news: new leadership" },
  launch: { kind: "news", strength: 0.55, label: "In the news: launched something new" },
  partnership: { kind: "news", strength: 0.55, label: "In the news: new partnership" },
};

/** The kind, strength and reason a headline class becomes ("other": plain news). */
export function newsClassSignal(c: NewsClass | "other"): { kind: SignalDraft["kind"]; strength: number; reason: string } {
  if (c === "other") return { kind: "news", strength: 0.45, reason: "In the news" };
  const x = CLASS_TO[c];
  return { kind: x.kind, strength: x.strength, reason: x.label };
}

export type GdeltArticle = { url: string; title: string; seendate: string; domain: string; language?: string };

export function parseGdelt(body: string): GdeltArticle[] {
  // GDELT answers plain text (not JSON) for a bad query.
  if (!body.trim().startsWith("{")) return [];
  let json: { articles?: unknown };
  try {
    json = JSON.parse(body) as { articles?: unknown };
  } catch {
    return [];
  }
  const out: GdeltArticle[] = [];
  for (const a of Array.isArray(json.articles) ? json.articles : []) {
    const r = a as Record<string, unknown>;
    if (typeof r.url !== "string" || !/^https?:\/\//.test(r.url) || typeof r.title !== "string" || typeof r.seendate !== "string") continue;
    out.push({ url: r.url, title: r.title.replace(/\s+/g, " ").replace(/\s+([,.:;!?])/g, "$1").trim(), seendate: r.seendate, domain: typeof r.domain === "string" ? r.domain.toLowerCase() : "", language: typeof r.language === "string" ? r.language : undefined });
  }
  return out;
}

/** "20261125T103000Z" -> ISO. */
export function gdeltDate(s: string): string | null {
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

export function gdeltUrl(name: string, opts: { timespan?: string; max?: number } = {}): string {
  const phrase = name.replace(/["()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  const u = new URL(GDELT_DOC_API);
  u.searchParams.set("query", `"${phrase}" sourcelang:english`);
  u.searchParams.set("mode", "ArtList");
  u.searchParams.set("format", "json");
  u.searchParams.set("maxrecords", String(opts.max ?? 50));
  u.searchParams.set("timespan", opts.timespan ?? "3months");
  u.searchParams.set("sort", "DateDesc");
  return u.href;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hostOf = (d: string) => d.toLowerCase().replace(/^www\./, "");

/** Words that tie a headline to this company besides its name. */
function contextWords(c: RegisterCompany & { category?: string | null }): string[] {
  const out: string[] = [];
  if (c.city?.trim()) out.push(c.city.trim());
  const st = usStateOf(c);
  if (st && STATE_NAME.has(st)) out.push(STATE_NAME.get(st)!);
  for (const w of (c.category ?? "").split(/[^A-Za-z]+/)) if (w.length >= 5) out.push(w);
  if (c.domain) out.push(hostOf(c.domain));
  return out;
}

/**
 * How sure we are an article is about this company: 2 or more counts. Its
 * own domain is 2; otherwise the headline must name the company (whole
 * words), plus 1 for a distinctive name (two or more words), 1 for a context
 * word, 1 for the domain spelled in the headline.
 */
export function articleMatch(a: GdeltArticle, c: RegisterCompany & { category?: string | null }): number {
  const own = c.domain ? hostOf(c.domain) : "";
  if (own && (hostOf(a.domain) === own || hostOf(a.domain).endsWith(`.${own}`))) return 2;
  const name = c.name.replace(/\s+/g, " ").trim();
  const key = filerKey(name);
  if (!key || key.length < 3) return 0;
  const named = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(name)}(?=$|[^\\p{L}\\p{N}])`, "iu").test(a.title) || new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(key)}(?=$|[^\\p{L}\\p{N}])`, "iu").test(a.title);
  if (!named) return 0;
  let score = 0;
  if (key.split(" ").length >= 2 && key.replace(/ /g, "").length >= 9) score += 1;
  const t = a.title.toLowerCase();
  if (contextWords(c).some((w) => t.includes(w.toLowerCase()))) score += 1;
  if (own && (t.includes(own) || (domainLabel(own).length >= 6 && domainLabel(own) !== key.replace(/ /g, "") && t.includes(domainLabel(own))))) score += 1;
  return score;
}

const urlKey = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 24);

/** Signals from a GDELT answer: matched articles only, at most 3 (newest first), one per headline. */
export function newsSignals(articles: readonly GdeltArticle[], c: RegisterCompany & { category?: string | null }): SignalDraft[] {
  const out: SignalDraft[] = [];
  const seenTitles = new Set<string>();
  for (const a of articles) {
    if (articleMatch(a, c) < 2) continue;
    const at = gdeltDate(a.seendate);
    const titleKey = a.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!at || seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);
    const classes = classifyHeadline(a.title);
    const clear = classes.length === 1 ? CLASS_TO[classes[0]!] : null;
    const headline = a.title.length > 140 ? `${a.title.slice(0, 139).replace(/\s+\S*$/, "")}…` : a.title;
    out.push({
      kind: clear?.kind ?? "news",
      title: `${headline} (${a.domain || "news"})`.slice(0, 300),
      reason: (clear?.label ?? "In the news").slice(0, 200),
      detail: { headline: a.title.slice(0, 300), domain: a.domain, classes, ambiguous: !clear, seen: at },
      strength: clear?.strength ?? 0.45,
      eventAt: at,
      source: "gdelt",
      sourceUrl: a.url.slice(0, 2000),
      dedupeKey: `gdelt:${urlKey(a.url)}`,
    });
    if (out.length >= 3) break;
  }
  return out;
}

// GDELT's API is slow to finish a TLS handshake (about 10 s, measured with
// curl and Node alike), longer than Node's default 10 s connect timeout.
let gdeltAgent: Agent | null = null;
const gdeltFetch: FetchLike = ((url: string, init?: RequestInit) => {
  gdeltAgent ??= new Agent({ connect: { timeout: 30_000 } });
  return undiciFetch(url, { ...(init as object), dispatcher: gdeltAgent } as Parameters<typeof undiciFetch>[1]);
}) as unknown as FetchLike;

export async function detectNews(c: RegisterCompany & { category?: string | null }, opts: { fetch?: FetchLike; pace?: () => Promise<void> } = {}): Promise<SignalDraft[]> {
  if (filerKey(c.name).length < 3) return [];
  await opts.pace?.();
  const res = await safeFetch(gdeltUrl(c.name), { fetch: opts.fetch ?? gdeltFetch, trustedEndpoint: true, accept: "application/json", timeoutMs: 45_000, maxBytes: 2_000_000 });
  if (res.status === 429) throw new Error("GDELT asked us to slow down.");
  if (res.status !== 200) throw new Error(`GDELT answered ${res.status}.`);
  return newsSignals(parseGdelt(res.body), c);
}
