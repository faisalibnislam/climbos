// Landing pages (pages recipes): the changes a run makes to a climbOS landing
// page's Puck document, and the check that the result is still a document the
// editor and the public page can render.
//
// BLOCKS mirrors apps/web/src/components/landing/puck-config.tsx (each block's
// props and their types); pages.test.ts reads that file to keep the two in
// step. Transforms never touch the live page: the run saves a new draft and
// asks to publish it through request_page_publish.

import { cleanText } from "../schemas";
import type { PuckBlock, PuckData } from "../types";

// ---------------------------------------------------------------------------
// The block model
// ---------------------------------------------------------------------------

type PropType = "text" | "bool" | "number" | { list: readonly string[] } | { items: readonly string[]; max: number; bools?: readonly string[] } | "slot";

const TONES = ["light", "muted", "accent", "dark"] as const;

export const BLOCKS: Record<string, Record<string, PropType>> = {
  Hero: {
    eyebrow: "text", headline: "text", subheadline: "text", primaryLabel: "text", primaryHref: "text", secondaryLabel: "text", secondaryHref: "text",
    imageUrl: "text", imageAlt: "text", align: { list: ["left", "center"] }, tone: { list: TONES },
  },
  Features: { anchor: "text", heading: "text", intro: "text", columns: { list: ["2", "3", "4"] }, tone: { list: TONES }, items: { items: ["title", "body"], max: 12 } },
  Testimonial: { quote: "text", name: "text", role: "text", avatarUrl: "text", tone: { list: TONES } },
  Pricing: {
    anchor: "text", heading: "text", intro: "text", tone: { list: TONES },
    plans: { items: ["name", "price", "period", "description", "features", "ctaLabel", "ctaHref"], bools: ["highlighted"], max: 4 },
  },
  Faq: { anchor: "text", heading: "text", tone: { list: TONES }, items: { items: ["question", "answer"], max: 30 } },
  CallToAction: { anchor: "text", heading: "text", body: "text", buttonLabel: "text", buttonHref: "text", tone: { list: TONES } },
  Image: { src: "text", alt: "text", caption: "text", width: { list: ["narrow", "wide", "full"] }, tone: { list: TONES } },
  Text: { anchor: "text", heading: "text", body: "text", align: { list: ["left", "center"] }, tone: { list: TONES } },
  Columns: { layout: { list: ["1-1", "1-2", "2-1", "1-1-1"] }, tone: { list: TONES }, one: "slot", two: "slot", three: "slot" },
  LeadForm: {
    anchor: "text", heading: "text", intro: "text", showName: "bool", showPhone: "bool", showMessage: "bool", buttonLabel: "text",
    consentText: "text", marketingText: "text", privacyUrl: "text", successMessage: "text", tone: { list: TONES },
  },
  Livoform: { formId: "text", title: "text", height: "number" },
};

/** Props a block may leave out (older pages, optional fields). */
const OPTIONAL = new Set(["anchor", "marketingText", "privacyUrl"]);

/** Links on pages: an anchor, mailto/tel, http(s) or a site path. The same rule as safeHref() in apps/web/src/lib/landing.ts. */
export function isSafeHref(h: string): boolean {
  if (!h) return true;
  return /^#[A-Za-z0-9_-]*$/.test(h) || /^(mailto:|tel:)[^\s<>"]+$/i.test(h) || /^https?:\/\/[^\s<>"]+$/i.test(h) || h === "/" || /^\/[^\s<>"/][^\s<>"]*$/.test(h);
}

const HREF_PROPS = new Set(["primaryHref", "secondaryHref", "buttonHref", "ctaHref"]);

/** Every problem that would stop the editor or the public page rendering the document; empty when it's valid. */
export function puckProblems(data: unknown): string[] {
  const out: string[] = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) return ["The page isn't a Puck document."];
  const d = data as Record<string, unknown>;
  if (!d.root || typeof d.root !== "object" || Array.isArray(d.root)) out.push("root must be an object.");
  if (!Array.isArray(d.content)) return [...out, "content must be a list of blocks."];
  if (d.zones !== undefined && (typeof d.zones !== "object" || d.zones === null || Array.isArray(d.zones))) out.push("zones must be an object.");
  const ids = new Set<string>();
  const visit = (list: unknown, where: string, depth: number) => {
    if (!Array.isArray(list)) return void out.push(`${where} must be a list.`);
    list.forEach((b, i) => {
      const at = `${where}[${i}]`;
      if (!b || typeof b !== "object") return void out.push(`${at} isn't a block.`);
      const { type, props } = b as { type?: unknown; props?: unknown };
      if (typeof type !== "string" || !BLOCKS[type]) return void out.push(`${at} has an unknown type.`);
      if (!props || typeof props !== "object" || Array.isArray(props)) return void out.push(`${at} has no props.`);
      const p = props as Record<string, unknown>;
      if (typeof p.id !== "string" || !p.id) out.push(`${at} has no id.`);
      else if (ids.has(p.id)) out.push(`${at} repeats the id ${p.id}.`);
      else ids.add(p.id);
      for (const [key, t] of Object.entries(BLOCKS[type]!)) {
        const v = p[key];
        if (v === undefined && OPTIONAL.has(key)) continue;
        const bad = () => out.push(`${at} (${type}) has a bad ${key}.`);
        if (t === "text") {
          if (typeof v !== "string") bad();
          else if (HREF_PROPS.has(key) && !isSafeHref(v.trim())) bad();
        } else if (t === "bool") {
          if (typeof v !== "boolean") bad();
        } else if (t === "number") {
          if (typeof v !== "number" || !Number.isFinite(v)) bad();
        } else if (t === "slot") {
          if (v === undefined) continue;
          if (depth > 0) bad();
          else visit(v, `${at}.${key}`, depth + 1);
        } else if ("list" in t) {
          if (typeof v !== "string" || !t.list.includes(v)) bad();
        } else {
          if (!Array.isArray(v) || v.length > t.max) bad();
          else
            for (const item of v) {
              const x = (item ?? {}) as Record<string, unknown>;
              if (t.items.some((k) => typeof x[k] !== "string") || (t.bools ?? []).some((k) => typeof x[k] !== "boolean")) {
                bad();
                break;
              }
              if (key === "plans" && typeof x.ctaHref === "string" && !isSafeHref(x.ctaHref.trim())) bad();
            }
        }
      }
    });
  };
  visit(d.content, "content", 0);
  for (const [name, zone] of Object.entries((d.zones as Record<string, unknown> | undefined) ?? {})) visit(zone, `zones.${name}`, 1);
  if (JSON.stringify(data).length > 500_000) out.push("The page is too large.");
  return out;
}

// ---------------------------------------------------------------------------
// Owner-entered facts: tiers and prices (never guessed)
// ---------------------------------------------------------------------------

/** "$1,499", "£40", "€12.50", "1 200 kr" is not supported; the symbol comes first or the code after. */
const PRICE = /(?:[$£€¥₹]\s?\d{1,3}(?:[,.\s]\d{3})*(?:\.\d{1,2})?|\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?\s?(?:USD|GBP|EUR|AUD|CAD|NZD|SGD|INR)\b)/i;

export type Tier = { name: string; price: string; period: string; includes: string[] };
export type PriceItem = { name: string; price: string; note: string };

const words = (s: string) => cleanText(s.replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, ""), 120);

/**
 * One tier per line: "Starter, $499 a month, one page and a booking form".
 * The name is what comes before the price; a period ("a month", "/month",
 * "per year") may follow it; the rest, split on commas, semicolons and
 * " and ", is what's included. Lines without a price are left out.
 */
export function parseTiers(text: string, max = 4): Tier[] {
  const out: Tier[] = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.replace(/[<>{}\\]/g, "").trim();
    const m = PRICE.exec(line);
    if (!m) continue;
    const name = words(line.slice(0, m.index));
    if (!name) continue;
    let rest = line.slice(m.index + m[0].length);
    const period = /^\s*(?:\/\s?|a\s|an\s|per\s|each\s)?(month|year|week|day|hour|session|visit|project|mo|yr)\b/i.exec(rest);
    let periodText = "";
    if (period) {
      periodText = `/${period[1]!.toLowerCase().replace(/^mo$/, "month").replace(/^yr$/, "year")}`;
      rest = rest.slice(period[0].length);
    }
    const includes = rest
      .split(/[,;\n]|\s+and\s+|:/i)
      .map((s) => words(s))
      .filter((s) => s.length > 1)
      .slice(0, 8);
    out.push({ name: name.slice(0, 40), price: cleanText(m[0], 20), period: periodText, includes });
    if (out.length >= max) break;
  }
  return out;
}

/** One offering per line: "Teeth whitening, from $250" (optionally ", what's included"). */
export function parsePrices(text: string, max = 8): PriceItem[] {
  const out: PriceItem[] = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.replace(/[<>{}\\]/g, "").trim();
    const m = PRICE.exec(line);
    if (!m) continue;
    const before = line.slice(0, m.index);
    const from = /\b(from|starting at|starts at)\s*$/i.test(before);
    const name = words(before.replace(/\b(from|starting at|starts at)\s*$/i, ""));
    if (!name) continue;
    out.push({ name: name.slice(0, 60), price: `${from ? "From " : ""}${cleanText(m[0], 20)}`, note: words(line.slice(m.index + m[0].length)).slice(0, 120) });
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Transforms
// ---------------------------------------------------------------------------

export type CtaChange = { kind: "cta"; label: string; href: string; heading: string };
export type TiersChange = { kind: "tiers"; tiers: Tier[]; highlight: number; heading: string };
export type FormChange = { kind: "form"; keepName: boolean; keepPhone: boolean; keepMessage: boolean; replyTime: string };
export type PriceChange = { kind: "price"; items: PriceItem[] };
export type QuotesChange = { kind: "quotes"; quotes: { id: string; text: string; name: string; role: string }[]; permission: boolean };
export type PageChange = CtaChange | TiersChange | FormChange | PriceChange | QuotesChange;

export type Transformed = { data: PuckData; changes: string[]; changed: boolean };

const newId = (type: string, taken: Set<string>) => {
  for (;;) {
    const id = `${type}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
};

function allIds(data: PuckData): Set<string> {
  const ids = new Set<string>();
  const visit = (list: unknown) => {
    for (const b of Array.isArray(list) ? (list as PuckBlock[]) : []) {
      if (typeof b?.props?.id === "string") ids.add(b.props.id);
      for (const v of Object.values(b?.props ?? {})) if (Array.isArray(v) && v.every((x) => x && typeof x === "object" && "type" in x)) visit(v);
    }
  };
  visit(data.content);
  for (const z of Object.values(data.zones ?? {})) visit(z);
  return ids;
}

const clone = (d: PuckData): PuckData => structuredClone(d);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const block = (type: string, props: Record<string, unknown>, taken: Set<string>): PuckBlock => ({ type, props: { id: newId(type, taken), ...props } });

/** Where the visitor is asked to act: the page's form anchor, else the first button's link. */
export function mainHref(data: PuckData): string {
  const form = data.content.find((b) => b.type === "LeadForm");
  const anchor = str(form?.props.anchor).trim();
  if (form && anchor) return `#${anchor}`;
  const hero = data.content.find((b) => b.type === "Hero");
  const h = str(hero?.props.primaryHref).trim();
  return h && isSafeHref(h) ? h : "#contact";
}

/** The buttons on a page (hero buttons and call-to-action blocks), as label and link. */
export function pageButtons(data: PuckData): { label: string; href: string }[] {
  const out: { label: string; href: string }[] = [];
  for (const b of data.content) {
    if (b.type === "Hero") {
      if (str(b.props.primaryLabel).trim()) out.push({ label: str(b.props.primaryLabel).trim(), href: str(b.props.primaryHref).trim() });
      if (str(b.props.secondaryLabel).trim()) out.push({ label: str(b.props.secondaryLabel).trim(), href: str(b.props.secondaryHref).trim() });
    }
    if (b.type === "CallToAction" && str(b.props.buttonLabel).trim()) out.push({ label: str(b.props.buttonLabel).trim(), href: str(b.props.buttonHref).trim() });
  }
  return out;
}

const distinct = (xs: { label: string; href: string }[]) => new Set(xs.map((x) => `${x.label.toLowerCase()}|${x.href}`)).size;

/** One clear next step: the same button at the top and at the end, and no competing second button. */
export function applyCta(input: PuckData, c: CtaChange): Transformed {
  const data = clone(input);
  const taken = allIds(data);
  const before = pageButtons(data);
  const changes: string[] = [];
  let heroes = 0;
  for (const b of data.content) {
    if (b.type === "Hero") {
      heroes++;
      b.props.primaryLabel = c.label;
      b.props.primaryHref = c.href;
      if (str(b.props.secondaryLabel).trim()) changes.push(`removed the second button “${str(b.props.secondaryLabel).trim()}”`);
      b.props.secondaryLabel = "";
      b.props.secondaryHref = "";
    }
    if (b.type === "CallToAction") {
      b.props.buttonLabel = c.label;
      b.props.buttonHref = c.href;
    }
  }
  if (!heroes) {
    data.content.unshift(block("CallToAction", { anchor: "", heading: c.heading, body: "", buttonLabel: c.label, buttonHref: c.href, tone: "light" }, taken));
    changes.push("added the button at the top");
  }
  const last = data.content[data.content.length - 1];
  const endsWithAction = last && (last.type === "CallToAction" || (last.type === "LeadForm" && c.href === `#${str(last.props.anchor).trim()}`));
  if (!endsWithAction) {
    data.content.push(block("CallToAction", { anchor: "", heading: c.heading, body: "", buttonLabel: c.label, buttonHref: c.href, tone: "accent" }, taken));
    changes.push("repeated the button at the end");
  }
  const b = distinct(before);
  if (b > 1) changes.unshift(`${b} different buttons become one: “${c.label}”`);
  else if (b === 1 && (before[0]!.label !== c.label || before[0]!.href !== c.href)) changes.unshift(`the button now says “${c.label}”`);
  const changed = JSON.stringify(data) !== JSON.stringify(input);
  return { data, changes: changed ? changes : [], changed };
}

/** Packages as tiers: the owner's tiers side by side, the one they pick highlighted. */
export function applyTiers(input: PuckData, c: TiersChange): Transformed {
  const data = clone(input);
  if (!c.tiers.length) return { data, changes: [], changed: false };
  const taken = allIds(data);
  const href = mainHref(data);
  const plans = c.tiers.slice(0, 4).map((t, i) => ({
    name: t.name,
    price: t.price,
    period: t.period,
    description: "",
    features: t.includes.join("\n"),
    ctaLabel: `Choose ${t.name}`.slice(0, 60),
    ctaHref: href,
    highlighted: i === c.highlight,
  }));
  const existing = data.content.find((b) => b.type === "Pricing");
  const names = plans.map((p) => p.name).join(", ");
  if (existing) {
    existing.props.plans = plans;
    if (c.heading) existing.props.heading = c.heading;
    return { data, changes: [`the pricing section now shows ${plans.length} tiers: ${names}`], changed: true };
  }
  const after = Math.max(...["Features", "Hero"].map((t) => data.content.map((b) => b.type).lastIndexOf(t)));
  data.content.splice(after + 1, 0, block("Pricing", { anchor: "pricing", heading: c.heading || "Packages", intro: "", tone: "light", plans }, taken));
  return { data, changes: [`added ${plans.length} tiers side by side: ${names}`], changed: true };
}

/** The form asks only for what's needed to reply, and says when people hear back. */
export function applyForm(input: PuckData, c: FormChange): Transformed {
  const data = clone(input);
  const changes: string[] = [];
  const forms = data.content.filter((b) => b.type === "LeadForm");
  for (const f of forms) {
    const count = (p: Record<string, unknown>) => 1 + [p.showName, p.showPhone, p.showMessage].filter((x) => x === true).length;
    const before = count(f.props);
    f.props.showName = c.keepName;
    f.props.showPhone = c.keepPhone;
    f.props.showMessage = c.keepMessage;
    const after = count(f.props);
    if (before !== after) changes.push(`the form “${str(f.props.heading) || "Get in touch"}” goes from ${before} fields to ${after}`);
    if (c.replyTime) {
      const msg = `Thanks, we'll reply ${c.replyTime}.`.slice(0, 300);
      if (f.props.successMessage !== msg) {
        f.props.successMessage = msg;
        changes.push(`the thank-you message says you'll reply ${c.replyTime}`);
      }
    }
    if (c.keepPhone && !/phone/i.test(str(f.props.intro))) {
      f.props.intro = `${str(f.props.intro).trim()} We only use your phone number to reply to you.`.trim();
      changes.push("it explains why you ask for a phone number");
    }
  }
  return { data, changes, changed: changes.length > 0 };
}

const same = (a: string, b: string) => {
  const x = a.toLowerCase().trim();
  const y = b.toLowerCase().trim();
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

/** A starting price next to each offering: on matching feature cards, else as plans in a pricing section. */
export function applyPrices(input: PuckData, c: PriceChange): Transformed {
  const data = clone(input);
  if (!c.items.length) return { data, changes: [], changed: false };
  const taken = allIds(data);
  const placed = new Set<string>();
  const changes: string[] = [];
  for (const b of data.content) {
    if (b.type === "Features" && Array.isArray(b.props.items)) {
      for (const item of b.props.items as { title: string; body: string }[]) {
        const p = c.items.find((x) => same(x.name, item.title));
        if (!p || placed.has(p.name)) continue;
        placed.add(p.name);
        if (!item.body.includes(p.price)) {
          item.body = `${item.body.trim()} ${p.price}.`.trim();
          changes.push(`“${item.title}” shows ${p.price}`);
        }
      }
    }
    if (b.type === "Pricing" && Array.isArray(b.props.plans)) {
      for (const plan of b.props.plans as { name: string; price: string }[]) {
        const p = c.items.find((x) => same(x.name, plan.name));
        if (!p || placed.has(p.name)) continue;
        placed.add(p.name);
        if (plan.price !== p.price) {
          plan.price = p.price;
          changes.push(`the “${plan.name}” plan shows ${p.price}`);
        }
      }
    }
  }
  const rest = c.items.filter((x) => !placed.has(x.name)).slice(0, 4);
  if (rest.length) {
    const href = mainHref(data);
    const plans = rest.map((p) => ({ name: p.name, price: p.price, period: "", description: p.note, features: "", ctaLabel: "Ask about this", ctaHref: href, highlighted: false }));
    const pricing = data.content.find((b) => b.type === "Pricing" && Array.isArray(b.props.plans) && (b.props.plans as unknown[]).length + plans.length <= 4);
    if (pricing) (pricing.props.plans as unknown[]).push(...plans);
    else {
      const after = Math.max(...["Features", "Hero"].map((t) => data.content.map((b) => b.type).lastIndexOf(t)));
      data.content.splice(after + 1, 0, block("Pricing", { anchor: "pricing", heading: "Prices", intro: "Starting prices. Ask us for a quote for anything else.", tone: "light", plans }, taken));
    }
    changes.push(`added starting prices for ${rest.map((p) => p.name).join(", ")}`);
  }
  return { data, changes, changed: changes.length > 0 };
}

const PLACEHOLDER_QUOTES = ["They were brilliant from start to finish.", "Quick to reply, turned up on time and did a great job. We'll be using them again."];
const PLACEHOLDER_NAMES = ["customer name", "a happy customer", ""];

/** Real quotes (that the owner has permission to use) next to the price or the booking button. */
export function applyQuotes(input: PuckData, c: QuotesChange): Transformed {
  const data = clone(input);
  if (!c.permission || !c.quotes.length) return { data, changes: [], changed: false };
  const taken = allIds(data);
  const queue = [...c.quotes].slice(0, 3);
  let replaced = 0;
  for (const b of data.content) {
    if (b.type !== "Testimonial" || !queue.length) continue;
    if (PLACEHOLDER_QUOTES.includes(str(b.props.quote).trim()) || PLACEHOLDER_NAMES.includes(str(b.props.name).trim().toLowerCase())) {
      const q = queue.shift()!;
      Object.assign(b.props, { quote: q.text, name: q.name, role: q.role });
      replaced++;
    }
  }
  const types = data.content.map((b) => b.type);
  let at = types.indexOf("Pricing");
  if (at < 0) at = types.indexOf("LeadForm");
  if (at < 0) at = types.lastIndexOf("CallToAction");
  if (at < 0) at = data.content.length;
  const added = queue.map((q) => block("Testimonial", { quote: q.text, name: q.name, role: q.role, avatarUrl: "", tone: "muted" }, taken));
  data.content.splice(at, 0, ...added);
  const changes: string[] = [];
  if (replaced) changes.push(`replaced ${replaced} sample ${replaced === 1 ? "quote" : "quotes"} with real ones`);
  if (added.length) changes.push(`added ${added.length} ${added.length === 1 ? "quote" : "quotes"} just before ${at < types.length ? ({ Pricing: "the prices", LeadForm: "the form", CallToAction: "the last button" } as Record<string, string>)[types[at]!] : "the end"}`);
  return { data, changes, changed: changes.length > 0 };
}

export function applyChange(data: PuckData, c: PageChange): Transformed {
  switch (c.kind) {
    case "cta":
      return applyCta(data, c);
    case "tiers":
      return applyTiers(data, c);
    case "form":
      return applyForm(data, c);
    case "price":
      return applyPrices(data, c);
    case "quotes":
      return applyQuotes(data, c);
  }
}

/** Reads any stored document into the shape transforms expect (blocks without props are dropped). */
export function asPuck(v: unknown): PuckData | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const d = v as Record<string, unknown>;
  if (!Array.isArray(d.content) || !d.root || typeof d.root !== "object") return null;
  return d as unknown as PuckData;
}

/** "Ann Lee" -> "Ann L." (first name and initial), so a quote feels real without a full name. */
export function quoteName(author: string | null): string {
  const parts = cleanText(author ?? "", 80).split(" ").filter(Boolean);
  if (!parts.length) return "A customer";
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1]![0]!.toUpperCase()}.` : parts[0]!;
}

const SOURCES: Record<string, string> = { review: "Review", survey: "Survey", support: "Customer", social: "On social media", manual: "Customer", livoform: "Survey" };
export const quoteRole = (source: string) => SOURCES[source] ?? "Customer";
