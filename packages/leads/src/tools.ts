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
// Server-only. The data file is imported as JSON, so every bundler (esbuild for the
// Mac engine, Turbopack for the web app) embeds it and nothing is read from disk.
// Rules are built on first use. Each pattern is a
// case-insensitive regular expression with Wappalyzer's "\;version:" and
// "\;confidence:" tags dropped.

import technologies from "../data/webappanalyzer/technologies.json" with { type: "json" };
import { detectTechEvidence } from "./tech";
import type { Tech } from "./types";

// Step 2 (technology history) adds cms, payments, cdn, security, consent and support, and "other" for every
// other technology climbOS's rules name: kept in the history (first and last seen), never a tool_change signal.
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

/** The groups the webappanalyzer subset was made for (scripts/webappanalyzer-subset.py); its other technologies are left out. */
export const WEBAPPANALYZER_GROUPS: readonly ToolGroup[] = ["crm", "ecommerce", "booking", "analytics", "ads", "email", "chat", "hosting"];

/** Groups whose changes are signals; "other" is history only. */
export const SIGNAL_GROUPS: ReadonlySet<ToolGroup> = new Set(TOOL_GROUPS.filter((g) => g !== "other"));

export type DetectedTool = {
  name: string;
  group: ToolGroup;
  source: "climbos" | "webappanalyzer";
  /** The rule's own category ("Cookie consent", "Payments"), when known. */
  category?: string;
  vendor?: string | null;
  /** What the detection rests on: the matched script URL, markup, meta tag, header or cookie. */
  evidence?: string;
  confidence?: number;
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
    const group = (t.groups ?? []).find((g): g is ToolGroup => (WEBAPPANALYZER_GROUPS as readonly string[]).includes(g));
    if (!group) continue;
    rules.push({ name, group, html: list(t.html), scriptSrc: list(t.scriptSrc), scripts: list(t.scripts), meta: pairs(t.meta), headers: pairs(t.headers), cookies: pairs(t.cookies) });
  }
  return rules;
}

export function webappanalyzerRules(): Rule[] {
  if (!loaded) loaded = buildRules(technologies as unknown as { technologies: Record<string, RawTech> });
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

/** What a webappanalyzer rule matched on the page, or null. */
function matchesRule(r: Rule, p: ReturnType<typeof pageParts>): { evidence: string; confidence: number } | null {
  for (const re of r.scriptSrc ?? []) {
    const s = p.scriptSrc.find((x) => re.test(x));
    if (s) return { evidence: `script ${s.slice(0, 200)}`, confidence: 0.85 };
  }
  for (const re of r.html ?? []) {
    const m = re.exec(p.page);
    if (m) return { evidence: `page contains ${m[0].slice(0, 120)}`, confidence: 0.7 };
  }
  if (p.inline && r.scripts?.some((re) => re.test(p.inline))) return { evidence: "inline script", confidence: 0.65 };
  for (const [k, re] of r.meta ?? []) if (p.meta.get(k)?.some((v) => re.test(v))) return { evidence: `meta ${k}`, confidence: 0.85 };
  for (const [k, re] of r.headers ?? []) if (p.headers[k] !== undefined && re.test(p.headers[k]!)) return { evidence: `header ${k}`, confidence: 0.85 };
  for (const [k, re] of r.cookies ?? []) if (p.cookies.has(k) && re.test(p.cookies.get(k)!)) return { evidence: `cookie ${k}`, confidence: 0.8 };
  return null;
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
  cms: "CMS",
  payments: "Payments",
  cdn: "CDN",
  security: "Security",
  consent: "Cookie consent",
  support: "Helpdesk",
  other: "Other",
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
  const own = detectTechEvidence(html, headers);
  const found = new Map<string, DetectedTool>();
  const add = (name: string, group: ToolGroup, source: DetectedTool["source"], extra: Omit<DetectedTool, "name" | "group" | "source">) => {
    const canonical = canonicalTool(name);
    const key = canonical.toLowerCase();
    if (!found.has(key)) found.set(key, { name: canonical, group: AD_TAGS[name.toLowerCase()] ? "ads" : group, source, ...extra });
  };
  for (const t of own) add(t.name, OWN_GROUP[t.category] ?? "other", "climbos", { category: t.category, vendor: t.vendor, evidence: t.evidence, confidence: t.confidence });
  const parts = pageParts(html, headers);
  for (const r of rules) {
    const ev = matchesRule(r, parts);
    if (ev) add(r.name, r.group, "webappanalyzer", { category: GROUP_CATEGORY[r.group], vendor: null, ...ev });
  }
  const tools = [...found.values()].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  return { tools, tech: stackTech(own, tools) };
}

/** companies.tech from the detector's answer: climbOS's own entries, then each tool not already named. */
export function stackTech(own: readonly Tech[], tools: readonly DetectedTool[]): Tech[] {
  const tech = new Map<string, Tech>();
  for (const t of own) tech.set(canonicalTool(t.name).toLowerCase(), { name: canonicalTool(t.name), category: t.category });
  for (const t of tools) if (!tech.has(t.name.toLowerCase())) tech.set(t.name.toLowerCase(), { name: t.name, category: t.group === "other" && t.category ? t.category : GROUP_CATEGORY[t.group] });
  return [...tech.values()];
}

/** The group for a technology by its category (the same mapping as public.tech_tool_group()). */
export function toolGroupFor(name: string, category: string): ToolGroup {
  if (AD_TAGS[name.toLowerCase()]) return "ads";
  return OWN_GROUP[category] ?? (category === "Reservations" ? "booking" : "other");
}

/** The signal-group tools in a stored companies.tech list (for deriving company_tools from older rows). */
export function toolsFromTech(tech: readonly Tech[]): DetectedTool[] {
  const out = new Map<string, DetectedTool>();
  const byCategory = Object.fromEntries(Object.entries(GROUP_CATEGORY).map(([g, c]) => [c, g as ToolGroup]));
  for (const t of tech) {
    // Tools read from DNS records aren't on the site: the weekly site watch never compares them.
    if (t.source === "dns") continue;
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
  const byName = new Map(stored.map((t) => [t.name.toLowerCase(), t]));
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
  return { started, stopped, replaced, rows };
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
