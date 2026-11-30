// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// Contact details a page shows: tel: and mailto: links, phone numbers in the
// visible text, <address> blocks and schema.org business data in JSON-LD.
// Used to check that a site's name, address and phone match everywhere.

/** What one page says about how to reach the business. Empty lists are left out when stored. */
export type PageContact = {
  /** Phone numbers as written (tel: links first, then visible text). */
  phones: string[];
  emails: string[];
  /** <address> text and JSON-LD postal addresses, one line each. */
  addresses: string[];
  /** Business names declared in JSON-LD. */
  names: string[];
  /** schema.org types declared in JSON-LD, e.g. "LocalBusiness", "Dentist". */
  schemaTypes: string[];
};

const MAX_ITEMS = 5;
const MAX_JSONLD_CHARS = 60_000;

/** Digits of a phone number, without a leading international 00. */
export const phoneDigits = (s: string) => s.replace(/[^\d]/g, "").replace(/^00/, "");

const keyOf = (v: string, phone: boolean) => (phone ? phoneDigits(v).slice(-10) : v.toLowerCase());

const push = (list: string[], value: string | null | undefined, max = MAX_ITEMS, phone = false) => {
  const v = (value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!v || list.length >= max || list.some((x) => keyOf(x, phone) === keyOf(v, phone))) return;
  list.push(v);
};

/** Phone-like runs in text: 10 to 15 digits with the usual separators, not dates or prices. */
const PHONE_RE = /(?:\+|\(|\b)\d[\d\s().-]{7,18}\d\b/g;

export function phonesInText(text: string, max = MAX_ITEMS): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PHONE_RE)) {
    const raw = m[0].trim();
    const digits = phoneDigits(raw);
    if (digits.length < 10 || digits.length > 15) continue;
    // Dates (2026-11-30), ranges and long plain numbers are not phone numbers.
    if (/^\d{4}[-./]\d{1,2}[-./]\d{1,2}$/.test(raw) || /^\d+$/.test(raw) && !raw.startsWith("0")) continue;
    push(out, raw, max, true);
  }
  return out;
}

type Json = unknown;

const asArray = (v: Json): Json[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const str = (v: Json): string | null => (typeof v === "string" ? v : typeof v === "number" ? String(v) : null);

function addressLine(v: Json): string | null {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return null;
  const a = v as Record<string, Json>;
  const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry]
    .map((p) => (p && typeof p === "object" ? str((p as Record<string, Json>).name) : str(p)))
    .filter((p): p is string => !!p && !!p.trim());
  return parts.length ? parts.join(", ") : null;
}

/** Reads schema.org business data from one JSON-LD block (with @graph and arrays). */
export function readJsonLd(text: string, into: PageContact): void {
  if (text.length > MAX_JSONLD_CHARS) return;
  let data: Json;
  try {
    data = JSON.parse(text);
  } catch {
    return;
  }
  const seen = new Set<Json>();
  const visit = (node: Json, depth: number) => {
    if (depth > 6 || !node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const n of node.slice(0, 50)) visit(n, depth + 1);
      return;
    }
    const o = node as Record<string, Json>;
    const types = asArray(o["@type"]).map(str).filter((t): t is string => !!t);
    const business = types.some((t) => t !== "WebSite" && t !== "WebPage" && t !== "BreadcrumbList" && t !== "PostalAddress" && t !== "ImageObject");
    if (business && (o.telephone || o.address || o.email)) {
      for (const t of types) push(into.schemaTypes, t);
      push(into.names, str(o.name));
      for (const t of asArray(o.telephone)) push(into.phones, str(t), MAX_ITEMS, true);
      for (const e of asArray(o.email)) push(into.emails, str(e)?.replace(/^mailto:/i, ""));
      for (const a of asArray(o.address)) push(into.addresses, addressLine(a));
    }
    if (o["@graph"]) visit(o["@graph"], depth + 1);
  };
  visit(data, 0);
}

export const emptyContact = (): PageContact => ({ phones: [], emails: [], addresses: [], names: [], schemaTypes: [] });

/** A tel: or mailto: href's value, or null. */
export function contactHref(href: string): { kind: "phone" | "email"; value: string } | null {
  const h = href.trim();
  let value: string;
  try {
    value = decodeURIComponent(h.replace(/^(tel|mailto):/i, "").split("?")[0] ?? "");
  } catch {
    value = h.replace(/^(tel|mailto):/i, "").split("?")[0] ?? "";
  }
  if (/^tel:/i.test(h)) return value.trim() ? { kind: "phone", value: value.trim() } : null;
  if (/^mailto:/i.test(h)) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? { kind: "email", value: value.trim().toLowerCase() } : null;
  return null;
}

/** Adds a found value (used by the page analyzer). */
export const addContact = (into: PageContact, key: keyof PageContact, value: string | null | undefined) => push(into[key], value, MAX_ITEMS, key === "phones");

/** True when nothing was found. */
export const contactIsEmpty = (c: PageContact) => Object.values(c).every((v) => v.length === 0);
