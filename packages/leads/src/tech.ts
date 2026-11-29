import { TECH_RULES, type TechRule } from "./tech-rules";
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

function matches(rule: TechRule, html: string, scripts: string[], meta: Map<string, string[]>, headers: Record<string, string>, cookies: string[]): boolean {
  if (rule.scripts?.some((re) => scripts.some((s) => re.test(s)))) return true;
  if (rule.html?.some((re) => re.test(html))) return true;
  if (rule.meta && Object.entries(rule.meta).some(([k, re]) => meta.get(k)?.some((v) => re.test(v)))) return true;
  if (rule.headers && Object.entries(rule.headers).some(([k, re]) => headers[k] !== undefined && re.test(headers[k]!))) return true;
  if (rule.cookies?.some((re) => cookies.some((c) => re.test(c)))) return true;
  return false;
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
