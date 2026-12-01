// Monitoring rules (docs/intelligence-plan.md, step 4): what the scheduled checks
// look at and how often. Stored on intent_settings.monitor; the database checks
// them again (public.monitor_clean) and applies them (public.monitor_allows,
// monitor_interval, monitor_category_on). Keep cleanMonitor() in step with
// monitor_clean().
//
// Signal kinds on or off stay in intent_settings.watch, and the keywords job
// posts and headlines are matched against stay in intent_settings.keywords: the
// rules don't repeat them.

import { isTechGap, type TechGap } from "./gaps";
import { isCategory, type SignalCategory } from "./taxonomy";

export const MONITOR_SCOPES = ["tracked", "lists", "all"] as const;
export type MonitorScope = (typeof MONITOR_SCOPES)[number];
export const MONITOR_SCOPE_LABEL: Record<MonitorScope, string> = {
  tracked: "Companies on an open deal or a list, or already showing intent",
  lists: "Only companies on the lists below",
  all: "Every company in the workspace",
};

export const MONITOR_FREQUENCIES = ["daily", "weekly", "monthly"] as const;
export type MonitorFrequency = (typeof MONITOR_FREQUENCIES)[number];
export const FREQUENCY_LABEL: Record<MonitorFrequency, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };

export type MonitorRules = {
  scope: MonitorScope;
  /** Lead list ids (scope "lists"). */
  lists: string[];
  /** Companies always watched, whatever the other rules say. */
  companies: string[];
  /** Words matched against the company's category or industry. */
  industries: string[];
  /** Country codes (GB, US) or city names. */
  locations: string[];
  /** Technologies the company uses now (company_tools): any of these. */
  technologies: string[];
  /** …all of these. */
  technologies_all: string[];
  /** …none of these (only companies whose site was read). */
  technologies_none: string[];
  /** Categories the site doesn't show (only companies whose site was read: unread is not missing). */
  tech_missing: TechGap[];
  /** A version outdated (any) or past its end of life (eol); null: either way. */
  tech_outdated: "any" | "eol" | null;
  /** Intent topic ids the company's scores are linked to. */
  topics: string[];
  /** Signal categories to watch and alert on (empty: all). */
  categories: SignalCategory[];
  /** Competitor domains to watch for switching posts and on companies' sites (empty: all of Grow's competitors). */
  competitors: string[];
  frequency: MonitorFrequency;
};

export const DEFAULT_MONITOR: MonitorRules = {
  scope: "tracked",
  lists: [],
  companies: [],
  industries: [],
  locations: [],
  technologies: [],
  technologies_all: [],
  technologies_none: [],
  tech_missing: [],
  tech_outdated: null,
  topics: [],
  categories: [],
  competitors: [],
  frequency: "weekly",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function words(v: unknown, opts: { ids?: boolean; lower?: boolean } = {}): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") continue;
    const t = x.trim();
    if (!t || t.length > 100) continue;
    if (opts.ids && !UUID.test(t)) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(opts.lower ? key : t);
    if (out.length >= 100) break;
  }
  return out;
}

/** Rules from what is stored (or typed): unknown values dropped, missing ones the defaults. */
export function cleanMonitor(raw: unknown): MonitorRules {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    scope: (MONITOR_SCOPES as readonly unknown[]).includes(r.scope) ? (r.scope as MonitorScope) : "tracked",
    lists: words(r.lists, { ids: true }),
    companies: words(r.companies, { ids: true }),
    industries: words(r.industries),
    locations: words(r.locations),
    technologies: words(r.technologies),
    technologies_all: words(r.technologies_all),
    technologies_none: words(r.technologies_none),
    tech_missing: words(r.tech_missing).filter(isTechGap),
    tech_outdated: r.tech_outdated === "any" || r.tech_outdated === "eol" ? r.tech_outdated : null,
    topics: words(r.topics, { ids: true }),
    categories: words(r.categories).filter(isCategory),
    competitors: words(r.competitors, { lower: true }),
    frequency: (MONITOR_FREQUENCIES as readonly unknown[]).includes(r.frequency) ? (r.frequency as MonitorFrequency) : "weekly",
  };
}

/** What to store: only what differs from the defaults (an empty object means "as before"). */
export function monitorToStore(m: MonitorRules): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m) as [keyof MonitorRules, MonitorRules[keyof MonitorRules]][]) {
    const d = DEFAULT_MONITOR[k];
    if (Array.isArray(v) ? v.length > 0 : v !== d) out[k] = v;
  }
  return out;
}

/** Whether a signal of this category is watched under the rules. */
export function categoryWatched(m: MonitorRules, category: string): boolean {
  return m.categories.length === 0 || (m.categories as string[]).includes(category);
}

/** The competitors to use: the rules' choice, else every one the workspace has. */
export function competitorsToWatch<T extends { domain: string }>(m: MonitorRules, all: readonly T[]): T[] {
  if (!m.competitors.length) return [...all];
  const wanted = new Set(m.competitors.map((d) => d.replace(/^www\./, "")));
  return all.filter((c) => wanted.has(c.domain.toLowerCase().replace(/^www\./, "")));
}
