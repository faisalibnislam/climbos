// Reported financials (docs/intelligence-plan.md step 2): figures a company
// filed itself, each kept exactly as reported with its period, currency,
// filing and source, never mixed with estimates (company_financials holds
// reported figures only; its basis column says so). Consecutive annual
// periods give growth and decline signals.
//
//   sec_edgar        US filers: SEC EDGAR XBRL company concepts (data.sec.gov,
//                    free, no key; a User-Agent naming the app and a contact,
//                    at most 10 requests a second). Annual 10-K / 20-F / 40-F
//                    facts only: revenue, net income, total assets.
//   companies_house  UK companies: the latest accounts in the filing history,
//                    and, when they were filed as inline XBRL (most small
//                    companies' software filings; large companies usually file
//                    PDFs, which are not read), the tagged figures. A figure is
//                    used only when it is in an ISO currency, its context has
//                    no dimensions, and every tag for that period agrees.

import { companiesHouseUrl, COMPANIES_HOUSE_API } from "../companies-house";
import { secCompanyUrl } from "../edgar";
import type { SignalDraft } from "../hiring";
import { sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./adapter";

export type FinancialSource = "sec_edgar" | "companies_house";
export type FinancialMetric = "revenue" | "net_income" | "total_assets" | "net_assets" | "total_assets_less_current_liabilities" | "current_assets" | "cash";

export const METRIC_LABEL: Record<FinancialMetric, string> = {
  revenue: "Revenue",
  net_income: "Net income",
  total_assets: "Total assets",
  net_assets: "Net assets",
  total_assets_less_current_liabilities: "Total assets less current liabilities",
  current_assets: "Current assets",
  cash: "Cash at bank",
};

/** One figure as the company reported it. */
export type ReportedFigure = {
  source: FinancialSource;
  metric: FinancialMetric;
  /** Null for a balance-sheet (point in time) figure. */
  periodStart: string | null;
  periodEnd: string;
  value: number;
  currency: string;
  fiscalYear: number | null;
  /** 10-K, 20-F, or the Companies House accounts type. */
  form: string | null;
  filed: string | null;
  /** The XBRL concept it was read from ("us-gaap:Assets", "core:NetAssetsLiabilities"). */
  concept: string;
  /** SEC accession number or Companies House transaction id. */
  filingId: string | null;
  sourceUrl: string;
};

export const FINANCIAL_ADAPTERS: Record<FinancialSource, SourceAdapterInfo> = {
  sec_edgar: {
    id: "sec_edgar",
    name: "SEC EDGAR XBRL",
    homepage: "https://www.sec.gov/search-filings/edgar-application-programming-interfaces",
    auth: { kind: "none" },
    rateLimit: { requests: 1, perMs: 150, published: "10 requests a second in total; a User-Agent with the app and a contact email is required" },
    retry: { attempts: 3, baseMs: 2_000, maxWaitMs: 30_000 },
    cost: "Free",
    terms: "Public SEC information may be copied or further distributed; cite the SEC as the source.",
    attribution: "Source: SEC EDGAR (U.S. Securities and Exchange Commission)",
    checked: "2026-12-01",
  },
  companies_house: {
    id: "companies_house",
    name: "Companies House",
    homepage: "https://developer-specs.company-information.service.gov.uk/",
    auth: { kind: "key", provider: "companies_house" },
    rateLimit: { requests: 1, perMs: 600, published: "600 requests per 5 minutes per key, then 429 for the rest of the window" },
    retry: { attempts: 2, baseMs: 5_000, maxWaitMs: 60_000 },
    cost: "Free (API key from the Companies House developer hub)",
    terms: "Companies House imposes no rules on how public register information is used; officer personal data stays out of climbOS signals.",
    attribution: "Source: Companies House",
    checked: "2026-12-01",
  },
};

export const financialClient = (source: FinancialSource, deps: SourceClientDeps = {}) => sourceClient(FINANCIAL_ADAPTERS[source], deps);

type Json = Record<string, unknown>;
const DAY = 86_400_000;
const days = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY;
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

// ---------------------------------------------------------------------------
// SEC EDGAR company concepts
// ---------------------------------------------------------------------------

export const SEC_CONCEPT_API = "https://data.sec.gov/api/xbrl/companyconcept";
/** Which us-gaap concepts carry each metric, in order of preference (companies move between revenue tags over the years). */
export const SEC_CONCEPTS: Record<"revenue" | "net_income" | "total_assets", string[]> = {
  revenue: ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax"],
  net_income: ["NetIncomeLoss"],
  total_assets: ["Assets"],
};
const ANNUAL_FORMS = new Set(["10-K", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A", "10-KT"]);
const DURATION: Record<string, boolean> = { revenue: true, net_income: true, total_assets: false };

export const secConceptUrl = (cik: string, concept: string) => `${SEC_CONCEPT_API}/CIK${cik.replace(/\D/g, "").padStart(10, "0")}/us-gaap/${concept}.json`;
const filingUrl = (cik: string, accn: string) => `https://www.sec.gov/Archives/edgar/data/${Number(cik.replace(/\D/g, ""))}/${accn.replace(/-/g, "")}/`;

/**
 * Annual figures in one company-concept answer: facts from annual reports
 * (fp FY, an annual form) whose period is a year (350-380 days) for income
 * figures; one per period end, the latest filing winning (amendments).
 */
export function parseSecConcept(body: unknown, metric: keyof typeof SEC_CONCEPTS, cik: string): ReportedFigure[] {
  const b = body as Json | null;
  const tag = typeof b?.tag === "string" ? b.tag : null;
  const units = (b?.units ?? {}) as Record<string, unknown>;
  if (!tag) return [];
  const byEnd = new Map<string, ReportedFigure>();
  for (const [unit, facts] of Object.entries(units)) {
    if (!/^[A-Z]{3}$/.test(unit) || !Array.isArray(facts)) continue;
    for (const f of facts as Json[]) {
      const end = f.end;
      const val = typeof f.val === "number" && Number.isFinite(f.val) ? f.val : null;
      const form = typeof f.form === "string" ? f.form : "";
      if (!isDay(end) || val === null || f.fp !== "FY" || !ANNUAL_FORMS.has(form)) continue;
      const start = isDay(f.start) ? f.start : null;
      if (DURATION[metric]) {
        if (!start) continue;
        const len = days(start, end);
        if (len < 350 || len > 380) continue;
      } else if (start) continue;
      const filed = isDay(f.filed) ? f.filed : null;
      const accn = typeof f.accn === "string" ? f.accn : null;
      const prev = byEnd.get(end);
      if (prev && (prev.filed ?? "") >= (filed ?? "")) continue;
      byEnd.set(end, {
        source: "sec_edgar",
        metric,
        periodStart: start,
        periodEnd: end,
        value: val,
        currency: unit,
        fiscalYear: Number(end.slice(0, 4)),
        form,
        filed,
        concept: `us-gaap:${tag}`,
        filingId: accn,
        sourceUrl: accn ? filingUrl(cik, accn) : secCompanyUrl(cik),
      });
    }
  }
  return [...byEnd.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

/**
 * A US filer's annual revenue, net income and total assets (the last
 * `years`), from up to six small requests. A concept the company doesn't use
 * answers 404 and is skipped; revenue comes from the first concept with
 * annual figures, later ones only filling years it doesn't have.
 */
export async function readSecFinancials(client: SourceClient, cik: string, opts: { userAgent: string; years?: number; now?: number }): Promise<ReportedFigure[]> {
  const out: ReportedFigure[] = [];
  for (const metric of ["revenue", "net_income", "total_assets"] as const) {
    const have = new Set<string>();
    for (const concept of SEC_CONCEPTS[metric]) {
      const r = await client.json<Json>({ url: secConceptUrl(cik, concept), userAgent: opts.userAgent, okStatuses: [404], accept: "application/json", maxBytes: 20_000_000 });
      if (r.status === 404 || !r.body) continue;
      for (const f of parseSecConcept(r.body, metric, cik)) {
        if (have.has(f.periodEnd)) continue;
        have.add(f.periodEnd);
        out.push(f);
      }
    }
  }
  const cutoff = `${new Date(opts.now ?? Date.now()).getUTCFullYear() - (opts.years ?? 6)}-01-01`;
  return out.filter((f) => f.periodEnd >= cutoff);
}

// ---------------------------------------------------------------------------
// Companies House accounts (inline XBRL)
// ---------------------------------------------------------------------------

export const CH_DOCUMENT_API = "https://document-api.company-information.service.gov.uk";

/** Local names (any taxonomy prefix) for each metric in UK accounts. */
const CH_CONCEPTS: Record<string, FinancialMetric> = {
  TurnoverRevenue: "revenue",
  Turnover: "revenue",
  Revenue: "revenue",
  ProfitLoss: "net_income",
  ProfitLossForPeriod: "net_income",
  NetAssetsLiabilities: "net_assets",
  NetAssetsLiabilitiesIncludingPensionAssetLiability: "net_assets",
  TotalAssetsLessCurrentLiabilities: "total_assets_less_current_liabilities",
  CurrentAssets: "current_assets",
  CashBankOnHand: "cash",
  CashBankInHand: "cash",
};

type Ctx = { start: string | null; end: string | null; instant: string | null; dimensional: boolean };

const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1] ?? null;
const stripTags = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/g, " ").trim();

/** The number an ix:nonFraction shows, with its format, scale and sign; null when it can't be read. */
export function ixNumber(text: string, opts: { format: string | null; scale: string | null; sign: string | null }): number | null {
  const fmt = (opts.format ?? "").toLowerCase();
  const raw = stripTags(text);
  let n: number;
  if (/zerodash|fixed-?zero|nocontent/.test(fmt) || /^[-–—]$/.test(raw)) n = 0;
  else {
    let s = raw.replace(/[\s ]/g, "");
    if (/numcommadecimal|num-comma-decimal/.test(fmt)) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    n = Number(s);
  }
  const scale = opts.scale && /^-?\d+$/.test(opts.scale) ? Number(opts.scale) : 0;
  n *= 10 ** scale;
  return opts.sign === "-" ? -n : n;
}

/**
 * The figures in an inline XBRL accounts document, for the periods it
 * reports (usually this year and last year's comparatives). Facts in
 * dimensional contexts, non-currency units or with tags that disagree for the
 * same period are left out.
 */
export function parseIxbrlAccounts(html: string, meta: { companyNumber: string; filingId: string | null; filed: string | null; form: string | null; url: string }): ReportedFigure[] {
  const contexts = new Map<string, Ctx>();
  for (const m of html.matchAll(/<(?:\w+:)?context\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:\w+:)?context>/gi)) {
    const body = m[2]!;
    const get = (t: string) => new RegExp(`<(?:\\w+:)?${t}>\\s*([0-9-]{10})\\s*<`, "i").exec(body)?.[1] ?? null;
    contexts.set(m[1]!, { start: get("startDate"), end: get("endDate"), instant: get("instant"), dimensional: /<(?:\w+:)?(?:segment|scenario)\b/i.test(body) });
  }
  const units = new Map<string, string>();
  for (const m of html.matchAll(/<(?:\w+:)?unit\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:\w+:)?unit>/gi)) {
    const measure = /<(?:\w+:)?measure>\s*([^<\s]+)\s*</i.exec(m[2]!)?.[1] ?? "";
    const cur = /^iso4217:([A-Z]{3})$/i.exec(measure)?.[1];
    if (cur) units.set(m[1]!, cur.toUpperCase());
  }
  const seen = new Map<string, { fig: ReportedFigure; conflict: boolean }>();
  for (const m of html.matchAll(/<ix:nonFraction\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ix:nonFraction>)/gi)) {
    const tag = m[1]!;
    const name = attr(tag, "name") ?? "";
    const local = name.split(":").pop() ?? "";
    const metric = CH_CONCEPTS[local];
    if (!metric || /\bxsi:nil\s*=\s*["']true/i.test(tag)) continue;
    const ctx = contexts.get(attr(tag, "contextRef") ?? "");
    const currency = units.get(attr(tag, "unitRef") ?? "");
    if (!ctx || ctx.dimensional || !currency) continue;
    const value = ixNumber(m[2] ?? "", { format: attr(tag, "format"), scale: attr(tag, "scale"), sign: attr(tag, "sign") });
    if (value === null) continue;
    const isDuration = metric === "revenue" || metric === "net_income";
    const periodEnd = isDuration ? ctx.end : (ctx.instant ?? ctx.end);
    const periodStart = isDuration ? ctx.start : null;
    if (!periodEnd || (isDuration && !periodStart)) continue;
    const key = `${metric}:${periodStart ?? ""}:${periodEnd}`;
    const fig: ReportedFigure = {
      source: "companies_house",
      metric,
      periodStart,
      periodEnd,
      value,
      currency,
      fiscalYear: Number(periodEnd.slice(0, 4)),
      form: meta.form,
      filed: meta.filed,
      concept: name,
      filingId: meta.filingId,
      sourceUrl: meta.url,
    };
    const prev = seen.get(key);
    if (!prev) seen.set(key, { fig, conflict: false });
    else if (prev.fig.value !== value || prev.fig.currency !== currency) prev.conflict = true;
  }
  return [...seen.values()].filter((x) => !x.conflict).map((x) => x.fig).sort((a, b) => a.metric.localeCompare(b.metric) || a.periodEnd.localeCompare(b.periodEnd));
}

export type ChAccountsFiling = { transactionId: string; date: string | null; type: string | null; description: string | null; madeUpTo: string | null; metadataUrl: string | null };

/** Accounts filings, newest first (filing history, category accounts). */
export function parseAccountsFilings(body: unknown): ChAccountsFiling[] {
  const items = ((body as Json | null)?.items ?? []) as Json[];
  if (!Array.isArray(items)) return [];
  return items
    .filter((i) => i.category === "accounts" && typeof i.transaction_id === "string")
    .map((i) => {
      const links = (i.links ?? {}) as Json;
      const meta = typeof links.document_metadata === "string" && links.document_metadata.startsWith(`${CH_DOCUMENT_API}/document/`) ? links.document_metadata : null;
      const dv = (i.description_values ?? {}) as Json;
      return {
        transactionId: i.transaction_id as string,
        date: isDay(i.date) ? i.date : null,
        type: typeof i.type === "string" ? i.type : null,
        description: typeof i.description === "string" ? i.description : null,
        madeUpTo: isDay(dv.made_up_date) ? (dv.made_up_date as string) : null,
        metadataUrl: meta,
      };
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

/** "accounts-with-accounts-type-micro-entity" -> "micro-entity". */
const accountsType = (description: string | null) => description?.replace(/^accounts-with-accounts-type-/, "").replace(/-/g, " ").slice(0, 60) ?? null;

export type ChFinancialsReading = { figures: ReportedFigure[]; latest: ChAccountsFiling | null; format: "ixbrl" | "pdf_only" | "none" };

/**
 * The latest accounts filing and, when it is inline XBRL, its figures.
 * `knownTransaction` is the filing read last time: when it is still the
 * latest, nothing is downloaded (the figures are already stored).
 */
export async function readChFinancials(client: SourceClient, companyNumber: string, opts: { apiKey: string; knownTransaction?: string | null }): Promise<ChFinancialsReading & { unchanged: boolean }> {
  const auth = { authorization: `Basic ${Buffer.from(`${opts.apiKey}:`).toString("base64")}` };
  const number = companyNumber.toUpperCase();
  const history = await client.json<Json>({ url: `${COMPANIES_HOUSE_API}/company/${encodeURIComponent(number)}/filing-history?category=accounts&items_per_page=5`, headers: auth, okStatuses: [404] });
  if (history.status === 404) return { figures: [], latest: null, format: "none", unchanged: false };
  const filings = parseAccountsFilings(history.body);
  const latest = filings[0] ?? null;
  if (!latest) return { figures: [], latest: null, format: "none", unchanged: false };
  if (opts.knownTransaction && opts.knownTransaction === latest.transactionId) return { figures: [], latest, format: "none", unchanged: true };
  if (!latest.metadataUrl) return { figures: [], latest, format: "pdf_only", unchanged: false };
  const meta = await client.json<Json>({ url: latest.metadataUrl, headers: auth, okStatuses: [404] });
  const resources = ((meta.body?.resources ?? {}) as Record<string, unknown>) ?? {};
  if (!("application/xhtml+xml" in resources)) return { figures: [], latest, format: "pdf_only", unchanged: false };
  const doc = await client.request({ url: `${latest.metadataUrl}/content`, headers: auth, accept: "application/xhtml+xml", maxBytes: 15_000_000, okStatuses: [404, 406] });
  if (doc.status >= 400) return { figures: [], latest, format: "pdf_only", unchanged: false };
  const url = `${companiesHouseUrl(number)}/filing-history/${encodeURIComponent(latest.transactionId)}/document?format=xhtml&download=0`;
  const figures = parseIxbrlAccounts(doc.body, { companyNumber: number, filingId: latest.transactionId, filed: latest.date, form: accountsType(latest.description), url });
  return { figures, latest, format: "ixbrl", unchanged: false };
}

// ---------------------------------------------------------------------------
// Growth and decline
// ---------------------------------------------------------------------------

const money = (n: number, cur: string) => {
  const sym: Record<string, string> = { USD: "$", GBP: "£", EUR: "€" };
  const a = Math.abs(n);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(1).replace(/\.0$/, "")}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1).replace(/\.0$/, "")}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : `${Math.round(a)}`;
  return `${n < 0 ? "-" : ""}${sym[cur] ?? `${cur} `}${s}`;
};

/** Revenue up at least this much year on year is growth; down at least DECLINE is decline. */
export const GROWTH = 0.15;
export const DECLINE = -0.1;
/** Only a filing this recent is news. */
export const FINANCIALS_NEWS_DAYS = 400;

/**
 * Growth and decline signals from the latest two annual periods of each
 * metric: revenue up or down, net income turning to profit or loss, net
 * assets turning negative. Both figures must be in the same currency and
 * about a year apart. Each is recorded once (dedupe key by period).
 */
export function financialSignals(figures: readonly ReportedFigure[], opts: { now?: number } = {}): SignalDraft[] {
  const now = opts.now ?? Date.now();
  const out: SignalDraft[] = [];
  const groups = new Map<string, ReportedFigure[]>();
  for (const f of figures) groups.set(`${f.source}:${f.metric}`, [...(groups.get(`${f.source}:${f.metric}`) ?? []), f]);
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
    const cur = sorted[sorted.length - 1];
    const prev = sorted[sorted.length - 2];
    if (!cur || !prev || cur.currency !== prev.currency) continue;
    const gap = days(prev.periodEnd, cur.periodEnd);
    if (gap < 300 || gap > 430) continue;
    const filedAt = cur.filed ? Date.parse(`${cur.filed}T00:00:00Z`) : NaN;
    if (Number.isFinite(filedAt) && now - filedAt > FINANCIALS_NEWS_DAYS * DAY) continue;
    const where = cur.source === "sec_edgar" ? `SEC ${cur.form ?? "filing"}` : `Companies House${cur.form ? `, ${cur.form} accounts` : ""}`;
    const year = `FY ending ${cur.periodEnd}`;
    const base = {
      eventAt: cur.filed ? `${cur.filed}T00:00:00Z` : `${cur.periodEnd}T00:00:00Z`,
      source: cur.source,
      sourceUrl: cur.sourceUrl,
      detail: { metric: cur.metric, period_end: cur.periodEnd, previous_period_end: prev.periodEnd, value: cur.value, previous_value: prev.value, currency: cur.currency, concept: cur.concept, filing: cur.filingId, form: cur.form, basis: "reported" },
    };
    if (cur.metric === "revenue" && prev.value > 0) {
      const change = (cur.value - prev.value) / prev.value;
      const pct = Math.round(change * 100);
      if (change >= GROWTH)
        out.push({ ...base, kind: "financials", title: `Revenue up ${pct}% to ${money(cur.value, cur.currency)} (${year}, ${where})`, reason: `Reported revenue up ${pct}%`, strength: change >= 0.5 ? 0.7 : 0.6, dedupeKey: `fin:${cur.source}:revenue:${cur.periodEnd}:up`, detail: { ...base.detail, change: Math.round(change * 1000) / 1000, direction: "growth" } });
      else if (change <= DECLINE)
        out.push({ ...base, kind: "financials", title: `Revenue down ${-pct}% to ${money(cur.value, cur.currency)} (${year}, ${where})`, reason: `Reported revenue down ${-pct}%`, strength: 0.45, dedupeKey: `fin:${cur.source}:revenue:${cur.periodEnd}:down`, detail: { ...base.detail, change: Math.round(change * 1000) / 1000, direction: "decline" } });
    }
    if (cur.metric === "net_income") {
      if (prev.value < 0 && cur.value > 0)
        out.push({ ...base, kind: "financials", title: `Turned profitable: ${money(cur.value, cur.currency)} profit after a ${money(prev.value, cur.currency)} loss (${year}, ${where})`, reason: "Reported a profit after a loss", strength: 0.6, dedupeKey: `fin:${cur.source}:net_income:${cur.periodEnd}:profit`, detail: { ...base.detail, direction: "growth" } });
      else if (prev.value > 0 && cur.value < 0)
        out.push({ ...base, kind: "financials", title: `Moved into a loss: ${money(cur.value, cur.currency)} (${year}, ${where})`, reason: "Reported a loss after a profit", strength: 0.4, dedupeKey: `fin:${cur.source}:net_income:${cur.periodEnd}:loss`, detail: { ...base.detail, direction: "decline" } });
    }
    if (cur.metric === "net_assets" && prev.value >= 0 && cur.value < 0)
      out.push({ ...base, kind: "financials", title: `Net liabilities of ${money(-cur.value, cur.currency)} after positive net assets (${year}, ${where})`, reason: "Net assets turned negative", strength: 0.35, dedupeKey: `fin:${cur.source}:net_assets:${cur.periodEnd}:negative`, detail: { ...base.detail, direction: "decline" } });
  }
  return out;
}

