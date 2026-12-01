import { textLanguage } from "../topics/text";
import { snippet, uniqueItems } from "./evidence";
import { BUSINESS_MODELS, type BusinessModel, type CustomerSize, type ProfileField, type ProfileFieldKey, type ProfilePage, type ServedIndustry, type SourcedItem, CUSTOMER_SIZES, SERVED_INDUSTRIES } from "./types";
import { AUDIENCE_CUES, CERTIFICATIONS, COUNTRIES, GENERIC_HEADING, HOLD_CUE, MARKET_CUE, MODEL_CUES, REGIONS, SERVE_CONTEXT, SERVICE_CUE, SERVED_CUES, SIZE_CUES } from "./words";

// The profile's rules: what the pages say in so many words. Each value keeps
// the line it was read from as its quote. Rules come first; the local models
// (models.ts) only fill fields the rules leave empty or thin.

type Line = { text: string; url: string; kind: ProfilePage["kind"]; weight: number };

const KIND_WEIGHT: Record<ProfilePage["kind"], number> = { home: 1.5, about: 1.5, products: 1.2, services: 1.2, solutions: 1.2, industries: 1, customers: 1, locations: 1, contact: 0.6, certifications: 1, other: 0.8 };

/** Every readable line of the pages, with the title and description first. */
export function profileLines(pages: readonly ProfilePage[]): Line[] {
  const out: Line[] = [];
  for (const p of pages) {
    const w = KIND_WEIGHT[p.kind];
    if (p.title) out.push({ text: p.title, url: p.url, kind: p.kind, weight: w * 1.5 });
    if (p.description) out.push({ text: p.description, url: p.url, kind: p.kind, weight: w * 1.5 });
    for (const l of p.lines) if (l.length >= 3 && l.length <= 2000) out.push({ text: l, url: p.url, kind: p.kind, weight: w });
  }
  return out;
}

const item = (value: string, l: { text: string; url: string }, m?: RegExpMatchArray | null): SourcedItem => ({
  value,
  url: l.url,
  quote: snippet(l.text, m?.index ?? 0, (m?.index ?? 0) + (m?.[0]?.length ?? l.text.length)),
});

const field = (items: SourcedItem[], confidence: number, stated: boolean): ProfileField | null =>
  items.length ? { items: uniqueItems(items), confidence: Math.round(confidence * 100) / 100, method: "rules", model: null, stated } : null;

// ---------------------------------------------------------------- languages

const langCode = (v: string) => {
  const c = v.toLowerCase().split(/[-_]/)[0]!;
  return c === "nb" || c === "nn" ? "no" : c;
};

export function ruleLanguages(pages: readonly ProfilePage[]): ProfileField | null {
  const items: SourcedItem[] = [];
  for (const p of pages) {
    if (p.lang && /^[a-z]{2,3}/i.test(p.lang)) items.push({ value: langCode(p.lang), url: p.url, quote: `<html lang="${p.lang}">` });
    for (const h of p.hreflang) if (h.toLowerCase() !== "x-default") items.push({ value: langCode(h), url: p.url, quote: `hreflang="${h}"` });
  }
  if (items.length) return field(items, 0.95, true);
  // No markup: the words of the home page.
  const home = pages[0];
  const text = home?.lines.join(" ") ?? "";
  if (!home || text.length < 200) return null;
  const line = home.lines.find((l) => l.length >= 40) ?? home.lines[0]!;
  return { items: [{ value: textLanguage(text), url: home.url, quote: snippet(line) }], confidence: 0.6, method: "rules", model: null, stated: false };
}

// ---------------------------------------------------------------- certifications

export function ruleCertifications(lines: readonly Line[], pages: readonly ProfilePage[] = []): ProfileField | null {
  const items: SourcedItem[] = [];
  const footers = pages.flatMap((p) => (p.footer ?? []).map((text) => ({ text, url: p.url, kind: p.kind, weight: 0.5 })));
  for (const l of [...lines, ...footers]) {
    if (l.text.length > 600) continue;
    for (const c of CERTIFICATIONS) {
      const m = l.text.match(c.re);
      if (!m) continue;
      if (SERVICE_CUE.test(l.text)) continue; // they help others get it
      if (!HOLD_CUE.test(l.text) && l.kind !== "certifications") continue;
      items.push(item(c.name, l, m));
    }
  }
  // "Cyber Essentials Plus" includes "Cyber Essentials".
  const names = new Set(items.map((i) => i.value));
  return field(items.filter((i) => !(i.value === "Cyber Essentials" && names.has("Cyber Essentials Plus"))), 0.85, true);
}

// ---------------------------------------------------------------- business model

export type ModelVote = { model: BusinessModel; score: number; line: Line; m: RegExpMatchArray };

/** Each model's score from its cues (strong 2, weak 0.5, by the page's weight) and its best line. */
export function businessModelVotes(lines: readonly Line[]): ModelVote[] {
  const votes = new Map<BusinessModel, ModelVote>();
  for (const l of lines) {
    // Customer and industry pages describe their clients, not them.
    if (l.text.length > 800 || l.kind === "customers" || l.kind === "industries") continue;
    for (const model of BUSINESS_MODELS) {
      const cue = MODEL_CUES[model];
      const s = l.text.match(cue.strong);
      const w = s ? null : cue.weak ? l.text.match(cue.weak) : null;
      if (!s && !w) continue;
      const add = (s ? 2 : 0.5) * l.weight;
      const v = votes.get(model);
      if (!v) votes.set(model, { model, score: add, line: l, m: (s ?? w)! });
      else {
        v.score += add;
        if (s && !v.line.text.match(cue.strong)) Object.assign(v, { line: l, m: s });
      }
    }
  }
  return [...votes.values()].sort((a, b) => b.score - a.score);
}

/** Self-descriptions: "we are a …", "… is a …", "wir sind …", "nous sommes …". */
const SELF = /\b(we are|we're|is an?|are an?|as an?|wir sind|ist ein|nous sommes|est une?|somos|es una?|wij zijn|is een|siamo)\b/i;

export function ruleBusinessModel(lines: readonly Line[]): { field: ProfileField | null; votes: ModelVote[] } {
  const votes = businessModelVotes(lines);
  const [top, second] = votes;
  if (!top || top.score < 3 || (second && top.score < second.score * 1.6)) return { field: null, votes };
  const conf = Math.min(0.9, 0.5 + 0.1 * (top.score - (second?.score ?? 0)));
  return { field: field([item(top.model, top.line, top.m)], conf, SELF.test(top.line.text)), votes };
}

// ---------------------------------------------------------------- audience and sizes

export function ruleAudience(lines: readonly Line[]): ProfileField | null {
  const hit = { b2b: [] as Line[], b2c: [] as Line[] };
  for (const l of lines) {
    if (l.text.length > 600) continue;
    if (AUDIENCE_CUES.b2b.test(l.text)) hit.b2b.push(l);
    if (AUDIENCE_CUES.b2c.test(l.text)) hit.b2c.push(l);
  }
  const b = hit.b2b.reduce((n, l) => n + l.weight, 0);
  const c = hit.b2c.reduce((n, l) => n + l.weight, 0);
  if (b < 1.5 && c < 1.5) return null;
  const value = b >= 1.5 && c >= 1.5 && Math.min(b, c) >= Math.max(b, c) * 0.4 ? "both" : b > c ? "b2b" : "b2c";
  const lines2 = value === "both" ? [hit.b2b[0]!, hit.b2c[0]!] : value === "b2b" ? [hit.b2b[0]!] : [hit.b2c[0]!];
  return { items: lines2.map((l) => item(value, l, l.text.match(value === "b2c" || (value === "both" && l === hit.b2c[0]) ? AUDIENCE_CUES.b2c : AUDIENCE_CUES.b2b))), confidence: 0.65, method: "rules", model: null, stated: false };
}

export function ruleSizes(lines: readonly Line[]): ProfileField | null {
  const items: SourcedItem[] = [];
  for (const size of CUSTOMER_SIZES as readonly CustomerSize[]) {
    const l = lines.find((x) => x.text.length <= 600 && SIZE_CUES[size].test(x.text) && (size === "consumers" || SERVE_CONTEXT.test(x.text)));
    if (l) items.push(item(size, l, l.text.match(SIZE_CUES[size])));
  }
  return field(items, 0.65, true);
}

// ---------------------------------------------------------------- industries served

export function ruleIndustriesServed(lines: readonly Line[]): ProfileField | null {
  const counts = new Map<ServedIndustry, { n: number; l: Line; m: RegExpMatchArray }>();
  for (const l of lines) {
    if (l.text.length > 400) continue;
    const listPage = l.kind === "industries" || l.kind === "customers";
    if (!listPage && !SERVE_CONTEXT.test(l.text)) continue;
    for (const ind of SERVED_INDUSTRIES as readonly ServedIndustry[]) {
      const m = l.text.match(SERVED_CUES[ind]);
      if (!m) continue;
      const c = counts.get(ind);
      if (c) c.n += l.weight;
      else counts.set(ind, { n: l.weight, l, m });
    }
  }
  // One mention in passing isn't enough unless it's on an industries page.
  const items = [...counts.entries()].filter(([, c]) => c.n >= 1.5 || c.l.kind === "industries").map(([ind, c]) => item(ind, c.l, c.m));
  return field(items.slice(0, 10), 0.6, true);
}

// ---------------------------------------------------------------- customer types

const WHO =
  /\b(?:for|serving|we (?:help|serve|support|work with)|helping|trusted by|our clients (?:are|include)|clients include|designed for|built for|made for|dedicated to)\s+((?:(?:small|local|independent|growing|ambitious|busy|modern|global|leading|national|international|private|public|medium|mid-?sized|large|the|and|&|of)\s+){0,3}(?:[a-z][a-z-]+s)(?:\s+(?:and|&)\s+[a-z][a-z-]+s)?)\b/i;
const NOT_CUSTOMERS = /^(years|days|months|hours|us|ourselves|details|more|questions|results|services|products|solutions|reasons|things|ways|tips|news|updates|cookies|purposes|this|those|these|others|all|everyone|decades|generations|less|ages)$/i;

export function ruleCustomerTypes(lines: readonly Line[]): ProfileField | null {
  const items: SourcedItem[] = [];
  for (const l of lines) {
    if (l.text.length > 400) continue;
    const m = l.text.match(WHO);
    if (!m) continue;
    const phrase = m[1]!.toLowerCase().replace(/^(the|and|&|of)\s+/, "").trim();
    const last = phrase.split(/\s+/).pop() ?? "";
    if (NOT_CUSTOMERS.test(last) || phrase.length < 4) continue;
    items.push(item(phrase, l, m));
  }
  return field(items.slice(0, 6), 0.55, true);
}

// ---------------------------------------------------------------- what they sell

const OFFER_PAGES = new Set<ProfilePage["kind"]>(["products", "services", "solutions"]);
const NOT_OFFER = /\b(contact|about|team|news|blog|cookie|privacy|login|cart|search|subscribe|follow|career|job|testimonial|review|faq|copyright|rights reserved|newsletter|address|phone|email|award|partner|client|customer|story|mission|vision|values|history|welcome|hello)\b/i;

export function ruleSells(pages: readonly ProfilePage[]): ProfileField | null {
  const items: SourcedItem[] = [];
  for (const p of pages) {
    if (!OFFER_PAGES.has(p.kind)) continue;
    for (const h of p.headings) {
      const t = h.replace(/\s+/g, " ").trim().replace(/[:.]$/, "");
      const words = t.split(" ").length;
      if (words < 1 || words > 7 || t.length < 4 || t.length > 60 || /[?!@|©]|\d{3,}/.test(t)) continue;
      if (GENERIC_HEADING.test(t) || NOT_OFFER.test(t)) continue;
      const line = p.lines.find((x) => x.includes(t)) ?? t;
      items.push({ value: t, url: p.url, quote: snippet(line) });
    }
  }
  return field(uniqueItems(items).slice(0, 8), 0.55, true);
}

// ---------------------------------------------------------------- locations and markets

export function ruleLocations(pages: readonly ProfilePage[]): ProfileField | null {
  const items: SourcedItem[] = [];
  for (const p of pages) {
    if (!p.address) continue;
    const a = p.address.replace(/\s+/g, " ").trim().slice(0, 120);
    if (a.length < 6) continue;
    // The quote is a line people can see with the address's first part (the street or the town); structured
    // data alone isn't quoted.
    const first = a.split(",")[0]!.trim();
    const line = first.length >= 3 ? [...p.lines, ...(p.footer ?? [])].find((l) => l.length <= 300 && l.includes(first)) : undefined;
    if (line) items.push({ value: a, url: p.url, quote: snippet(line, line.indexOf(first), line.indexOf(first) + first.length) });
  }
  return field(items.slice(0, 8), 0.8, true);
}

export function ruleMarkets(lines: readonly Line[]): ProfileField | null {
  const items: SourcedItem[] = [];
  for (const l of lines) {
    if (l.text.length > 400 || !MARKET_CUE.test(l.text)) continue;
    for (const r of REGIONS) {
      const m = l.text.match(r.re);
      if (m) items.push(item(r.name, l, m));
    }
    for (const [name, re] of COUNTRIES) {
      const m = l.text.match(re);
      if (m) items.push(item(name, l, m));
    }
  }
  return field(items.slice(0, 10), 0.6, true);
}

// ---------------------------------------------------------------- summary

/** The site's own description (meta description or the about page's first sentence) as the rules' summary. */
export function ruleSummary(pages: readonly ProfilePage[]): ProfileField | null {
  for (const p of pages) {
    if (p.kind !== "home" && p.kind !== "about") continue;
    const d = p.description?.replace(/\s+/g, " ").trim();
    if (d && d.length >= 50 && d.length <= 300 && d.split(" ").length >= 8) return { items: [{ value: d, url: p.url, quote: snippet(d) }], confidence: 0.7, method: "rules", model: null, stated: true };
  }
  return null;
}

/** Every rule-based field. */
export function ruleProfile(pages: readonly ProfilePage[]): { fields: Partial<Record<ProfileFieldKey, ProfileField>>; votes: ModelVote[] } {
  const lines = profileLines(pages);
  const bm = ruleBusinessModel(lines);
  const fields: Partial<Record<ProfileFieldKey, ProfileField | null>> = {
    summary: ruleSummary(pages),
    sells: ruleSells(pages),
    customer_types: ruleCustomerTypes(lines),
    industries_served: ruleIndustriesServed(lines),
    audience: ruleAudience(lines),
    sizes: ruleSizes(lines),
    business_model: bm.field,
    locations: ruleLocations(pages),
    markets: ruleMarkets(lines),
    certifications: ruleCertifications(lines, pages),
    languages: ruleLanguages(pages),
  };
  const out: Partial<Record<ProfileFieldKey, ProfileField>> = {};
  for (const [k, v] of Object.entries(fields)) if (v) out[k as ProfileFieldKey] = v;
  return { fields: out, votes: bm.votes };
}
