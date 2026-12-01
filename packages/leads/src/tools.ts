// The tools a company's website uses, in the groups that matter for buying
// signals (CRM, e-commerce, booking, analytics, ads, email, chat, hosting, CMS,
// payments, CDN, security, consent, support) and "other" for the rest
// (history only, never a tool_change signal).
//
// Two rule sets run side by side, climbOS's own winning on conflicts:
// - climbOS's own rules (tech-rules.ts, written for climbOS), and
// - every webappanalyzer fingerprint (https://github.com/enthec/webappanalyzer,
//   GPL-3.0, the continuation of Wappalyzer's open rules), interpreted by
//   fingerprints.ts from their data file packages/leads/data/webappanalyzer/
//   technologies.json (licence beside it, listed in NOTICE, refreshed by
//   scripts/webappanalyzer-refresh.mts from a pinned commit). GPL-3.0 data is
//   compatible with climbOS's AGPL-3.0.
// A technology both rule sets see keeps climbOS's name, category and evidence;
// webappanalyzer's other groups are added to it (HubSpot is CRM as well as
// marketing automation). Versions come from tech-versions.ts first, then from
// webappanalyzer's version captures; tech-lifecycle.ts says whether a version
// is current, outdated or past its end of life.
//
// Server-only. The data file is imported as JSON, so every bundler (esbuild for the
// Mac engine, Turbopack for the web app) embeds it and nothing is read from disk.
// Rules are built on first use.

import technologies from "../data/webappanalyzer/technologies.json" with { type: "json" };
import { MAX_INDEXED_HTML, buildFingerprints, fingerprint, pageParts, textIndex, type FingerprintRule, type RawData } from "./fingerprints";
import { detectTechEvidence } from "./tech";
import { versionStatus, type VersionStatus } from "./tech-lifecycle";
import { TECH_RULES } from "./tech-rules";
import { extractVersions } from "./tech-versions";
import type { Tech } from "./types";

export { compilePattern } from "./fingerprints";

export const TOOL_GROUPS = ["crm", "ecommerce", "booking", "analytics", "ads", "email", "chat", "hosting", "cms", "payments", "cdn", "security", "consent", "support", "other"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

export const TOOL_GROUP_LABEL: Record<ToolGroup, string> = {
  crm: "CRM",
  ecommerce: "e-commerce",
  booking: "booking",
  analytics: "analytics",
  ads: "ads",
  email: "email marketing",
  chat: "live chat",
  hosting: "hosting",
  cms: "website platform",
  payments: "payments",
  cdn: "CDN",
  security: "security",
  consent: "cookie consent",
  support: "helpdesk",
  other: "technology",
};

/** Groups whose changes are signals; "other" is history only. */
export const SIGNAL_GROUPS: ReadonlySet<ToolGroup> = new Set(TOOL_GROUPS.filter((g) => g !== "other"));

/** Which rule set (and which webappanalyzer commit) detected the tools; a change makes the next check a baseline for starts. */
export const RULESET_VERSION = `2026-12-01:${String((technologies as { commit?: string }).commit ?? "").slice(0, 12)}`;

export type DetectedTool = {
  name: string;
  group: ToolGroup;
  source: "climbos" | "webappanalyzer";
  /** Every group it belongs to, main group first (when known). */
  groups?: ToolGroup[];
  /** The rule's own category ("Cookie consent", "JavaScript libraries"), when known. */
  category?: string;
  vendor?: string | null;
  /** What the detection rests on: the matched script URL, markup, meta tag, header or cookie. */
  evidence?: string;
  confidence?: number;
  /** The version the page shows, with what it rests on; never set without evidence. */
  version?: string | null;
  versionEvidence?: string | null;
  versionConfidence?: number | null;
  /** Current, outdated or past its end of life (tech-lifecycle.ts), when the table knows it. */
  versionStatus?: VersionStatus | null;
  versionWhy?: string | null;
};

/** climbOS's own rule categories, in the signal groups. */
const OWN_GROUP: Record<string, ToolGroup> = {
  CRM: "crm",
  Ecommerce: "ecommerce",
  Scheduling: "booking",
  Reservations: "booking",
  Analytics: "analytics",
  Advertising: "ads",
  "Email marketing": "email",
  "Marketing automation": "email",
  "Live chat": "chat",
  Hosting: "hosting",
  CMS: "cms",
  "Website builder": "cms",
  "Page builder": "cms",
  Payments: "payments",
  CDN: "cdn",
  Security: "security",
  "Cookie consent": "consent",
  Helpdesk: "support",
};

/**
 * Ad tags, under one name whichever rule set saw them. A tag appearing on a
 * company's own site means it started advertising.
 */
export const AD_TAGS: Record<string, string> = {
  "google ads": "Google Ads",
  "google ads conversion tracking": "Google Ads",
  "google adsense": "Google AdSense",
  "meta pixel": "Meta Pixel",
  "facebook pixel": "Meta Pixel",
  "linkedin insight tag": "LinkedIn Insight Tag",
  "linkedin ads": "LinkedIn Insight Tag",
  "tiktok pixel": "TikTok Pixel",
};
/** The four ad tags that mean paid advertising (AdSense shows ads, it doesn't buy them). */
export const ADVERTISING_TAGS = new Set(["Google Ads", "Meta Pixel", "LinkedIn Insight Tag", "TikTok Pixel"]);

/**
 * webappanalyzer's names for products climbOS's own rules name differently
 * (lower case → climbOS's name). Names that differ only in case or punctuation
 * are matched without a list.
 */
export const TOOL_ALIASES: Record<string, string> = {
  ...AD_TAGS,
  "framer sites": "Framer",
  "crisp live chat": "Crisp",
  "google font api": "Google Fonts",
  "matomo analytics": "Matomo",
  "clearbit reveal": "Clearbit",
  "hubspot cms hub": "HubSpot CMS",
  "nuxt.js": "Nuxt",
  "microsoft asp.net": "ASP.NET",
  azure: "Microsoft Azure",
  "yotpo reviews": "Yotpo",
  "apache http server": "Apache",
  "front chat": "Front",
};

let ownNames: Map<string, string> | null = null;
/** A record lookup that ignores inherited keys (a technology may be called "constructor"). */
const lookup = <T>(r: Record<string, T>, k: string): T | undefined => (Object.hasOwn(r, k) ? r[k] : undefined);
const isAdTag = (name: string) => lookup(AD_TAGS, name.toLowerCase()) !== undefined;
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** One name per product: ad tags and webappanalyzer's spellings under climbOS's own names. */
export function canonicalTool(name: string): string {
  const alias = lookup(TOOL_ALIASES, name.toLowerCase());
  if (alias) return alias;
  ownNames ??= new Map(TECH_RULES.map((r) => [squash(r.name), r.name]));
  return ownNames.get(squash(name)) ?? name;
}


let loaded: { rules: FingerprintRule[]; byName: Map<string, FingerprintRule>; byCanonical: Map<string, FingerprintRule> } | null = null;

/** Builds the rules from a data file's JSON (exported for tests). */
export function buildRules(data: RawData): FingerprintRule[] {
  return buildFingerprints(data);
}

function index(rules: FingerprintRule[]) {
  return { rules, byName: new Map(rules.map((r) => [r.name, r])), byCanonical: new Map(rules.map((r) => [canonicalTool(r.name).toLowerCase(), r])) };
}

/** The bundled webappanalyzer rules, built once. */
export function webappanalyzerRules(): FingerprintRule[] {
  loaded ??= index(buildFingerprints(technologies as unknown as RawData));
  return loaded.rules;
}

/** How many rules each set has (for the reference docs and tests). */
export function ruleCounts(): { climbos: number; webappanalyzer: number; webappanalyzerReadable: number } {
  const rules = webappanalyzerRules();
  const readable = rules.filter((r) => r.html.length + r.scriptSrc.length + r.scripts.length + r.url.length + r.meta.length + r.headers.length + r.cookies.length + r.js.length > 0).length;
  return { climbos: TECH_RULES.length, webappanalyzer: rules.length, webappanalyzerReadable: readable };
}

/**
 * The tools a page shows, one entry per tool (ad tags under one canonical
 * name), climbOS's own rules first.
 */
export function detectTools(html: string, headers: Record<string, string> = {}, rules?: FingerprintRule[]): DetectedTool[] {
  return detectStack(html, headers, rules).tools;
}

/** A signal group in climbOS's own category words (companies.tech). */
const GROUP_CATEGORY: Record<ToolGroup, string> = {
  crm: "CRM",
  ecommerce: "Ecommerce",
  booking: "Scheduling",
  analytics: "Analytics",
  ads: "Advertising",
  email: "Email marketing",
  chat: "Live chat",
  hosting: "Hosting",
  cms: "CMS",
  payments: "Payments",
  cdn: "CDN",
  security: "Security",
  consent: "Cookie consent",
  support: "Helpdesk",
  other: "Other",
};

export type SiteStack = {
  /** Every technology detected, one per tool (company_tools, the weekly watch). */
  tools: DetectedTool[];
  /** Everything detected, as companies.tech stores it. */
  tech: Tech[];
};

/**
 * The one detector for a page's technology, used by enrichment and the
 * weekly watch alike: climbOS's rules plus every webappanalyzer fingerprint,
 * in one pass, then the versions. companies.tech and company_tools are both
 * written from its answer, so they always agree.
 */
export function detectStack(html: string, headers: Record<string, string> = {}, rules?: FingerprintRule[], opts: { url?: string; now?: Date } = {}): SiteStack {
  const set = rules ? index(rules) : (webappanalyzerRules(), loaded!);
  // One index of the page for both rule sets (fingerprints.ts textIndex).
  const pageIndex = textIndex((html.length > MAX_INDEXED_HTML ? html.slice(0, MAX_INDEXED_HTML) : html).toLowerCase());
  const own = detectTechEvidence(html, headers, pageIndex);
  const found = new Map<string, DetectedTool>();
  const add = (name: string, group: ToolGroup, source: DetectedTool["source"], extra: Omit<DetectedTool, "name" | "group" | "source">) => {
    const canonical = canonicalTool(name);
    const key = canonical.toLowerCase();
    const prev = found.get(key);
    if (prev) {
      // Own rules win; the other set's groups and version capture are added.
      const groups = [...new Set([...(prev.groups ?? [prev.group]), ...(extra.groups ?? [])])];
      found.set(key, { ...prev, groups, version: prev.version ?? extra.version ?? null, versionEvidence: prev.versionEvidence ?? extra.versionEvidence ?? null, versionConfidence: prev.versionConfidence ?? extra.versionConfidence ?? null });
      return;
    }
    const g = isAdTag(name) ? "ads" : group;
    found.set(key, { name: canonical, group: g, source, ...extra, groups: [...new Set([g, ...(extra.groups ?? [])])] });
  };
  for (const t of own) {
    const g = lookup(OWN_GROUP, t.category) ?? "other";
    const wapp = set.byCanonical.get(canonicalTool(t.name).toLowerCase());
    add(t.name, g, "climbos", { category: t.category, vendor: t.vendor, evidence: t.evidence, confidence: t.confidence, groups: [g, ...(wapp?.groups.filter((x) => x !== "other") ?? [])] });
  }
  const parts = pageParts(html, headers, opts.url ?? "", pageIndex);
  for (const f of fingerprint(set.rules, parts, set.byName)) {
    const conf = Math.round(f.confidence * 100) / 100;
    add(f.name, f.groups[0] ?? "other", "webappanalyzer", {
      category: f.groups[0] === "other" || !f.groups[0] ? (f.category ?? "Other") : GROUP_CATEGORY[f.groups[0]],
      vendor: null,
      evidence: f.evidence,
      confidence: conf,
      groups: f.groups,
      version: f.version,
      versionEvidence: f.version ? f.evidence : null,
      versionConfidence: f.version ? Math.min(conf, 0.7) : null,
    });
  }
  // climbOS's version readings win over webappanalyzer's captures; only for tools seen.
  for (const v of extractVersions(html, headers)) {
    const t = found.get(canonicalTool(v.name).toLowerCase());
    if (t) found.set(t.name.toLowerCase(), { ...t, version: v.version, versionEvidence: v.evidence, versionConfidence: v.confidence });
  }
  const now = opts.now ?? new Date();
  for (const [k, t] of found) {
    if (!t.version) continue;
    const verdict = versionStatus(t.name, t.version, t.versionConfidence ?? 0.5, now);
    found.set(k, { ...t, versionStatus: verdict?.status ?? null, versionWhy: verdict?.why ?? null, versionConfidence: verdict ? verdict.confidence : t.versionConfidence });
  }
  const tools = [...found.values()].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  return { tools, tech: stackTech(own, tools) };
}

/** companies.tech from the detector's answer: climbOS's own entries, then each tool not already named (with versions). */
export function stackTech(own: readonly Tech[], tools: readonly DetectedTool[]): Tech[] {
  const tech = new Map<string, Tech>();
  const version = new Map(tools.filter((t) => t.version).map((t) => [t.name.toLowerCase(), t]));
  const withVersion = (t: Tech): Tech => {
    const v = version.get(t.name.toLowerCase());
    return v?.version ? { ...t, version: v.version, ...(v.versionStatus ? { versionStatus: v.versionStatus } : {}), ...(v.versionConfidence != null ? { versionConfidence: v.versionConfidence } : {}) } : t;
  };
  for (const t of own) tech.set(canonicalTool(t.name).toLowerCase(), withVersion({ name: canonicalTool(t.name), category: t.category }));
  for (const t of tools) if (!tech.has(t.name.toLowerCase())) tech.set(t.name.toLowerCase(), withVersion({ name: t.name, category: t.group === "other" && t.category ? t.category : GROUP_CATEGORY[t.group] }));
  return [...tech.values()];
}

/** The group for a technology by its category (the same mapping as public.tech_tool_group()). */
export function toolGroupFor(name: string, category: string): ToolGroup {
  if (isAdTag(name)) return "ads";
  return lookup(OWN_GROUP, category) ?? (category === "Reservations" ? "booking" : "other");
}

/** The signal-group tools in a stored companies.tech list (for deriving company_tools from older rows). */
export function toolsFromTech(tech: readonly Tech[]): DetectedTool[] {
  const out = new Map<string, DetectedTool>();
  const byCategory = Object.fromEntries(Object.entries(GROUP_CATEGORY).map(([g, c]) => [c, g as ToolGroup]));
  for (const t of tech) {
    // Tools read from DNS records aren't on the site: the weekly site watch never compares them.
    if (t.source === "dns") continue;
    const group = isAdTag(t.name) ? "ads" : (lookup(OWN_GROUP, t.category) ?? lookup(byCategory, t.category));
    if (!group) continue;
    const name = canonicalTool(t.name);
    if (!out.has(name.toLowerCase())) out.set(name.toLowerCase(), { name, group, source: "climbos" });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------------------
// Tools over time
// ---------------------------------------------------------------------------

/** A tool as stored per company (public.company_tools). */
export type StoredTool = {
  name: string;
  grp: ToolGroup;
  first_seen: string;
  last_seen: string;
  missing: number;
  removed_at: string | null;
  category?: string | null;
  vendor?: string | null;
  evidence?: string | null;
  evidence_url?: string | null;
  confidence?: number | null;
  detected_by?: string | null;
  /** Every group it belongs to (main group first). */
  grps?: string[] | null;
  version?: string | null;
  version_status?: VersionStatus | null;
  version_evidence?: string | null;
  version_confidence?: number | null;
};

/** A tool that took another one's place: same group, one stopped while the other started (within REPLACE_WINDOW_DAYS). */
export type Replacement = { from: StoredTool; to: { name: string; group: ToolGroup } };
export const REPLACE_WINDOW_DAYS = 45;

/** A tool is "stopped" only after this many checks in a row without it (pages vary; one miss isn't news). */
export const STOP_AFTER_MISSES = 2;

const STRENGTH: Partial<Record<ToolGroup, number>> = { hosting: 0.35, analytics: 0.5, cdn: 0.3, security: 0.4, consent: 0.35 };

/**
 * What changed between the stored tools and what the site shows now. The
 * first check is a baseline: nothing started. A tool missing for
 * STOP_AFTER_MISSES checks in a row has stopped. A tool that comes back after
 * being stopped has started again.
 */
export function diffTools(
  stored: readonly StoredTool[],
  now: readonly DetectedTool[],
  opts: {
    at: string;
    firstCheck: boolean;
    url?: string | null;
    /**
     * Tools another detector (DNS records, GitHub) already knows the company uses, by lower-case name,
     * with when it first saw them. Seeing one on the website for the first time isn't a start.
     */
    known?: ReadonlyMap<string, string>;
  },
) {
  // Stored under an older spelling (webappanalyzer's "MailChimp" before climbOS's "Mailchimp" won): the same tool, renamed.
  const renamed: string[] = [];
  const canonicalStored = stored.map((t) => {
    const c = canonicalTool(t.name);
    if (c !== t.name) renamed.push(t.name);
    return c === t.name ? t : { ...t, name: c };
  });
  const byName = new Map<string, StoredTool>();
  for (const t of canonicalStored) {
    const prev = byName.get(t.name.toLowerCase());
    // Two rows for one tool (both spellings stored): keep the one in use, else the oldest.
    if (!prev || (prev.removed_at !== null && t.removed_at === null) || (prev.removed_at === t.removed_at && t.first_seen < prev.first_seen)) byName.set(t.name.toLowerCase(), t);
  }
  stored = [...byName.values()];
  const seen = new Set(now.map((t) => t.name.toLowerCase()));
  const started = opts.firstCheck ? [] : now.filter((t) => {
    const s = byName.get(t.name.toLowerCase());
    return (!s || s.removed_at !== null) && !opts.known?.has(t.name.toLowerCase());
  });
  const stopped: StoredTool[] = [];
  const rows: StoredTool[] = [];
  for (const t of now) {
    const s = byName.get(t.name.toLowerCase());
    rows.push({
      name: t.name,
      grp: t.group,
      first_seen: s && s.removed_at === null ? s.first_seen : (!s && opts.known?.get(t.name.toLowerCase())) || opts.at,
      last_seen: opts.at,
      missing: 0,
      removed_at: null,
      category: t.category ?? s?.category ?? null,
      vendor: t.vendor ?? s?.vendor ?? null,
      evidence: t.evidence ?? s?.evidence ?? null,
      evidence_url: opts.url ?? s?.evidence_url ?? null,
      confidence: t.confidence ?? s?.confidence ?? null,
      detected_by: t.source === "webappanalyzer" ? "webappanalyzer" : "website",
      grps: t.groups?.length ? t.groups : [t.group],
      // A version only when the page showed one this time; none is kept from an earlier check.
      version: t.version ?? null,
      version_status: t.version ? (t.versionStatus ?? null) : null,
      version_evidence: t.version ? (t.versionEvidence ?? null) : null,
      version_confidence: t.version ? (t.versionConfidence ?? null) : null,
    });
  }
  for (const s of stored) {
    if (seen.has(s.name.toLowerCase())) continue;
    if (s.removed_at !== null) {
      rows.push(s);
      continue;
    }
    const missing = s.missing + 1;
    const gone = missing >= STOP_AFTER_MISSES;
    if (gone) stopped.push(s);
    rows.push({ ...s, missing, removed_at: gone ? opts.at : null });
  }
  // Replacements, in one group: a tool stopping now while another started within the window (it usually
  // appears the week the old one first goes missing), or a tool starting now soon after another stopped.
  const replaced: Replacement[] = [];
  const within = (iso: string | null | undefined) => !!iso && Date.parse(opts.at) - Date.parse(iso) <= REPLACE_WINDOW_DAYS * 86_400_000;
  const used = new Set<string>();
  for (const s of stopped) {
    if (!SIGNAL_GROUPS.has(s.grp)) continue;
    const to = rows.find((r) => r.grp === s.grp && r.removed_at === null && r.missing === 0 && r.name.toLowerCase() !== s.name.toLowerCase() && within(r.first_seen) && !used.has(r.name.toLowerCase()));
    if (to) {
      used.add(to.name.toLowerCase());
      replaced.push({ from: s, to: { name: to.name, group: to.grp } });
    }
  }
  for (const t of started) {
    if (!SIGNAL_GROUPS.has(t.group) || used.has(t.name.toLowerCase())) continue;
    const from = stored.find((s) => s.grp === t.group && s.removed_at !== null && within(s.removed_at) && s.name.toLowerCase() !== t.name.toLowerCase());
    if (from) {
      used.add(t.name.toLowerCase());
      replaced.push({ from, to: { name: t.name, group: t.group } });
    }
  }
  return { started, stopped, replaced, rows, renamed };
}

/** How sure a version reading must be before its status is news (or counts in the filters). */
export const VERSION_SURE = 0.6;

/**
 * A version that became outdated or past its end of life since the last
 * check (the table moved on, or the site went back a version). The first
 * time a version is known is a baseline, as with tools.
 */
export function versionSignals(stored: readonly StoredTool[], rows: readonly StoredTool[], opts: { at: string; url: string | null }): ToolSignal[] {
  const before = new Map(stored.map((t) => [canonicalTool(t.name).toLowerCase(), t]));
  const rank: Record<string, number> = { current: 0, outdated: 1, eol: 2 };
  const url = opts.url && /^https?:\/\//.test(opts.url) ? opts.url : null;
  const out: ToolSignal[] = [];
  for (const r of rows) {
    if (r.removed_at !== null || !r.version || !r.version_status || r.version_status === "current" || (r.version_confidence ?? 0) < VERSION_SURE) continue;
    const prev = before.get(r.name.toLowerCase());
    if (!prev?.version_status || rank[r.version_status]! <= rank[prev.version_status]!) continue;
    const eol = r.version_status === "eol";
    out.push({
      kind: "tool_change",
      title: `${r.name} ${r.version} is ${eol ? "past its end of life" : "now outdated"}`,
      reason: `${r.name} ${r.version} ${eol ? "reached its end of life" : "became outdated"}`,
      detail: { tool: r.name, group: r.grp, change: eol ? "version_eol" : "version_outdated", version: r.version, previous_version: prev.version ?? null, previous_status: prev.version_status, evidence: r.version_evidence ?? null, confidence: r.version_confidence ?? null },
      strength: eol ? 0.5 : 0.4,
      eventAt: opts.at,
      source: "website",
      sourceUrl: url,
      dedupeKey: `tool:version:${r.name.toLowerCase()}:${r.version}:${r.version_status}`,
    });
  }
  return out;
}

type ToolSignal = {
  kind: "advertising" | "tool_change";
  title: string;
  reason: string;
  detail: Record<string, unknown>;
  strength: number;
  eventAt: string;
  source: string;
  sourceUrl: string | null;
  dedupeKey: string;
};

/** Signals for tools that started or stopped: an ad tag appearing means the company started advertising. */
export function toolSignals(change: { started: readonly DetectedTool[]; stopped: readonly StoredTool[]; replaced?: readonly Replacement[] }, opts: { at: string; url: string | null }): ToolSignal[] {
  const day = opts.at.slice(0, 10);
  const url = opts.url && /^https?:\/\//.test(opts.url) ? opts.url : null;
  const out: ToolSignal[] = [];
  const replacedFrom = new Set((change.replaced ?? []).map((r) => r.from.name.toLowerCase()));
  const replacedTo = new Set((change.replaced ?? []).map((r) => r.to.name.toLowerCase()));
  for (const r of change.replaced ?? []) {
    out.push({
      kind: "tool_change",
      title: `Replaced ${r.from.name} with ${r.to.name} (${TOOL_GROUP_LABEL[r.to.group]})`,
      reason: `Switched ${TOOL_GROUP_LABEL[r.to.group]}: ${r.from.name} to ${r.to.name}`,
      detail: { tool: r.to.name, previous_tool: r.from.name, group: r.to.group, change: "replaced", previous_first_seen: r.from.first_seen, previous_last_seen: r.from.last_seen },
      strength: Math.max(0.5, Math.min(0.85, (STRENGTH[r.to.group] ?? 0.65) + 0.15)),
      eventAt: opts.at,
      source: "website",
      sourceUrl: url,
      dedupeKey: `tool:replace:${r.from.name.toLowerCase()}:${r.to.name.toLowerCase()}`,
    });
  }
  for (const t of change.started) {
    // History only for "other"; a replacement already said it.
    if (!SIGNAL_GROUPS.has(t.group) || replacedTo.has(t.name.toLowerCase())) continue;
    if (ADVERTISING_TAGS.has(t.name)) {
      out.push({
        kind: "advertising",
        title: `Started advertising: ${t.name} added to their site`,
        reason: `Started advertising (${t.name})`,
        detail: { tool: t.name, group: t.group, change: "started", detected_by: t.source },
        strength: 0.7,
        eventAt: opts.at,
        source: t.source === "webappanalyzer" ? "webappanalyzer" : "website",
        sourceUrl: url,
        dedupeKey: `ads:${t.name.toLowerCase()}:${day}`,
      });
      continue;
    }
    out.push({
      kind: "tool_change",
      title: `Started using ${t.name} (${TOOL_GROUP_LABEL[t.group]})`,
      reason: `Started using ${t.name} (${TOOL_GROUP_LABEL[t.group]})`,
      detail: { tool: t.name, group: t.group, change: "started", detected_by: t.source, category: t.category ?? null, vendor: t.vendor ?? null, evidence: t.evidence ?? null, confidence: t.confidence ?? null },
      strength: STRENGTH[t.group] ?? 0.65,
      eventAt: opts.at,
      source: t.source === "webappanalyzer" ? "webappanalyzer" : "website",
      sourceUrl: url,
      dedupeKey: `tool:start:${t.name.toLowerCase()}:${day}`,
    });
  }
  for (const t of change.stopped) {
    if (!SIGNAL_GROUPS.has(t.grp) || replacedFrom.has(t.name.toLowerCase())) continue;
    out.push({
      kind: "tool_change",
      title: `Stopped using ${t.name} (${TOOL_GROUP_LABEL[t.grp]})`,
      reason: `Stopped using ${t.name} (${TOOL_GROUP_LABEL[t.grp]})`,
      detail: { tool: t.name, group: t.grp, change: "stopped", last_seen: t.last_seen },
      strength: Math.min(0.55, STRENGTH[t.grp] ?? 0.55),
      eventAt: opts.at,
      source: "website",
      sourceUrl: url,
      dedupeKey: `tool:stop:${t.name.toLowerCase()}:${day}`,
    });
  }
  return out;
}
