import { hasRequired, requiredText, textIndex, type TextIndex } from "./fingerprints";
import { TECH_RULES, TECH_VENDOR, type TechRule } from "./tech-rules";
import type { Tech } from "./types";

const MAX_HTML = 2_000_000;

function collectScripts(html: string): string[] {
  const out: string[] = [];
  const re = /<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi;
  for (const m of html.matchAll(re)) out.push(m[1]!);
  return out;
}

function collectMeta(html: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = tag.match(/\b(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const content = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1];
    if (!key || content === undefined) continue;
    const list = out.get(key) ?? [];
    list.push(content);
    out.set(key, list);
  }
  return out;
}

function cookieNames(setCookie: string | undefined): string[] {
  if (!setCookie) return [];
  // Several cookies may be folded into one header with commas; expiry dates contain commas too.
  return [...setCookie.matchAll(/(?:^|,\s*)([^=;,\s]+)=/g)].map((m) => m[1]!);
}

/** The text an own html pattern needs on the page (fingerprints.ts requiredText), worked out once per pattern. */
const NEEDS = new WeakMap<RegExp, string[][] | null>();
const needOf = (re: RegExp) => {
  if (!NEEDS.has(re)) NEEDS.set(re, requiredText(re.source));
  return NEEDS.get(re)!;
};

/** Where a rule matched (the evidence and how sure a match of that kind is), or null. */
function matchEvidence(rule: TechRule, html: string, scripts: string[], meta: Map<string, string[]>, headers: Record<string, string>, cookies: string[], index?: TextIndex): { evidence: string; confidence: number } | null {
  for (const re of rule.scripts ?? []) {
    const s = scripts.find((x) => re.test(x));
    if (s) return { evidence: `script ${s.slice(0, 200)}`, confidence: 0.9 };
  }
  for (const re of rule.html ?? []) {
    // A pattern whose required text isn't on the page can't match: skip running it.
    if (index && !hasRequired(needOf(re), index)) continue;
    const m = re.exec(html);
    if (m) return { evidence: `page contains ${m[0].slice(0, 120)}`, confidence: 0.75 };
  }
  for (const [k, re] of Object.entries(rule.meta ?? {})) {
    const v = meta.get(k)?.find((x) => re.test(x));
    if (v !== undefined) return { evidence: `meta ${k}="${v.slice(0, 120)}"`, confidence: 0.9 };
  }
  for (const [k, re] of Object.entries(rule.headers ?? {})) {
    if (headers[k] !== undefined && re.test(headers[k]!)) return { evidence: `header ${k}: ${headers[k]!.slice(0, 120)}`, confidence: 0.9 };
  }
  for (const re of rule.cookies ?? []) {
    const c = cookies.find((x) => re.test(x));
    if (c) return { evidence: `cookie ${c.slice(0, 80)}`, confidence: 0.85 };
  }
  return null;
}

function matches(rule: TechRule, html: string, scripts: string[], meta: Map<string, string[]>, headers: Record<string, string>, cookies: string[]): boolean {
  return matchEvidence(rule, html, scripts, meta, headers, cookies) !== null;
}

/** A detection with what it rests on: the matched script, markup, meta tag, header or cookie. */
export type TechEvidence = Tech & { vendor: string | null; evidence: string; confidence: number };

/** detectTech() with the evidence for each technology (implied ones say what implied them). */
export function detectTechEvidence(html: string, headers: Record<string, string> = {}, index?: TextIndex): TechEvidence[] {
  const page = html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html;
  const ix = index ?? textIndex(page.toLowerCase());
  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = String(v);
  const scripts = collectScripts(page);
  const meta = collectMeta(page);
  const cookies = cookieNames(lowerHeaders["set-cookie"]);
  const found = new Map<string, TechEvidence>();
  const byName = new Map(TECH_RULES.map((r) => [r.name, r]));
  const add = (rule: TechRule, ev: { evidence: string; confidence: number }) => {
    if (found.has(rule.name)) return;
    found.set(rule.name, { name: rule.name, category: rule.category, vendor: TECH_VENDOR[rule.name] ?? null, ...ev });
    for (const implied of rule.implies ?? []) {
      const r = byName.get(implied);
      if (r) add(r, { evidence: `implied by ${rule.name}`, confidence: Math.min(ev.confidence, 0.7) });
    }
  };
  for (const rule of TECH_RULES) {
    const ev = matchEvidence(rule, page, scripts, meta, lowerHeaders, cookies, ix);
    if (ev) add(rule, ev);
  }
  return [...found.values()];
}

/** Detects common small-business website technologies from a page's HTML and response headers. */
export function detectTech(html: string, headers: Record<string, string> = {}): Tech[] {
  const page = html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html;
  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = String(v);
  const scripts = collectScripts(page);
  const meta = collectMeta(page);
  const cookies = cookieNames(lowerHeaders["set-cookie"]);

  const found = new Map<string, Tech>();
  const byName = new Map(TECH_RULES.map((r) => [r.name, r]));
  const add = (rule: TechRule) => {
    if (found.has(rule.name)) return;
    found.set(rule.name, { name: rule.name, category: rule.category });
    for (const implied of rule.implies ?? []) {
      const r = byName.get(implied);
      if (r) add(r);
    }
  };
  for (const rule of TECH_RULES) {
    if (matches(rule, page, scripts, meta, lowerHeaders, cookies)) add(rule);
  }
  return [...found.values()];
}
