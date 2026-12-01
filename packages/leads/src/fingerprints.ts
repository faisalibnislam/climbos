// The webappanalyzer fingerprints (https://github.com/enthec/webappanalyzer,
// GPL-3.0, the continuation of Wappalyzer's open rules), interpreted directly
// from their JSON: html, scriptSrc, inline scripts, meta, headers, cookies, js
// globals (only where the static HTML shows them), the page URL, version and
// confidence tags, implies, excludes, requires and requiresCategory.
//
// The data lives unchanged in packages/leads/data/webappanalyzer/
// technologies.json (licence beside it, listed in NOTICE; refreshed by
// scripts/webappanalyzer-refresh.mts from a pinned commit). GPL-3.0 data is
// compatible with climbOS's AGPL-3.0.
//
// Speed and memory: ~7,700 technologies, but a page only runs the regular
// expressions whose required literal text is on it. Each pattern's longest
// literal run (outside groups, character classes and optional parts) is found
// once when the rules load; a pattern whose hint isn't in the (lower-cased)
// text it is matched against is skipped without running. Regular expressions
// are compiled on first use and kept, so memory grows only with the patterns
// pages actually need. js globals are looked up in a set of the identifiers
// the inline scripts mention. Server-only (the data is ~1 MB).

import type { ToolGroup } from "./tools";

export type RawTech = {
  cats?: number[];
  /** Explicit climbOS groups (tests and older subsets); otherwise derived from cats. */
  groups?: string[];
  html?: string[];
  scriptSrc?: string[];
  scripts?: string[];
  url?: string[];
  meta?: Record<string, string>;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  js?: Record<string, string>;
  implies?: string[];
  excludes?: string[];
  requires?: string[];
  requiresCategory?: number[];
  website?: string;
};

export type RawData = { commit?: string; categories?: Record<string, string>; technologies: Record<string, RawTech> };

/** webappanalyzer category ids per climbOS group; every other category is "other" (history only). */
export const CATEGORY_GROUP: Record<number, ToolGroup> = {
  53: "crm",
  6: "ecommerce",
  108: "ecommerce",
  72: "booking",
  93: "booking",
  104: "booking",
  10: "analytics",
  36: "ads",
  77: "ads",
  32: "email",
  75: "email",
  52: "chat",
  62: "hosting",
  63: "hosting",
  88: "hosting",
  1: "cms",
  11: "cms",
  51: "cms",
  41: "payments",
  91: "payments",
  31: "cdn",
  16: "security",
  67: "consent",
};

/** The order groups are picked in when a technology is in several (the first is its main group). */
const GROUP_ORDER: ToolGroup[] = ["crm", "ecommerce", "booking", "analytics", "ads", "email", "chat", "hosting", "cms", "payments", "cdn", "security", "consent", "support", "other"];

export type Pattern = {
  /** The regular expression's source, without Wappalyzer's tags. */
  src: string;
  /** Lower-case text any match must contain (requiredText), or null when none could be found. */
  need: string[][] | null;
  /** Wappalyzer's version template ("\1", "\1?\1:2"), when the pattern captures one. */
  version: string | null;
  /** Wappalyzer's confidence tag (0..1), default 1. */
  weight: number;
  re?: RegExp | null;
};

export type FingerprintRule = {
  name: string;
  cats: number[];
  /** Main group first. */
  groups: ToolGroup[];
  /** The first category's name ("JavaScript libraries"), when known. */
  category: string | null;
  html: Pattern[];
  scriptSrc: Pattern[];
  scripts: Pattern[];
  url: Pattern[];
  meta: [string, Pattern][];
  headers: [string, Pattern][];
  cookies: [string, Pattern][];
  /** Property paths ("Shopify.theme"); only presence is read (static HTML has no values). */
  js: string[];
  implies: { name: string; weight: number }[];
  excludes: string[];
  requires: string[];
  requiresCategory: number[];
};

/** Splits a Wappalyzer pattern into its expression and tags ("\;version:\1", "\;confidence:50"). */
export function parsePattern(raw: string): Pattern {
  const [src = "", ...tags] = raw.split("\\;");
  let version: string | null = null;
  let weight = 1;
  for (const t of tags) {
    const i = t.indexOf(":");
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1);
    if (k === "version" && v) version = v;
    else if (k === "confidence" && /^\d{1,3}$/.test(v.trim())) weight = Math.max(0, Math.min(1, Number(v.trim()) / 100));
  }
  return { src, need: requiredText(src), version, weight };
}

/** A Wappalyzer pattern as a RegExp (null when it doesn't compile in JavaScript). */
export function compilePattern(raw: string): RegExp | null {
  const source = raw.split("\\;")[0] ?? "";
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

const ESCAPED_LITERAL = /[./\\\-[\]{}()*+?^$|:;,'"=#&%!@~`<> _]/;

type Item = { kind: "lit"; ch: string; opt: boolean; rep: boolean } | { kind: "other"; opt: boolean } | { kind: "group"; alts: Item[][]; opt: boolean };

/** Parses a regular expression's source into items and alternatives (enough to find the text a match needs). */
function parseAlts(src: string, at: { i: number }): Item[][] {
  const alts: Item[][] = [[]];
  const push = (it: Item) => alts[alts.length - 1]!.push(it);
  while (at.i < src.length) {
    const ch = src[at.i]!;
    if (ch === ")") break;
    at.i++;
    if (ch === "|") {
      alts.push([]);
      continue;
    }
    let item: Item;
    if (ch === "\\") {
      const next = src[at.i++];
      if (next === undefined) break;
      item = ESCAPED_LITERAL.test(next) ? { kind: "lit", ch: next.toLowerCase(), opt: false, rep: false } : { kind: "other", opt: false };
      // \x41, \u0041, \k<name>, \p{…}: skip their arguments.
      if (next === "x") at.i += 2;
      else if (next === "u") at.i += src[at.i] === "{" ? src.indexOf("}", at.i) - at.i + 1 : 4;
      else if ((next === "p" || next === "P") && src[at.i] === "{") at.i = src.indexOf("}", at.i) + 1;
    } else if (ch === "[") {
      while (at.i < src.length && src[at.i] !== "]") at.i += src[at.i] === "\\" ? 2 : 1;
      at.i++;
      item = { kind: "other", opt: false };
    } else if (ch === "(") {
      // Lookarounds take no text: they need nothing.
      const look = /^\?(?:=|!|<=|<!)/.test(src.slice(at.i));
      if (src[at.i] === "?") {
        const named = /^\?<[A-Za-z_]\w*>/.exec(src.slice(at.i));
        at.i += named ? named[0].length : look ? (src[at.i + 1] === "<" ? 3 : 2) : 2;
      }
      const inner = parseAlts(src, at);
      at.i++; // the ")"
      item = look ? { kind: "other", opt: true } : { kind: "group", alts: inner, opt: false };
    } else if (ch === "." || ch === "^" || ch === "$") {
      item = { kind: "other", opt: false };
    } else item = { kind: "lit", ch: ch.toLowerCase(), opt: false, rep: false };
    // Quantifiers.
    const q = src[at.i];
    if (q === "?" || q === "*") {
      item.opt = true;
      at.i++;
    } else if (q === "+") {
      if (item.kind === "lit") item.rep = true;
      at.i++;
    } else if (q === "{") {
      const m = /^\{(\d*)(,?)(\d*)\}/.exec(src.slice(at.i));
      if (m) {
        if (m[1] === "" || m[1] === "0") item.opt = true;
        else if (item.kind === "lit") item.rep = true;
        at.i += m[0].length;
      }
    }
    if (src[at.i] === "?" && (q === "?" || q === "*" || q === "+" || q === "{")) at.i++; // lazy
    push(item);
  }
  return alts;
}

/** The required text of one sequence: clauses (AND) of alternatives (OR), each at least 3 characters. */
function seqClauses(items: Item[]): string[][] {
  const out: string[][] = [];
  let run = "";
  const end = () => {
    if (run.length >= 3) out.push([run]);
    run = "";
  };
  for (const it of items) {
    if (it.opt || it.kind === "other") {
      end();
      continue;
    }
    if (it.kind === "lit") {
      run += it.ch;
      if (it.rep) end();
      continue;
    }
    end();
    if (it.alts.length === 1) out.push(...seqClauses(it.alts[0]!));
    else {
      const best = it.alts.map((a) => bestOf(seqClauses(a)));
      if (best.every((b): b is string[] => !!b)) out.push([...new Set(best.flat())]);
    }
  }
  end();
  return out;
}

/** A sequence's most selective clause (its shortest choice is the longest), or null. */
const bestOf = (clauses: string[][]): string[] | null => [...clauses].sort((a, b) => Math.min(...b.map((x) => x.length)) - Math.min(...a.map((x) => x.length)))[0] ?? null;

/**
 * The lower-case text any match must contain: up to three clauses, all of
 * which must hold, each satisfied by any one of its strings (a group with
 * alternatives gives a clause of several). Null when nothing could be found
 * (the expression then always runs). Only text outside character classes,
 * optional parts and lookarounds counts.
 */
export function requiredText(src: string): string[][] | null {
  let alts: Item[][];
  try {
    alts = parseAlts(src, { i: 0 });
  } catch {
    return null;
  }
  let clauses: string[][];
  if (alts.length === 1) clauses = seqClauses(alts[0]!);
  else {
    const best = alts.map((a) => bestOf(seqClauses(a)));
    clauses = best.every((b): b is string[] => !!b) ? [[...new Set(best.flat())]] : [];
  }
  const picked = [...clauses].sort((a, b) => Math.min(...b.map((x) => x.length)) - Math.min(...a.map((x) => x.length))).slice(0, 3);
  return picked.length ? picked : null;
}

/**
 * A lower-cased text with a bitmap of the three-character sequences in it
 * (16M bits, 2 MB), so most strings a page doesn't contain are ruled out
 * without scanning it: a string with a sequence the page lacks can't be on
 * it. Characters past Latin-1 share one slot (still a sound test).
 */
export type TextIndex = { lower: string; grams: Uint8Array };

const code = (s: string, i: number) => Math.min(s.charCodeAt(i), 255);

export function textIndex(lower: string): TextIndex {
  const grams = new Uint8Array(1 << 21);
  for (let i = 0; i + 2 < lower.length; i++) {
    const g = (code(lower, i) << 16) | (code(lower, i + 1) << 8) | code(lower, i + 2);
    grams[g >>> 3]! |= 1 << (g & 7);
  }
  return { lower, grams };
}

/** Whether the indexed text contains a (lower-case) string. */
export function indexHas(ix: TextIndex, s: string): boolean {
  for (let i = 0; i + 2 < s.length; i++) {
    const g = (code(s, i) << 16) | (code(s, i + 1) << 8) | code(s, i + 2);
    if (!(ix.grams[g >>> 3]! & (1 << (g & 7)))) return false;
  }
  return ix.lower.includes(s);
}

/** Whether a text (lower-cased, or indexed) holds everything a pattern needs. */
export function hasRequired(need: string[][] | null, text: string | TextIndex): boolean {
  if (!need) return true;
  if (typeof text === "string") return need.every((c) => c.some((x) => text.includes(x)));
  return need.every((c) => c.some((x) => indexHas(text, x)));
}

/** The climbOS groups for a technology's categories, main group first ("other" when none applies). */
export function groupsFor(cats: readonly number[], explicit?: readonly string[]): ToolGroup[] {
  const set = new Set<ToolGroup>();
  for (const g of explicit ?? []) if ((GROUP_ORDER as string[]).includes(g)) set.add(g as ToolGroup);
  if (!explicit?.length) for (const c of cats) if (CATEGORY_GROUP[c]) set.add(CATEGORY_GROUP[c]!);
  const out = GROUP_ORDER.filter((g) => set.has(g));
  return out.length ? out : ["other"];
}

/** Headers that only list domains a site allows (a security policy), not tools it runs. */
const WEAK_HEADERS = new Set(["content-security-policy", "content-security-policy-report-only", "link"]);

const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).filter((x): x is string => typeof x === "string").map(parsePattern);
const pairs = (v: Record<string, string> | undefined, skip?: Set<string>) =>
  Object.entries(v ?? {})
    .filter(([k]) => !skip?.has(k.toLowerCase()))
    .map(([k, p]) => [k.toLowerCase(), parsePattern(p)] as [string, Pattern]);

/** The rules from the data file's JSON (exported for tests). */
export function buildFingerprints(data: RawData): FingerprintRule[] {
  const cats = data.categories ?? {};
  const rules: FingerprintRule[] = [];
  for (const [name, t] of Object.entries(data.technologies)) {
    const ids = (t.cats ?? []).filter((c) => Number.isInteger(c));
    const rule: FingerprintRule = {
      name,
      cats: ids,
      groups: groupsFor(ids, t.groups),
      category: ids.length && cats[String(ids[0])] ? cats[String(ids[0])]! : null,
      html: list(t.html),
      scriptSrc: list(t.scriptSrc),
      scripts: list(t.scripts),
      url: list(t.url),
      meta: pairs(t.meta),
      headers: pairs(t.headers, WEAK_HEADERS),
      cookies: pairs(t.cookies),
      js: Object.keys(t.js ?? {}).filter(jsReadable),
      implies: (Array.isArray(t.implies) ? t.implies : t.implies ? [t.implies] : []).map((x) => {
        const p = parsePattern(String(x));
        return { name: p.src, weight: p.weight };
      }),
      excludes: (Array.isArray(t.excludes) ? t.excludes : t.excludes ? [t.excludes] : []).map((x) => parsePattern(String(x)).src),
      requires: (Array.isArray(t.requires) ? t.requires : t.requires ? [t.requires] : []).map((x) => parsePattern(String(x)).src),
      requiresCategory: (t.requiresCategory ?? []).filter((c) => Number.isInteger(c)),
    };
    // Technologies without a pattern a page shows are kept: another one can imply them.
    rules.push(rule);
  }
  return rules;
}

/**
 * Whether a js global can be read from static HTML: a dotted path ("Shopify.theme")
 * mentioned in an inline script, or a single name of at least five characters the
 * inline scripts define (window.X =, var X =). Short single names (ga, $, _) are too common.
 */
function jsReadable(key: string): boolean {
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(key)) return false;
  return key.includes(".") || key.length >= 5;
}

// ---------------------------------------------------------------------------
// Importing upstream data (scripts/webappanalyzer-refresh.mts)
// ---------------------------------------------------------------------------

/** Patterns longer than this are dropped on import (a handful; slow and rarely specific). */
const MAX_PATTERN = 400;

const upShort = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_PATTERN;

/** A pattern list (Wappalyzer allows a string or an array). */
function upPatterns(v: unknown): string[] | undefined {
  const list = (Array.isArray(v) ? v : [v]).filter(upShort);
  return list.length ? list : undefined;
}

/** A name → pattern map, names lower-cased (headers, meta and cookies are matched case-insensitively). */
function upPairs(v: unknown, lower = true): Record<string, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, p] of Object.entries(v as Record<string, unknown>)) {
    // A meta entry can be a list; the first pattern stands for it.
    const one = Array.isArray(p) ? p.find(upShort) : p;
    if (upShort(one) && k.length <= 120) out[lower ? k.toLowerCase() : k] = one;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A tech's fields as climbOS keeps them. */
export function convertUpstreamTech(t: Record<string, unknown>): Record<string, unknown> | null {
  const cats = Array.isArray(t.cats) ? t.cats.filter((c): c is number => Number.isInteger(c)) : [];
  if (!cats.length) return null;
  const out: Record<string, unknown> = { cats };
  const set = (k: string, v: unknown) => {
    if (v !== undefined) out[k] = v;
  };
  set("html", upPatterns(t.html));
  set("scriptSrc", upPatterns(t.scriptSrc));
  set("scripts", upPatterns(t.scripts));
  set("url", upPatterns(t.url));
  set("meta", upPairs(t.meta));
  set("headers", upPairs(t.headers));
  set("cookies", upPairs(t.cookies));
  // js keys are property paths ("Shopify.theme"): case matters.
  set("js", upPairs(t.js, false));
  set("implies", upPatterns(t.implies));
  set("excludes", upPatterns(t.excludes));
  set("requires", upPatterns(t.requires));
  if (Array.isArray(t.requiresCategory)) set("requiresCategory", t.requiresCategory.filter((c): c is number => Number.isInteger(c)));
  if (typeof t.website === "string" && /^https?:\/\//.test(t.website)) out.website = t.website;
  return out;
}


// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** How much of a page the fingerprints read (some patterns are slow on huge pages). */
export const MAX_FINGERPRINT_HTML = 600_000;
const MAX_INLINE = 300_000;
/** How much of a page the index covers (climbOS's own rules read this much). */
export const MAX_INDEXED_HTML = 2_000_000;

export type PageParts = {
  page: string;
  lower: string;
  /** The whole page (up to 2 MB), lower-cased and indexed: a sound first test for html and inline-script patterns. */
  index: TextIndex;
  url: string;
  scriptSrc: string[];
  scriptSrcLower: string;
  inline: string;
  inlineLower: string;
  meta: Map<string, string[]>;
  headers: Record<string, string>;
  cookies: Map<string, string>;
  /** Dotted identifier paths in inline scripts, and each of their prefixes. */
  paths: Set<string>;
  /** Names inline scripts define (window.X =, var/let/const X =, self.X =). */
  defined: Set<string>;
};

export function pageParts(html: string, headers: Record<string, string>, url = "", index?: TextIndex): PageParts {
  const page = html.length > MAX_FINGERPRINT_HTML ? html.slice(0, MAX_FINGERPRINT_HTML) : html;
  const ix = index ?? textIndex((html.length > MAX_INDEXED_HTML ? html.slice(0, MAX_INDEXED_HTML) : html).toLowerCase());
  const scriptSrc = [...page.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]!);
  const inline = [...page.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!).join("\n").slice(0, MAX_INLINE);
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
  const paths = new Set<string>();
  for (const m of inline.matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+/g)) {
    const parts = m[0].split(".");
    for (let i = 2; i <= parts.length; i++) paths.add(parts.slice(0, i).join("."));
  }
  const defined = new Set<string>();
  for (const m of inline.matchAll(/(?:\bwindow\.|\bself\.|\bvar\s+|\blet\s+|\bconst\s+)([A-Za-z_$][\w$]*)\s*=[^=]/g)) defined.add(m[1]!);
  return { page, lower: page.toLowerCase(), index: ix, url, scriptSrc, scriptSrcLower: scriptSrc.join("\n").toLowerCase(), inline, inlineLower: inline.toLowerCase(), meta, headers: lower, cookies, paths, defined };
}

function compiled(p: Pattern): RegExp | null {
  if (p.re === undefined) {
    try {
      p.re = new RegExp(p.src, "i");
    } catch {
      p.re = null;
    }
  }
  return p.re;
}

/** A version from a match and a Wappalyzer template ("\1", "\1?\1:2.x"); null unless it looks like a version. */
export function versionFrom(template: string | null, m: RegExpExecArray): string | null {
  if (!template) return null;
  const group = (n: string) => m[Number(n)] ?? "";
  let out = template.replace(/\\(\d)\?([^:]*):(.*)$/, (_, n: string, yes: string, no: string) => (group(n) ? yes : no));
  out = out.replace(/\\(\d)/g, (_, n: string) => group(n)).trim();
  return /^\d+(?:\.\d+){0,3}(?:[-.]?[a-z0-9]+)?$/i.test(out) && out.length <= 30 ? out : null;
}

type Hit = { evidence: string; confidence: number; version: string | null };

/** Tests one pattern against a text (its lower-cased copy first, for the hint). */
function test(p: Pattern, text: string, filter: TextIndex | null): RegExpExecArray | null {
  if (filter !== null && !hasRequired(p.need, filter)) return null;
  const re = compiled(p);
  if (!re) return null;
  re.lastIndex = 0;
  return re.exec(text);
}

/** What one rule matched on the page, or null. */
export function matchRule(r: FingerprintRule, p: PageParts): Hit | null {
  const st: { hit: Hit | null } = { hit: null };
  const take = (evidence: string, base: number, pat: Pattern, m: RegExpExecArray) => {
    const version = versionFrom(pat.version, m);
    if (!st.hit) st.hit = { evidence, confidence: base * pat.weight, version };
    else if (!st.hit.version && version) st.hit.version = version;
  };
  for (const pat of r.scriptSrc) {
    if (!hasRequired(pat.need, p.scriptSrcLower)) continue;
    for (const s of p.scriptSrc) {
      const m = test(pat, s, null);
      if (m) {
        take(`script ${s.slice(0, 200)}`, 0.85, pat, m);
        break;
      }
    }
    if (st.hit?.version) return st.hit;
  }
  for (const pat of r.html) {
    const m = test(pat, p.page, p.index);
    if (m) take(`page contains ${m[0].slice(0, 120)}`, 0.7, pat, m);
  }
  if (p.inline) {
    for (const pat of r.scripts) {
      const m = test(pat, p.inline, p.index);
      if (m) take("inline script", 0.65, pat, m);
    }
  }
  for (const [k, pat] of r.meta) {
    for (const v of p.meta.get(k) ?? []) {
      const m = test(pat, v, null);
      if (m) {
        take(`meta ${k}="${v.slice(0, 120)}"`, 0.85, pat, m);
        break;
      }
    }
  }
  for (const [k, pat] of r.headers) {
    const v = p.headers[k];
    if (v === undefined) continue;
    const m = test(pat, v, null);
    if (m) take(`header ${k}: ${v.slice(0, 120)}`, 0.85, pat, m);
  }
  for (const [k, pat] of r.cookies) {
    const v = p.cookies.get(k);
    if (v === undefined) continue;
    const m = test(pat, v, null);
    if (m) take(`cookie ${k}`, 0.8, pat, m);
  }
  if (!st.hit && p.url) {
    for (const pat of r.url) {
      const m = test(pat, p.url, null);
      if (m) take(`address ${p.url.slice(0, 120)}`, 0.7, pat, m);
    }
  }
  if (!st.hit) {
    for (const key of r.js) {
      if (key.includes(".") ? p.paths.has(key) : p.defined.has(key)) {
        st.hit = { evidence: `inline script mentions ${key}`, confidence: 0.5, version: null };
        break;
      }
    }
  }
  return st.hit;
}

export type Fingerprinted = { name: string; groups: ToolGroup[]; category: string | null; evidence: string; confidence: number; version: string | null };

/**
 * Every technology the rules see on a page, after implies (added, with the
 * implying technology as evidence), requires and requiresCategory (dropped
 * when what they need wasn't seen) and excludes (removed).
 */
export function fingerprint(rules: readonly FingerprintRule[], parts: PageParts, index?: ReadonlyMap<string, FingerprintRule>): Fingerprinted[] {
  const byName = index ?? new Map(rules.map((r) => [r.name, r]));
  const found = new Map<string, Fingerprinted & { rule: FingerprintRule }>();
  for (const r of rules) {
    const h = matchRule(r, parts);
    if (h) found.set(r.name, { name: r.name, groups: r.groups, category: r.category, ...h, rule: r });
  }
  // Implies (transitively).
  const queue = [...found.values()];
  while (queue.length) {
    const t = queue.shift()!;
    for (const imp of t.rule.implies) {
      const r = byName.get(imp.name);
      if (!r || found.has(r.name)) continue;
      const added = { name: r.name, groups: r.groups, category: r.category, evidence: `implied by ${t.name}`, confidence: Math.min(t.confidence, 0.6) * imp.weight, version: null, rule: r };
      found.set(r.name, added);
      queue.push(added);
    }
  }
  // Requires: drop until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    const cats = new Set([...found.values()].flatMap((t) => t.rule.cats));
    for (const t of [...found.values()]) {
      const missing = t.rule.requires.some((n) => !found.has(n)) || (t.rule.requiresCategory.length > 0 && !t.rule.requiresCategory.some((c) => cats.has(c)));
      if (missing) {
        found.delete(t.name);
        changed = true;
      }
    }
  }
  for (const t of [...found.values()]) for (const x of t.rule.excludes) found.delete(x);
  return [...found.values()].map(({ rule: _rule, ...t }) => t);
}
