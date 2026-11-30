// Contact details across a crawled site: which pages show the phone, email
// and address, and where they disagree with the business's own details
// (name, address and phone consistency, "NAP", which local search relies on).

import type { SitePage } from "../types";
import { escapeHtml } from "./links";

/** The last ten digits of a phone number (so +1 512 555 0100 and (512) 555-0100 match). */
export const phoneKey = (s: string) => s.replace(/[^\d]/g, "").replace(/^00/, "").slice(-10);

const ABBREVIATIONS: Record<string, string> = {
  street: "st", avenue: "ave", road: "rd", suite: "ste", boulevard: "blvd", drive: "dr", lane: "ln", court: "ct", place: "pl",
  square: "sq", highway: "hwy", parkway: "pkwy", north: "n", south: "s", east: "e", west: "w", floor: "fl", unit: "unit", apartment: "apt",
};

/** Address words, lowercased, with common abbreviations folded. */
export function addressWords(s: string | null | undefined): string[] {
  return (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean).map((w) => ABBREVIATIONS[w] ?? w);
}

/** True when a page's address names the same street (number and name) and, when both have one, the same postcode. */
export function sameAddress(official: string, shown: string): boolean {
  const street = addressWords(official.split(",")[0]);
  const page = new Set(addressWords(shown));
  if (!street.length) return false;
  const core = street.filter((w) => !["st", "ave", "rd", "ste", "blvd", "dr", "ln"].includes(w)).slice(0, 3);
  if (!core.every((w) => page.has(w))) return false;
  const postcode = (s: string) => /\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|\d{5}(?:-\d{4})?)\b/i.exec(s)?.[1]?.replace(/\s+/g, "").toLowerCase() ?? null;
  const a = postcode(official);
  const b = postcode(shown);
  return !a || !b || a === b;
}

const sameName = (a: string, b: string) => {
  const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, "").replace(/(ltd|llc|inc|limited|co)$/u, "");
  return norm(a) === norm(b);
};

export type Official = { name: string; phone: string | null; email: string | null; address: string | null };

export type ContactIssue =
  | { kind: "missing_phone"; pages: string[]; all: boolean }
  | { kind: "missing_email"; pages: string[] }
  | { kind: "missing_address"; pages: string[] }
  | { kind: "other_phone"; value: string; pages: string[] }
  | { kind: "other_email"; value: string; pages: string[] }
  | { kind: "address_mismatch"; value: string; pages: string[] }
  | { kind: "name_mismatch"; value: string; pages: string[] };

export type SiteContacts = {
  /** Distinct values with the pages showing each, most pages first. */
  phones: { value: string; pages: string[] }[];
  emails: { value: string; pages: string[] }[];
  addresses: { value: string; pages: string[] }[];
  names: { value: string; pages: string[] }[];
  /** Pages checked (working HTML pages). */
  checked: string[];
  /** A page that looks like the contact page, if any. */
  contactPage: string | null;
};

const CONTACT_PAGE = /(contact|get-in-touch|find-us|location|visit-us|book)/i;

export function siteContacts(pages: readonly SitePage[]): SiteContacts {
  const ok = pages.filter((p) => p.status >= 200 && p.status < 300 && (p.wordCount > 0 || p.contact));
  const collect = (pick: (p: SitePage) => string[], keyOf: (v: string) => string) => {
    const m = new Map<string, { value: string; pages: string[] }>();
    for (const p of ok) {
      for (const v of pick(p)) {
        const k = keyOf(v);
        if (!k) continue;
        const e = m.get(k);
        if (!e) m.set(k, { value: v, pages: [p.url] });
        else if (!e.pages.includes(p.url)) e.pages.push(p.url);
      }
    }
    return [...m.values()].sort((a, b) => b.pages.length - a.pages.length);
  };
  const contactPage = ok.find((p) => CONTACT_PAGE.test(new URL(p.url).pathname) || CONTACT_PAGE.test(p.title ?? ""))?.url ?? null;
  return {
    phones: collect((p) => p.contact?.phones ?? [], phoneKey),
    emails: collect((p) => p.contact?.emails ?? [], (v) => v.toLowerCase()),
    addresses: collect((p) => p.contact?.addresses ?? [], (v) => addressWords(v).join(" ")),
    names: collect((p) => p.contact?.names ?? [], (v) => v.toLowerCase().trim()),
    checked: ok.map((p) => p.url),
    contactPage,
  };
}

/** Where the business's details are missing or don't match. */
export function contactIssues(found: SiteContacts, official: Official): ContactIssue[] {
  const out: ContactIssue[] = [];
  if (!found.checked.length) return out;
  const withPhone = new Set(found.phones.flatMap((p) => p.pages));
  const noPhone = found.checked.filter((u) => !withPhone.has(u));
  if (noPhone.length) out.push({ kind: "missing_phone", pages: noPhone, all: noPhone.length === found.checked.length });
  if (official.phone) {
    const want = phoneKey(official.phone);
    for (const p of found.phones) if (phoneKey(p.value) !== want) out.push({ kind: "other_phone", value: p.value, pages: p.pages });
  }
  const withEmail = new Set(found.emails.flatMap((e) => e.pages));
  if (official.email) {
    for (const e of found.emails) if (e.value.toLowerCase() !== official.email.toLowerCase()) out.push({ kind: "other_email", value: e.value, pages: e.pages });
    const where = found.contactPage ?? found.checked[0]!;
    if (!withEmail.has(where)) out.push({ kind: "missing_email", pages: [where] });
  }
  if (official.address) {
    for (const a of found.addresses) if (!sameAddress(official.address, a.value)) out.push({ kind: "address_mismatch", value: a.value, pages: a.pages });
    if (!found.addresses.some((a) => sameAddress(official.address!, a.value))) out.push({ kind: "missing_address", pages: [found.contactPage ?? found.checked[0]!] });
  }
  for (const n of found.names) if (official.name && !sameName(n.value, official.name)) out.push({ kind: "name_mismatch", value: n.value, pages: n.pages });
  return out;
}

/** A footer block with the business's name, address, phone and email, ready to paste. */
export function contactSnippet(o: Official): string {
  const lines = [`<address class="business-contact">`, `  <strong>${escapeHtml(o.name)}</strong><br>`];
  if (o.address) lines.push(`  ${escapeHtml(o.address)}<br>`);
  if (o.phone) lines.push(`  <a href="tel:${o.phone.replace(/[^\d+]/g, "")}">${escapeHtml(o.phone)}</a><br>`);
  if (o.email) lines.push(`  <a href="mailto:${escapeHtml(o.email)}">${escapeHtml(o.email)}</a>`);
  lines.push("</address>");
  return lines.join("\n");
}
