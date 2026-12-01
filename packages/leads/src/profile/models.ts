import type { LocalModels } from "../models/types";
import { nearest } from "../models/vectors";
import { textLanguage } from "../topics/text";
import { findQuote, looseText, snippet, uniqueItems } from "./evidence";
import { BUSINESS_MODELS, SERVED_INDUSTRIES, type BusinessModel, type ProfileField, type ProfileFieldKey, type ProfilePage, type ServedIndustry, type SourcedItem } from "./types";

// The local models' part of a profile: e5 (business model, industries served),
// GLiNER (places on contact and location pages) and the tier's small Qwen with
// JSON-schema-constrained output (summary and lists). Every model value must
// quote the page: a quote that isn't in the page text drops the value.
//
// The models come through a small interface (TextModels): today the Mac
// engine's shell commands (apps/mac/src/engine/models/service.ts
// profileModels()), the quality gate's CLI, or fakes in tests. When the AI
// router (branch feat/local-ai) lands, implement TextModels with it: it keeps
// local-first, balanced model choice and its logged cloud fallback in one
// place, and nothing here changes.

export type TextModels = LocalModels & {
  /** The tier that runs ("8gb", "16gb", "24gb"); decides the gate's switches. */
  tier: string;
  /** Model names and versions, stored with each value (manifest names: e5-small, gliner-multi, qwen3-1.7b, qwen3-4b). */
  versions: { embed?: string | null; entities?: string | null; llm?: string | null };
};

type Fields = Partial<Record<ProfileFieldKey, ProfileField>>;

const MODEL_PROTOTYPES: Record<BusinessModel, string> = {
  manufacturer: "We design and manufacture products in our own factory and production plant.",
  distributor_wholesaler: "We are a distributor and wholesaler supplying products from many brands to trade customers.",
  retailer: "Visit our shops and stores to buy products in person.",
  ecommerce: "Shop online: browse products, add to cart and get them delivered.",
  saas: "A cloud software platform with subscription plans; start a free trial or book a demo.",
  software_vendor: "We develop and license software products for businesses.",
  agency: "A creative, marketing, digital or design agency running campaigns and building websites for brands.",
  consultancy: "A management and strategy consulting firm advising organisations.",
  professional_firm: "A law firm, accounting firm or architects' practice serving clients.",
  it_services_msp: "Managed IT services, IT support, networks and cybersecurity for businesses.",
  contractor_trades: "Local contractor for roofing, plumbing, electrical, building and renovation work.",
  clinic_practice: "A clinic or medical or dental practice treating patients; book an appointment.",
  hospitality_venue: "A hotel, restaurant, winery or venue welcoming guests; book a room or a table.",
  logistics_provider: "Freight forwarding, transport, warehousing and logistics services.",
  marketplace: "An online marketplace connecting buyers and sellers.",
  financial_services: "Banking, insurance, lending, payments or investment services.",
  education_provider: "A school, university or training provider offering courses to students.",
  nonprofit: "A charity or nonprofit organisation supported by donations and volunteers.",
};

const INDUSTRY_PROTOTYPES: Record<ServedIndustry, string> = {
  manufacturing: "manufacturing companies, factories and industrial production",
  retail_ecommerce: "retailers, shops and e-commerce brands",
  professional_services: "law firms, accountants, consultancies and agencies",
  healthcare: "hospitals, clinics, healthcare providers and life sciences",
  finance_insurance: "banks, insurers and financial services firms",
  logistics_transport: "logistics, transport, shipping and supply chain companies",
  construction_property: "construction firms, real estate and property companies",
  hospitality_leisure: "hotels, restaurants, travel and leisure businesses",
  technology_software: "technology, software and telecom companies",
  education: "schools, universities and education providers",
  public_sector: "government, local authorities and the public sector",
  energy_utilities: "energy companies and utilities",
  nonprofit: "charities, nonprofits and associations",
  automotive: "automotive manufacturers and car dealers",
  agriculture_food: "farms, agriculture and food producers",
  media_entertainment: "media, publishing and entertainment companies",
};

const vectorsCache = new WeakMap<object, { models: number[][]; industries: number[][] }>();

async function prototypes(m: TextModels) {
  let v = vectorsCache.get(m);
  if (!v) {
    const models = await m.embed(BUSINESS_MODELS.map((b) => `passage: ${MODEL_PROTOTYPES[b]}`));
    const industries = await m.embed(SERVED_INDUSTRIES.map((i) => `passage: ${INDUSTRY_PROTOTYPES[i]}`));
    v = { models, industries };
    vectorsCache.set(m, v);
  }
  return v;
}

/** The text that says what a company is: title, description, then the home and about pages' first lines. */
export function selfText(pages: readonly ProfilePage[], max = 900): { text: string; url: string; quote: string } | null {
  const home = pages[0];
  if (!home) return null;
  const about = pages.find((p) => p.kind === "about");
  const parts = [home.title, home.description, ...home.lines.filter((l) => l.length >= 30).slice(0, 4), ...(about?.lines.filter((l) => l.length >= 30).slice(0, 3) ?? [])].filter((x): x is string => !!x);
  const text = parts.join(". ").replace(/\s+/g, " ").slice(0, max);
  if (text.split(" ").length < 8) return null;
  const q = home.description ?? home.lines.find((l) => l.length >= 30) ?? home.title ?? "";
  return { text, url: home.url, quote: snippet(q) };
}

/** e5: the nearest business model to the site's own description, when it is clearly nearest. */
export async function e5BusinessModel(m: TextModels, pages: readonly ProfilePage[], opts: { min?: number; margin?: number } = {}): Promise<ProfileField | null> {
  if (!m.has.embed) return null;
  const self = selfText(pages);
  if (!self) return null;
  const v = await prototypes(m);
  const [q] = await m.embed([`query: ${self.text}`]);
  const [a, b] = nearest(q!, v.models, 2);
  if (!a || a.score < (opts.min ?? 0.82) || (b && a.score - b.score < (opts.margin ?? 0.01))) return null;
  return { items: [{ value: BUSINESS_MODELS[a.index]!, url: self.url, quote: self.quote }], confidence: Math.round(a.score * 100) / 100, method: "e5", model: m.versions.embed ?? "e5-small", stated: false };
}

/** e5: industries served, from lines on industries and customers pages (each line its own quote). */
export async function e5IndustriesServed(m: TextModels, pages: readonly ProfilePage[], opts: { min?: number } = {}): Promise<ProfileField | null> {
  if (!m.has.embed) return null;
  const lines: { text: string; url: string }[] = [];
  for (const p of pages) if (p.kind === "industries" || p.kind === "customers") for (const l of p.headings.concat(p.lines)) if (l.length >= 6 && l.length <= 160) lines.push({ text: l, url: p.url });
  const picked = lines.slice(0, 40);
  if (!picked.length) return null;
  const v = await prototypes(m);
  const vecs = await m.embed(picked.map((l) => `query: ${l.text}`));
  const items: SourcedItem[] = [];
  vecs.forEach((q, i) => {
    const [a] = nearest(q, v.industries, 1);
    if (a && a.score >= (opts.min ?? 0.86)) items.push({ value: SERVED_INDUSTRIES[a.index]!, url: picked[i]!.url, quote: snippet(picked[i]!.text) });
  });
  const u = uniqueItems(items);
  return u.length ? { items: u.slice(0, 8), confidence: 0.6, method: "e5", model: m.versions.embed ?? "e5-small", stated: false } : null;
}

/** GLiNER: cities and countries on contact and location pages. */
export async function glinerLocations(m: TextModels, pages: readonly ProfilePage[], opts: { threshold?: number } = {}): Promise<ProfileField | null> {
  if (!m.has.entities) return null;
  const items: SourcedItem[] = [];
  for (const p of pages) {
    if (p.kind !== "contact" && p.kind !== "locations") continue;
    const text = p.lines.join("\n").slice(0, 3000);
    if (text.length < 20) continue;
    const ents = await m.extractEntities(text, ["city", "country"], opts.threshold ?? 0.6);
    const lines = p.lines;
    for (const e of ents) {
      const t = e.text.trim();
      if (t.length < 3 || t.length > 40 || !/^\p{Lu}/u.test(t)) continue;
      const line = lines.find((l) => l.includes(t));
      if (line) items.push({ value: t, url: p.url, quote: snippet(line, line.indexOf(t), line.indexOf(t) + t.length) });
    }
  }
  const u = uniqueItems(items);
  return u.length ? { items: u.slice(0, 10), confidence: 0.6, method: "gliner", model: m.versions.entities ?? "gliner-multi", stated: false } : null;
}

// ---------------------------------------------------------------- Qwen

const quoted = (maxItems: number, maxLen = 80) => ({
  type: "array",
  maxItems,
  items: { type: "object", properties: { item: { type: "string", maxLength: maxLen }, quote: { type: "string", maxLength: 200 } }, required: ["item", "quote"] },
});

export const QWEN_PROFILE_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "object", properties: { text: { type: "string", maxLength: 200 }, quote: { type: "string", maxLength: 200 } }, required: ["text", "quote"] },
    sells: quoted(8),
    customer_types: quoted(6, 60),
    industries_served: {
      type: "array",
      maxItems: 6,
      items: { type: "object", properties: { industry: { type: "string", enum: [...SERVED_INDUSTRIES] }, quote: { type: "string", maxLength: 200 } }, required: ["industry", "quote"] },
    },
    business_model: { type: "object", properties: { value: { type: "string", enum: [...BUSINESS_MODELS, "unknown"] }, quote: { type: "string", maxLength: 200 } }, required: ["value", "quote"] },
  },
  required: ["summary", "sells", "customer_types", "industries_served", "business_model"],
};

const QWEN_SYSTEM =
  "You read a company's own website text and fill in a JSON profile. Use only the text given; never add facts. Every item needs a quote copied word for word from the text (5 to 25 words) that shows it. Write items and the summary in English, short and plain (no marketing words). sells: the products or services they sell. customer_types: who buys from them. industries_served: only industries they say they serve, not their own industry unless they say they serve it. business_model: what kind of business they are, or unknown. summary: one sentence (at most 25 words) saying what the company does and for whom. Leave a list empty when the text doesn't say. Answer only with JSON.";

/** The text Qwen reads: title and description, then each page's lines, pages that describe the business first. */
export function qwenText(pages: readonly ProfilePage[], max = 4500): string {
  const order: ProfilePage["kind"][] = ["home", "about", "products", "services", "solutions", "industries", "customers", "certifications", "locations", "contact", "other"];
  const sorted = [...pages].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const per = Math.floor(max / Math.max(1, sorted.length));
  let out = "";
  for (const p of sorted) {
    let chunk = [p.kind === "home" ? p.title : null, p.kind === "home" ? p.description : null, ...p.lines].filter((x): x is string => !!x && x.length >= 3).join("\n");
    chunk = chunk.slice(0, Math.max(per, p.kind === "home" ? per * 2 : per));
    out += `${out ? "\n\n" : ""}[${p.kind} page]\n${chunk}`;
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}

type QwenRaw = {
  summary?: { text?: unknown; quote?: unknown } | null;
  sells?: { item?: unknown; quote?: unknown }[];
  customer_types?: { item?: unknown; quote?: unknown }[];
  industries_served?: { industry?: unknown; quote?: unknown }[];
  business_model?: { value?: unknown; quote?: unknown } | null;
};

const REFUSAL = /\b(i (cannot|can't|am unable)|as an ai|no information|not (provided|available|mentioned|specified)|unknown|n\/a|none)\b/i;
const WORDS = /[\p{L}\p{N}]{4,}/gu;

/** Where a model's quote is: the page and the snippet as written there, or null when it isn't in any page. */
export function locateQuote(pages: readonly ProfilePage[], quote: unknown): { url: string; quote: string } | null {
  if (typeof quote !== "string") return null;
  for (const p of pages) {
    const lines = [p.title ?? "", p.description ?? "", ...p.lines].filter(Boolean);
    const found = findQuote(lines, quote);
    if (found) return { url: p.url, quote: found };
  }
  return null;
}

/** True when most of the summary's longer words appear in the pages (the summary doesn't add facts). */
export function grounded(summary: string, pages: readonly ProfilePage[], share = 0.5): boolean {
  // A site in another language: the English summary can only be checked for numbers (its quote is checked too).
  const english = !pages[0]?.lang || /^en/i.test(pages[0].lang);
  const text = looseText(pages.map((p) => [p.title, p.description, ...p.lines].join(" ")).join(" "));
  const words = [...looseText(summary).matchAll(WORDS)].map((m) => m[0]).filter((w) => !["company", "companies", "business", "businesses", "provides", "offers", "sells", "their", "they", "with", "from", "that", "which", "services", "products"].includes(w));
  if (!words.length) return false;
  // Digits are facts: every number must be in the text.
  if (words.some((w) => /\d/.test(w) && !text.includes(w))) return false;
  if (!english) return true;
  const hits = words.filter((w) => text.includes(w) || text.includes(w.slice(0, Math.max(4, w.length - 2)))).length;
  return hits / words.length >= share;
}

/**
 * A summary that reads like one: an English sentence of 8 to 40 words, not the page title copied ("A | B"), no
 * phone numbers, no script the site doesn't use (the small model sometimes drifts into Chinese mid-sentence).
 */
export function summaryShape(text: string, pages: readonly ProfilePage[]): boolean {
  const words = text.split(/\s+/).length;
  if (words < 8 || words > 40 || /[|·]/.test(text) || /\+?\d[\d ()/.-]{7,}\d/.test(text)) return false;
  const cjkSite = pages.some((p) => /^(ja|zh|ko)/i.test(p.lang ?? ""));
  if (!cjkSite && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text)) return false;
  // English: the word counts say so and it has English words (short sentences can match no language's list).
  if (textLanguage(text) !== "en" || !/\b(the|and|for|with|of|provides|offers|helps|sells|makes|runs|is|are)\b/i.test(text)) return false;
  const title = looseText(pages[0]?.title ?? "");
  return !title || looseText(text) !== title;
}

/** Checks Qwen's answer: drops refusals, values without a quote found in the pages, and values off the lists. */
export function parseQwenProfile(raw: unknown, pages: readonly ProfilePage[], model: string): Fields {
  const out: Fields = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as QwenRaw;
  const mk = (items: SourcedItem[], conf: number): ProfileField | null => (items.length ? { items: uniqueItems(items), confidence: conf, method: "qwen", model, stated: false } : null);
  const list = (arr: unknown, key: "item" | "industry", ok: (v: string) => boolean, max: number) => {
    const items: SourcedItem[] = [];
    for (const x of Array.isArray(arr) ? arr.slice(0, max) : []) {
      const v = typeof (x as Record<string, unknown>)?.[key] === "string" ? String((x as Record<string, unknown>)[key]).replace(/\s+/g, " ").trim() : "";
      if (!v || v.length > 80 || REFUSAL.test(v) || !ok(v)) continue;
      const at = locateQuote(pages, (x as Record<string, unknown>).quote);
      if (at) items.push({ value: key === "item" ? v.toLowerCase().replace(/[.;]+$/, "") : v, ...at });
    }
    return items;
  };
  const sells = mk(list(r.sells, "item", () => true, 8), 0.6);
  if (sells) out.sells = sells;
  const who = mk(list(r.customer_types, "item", () => true, 6), 0.55);
  if (who) out.customer_types = who;
  const inds = mk(list(r.industries_served, "industry", (v) => (SERVED_INDUSTRIES as readonly string[]).includes(v), 6), 0.55);
  if (inds) out.industries_served = inds;
  const bm = r.business_model;
  if (bm && typeof bm.value === "string" && (BUSINESS_MODELS as readonly string[]).includes(bm.value)) {
    const at = locateQuote(pages, bm.quote);
    if (at) out.business_model = mk([{ value: bm.value, ...at }], 0.6)!;
  }
  const s = r.summary;
  if (s && typeof s.text === "string") {
    const text = s.text.replace(/\s+/g, " ").trim().slice(0, 220);
    const at = locateQuote(pages, s.quote);
    if (text.length >= 20 && !REFUSAL.test(text) && at && grounded(text, pages) && summaryShape(text, pages)) out.summary = mk([{ value: text, ...at }], 0.6)!;
  }
  return out;
}

const QWEN_SUMMARY_SCHEMA = { type: "object", properties: { summary: QWEN_PROFILE_SCHEMA.properties.summary }, required: ["summary"] };
const QWEN_SUMMARY_SYSTEM =
  "You read a company's own website text and write one plain English sentence (at most 25 words) saying what the company does and for whom. Use only the text; no marketing words, no facts that aren't in the text. Add a quote copied word for word from the text (5 to 25 words) that shows it. Answer only with JSON.";

/**
 * One Qwen call for the summary and lists, checked. Empty when there's no language model or the answer fails.
 * `only: ["summary"]` asks for the summary alone (a shorter prompt and answer: what the gate lets Qwen do today).
 */
export async function qwenProfile(m: TextModels, pages: readonly ProfilePage[], name: string | null, opts: { only?: readonly ProfileFieldKey[] } = {}): Promise<Fields> {
  if (!m.has.llm || !pages.length) return {};
  const summaryOnly = opts.only?.length === 1 && opts.only[0] === "summary";
  const text = qwenText(pages, summaryOnly ? 2500 : 4500);
  if (text.length < 120) return {};
  const prompt = `Company: ${name ?? "(unknown)"}\n\nWebsite text:\n${text}`;
  const raw = summaryOnly
    ? await m.generateJson(prompt, QWEN_SUMMARY_SCHEMA, { system: QWEN_SUMMARY_SYSTEM, maxTokens: 160 })
    : await m.generateJson(prompt, QWEN_PROFILE_SCHEMA, { system: QWEN_SYSTEM, maxTokens: 700 });
  return parseQwenProfile(raw, pages, m.versions.llm ?? "qwen");
}
