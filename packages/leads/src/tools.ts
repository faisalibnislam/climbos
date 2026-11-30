// The tools a company's website uses, in the groups that matter for buying
// signals: CRM, e-commerce, booking, analytics, ads, email, chat, hosting.
//
// Two rule sets run side by side:
// - climbOS's own rules (tech-rules.ts, written for climbOS), and
// - fingerprints from webappanalyzer (https://github.com/enthec/webappanalyzer,
//   GPL-3.0, the continuation of Wappalyzer's open rules). Only technologies in
//   the groups above are kept, with only the patterns a page's HTML and
//   headers can show (html, scriptSrc, inline scripts, meta, headers,
//   cookies). They live unchanged in their own data file,
//   packages/leads/data/webappanalyzer/technologies.json (licence text beside
//   it; made by scripts/webappanalyzer-subset.py from a pinned commit), and
//   are listed in NOTICE. GPL-3.0 data is compatible with climbOS's AGPL-3.0.
//
// Server-only (reads the data file on first use). Each pattern is a
// case-insensitive regular expression with Wappalyzer's "\;version:" and
// "\;confidence:" tags dropped.

import { readFileSync } from "node:fs";
import { detectTech } from "./tech";
import type { Tech } from "./types";

export const TOOL_GROUPS = ["crm", "ecommerce", "booking", "analytics", "ads", "email", "chat", "hosting"] as const;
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
};

export type DetectedTool = { name: string; group: ToolGroup; source: "climbos" | "webappanalyzer" };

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

export const canonicalTool = (name: string) => AD_TAGS[name.toLowerCase()] ?? name;

type Rule = {
  name: string;
  group: ToolGroup;
  html?: RegExp[];
  scriptSrc?: RegExp[];
  scripts?: RegExp[];
  meta?: [string, RegExp][];
  headers?: [string, RegExp][];
  cookies?: [string, RegExp][];
};

type RawTech = {
  groups: string[];
  html?: string[];
  scriptSrc?: string[];
  scripts?: string[];
  meta?: Record<string, string>;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
};

/** A Wappalyzer pattern as a RegExp (null when it doesn't compile in JavaScript). */
export function compilePattern(raw: string): RegExp | null {
  const source = raw.split("\\;")[0] ?? "";
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

const list = (v: string[] | undefined) => (v ?? []).map(compilePattern).filter((r): r is RegExp => !!r);
/** Headers that only list domains a site allows (a security policy), not tools it runs. */
const WEAK_HEADERS = new Set(["content-security-policy", "content-security-policy-report-only", "link"]);
const pairs = (v: Record<string, string> | undefined) =>
  Object.entries(v ?? {})
    .filter(([k]) => !WEAK_HEADERS.has(k.toLowerCase()))
    .map(([k, p]) => [k.toLowerCase(), compilePattern(p)] as const)
    .filter((x): x is [string, RegExp] => !!x[1]);

let loaded: Rule[] | null = null;

/** Builds the rules from the data file's JSON (exported for tests). */
export function buildRules(data: { technologies: Record<string, RawTech> }): Rule[] {
  const rules: Rule[] = [];
  for (const [name, t] of Object.entries(data.technologies)) {
    const group = (t.groups ?? []).find((g): g is ToolGroup => (TOOL_GROUPS as readonly string[]).includes(g));
    if (!group) continue;
    rules.push({ name, group, html: list(t.html), scriptSrc: list(t.scriptSrc), scripts: list(t.scripts), meta: pairs(t.meta), headers: pairs(t.headers), cookies: pairs(t.cookies) });
  }
  return rules;
}

export function webappanalyzerRules(): Rule[] {
  if (!loaded) {
    // Beside the package (src/../data), or beside a bundle that copied it (the Mac engine's dist-engine/data).
    const candidates = [new URL("../data/webappanalyzer/technologies.json", import.meta.url), new URL("./data/webappanalyzer/technologies.json", import.meta.url)];
    let raw: string | null = null;
    for (const c of candidates) {
      try {
        raw = readFileSync(c, "utf8");
        break;
      } catch {
        // try the next place
      }
    }
    if (raw === null) throw new Error("webappanalyzer data file not found (packages/leads/data/webappanalyzer/technologies.json)");
    loaded = buildRules(JSON.parse(raw) as { technologies: Record<string, RawTech> });
  }
  return loaded;
}

/** How much of a page the fingerprints read (they are many, and some are slow on huge pages). */
const MAX_HTML = 600_000;

function pageParts(html: string, headers: Record<string, string>) {
  const page = html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html;
  const scriptSrc = [...page.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]!);
  const inline = [...page.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!).join("\n").slice(0, 300_000);
  const meta = new Map<string, string[]>();
  for (const m of page.matchAll(/<meta\b[^>]*>/gi)) {
    const key = m[0].match(/\b(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const content = m[0].match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1];
    if (key && content !== undefined) meta.set(key, [...(meta.get(key) ?? []), content]);
  }
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v);
  const cookies = new Map<string, string>();
  for (const m of (lower["set-cookie"] ?? "").matchAll(/(?:^|,\s*)([^=;,\s]+)=([^;,]*)/g)) cookies.set(m[1]!.toLowerCase(), m[2]!);
  return { page, scriptSrc, inline, meta, headers: lower, cookies };
}

function matchesRule(r: Rule, p: ReturnType<typeof pageParts>): boolean {
  if (r.scriptSrc?.some((re) => p.scriptSrc.some((s) => re.test(s)))) return true;
  if (r.html?.some((re) => re.test(p.page))) return true;
  if (p.inline && r.scripts?.some((re) => re.test(p.inline))) return true;
  if (r.meta?.some(([k, re]) => p.meta.get(k)?.some((v) => re.test(v)))) return true;
  if (r.headers?.some(([k, re]) => p.headers[k] !== undefined && re.test(p.headers[k]!))) return true;
  if (r.cookies?.some(([k, re]) => p.cookies.has(k) && re.test(p.cookies.get(k)!))) return true;
  return false;
}

/**
 * The tools a page shows, in the signal groups, one entry per tool (ad tags
 * under one canonical name), climbOS's own rules first.
 */
export function detectTools(html: string, headers: Record<string, string> = {}, rules: Rule[] = webappanalyzerRules()): DetectedTool[] {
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
};

export type SiteStack = {
  /** Tools in the signal groups (company_tools, the weekly watch). */
  tools: DetectedTool[];
  /** Everything detected, as companies.tech stores it: the tools above plus the rest of climbOS's rules (CMS, frameworks). */
  tech: Tech[];
};

/**
 * The one detector for a page's technology, used by enrichment and the
 * weekly watch alike: climbOS's rules plus the webappanalyzer subset, in one
 * pass. companies.tech and company_tools are both written from its answer,
 * so they always agree.
 */
export function detectStack(html: string, headers: Record<string, string> = {}, rules: Rule[] = webappanalyzerRules()): SiteStack {
  const own = detectTech(html, headers);
  const found = new Map<string, DetectedTool>();
  const add = (name: string, group: ToolGroup, source: DetectedTool["source"]) => {
    const canonical = canonicalTool(name);
    const key = canonical.toLowerCase();
    if (!found.has(key)) found.set(key, { name: canonical, group: AD_TAGS[name.toLowerCase()] ? "ads" : group, source });
  };
  for (const t of own) {
    const g = OWN_GROUP[t.category];
    if (g) add(t.name, g, "climbos");
  }
  const parts = pageParts(html, headers);
  for (const r of rules) if (matchesRule(r, parts)) add(r.name, r.group, "webappanalyzer");
  const tools = [...found.values()].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  return { tools, tech: stackTech(own, tools) };
}

/** companies.tech from the detector's answer: climbOS's own entries, then each tool not already named. */
export function stackTech(own: readonly Tech[], tools: readonly DetectedTool[]): Tech[] {
  const tech = new Map<string, Tech>();
  for (const t of own) tech.set(canonicalTool(t.name).toLowerCase(), { name: canonicalTool(t.name), category: t.category });
  for (const t of tools) if (!tech.has(t.name.toLowerCase())) tech.set(t.name.toLowerCase(), { name: t.name, category: GROUP_CATEGORY[t.group] });
  return [...tech.values()];
}

/** The signal-group tools in a stored companies.tech list (for deriving company_tools from older rows). */
export function toolsFromTech(tech: readonly Tech[]): DetectedTool[] {
  const out = new Map<string, DetectedTool>();
  const byCategory = Object.fromEntries(Object.entries(GROUP_CATEGORY).map(([g, c]) => [c, g as ToolGroup]));
  for (const t of tech) {
    const group = AD_TAGS[t.name.toLowerCase()] ? "ads" : (OWN_GROUP[t.category] ?? byCategory[t.category]);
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
export type StoredTool = { name: string; grp: ToolGroup; first_seen: string; last_seen: string; missing: number; removed_at: string | null };

/** A tool is "stopped" only after this many checks in a row without it (pages vary; one miss isn't news). */
export const STOP_AFTER_MISSES = 2;

const STRENGTH: Partial<Record<ToolGroup, number>> = { hosting: 0.35, analytics: 0.5 };

/**
 * What changed between the stored tools and what the site shows now. The
 * first check is a baseline: nothing started. A tool missing for
 * STOP_AFTER_MISSES checks in a row has stopped. A tool that comes back after
 * being stopped has started again.
 */
export function diffTools(stored: readonly StoredTool[], now: readonly DetectedTool[], opts: { at: string; firstCheck: boolean }) {
  const byName = new Map(stored.map((t) => [t.name.toLowerCase(), t]));
  const seen = new Set(now.map((t) => t.name.toLowerCase()));
  const started = opts.firstCheck ? [] : now.filter((t) => {
    const s = byName.get(t.name.toLowerCase());
    return !s || s.removed_at !== null;
  });
  const stopped: StoredTool[] = [];
  const rows: StoredTool[] = [];
  for (const t of now) {
    const s = byName.get(t.name.toLowerCase());
    rows.push({ name: t.name, grp: t.group, first_seen: s && s.removed_at === null ? s.first_seen : opts.at, last_seen: opts.at, missing: 0, removed_at: null });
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
  return { started, stopped, rows };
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
export function toolSignals(change: { started: readonly DetectedTool[]; stopped: readonly StoredTool[] }, opts: { at: string; url: string | null }): ToolSignal[] {
  const day = opts.at.slice(0, 10);
  const url = opts.url && /^https?:\/\//.test(opts.url) ? opts.url : null;
  const out: ToolSignal[] = [];
  for (const t of change.started) {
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
      detail: { tool: t.name, group: t.group, change: "started", detected_by: t.source },
      strength: STRENGTH[t.group] ?? 0.65,
      eventAt: opts.at,
      source: t.source === "webappanalyzer" ? "webappanalyzer" : "website",
      sourceUrl: url,
      dedupeKey: `tool:start:${t.name.toLowerCase()}:${day}`,
    });
  }
  for (const t of change.stopped) {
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
