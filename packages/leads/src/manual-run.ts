// Manual runs: "Enrich / Re-enrich" and "Check buying intent" on chosen
// companies, people and Directory records (docs/intelligence-reference.md,
// "Manual runs"). This file is the shared, pure part: which parts a run has,
// when a part is still fresh, which paid lookups it would need, the estimate
// against each provider's remaining budget, the cap on paid calls a run may
// make (never more than it estimated), and the sentences people read.
//
// Free and local sources always run. Paid ones run only when the person ticks
// "Include paid lookups", and never more often than the estimate allowed.

export type ManualKind = "enrich" | "intent";

/** Paid lookups a manual run can make, by who bills for them. */
export type PaidProvider = "hunter" | "tomba" | "snov" | "pdl" | "web_search";

export const PAID_PROVIDERS: Record<PaidProvider, { label: string; unit: "credits" | "searches" }> = {
  hunter: { label: "Hunter", unit: "credits" },
  tomba: { label: "Tomba", unit: "credits" },
  snov: { label: "Snov.io", unit: "credits" },
  pdl: { label: "People Data Labs", unit: "credits" },
  web_search: { label: "Web search (Serper or DataForSEO)", unit: "searches" },
};

/** The email finders in waterfall order (each runs only when the ones before found nothing). */
export const EMAIL_FINDERS = ["hunter", "tomba", "snov", "pdl"] as const satisfies readonly PaidProvider[];

export type PartKey =
  // Enrich
  | "website"
  | "verify"
  | "email_find"
  | "firmographics"
  | "directory_keys"
  | "linkedin"
  // Check buying intent
  | "site_watch"
  | "registers"
  | "web_sources"
  | "news"
  | "infra"
  | "tenders"
  | "mentions"
  | "site_visits"
  | "rescore"
  | "explain";

export type PartDef = {
  kind: ManualKind;
  /** What the part does, as a step name. */
  label: string;
  /** What it did, for "… 4 days ago, skipped". */
  done: string;
  /** Still fresh for this many days (the freshness policy, docs/local-compute-plan.md); 0 = always runs. */
  maxAgeDays: number;
  /** Paid providers the part may use (only with "Include paid lookups"). */
  paid: readonly PaidProvider[];
  /** False when the part is paid only (it doesn't run at all without the tick). */
  free: boolean;
};

export const PARTS: Record<PartKey, PartDef> = {
  website: { kind: "enrich", label: "Read the website", done: "Website read", maxAgeDays: 7, paid: ["web_search"], free: true },
  verify: { kind: "enrich", label: "Verify emails", done: "Email verified", maxAgeDays: 30, paid: [], free: true },
  email_find: { kind: "enrich", label: "Look up missing emails", done: "Email looked up", maxAgeDays: 30, paid: EMAIL_FINDERS, free: false },
  firmographics: { kind: "enrich", label: "Company profile", done: "Company profile checked", maxAgeDays: 90, paid: ["pdl"], free: false },
  directory_keys: { kind: "enrich", label: "Match other Directory records", done: "Other records matched", maxAgeDays: 0, paid: [], free: true },
  linkedin: { kind: "enrich", label: "Find the LinkedIn profile", done: "LinkedIn searched", maxAgeDays: 30, paid: ["web_search"], free: false },
  site_watch: { kind: "intent", label: "Website, hiring and tech changes", done: "Website and job board read", maxAgeDays: 3, paid: [], free: true },
  registers: { kind: "intent", label: "Registers and filings", done: "Registers read", maxAgeDays: 6, paid: [], free: true },
  web_sources: { kind: "intent", label: "DNS, feeds, archive and code", done: "Public web sources read", maxAgeDays: 6, paid: [], free: true },
  news: { kind: "intent", label: "News", done: "News read", maxAgeDays: 1, paid: ["web_search"], free: true },
  infra: { kind: "intent", label: "Certificate and hosting", done: "Certificate and hosting checked", maxAgeDays: 14, paid: [], free: true },
  tenders: { kind: "intent", label: "Tenders", done: "Tenders matched", maxAgeDays: 0, paid: [], free: true },
  mentions: { kind: "intent", label: "Reddit and LinkedIn mentions", done: "Mentions searched", maxAgeDays: 7, paid: ["web_search"], free: false },
  site_visits: { kind: "intent", label: "Website visits", done: "Website visits counted", maxAgeDays: 0, paid: [], free: true },
  rescore: { kind: "intent", label: "Rescore", done: "Rescored", maxAgeDays: 0, paid: [], free: true },
  explain: { kind: "intent", label: "Opportunity explanation (AI)", done: "Explanation written", maxAgeDays: 0, paid: [], free: true },
};

/** Paid lookups a manual run may make for one company whose website part runs. */
export const WEB_SEARCHES_PER_COMPANY = 8;
/** People found on the website during a run who may still get a paid email lookup (beyond those already known). */
export const PAID_NEW_PEOPLE_PER_COMPANY = 3;
/** Searches one company's mention check takes (Reddit and LinkedIn, two queries each). */
export const MENTION_SEARCHES_PER_COMPANY = 4;
/** Most targets one manual run takes (ticked rows, or "all matching"). */
export const MANUAL_RUN_MAX = 5000;
/** Runs with more targets than this go to the background (the job panel) instead of following on the page. */
export const MANUAL_RUN_FOREGROUND_MAX = 10;

const DAY = 86_400_000;

/** Whole days since `at` (0 today); null when never. */
export function ageDays(at: string | Date | null | undefined, now: number): number | null {
  if (!at) return null;
  const t = typeof at === "string" ? Date.parse(at) : at.getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now - t) / DAY));
}

/** Fresh when done within the part's window, unless forced. A part with no window always runs. */
export function isFresh(part: PartKey, at: string | Date | null | undefined, now: number, force: boolean): boolean {
  const max = PARTS[part].maxAgeDays;
  if (force || max <= 0 || !at) return false;
  const t = typeof at === "string" ? Date.parse(at) : at.getTime();
  return Number.isFinite(t) && now - t < max * DAY;
}

export function agoText(days: number | null): string {
  if (days === null) return "never";
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

/** "Email verified 4 days ago, skipped" */
export function freshText(part: PartKey, days: number | null): string {
  return `${PARTS[part].done} ${agoText(days)}, skipped`;
}

export function providerList(providers: readonly PaidProvider[]): string {
  const names = providers.map((p) => PAID_PROVIDERS[p].label);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Look up missing emails (Hunter, Tomba, Snov.io and People Data Labs) is paid, not included" */
export function paidOffText(part: PartKey, providers: readonly PaidProvider[] = PARTS[part].paid): string {
  return `${PARTS[part].label} (${providerList(providers)}) is paid, not included`;
}

// ---------------------------------------------------------------------------
// The estimate
// ---------------------------------------------------------------------------

/** Paid calls a run would make, by provider (an upper bound: the run never makes more). */
export type PaidCalls = Partial<Record<PaidProvider, number>>;

export function addCalls(into: PaidCalls, add: PaidCalls): PaidCalls {
  for (const [p, n] of Object.entries(add) as [PaidProvider, number][]) if (n > 0) into[p] = (into[p] ?? 0) + n;
  return into;
}

/** What a provider has left this month and where that number comes from. */
export type ProviderBudget = {
  provider: PaidProvider;
  /** Null: no monthly cap is known (the call is still capped by the run's estimate). */
  remaining: number | null;
  cap: number | null;
  /** team: the relay's team-wide ledger; local: the monthly cap and this team's synced spend; workspace: the workspace's own allowance. */
  source: "team" | "local" | "workspace";
  /** Cost of one call in the provider's unit (credits; 1 for searches). */
  perCall: number;
};

export type EstimateRow = {
  provider: PaidProvider;
  label: string;
  unit: "credits" | "searches";
  calls: number;
  amount: number;
  remaining: number | null;
  cap: number | null;
  source: ProviderBudget["source"];
  fits: boolean;
};

export type Estimate = {
  targets: number;
  /** Targets with at least one part to run. */
  toRun: number;
  /** Parts skipped as fresh, across targets. */
  fresh: number;
  /** Paid calls that would be made with the tick, by provider, against what is left. */
  rows: EstimateRow[];
  /** Paid parts the tick would add, with providers not set up (they're skipped either way). */
  notSetUp: PaidProvider[];
  fits: boolean;
  refusal: string | null;
};

export function estimateRows(calls: PaidCalls, budgets: readonly ProviderBudget[]): { rows: EstimateRow[]; notSetUp: PaidProvider[] } {
  const rows: EstimateRow[] = [];
  const notSetUp: PaidProvider[] = [];
  for (const [provider, n] of Object.entries(calls) as [PaidProvider, number][]) {
    if (!(n > 0)) continue;
    const b = budgets.find((x) => x.provider === provider);
    if (!b) {
      notSetUp.push(provider);
      continue;
    }
    const amount = round2(n * b.perCall);
    rows.push({
      provider,
      label: PAID_PROVIDERS[provider].label,
      unit: PAID_PROVIDERS[provider].unit,
      calls: n,
      amount,
      remaining: b.remaining,
      cap: b.cap,
      source: b.source,
      fits: b.remaining === null || amount <= b.remaining,
    });
  }
  rows.sort((a, b) => order(a.provider) - order(b.provider));
  return { rows, notSetUp };
}

const ORDER: PaidProvider[] = ["hunter", "tomba", "snov", "pdl", "web_search"];
const order = (p: PaidProvider) => ORDER.indexOf(p);
const round2 = (n: number) => Math.round(n * 100) / 100;

const num = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });

/** The refusal when any provider would go over what's left, naming each one. */
export function refusalText(rows: readonly EstimateRow[]): string | null {
  const over = rows.filter((r) => !r.fits);
  if (!over.length) return null;
  const parts = over.map((r) => `up to ${num(r.amount)} ${r.label} ${r.unit} with ${num(r.remaining ?? 0)} left this month`);
  return `This would need ${parts.join(", and ")}. Untick "Include paid lookups", choose fewer, or ask an Owner or Admin to raise the cap in Admin › Data sources.`;
}

/** A paid row speaks up only when it is both this large in absolute terms (credits or searches)… */
export const REVIEW_MIN_AMOUNT = 50;
/** …and this share of what the provider has left this month. */
export const REVIEW_SHARE = 0.25;
/** With no monthly cap known, the absolute size alone decides, at this. */
export const REVIEW_NO_CAP_AMOUNT = 200;

/**
 * Whether a run's paid lookups need a person to look at the cost before it starts (docs/ux-audit-1.5.md section 4,
 * idea 4): only when a provider's amount is both large and a real share of what's left. Small runs stay quiet: one
 * line, no table, no extra tick. A run that doesn't fit is refused anyway (refusalText).
 */
export function costNeedsReview(rows: readonly EstimateRow[]): boolean {
  return rows.some((r) => {
    if (r.amount < REVIEW_MIN_AMOUNT) return false;
    if (r.remaining === null) return r.amount >= REVIEW_NO_CAP_AMOUNT;
    return r.remaining <= 0 || r.amount / r.remaining >= REVIEW_SHARE;
  });
}

/** The quiet line for a small paid run: "Up to 2 Hunter credits and 8 web searches." */
export function costLine(rows: readonly EstimateRow[]): string {
  if (!rows.length) return "Nothing here needs a paid lookup.";
  const parts = rows.map((r) => (r.provider === "web_search" ? `${num(r.amount)} web ${r.amount === 1 ? "search" : "searches"}` : `${num(r.amount)} ${r.label} ${r.amount === 1 ? r.unit.replace(/s$/, "") : r.unit}`));
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Up to ${list}, well within what's left this month.`;
}

export function buildEstimate(input: { targets: number; toRun: number; fresh: number; calls: PaidCalls; budgets: readonly ProviderBudget[] }): Estimate {
  const { rows, notSetUp } = estimateRows(input.calls, input.budgets);
  const refusal = refusalText(rows);
  return { targets: input.targets, toRun: input.toRun, fresh: input.fresh, rows, notSetUp, fits: !refusal, refusal };
}

/**
 * The most paid calls a run may make, by provider: what it estimated. A
 * provider's lookup asks first; when the allowance is spent the lookup is
 * skipped (reported as "estimate used up"), so a run never spends more than
 * the person agreed to.
 */
export class CallAllowance {
  private left: Map<PaidProvider, number>;
  private spent = new Map<PaidProvider, number>();

  constructor(limits: PaidCalls) {
    this.left = new Map(Object.entries(limits).filter(([, n]) => (n ?? 0) > 0) as [PaidProvider, number][]);
  }

  take(provider: PaidProvider, n = 1): boolean {
    const left = this.left.get(provider) ?? 0;
    if (left < n) return false;
    this.left.set(provider, left - n);
    this.spent.set(provider, (this.spent.get(provider) ?? 0) + n);
    return true;
  }

  /** Gives back a call that didn't happen (the provider wasn't reached). */
  giveBack(provider: PaidProvider, n = 1): void {
    const s = this.spent.get(provider) ?? 0;
    const back = Math.min(n, s);
    this.spent.set(provider, s - back);
    this.left.set(provider, (this.left.get(provider) ?? 0) + back);
  }

  remaining(provider: PaidProvider): number {
    return this.left.get(provider) ?? 0;
  }

  used(): PaidCalls {
    return Object.fromEntries([...this.spent].filter(([, n]) => n > 0)) as PaidCalls;
  }
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type OutcomeStatus = "updated" | "unchanged" | "fresh" | "paid_off" | "not_set_up" | "capped" | "failed" | "not_applicable";

export type PartOutcome = { part: PartKey; status: OutcomeStatus; text: string };

/** One target's result: what was updated, skipped as fresh, skipped as paid-not-allowed, and what failed and why. */
export type TargetResult = {
  /** "company:<uuid>", "contact:<uuid>" or "directory:<id>". */
  ref: string;
  label: string;
  outcomes: PartOutcome[];
  /** Paid calls this target used, by provider. */
  paid: PaidCalls;
  /** New evidence (signals) found, for intent checks. */
  newSignals?: number;
};

export function outcome(part: PartKey, status: OutcomeStatus, text?: string, days?: number | null): PartOutcome {
  const def = PARTS[part];
  const t =
    text ??
    (status === "fresh"
      ? freshText(part, days ?? null)
      : status === "paid_off"
        ? paidOffText(part)
        : status === "capped"
          ? `${def.label}: the paid estimate is used up, skipped`
          : status === "not_set_up"
            ? `${def.label}: not set up, skipped`
            : status === "unchanged"
              ? `${def.done}, nothing new`
              : status === "not_applicable"
                ? `${def.label}: doesn't apply`
                : status === "failed"
                  ? `${def.label} failed`
                  : def.done);
  return { part, status, text: t };
}

export type RunTotals = {
  targets: number;
  /** Targets where at least one part updated something. */
  updated: number;
  /** Targets where every part that ran found nothing new. */
  unchanged: number;
  /** Targets skipped entirely because every part was fresh. */
  allFresh: number;
  failed: number;
  freshParts: number;
  paidOffParts: number;
  paid: PaidCalls;
  newSignals: number;
};

export function totalsOf(items: readonly TargetResult[]): RunTotals {
  const t: RunTotals = { targets: items.length, updated: 0, unchanged: 0, allFresh: 0, failed: 0, freshParts: 0, paidOffParts: 0, paid: {}, newSignals: 0 };
  for (const i of items) {
    const st = i.outcomes.map((o) => o.status);
    if (st.includes("updated")) t.updated++;
    else if (st.includes("failed")) t.failed++;
    else if (st.length && st.every((s) => s === "fresh" || s === "paid_off" || s === "not_applicable" || s === "not_set_up" || s === "capped")) t.allFresh++;
    else t.unchanged++;
    t.freshParts += st.filter((s) => s === "fresh").length;
    t.paidOffParts += st.filter((s) => s === "paid_off").length;
    addCalls(t.paid, i.paid);
    t.newSignals += i.newSignals ?? 0;
  }
  return t;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** One line for the end of a run: "12 updated, 30 already fresh, 1 failed. Paid: 8 Hunter credits." */
/** Each paid provider's unit, one and many, for the cost line ("1 web search", "2 Hunter credits"). */
export const PAID_UNITS: Record<PaidProvider, readonly [string, string]> = {
  hunter: ["Hunter credit", "Hunter credits"],
  tomba: ["Tomba credit", "Tomba credits"],
  snov: ["Snov.io credit", "Snov.io credits"],
  pdl: ["People Data Labs credit", "People Data Labs credits"],
  web_search: ["web search", "web searches"],
};

/**
 * The cost line of a run the person just started (docs/action-results.md): what was paid and what it bought.
 * Counts and units, never amounts of money (prices are hidden in the Mac app). `bought` holds one short
 * phrase per paid result ("LinkedIn saved"); equal phrases are counted when there are several.
 *   "Paid: 1 web search: LinkedIn saved."   "Paid: 3 web searches: LinkedIn saved (2), no LinkedIn found (1)."
 */
export function paidLine(paid: PaidCalls, bought: readonly string[] = []): string {
  const spent = (Object.entries(paid) as [PaidProvider, number][]).filter(([, n]) => n > 0).map(([p, n]) => `${num(n)} ${PAID_UNITS[p][n === 1 ? 0 : 1]}`);
  if (!spent.length) return "";
  const counts = new Map<string, number>();
  for (const b of bought) counts.set(b, (counts.get(b) ?? 0) + 1);
  const what = bought.length <= 1 ? (bought[0] ?? "") : [...counts].map(([b, n]) => `${b} (${num(n)})`).join(", ");
  return `Paid: ${spent.join(", ")}${what ? `: ${what}` : ""}.`;
}

export function runSentence(kind: ManualKind, t: RunTotals, opts: { cancelled?: boolean; done?: number; paidLine?: string } = {}): string {
  const bits: string[] = [];
  if (t.updated) bits.push(`${t.updated.toLocaleString("en-GB")} updated`);
  if (t.unchanged) bits.push(`${t.unchanged.toLocaleString("en-GB")} with nothing new`);
  if (t.allFresh) bits.push(`${t.allFresh.toLocaleString("en-GB")} already fresh`);
  if (t.failed) bits.push(`${t.failed.toLocaleString("en-GB")} failed`);
  const what = kind === "enrich" ? "Enrichment" : "Intent check";
  let s = opts.cancelled ? `${what} cancelled after ${plural(opts.done ?? t.targets, "record")}: ` : `${what} done: `;
  s += bits.length ? `${bits.join(", ")}.` : "nothing to do.";
  if (kind === "intent" && t.newSignals) s += ` ${plural(t.newSignals, "new signal")}.`;
  if (opts.paidLine !== undefined) return opts.paidLine ? `${s} ${opts.paidLine}` : s;
  const paid = (Object.entries(t.paid) as [PaidProvider, number][]).filter(([, n]) => n > 0);
  if (paid.length) s += ` Paid: ${paid.map(([p, n]) => `${num(n)} ${PAID_PROVIDERS[p].label} ${n === 1 ? PAID_PROVIDERS[p].unit.replace(/s$/, "") : PAID_PROVIDERS[p].unit}`).join(", ")}.`;
  return s;
}

/** "Enriched 3 Dec 2026 · Intent checked 1 Dec 2026", or the parts that are known. */
export function lastRunLine(enrichedAt: string | null | undefined, intentCheckedAt: string | null | undefined): string {
  const fmt = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const bits = [enrichedAt ? `Enriched ${fmt(enrichedAt)}` : "Not enriched yet", intentCheckedAt ? `Intent checked ${fmt(intentCheckedAt)}` : "Intent not checked yet"];
  return bits.join(" · ");
}

// ---------------------------------------------------------------------------
// Options and targets (the job payload)
// ---------------------------------------------------------------------------

export type ManualTargets =
  | { company_ids: string[] }
  | { contact_ids: string[] }
  | { filter: Record<string, unknown> }
  | { list_id: string }
  /** The Opportunities page's filters (opportunity_search): the companies behind every matching opportunity. */
  | { opportunity_filter: Record<string, unknown> };

export type ManualOptions = { include_paid: boolean; force: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids from a payload, unique and valid, at most `max`. */
export function uuids(raw: unknown, max = MANUAL_RUN_MAX): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((v): v is string => typeof v === "string" && UUID.test(v)))].slice(0, max) : [];
}

/** Reads targets and options from a job payload; null when there is nothing to run on. */
export function readManualPayload(p: Record<string, unknown>): { targets: ManualTargets; options: ManualOptions; dryRun: boolean } | null {
  const options: ManualOptions = { include_paid: p.include_paid === true, force: p.force === true };
  const dryRun = p.dry_run === true;
  const companies = uuids(p.company_ids);
  if (companies.length) return { targets: { company_ids: companies }, options, dryRun };
  const contacts = uuids(p.contact_ids);
  if (contacts.length) return { targets: { contact_ids: contacts }, options, dryRun };
  if (typeof p.list_id === "string" && UUID.test(p.list_id)) return { targets: { list_id: p.list_id }, options, dryRun };
  if (p.filter && typeof p.filter === "object" && !Array.isArray(p.filter)) return { targets: { filter: p.filter as Record<string, unknown> }, options, dryRun };
  if (p.opportunity_filter && typeof p.opportunity_filter === "object" && !Array.isArray(p.opportunity_filter)) return { targets: { opportunity_filter: p.opportunity_filter as Record<string, unknown> }, options, dryRun };
  return null;
}
