// Government contracts and grants a company won (plan stage 2c, item 5):
// USAspending.gov for US federal awards (https://api.usaspending.gov, free, no
// key) and the UK's Contracts Finder (https://www.contractsfinder.service.gov.uk,
// free, no key). A new award is a budget signal with its amount and agency.
//
// Matching is careful, never fuzzy: a recipient or supplier counts only when
// its name, with punctuation, case and the legal form (Inc, LLC, Ltd...) set
// aside, is the same as the company's name or registered legal name, and the
// company is in that country (or its country isn't known). It is an exact
// match when the country is known and no other recipient shares the name;
// otherwise a "probable match", said so in the signal. Once USAspending has
// matched a recipient exactly, its UEI (Unique Entity ID) is kept and used
// from then on, so awards to a sister company with a similar name never count.
//
// Polite: at most two name searches and two award searches per company in
// USAspending, one or two searches in Contracts Finder, answers cached (names
// a week, awards a day), a clear user agent, and a refusal stops the run.

import { safeFetch, type FetchLike } from "./http";
import type { SignalDraft } from "./hiring";
import { cachedLookup, DAY_MS, type SourceCache } from "./source-cache";

export const USASPENDING_API = "https://api.usaspending.gov/api/v2";
export const CONTRACTS_FINDER_API = "https://www.contractsfinder.service.gov.uk/api/rest/2/search_notices/json";
export const GOV_GAP_MS = 1_000;
/** Awards are read back this far. */
export const GOV_AWARD_DAYS = 365;
/** On the first look, an award this recent is news. */
export const GOV_FIRST_DAYS = 90;
/** Award ids kept between looks. */
export const GOV_KEEP = 150;

export type MatchQuality = "exact" | "probable";

export class GovRefusedError extends Error {
  override name = "GovRefusedError";
}

// ---------- names ----------

/** Legal forms set aside when comparing names (their long forms become these first). */
const LEGAL_FORMS = new Set(["inc", "corp", "ltd", "llc", "llp", "lp", "plc", "co", "pllc", "pc", "gmbh", "ag", "sa", "sas", "sarl", "srl", "spa", "bv", "nv", "pty", "oy", "ab", "as", "aps", "kk", "lda", "cic"]);
const LONG_FORMS: [RegExp, string][] = [
  [/\bincorporated\b/g, "inc"],
  [/\bcorporation\b/g, "corp"],
  [/\blimited\b/g, "ltd"],
  [/\bcompany\b/g, "co"],
  [/\bl\s+l\s+c\b/g, "llc"],
  [/\bl\s+l\s+p\b/g, "llp"],
  [/\bp\s+l\s+c\b/g, "plc"],
];

/**
 * A name's two comparison keys: `strict` keeps the legal form
 * ("palantir technologies inc"), `base` drops it and a leading "the"
 * ("palantir technologies"). "UK" and "Holdings" stay: they name other entities.
 */
export function govNameKeys(raw: string): { strict: string; base: string } {
  let s = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&amp;/g, "&")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  for (const [re, to] of LONG_FORMS) s = s.replace(re, to);
  const words = s.split(" ").filter(Boolean);
  const strict = words.join(" ");
  const base = [...words];
  if (base[0] === "the" && base.length > 1) base.shift();
  while (base.length > 1 && LEGAL_FORMS.has(base[base.length - 1]!)) base.pop();
  // "Acme and Co" -> "acme".
  if (base.length > 2 && base[base.length - 1] === "and") base.pop();
  return { strict, base: base.join(" ") };
}

/** True when a candidate's name is the company's (one of its names) once legal forms are set aside. */
export function sameCompanyName(names: readonly string[], candidate: string): boolean {
  const c = govNameKeys(candidate).base;
  // Very short names ("AB", "X") match too much to trust.
  if (c.replace(/ /g, "").length < 3) return false;
  return names.some((n) => govNameKeys(n).base === c);
}

/**
 * How good a name match is: exact when the company is known to be in the
 * source's country and nothing else found shares the name, else probable.
 */
export function matchQuality(opts: { countryKnown: boolean; ambiguous: boolean }): MatchQuality {
  return opts.countryKnown && !opts.ambiguous ? "exact" : "probable";
}

/** The country to use: the company's (ISO 3166 alpha-2, "UK" read as "GB"), else null. */
export function govCountry(country: string | null | undefined): string | null {
  const c = (country ?? "").trim().toUpperCase();
  if (!c) return null;
  if (c === "UK") return "GB";
  if (c === "USA" || c === "UNITED STATES") return "US";
  if (c === "UNITED KINGDOM") return "GB";
  return /^[A-Z]{2}$/.test(c) ? c : null;
}

export type GovCompany = { name: string | null; legalName?: string | null; country?: string | null; domain?: string | null };

/** The names to search and compare: the company's and its registered legal name, without repeats. */
export function govNames(c: GovCompany): string[] {
  const out: string[] = [];
  for (const n of [c.legalName, c.name]) {
    const t = (n ?? "").trim();
    if (t.length >= 2 && !out.some((o) => govNameKeys(o).strict === govNameKeys(t).strict)) out.push(t);
  }
  return out;
}

// ---------- awards ----------

export type GovAward = {
  source: "usaspending" | "contracts_finder";
  id: string;
  /** "contract" or "grant". */
  type: "contract" | "grant";
  recipient: string;
  amount: number | null;
  currency: "USD" | "GBP";
  agency: string | null;
  subAgency: string | null;
  date: string | null;
  title: string | null;
  url: string;
  match: MatchQuality;
};

export type GovDeps = {
  fetch?: FetchLike;
  cache?: SourceCache | null;
  pace?: () => Promise<void>;
  timeoutMs?: number;
  now?: () => number;
};

async function postJson(url: string, body: unknown, deps: GovDeps, who: string): Promise<unknown> {
  await deps.pace?.();
  const res = await safeFetch(url, {
    fetch: deps.fetch,
    method: "POST",
    body: JSON.stringify(body),
    contentType: "application/json",
    accept: "application/json",
    timeoutMs: deps.timeoutMs ?? 30_000,
    maxBytes: 4_000_000,
    trustedEndpoint: !deps.fetch,
  });
  if (res.status === 429) throw new GovRefusedError(`${who} asked us to slow down (429).`);
  if (res.status >= 500) throw new GovRefusedError(`${who} is having trouble (${res.status}).`);
  if (res.status >= 400) throw new GovRefusedError(`${who} refused the request (${res.status}).`);
  try {
    return JSON.parse(res.body);
  } catch {
    throw new GovRefusedError(`${who} sent an answer that isn't JSON.`);
  }
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export type UsRecipient = { name: string; uei: string; amount: number };

/** USAspending's recipient search answer as recipients (one per UEI, the largest amount kept). */
export function parseUsRecipients(body: unknown): UsRecipient[] {
  const rows = (body as { results?: unknown[] } | null)?.results;
  if (!Array.isArray(rows)) return [];
  const byUei = new Map<string, UsRecipient>();
  for (const r of rows as Record<string, unknown>[]) {
    const name = str(r.name);
    const uei = str(r.uei);
    if (!name || !uei) continue;
    const amount = num(r.amount) ?? 0;
    const prev = byUei.get(uei);
    if (!prev || amount > prev.amount) byUei.set(uei, { name, uei, amount });
  }
  return [...byUei.values()];
}

/**
 * The recipient that is the company: one whose name matches (legal form set
 * aside). Several different UEIs sharing the name make it probable.
 */
export function pickUsRecipient(recipients: readonly UsRecipient[], c: GovCompany): { recipient: UsRecipient; match: MatchQuality } | null {
  const names = govNames(c);
  const hits = recipients.filter((r) => sameCompanyName(names, r.name));
  if (!hits.length) return null;
  const best = [...hits].sort((a, b) => b.amount - a.amount)[0]!;
  return { recipient: best, match: matchQuality({ countryKnown: govCountry(c.country) === "US", ambiguous: new Set(hits.map((h) => h.uei)).size > 1 }) };
}

/** USAspending award rows for one UEI (rows for other recipients, such as a sister company, left out). */
export function parseUsAwards(body: unknown, uei: string, type: "contract" | "grant", match: MatchQuality): GovAward[] {
  const rows = (body as { results?: unknown[] } | null)?.results;
  if (!Array.isArray(rows)) return [];
  const out: GovAward[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (str(r["Recipient UEI"]) !== uei) continue;
    const id = str(r.generated_internal_id);
    if (!id) continue;
    out.push({
      source: "usaspending",
      id,
      type,
      recipient: str(r["Recipient Name"]) ?? "",
      amount: num(r["Award Amount"]),
      currency: "USD",
      agency: str(r["Awarding Agency"]),
      subAgency: str(r["Awarding Sub Agency"]),
      date: str(r["Base Obligation Date"]) ?? str(r["Start Date"]),
      title: str(r.Description)?.slice(0, 200) ?? null,
      url: `https://www.usaspending.gov/award/${encodeURIComponent(id)}`,
      match,
    });
  }
  return out;
}

const US_TYPES = { contract: ["A", "B", "C", "D"], grant: ["02", "03", "04", "05"] } as const;

/** The award search body for one UEI and award group, newest first, new awards in the last GOV_AWARD_DAYS days. */
export function usAwardsQuery(uei: string, type: "contract" | "grant", now: number) {
  const dateField = type === "contract" ? "Base Obligation Date" : "Start Date";
  return {
    filters: { recipient_search_text: [uei], award_type_codes: US_TYPES[type], time_period: [{ start_date: isoDay(now - GOV_AWARD_DAYS * DAY_MS), end_date: isoDay(now), date_type: "new_awards_only" }] },
    fields: ["Award ID", "Recipient Name", "Recipient UEI", "Award Amount", "Awarding Agency", "Awarding Sub Agency", "Start Date", ...(type === "contract" ? ["Base Obligation Date"] : []), "Description", "generated_internal_id"],
    sort: dateField,
    order: "desc",
    limit: 25,
    page: 1,
  };
}

export type UsReading = { recipient: { name: string; uei: string; match: MatchQuality } | null; awards: GovAward[] };

/**
 * US federal awards to the company in the last year. With a UEI matched
 * before (`known`), it's used directly; else the company's names are searched
 * (cached a week) and only a matching recipient's awards are read.
 */
export async function readUsAwards(c: GovCompany, known: { name: string; uei: string; match: MatchQuality } | null, deps: GovDeps = {}): Promise<UsReading> {
  const now = deps.now?.() ?? Date.now();
  let recipient = known;
  if (!recipient) {
    const found: UsRecipient[] = [];
    for (const name of govNames(c)) {
      const { value } = await cachedLookup(deps.cache, `usaspending:recipients:v1:${govNameKeys(name).strict}`, 7 * DAY_MS, async () =>
        parseUsRecipients(await postJson(`${USASPENDING_API}/recipient/`, { keyword: name.slice(0, 100), award_type: "all", limit: 50, page: 1, order: "desc", sort: "amount" }, deps, "USAspending")),
      );
      for (const r of value) if (!found.some((f) => f.uei === r.uei)) found.push(r);
    }
    const pick = pickUsRecipient(found, c);
    recipient = pick ? { name: pick.recipient.name, uei: pick.recipient.uei, match: pick.match } : null;
  }
  if (!recipient) return { recipient: null, awards: [] };
  const awards: GovAward[] = [];
  for (const type of ["contract", "grant"] as const) {
    const { value } = await cachedLookup(deps.cache, `usaspending:awards:v1:${recipient.uei}:${type}:${isoDay(now)}`, DAY_MS, async () =>
      (await postJson(`${USASPENDING_API}/search/spending_by_award/`, usAwardsQuery(recipient!.uei, type, now), deps, "USAspending")) as unknown,
    );
    awards.push(...parseUsAwards(value, recipient.uei, type, recipient.match));
  }
  return { recipient, awards };
}

/** Contracts Finder's search answer as awards to the company (supplier names compared carefully). */
export function parseContractsFinder(body: unknown, c: GovCompany): GovAward[] {
  const list = (body as { noticeList?: unknown[] } | null)?.noticeList;
  if (!Array.isArray(list)) return [];
  const names = govNames(c);
  const countryKnown = govCountry(c.country) === "GB";
  const out: GovAward[] = [];
  for (const n of list as { item?: Record<string, unknown> }[]) {
    const i = n.item ?? {};
    const id = str(i.id);
    const supplier = str(i.awardedSupplier)?.replace(/&amp;/g, "&");
    if (!id || !supplier) continue;
    // A notice may name several suppliers, one per line or separated by semicolons.
    const named = supplier.split(/\s*(?:;|\n|\r)\s*/).find((s) => sameCompanyName(names, s));
    if (!named) continue;
    const value = num(i.awardedValue);
    out.push({
      source: "contracts_finder",
      id,
      type: "contract",
      recipient: named,
      amount: value && value > 0 ? value : null,
      currency: "GBP",
      agency: str(i.organisationName)?.replace(/&amp;/g, "&") ?? null,
      subAgency: null,
      date: str(i.awardedDate)?.slice(0, 10) ?? str(i.publishedDate)?.slice(0, 10) ?? null,
      title: str(i.title)?.replace(/&amp;/g, "&").slice(0, 200) ?? null,
      url: `https://www.contractsfinder.service.gov.uk/Notice/${encodeURIComponent(id)}`,
      // UK company names are unique on the register whatever the legal form, so only the country is in doubt.
      match: matchQuality({ countryKnown, ambiguous: false }),
    });
  }
  return out;
}

/** UK contracts awarded to the company in the last year (one keyword search per name, cached a day). */
export async function readUkAwards(c: GovCompany, deps: GovDeps = {}): Promise<GovAward[]> {
  const now = deps.now?.() ?? Date.now();
  const out: GovAward[] = [];
  for (const name of govNames(c)) {
    const { value } = await cachedLookup(deps.cache, `contracts_finder:v1:${govNameKeys(name).strict}:${isoDay(now)}`, DAY_MS, async () =>
      postJson(
        CONTRACTS_FINDER_API,
        {
          searchCriteria: { types: ["Contract"], statuses: ["Awarded"], keyword: govNameKeys(name).base.slice(0, 100), publishedFrom: `${isoDay(now - GOV_AWARD_DAYS * DAY_MS)}T00:00:00`, publishedTo: `${isoDay(now)}T23:59:59` },
          size: 100,
        },
        deps,
        "Contracts Finder",
      ),
    );
    for (const a of parseContractsFinder(value, c)) if (!out.some((o) => o.id === a.id)) out.push(a);
  }
  return out;
}

// ---------- signals and state ----------

/** "$4.9M", "£239,487". */
export function formatAmount(amount: number | null, currency: "USD" | "GBP"): string | null {
  if (amount === null || amount <= 0) return null;
  const sym = currency === "USD" ? "$" : "£";
  if (amount >= 1e9) return `${sym}${(amount / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (amount >= 1e6) return `${sym}${(amount / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  return `${sym}${Math.round(amount).toLocaleString("en-US")}`;
}

const SOURCE_NAME = { usaspending: "USAspending.gov", contracts_finder: "Contracts Finder" } as const;

/** Strength by size: a larger award says more about a budget. */
function awardStrength(a: GovAward): number {
  const usd = (a.amount ?? 0) * (a.currency === "GBP" ? 1.25 : 1);
  const base = usd >= 1e6 ? 0.8 : usd >= 1e5 ? 0.7 : 0.6;
  return a.match === "exact" ? base : Math.round(base * 0.6 * 100) / 100;
}

export type GovState = { us?: { name: string; uei: string; match: MatchQuality } | null; awards: string[]; count_12m: number; total_usd_12m: number; total_gbp_12m: number; at: string };

/**
 * Budget signals for awards not seen before (on the first look, those dated
 * in the last GOV_FIRST_DAYS days), the newest 3. Each names the amount and
 * the agency, and says "probable match" when the match isn't exact.
 */
export function govSignals(awards: readonly GovAward[], prev: GovState | null, opts: { now?: number } = {}): SignalDraft[] {
  const now = opts.now ?? Date.now();
  const known = new Set(prev?.awards ?? []);
  const out: SignalDraft[] = [];
  for (const a of awards) {
    if (known.has(`${a.source}:${a.id}`)) continue;
    const at = a.date ? Date.parse(`${a.date.slice(0, 10)}T00:00:00Z`) : NaN;
    if (!prev && (!Number.isFinite(at) || now - at > GOV_FIRST_DAYS * DAY_MS)) continue;
    const amount = formatAmount(a.amount, a.currency);
    const agency = a.agency ? `${a.agency}${a.subAgency && a.subAgency !== a.agency ? ` (${a.subAgency})` : ""}` : "a public body";
    const what = a.type === "grant" ? "grant" : "contract";
    const probable = a.match === "probable" ? "Probable match: " : "";
    out.push({
      kind: "budget",
      title: `${probable}Won ${amount ? `a ${amount} ${what}` : `a ${what}`} from ${agency} (${SOURCE_NAME[a.source]})`.slice(0, 300),
      reason: `Won ${amount ? `a ${amount} ` : "a "}government ${what}`,
      detail: { award_id: a.id, type: a.type, amount: a.amount, currency: a.currency, agency: a.agency, sub_agency: a.subAgency, recipient: a.recipient, date: a.date, title: a.title, match: a.match },
      strength: awardStrength(a),
      eventAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
      source: a.source,
      sourceUrl: a.url,
      dedupeKey: `${a.source}:${a.id}`,
    });
  }
  return out.sort((a, b) => String(b.eventAt).localeCompare(String(a.eventAt))).slice(0, 3);
}

export function govState(awards: readonly GovAward[], prev: GovState | null, us: GovState["us"], at: string): GovState {
  const ids = [...new Set([...(prev?.awards ?? []), ...awards.map((a) => `${a.source}:${a.id}`)])].slice(-GOV_KEEP);
  const sum = (cur: "USD" | "GBP") => Math.round(awards.filter((a) => a.currency === cur).reduce((s, a) => s + (a.amount ?? 0), 0));
  return { ...(us !== undefined ? { us } : {}), awards: ids, count_12m: awards.length, total_usd_12m: sum("USD"), total_gbp_12m: sum("GBP"), at };
}

export function describeGov(awards: readonly GovAward[], checked: string[], us: GovState["us"]): string {
  if (!checked.length) return "Not a US or UK company: no government awards to look up.";
  if (!awards.length) return `No government contracts or grants in the last year (${checked.join(" and ")}).`;
  const usd = formatAmount(awards.filter((a) => a.currency === "USD").reduce((s, a) => s + (a.amount ?? 0), 0), "USD");
  const gbp = formatAmount(awards.filter((a) => a.currency === "GBP").reduce((s, a) => s + (a.amount ?? 0), 0), "GBP");
  const probable = awards.some((a) => a.match === "probable") ? " (probable match)" : "";
  const totals = [usd, gbp].filter(Boolean).join(" and ");
  return `${awards.length} government award${awards.length === 1 ? "" : "s"} in the last year${totals ? `, ${totals} in all` : ""}${probable}${us ? `; USAspending recipient ${us.name} (UEI ${us.uei})` : ""}.`;
}

/**
 * Reads both sources as they apply: USAspending for a US company (or one of
 * unknown country), Contracts Finder for a UK one (or unknown). A company in
 * another country is skipped.
 */
export async function readGovAwards(c: GovCompany, prev: GovState | null, deps: GovDeps = {}): Promise<{ awards: GovAward[]; us: GovState["us"]; checked: string[] }> {
  const country = govCountry(c.country);
  if (!govNames(c).length) return { awards: [], us: undefined, checked: [] };
  const awards: GovAward[] = [];
  const checked: string[] = [];
  let us: GovState["us"] = undefined;
  if (!country || country === "US") {
    // Only an exact match's UEI is reused; a probable one is searched again (it may become exact).
    const known = prev?.us && prev.us.match === "exact" ? prev.us : null;
    const r = await readUsAwards(c, known, deps);
    us = r.recipient;
    awards.push(...r.awards);
    checked.push("USAspending.gov");
  }
  if (!country || country === "GB") {
    awards.push(...(await readUkAwards(c, deps)));
    checked.push("Contracts Finder");
  }
  return { awards, us, checked };
}
