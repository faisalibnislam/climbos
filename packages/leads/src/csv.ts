// CSV import and export for leads: an RFC 4180 parser, column mapping for
// companies or people, consent read only from what the file states, and a
// writer that neutralises spreadsheet formulas.

export function parseCsv(text: string, maxRows = 5000): string[][] {
  const src = text.replace(/^﻿/, "");
  // Use semicolons when the header line has more of them than commas (European exports).
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > maxRows) break;
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.some((f) => f.trim() !== "")) rows.push(row);
  }
  return rows.slice(0, maxRows + 1).map((r) => r.map((f) => f.trim()));
}

/** Quotes a value and defuses formula injection (=, +, -, @ at the start). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export type ImportKind = "companies" | "people";

export const COMPANY_FIELDS = ["name", "website", "domain", "email", "phone", "address", "city", "postcode", "country", "category", "notes"] as const;
export const PEOPLE_FIELDS = ["full_name", "first_name", "last_name", "email", "phone", "role", "linkedin", "company", "company_website", "consent", "consent_source"] as const;

export type CompanyField = (typeof COMPANY_FIELDS)[number];
export type PeopleField = (typeof PEOPLE_FIELDS)[number];

/** column index -> field; unmapped columns are ignored. */
export type ColumnMapping = Record<number, string>;

const ALIASES: Record<string, string[]> = {
  name: ["name", "company", "company name", "business", "business name", "organisation", "organization", "account"],
  website: ["website", "url", "site", "web", "homepage", "company website"],
  domain: ["domain", "company domain"],
  email: ["email", "e-mail", "email address", "work email", "mail"],
  phone: ["phone", "telephone", "tel", "phone number", "mobile"],
  address: ["address", "street", "street address", "address line 1"],
  city: ["city", "town", "locality"],
  postcode: ["postcode", "post code", "zip", "zip code", "postal code"],
  country: ["country", "country code"],
  category: ["category", "industry", "type", "sector"],
  notes: ["notes", "note", "comments"],
  full_name: ["name", "full name", "contact", "contact name", "person"],
  first_name: ["first name", "firstname", "given name", "first"],
  last_name: ["last name", "lastname", "surname", "family name", "last"],
  role: ["role", "title", "job title", "position"],
  linkedin: ["linkedin", "linkedin url", "linkedin profile"],
  company: ["company", "company name", "organisation", "organization", "account", "employer"],
  company_website: ["company website", "website", "company url", "url", "domain"],
  consent: ["consent", "consent basis", "lawful basis", "legal basis", "opted in", "opt in", "marketing consent", "subscribed"],
  consent_source: ["consent source", "source of consent", "opt in source", "where they opted in"],
};

const clean = (h: string) => h.toLowerCase().replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();

/** A first guess at the mapping from the header row. */
export function guessMapping(headers: string[], kind: ImportKind): ColumnMapping {
  const fields: readonly string[] = kind === "companies" ? COMPANY_FIELDS : PEOPLE_FIELDS;
  const out: ColumnMapping = {};
  const used = new Set<string>();
  headers.forEach((h, i) => {
    const c = clean(h);
    const field = fields.find((f) => !used.has(f) && (ALIASES[f] ?? [f]).includes(c));
    if (field) {
      out[i] = field;
      used.add(field);
    }
  });
  return out;
}

export type Consent = "opted_in" | "legitimate_interest" | "customer" | "none";

/**
 * What the file states about consent, in our words. Anything we can't read
 * as a clear statement is 'none': imported people are never assumed to
 * have agreed to anything.
 */
export function parseConsent(raw: string | undefined | null): Consent {
  const s = clean(raw ?? "");
  if (!s) return "none";
  if (["opted in", "opt in", "optin", "opted_in", "yes", "y", "true", "1", "subscribed", "consented", "consent given", "double opt in"].includes(s)) return "opted_in";
  if (["legitimate interest", "legitimate_interest", "li"].includes(s)) return "legitimate_interest";
  if (["customer", "existing customer", "client"].includes(s)) return "customer";
  return "none";
}

export type ImportedCompany = Partial<Record<CompanyField, string>> & { name: string };
export type ImportedPerson = {
  full_name: string | null;
  email: string | null;
  phone: string | null;
  role: string | null;
  linkedin: string | null;
  company: string | null;
  company_website: string | null;
  consent: Consent;
  consent_source: string | null;
};

export type MappedRows<T> = { rows: T[]; skipped: { line: number; reason: string }[] };

const cap = (s: string | undefined, n: number) => (s ? s.slice(0, n) : undefined);

function pick(row: string[], mapping: ColumnMapping): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [idx, field] of Object.entries(mapping)) {
    const v = row[Number(idx)]?.trim();
    if (v && field && !(field in out)) out[field] = v;
  }
  return out;
}

export function mapCompanies(rows: string[][], mapping: ColumnMapping, hasHeader = true): MappedRows<ImportedCompany> {
  const out: ImportedCompany[] = [];
  const skipped: { line: number; reason: string }[] = [];
  rows.slice(hasHeader ? 1 : 0).forEach((row, i) => {
    const line = i + (hasHeader ? 2 : 1);
    const r = pick(row, mapping);
    const name = cap(r.name, 200) ?? (r.website || r.domain ? cap((r.domain ?? r.website)!.replace(/^https?:\/\//, "").replace(/\/.*$/, ""), 200) : undefined);
    if (!name) return void skipped.push({ line, reason: "No company name or website." });
    const company: ImportedCompany = { name };
    for (const f of COMPANY_FIELDS) if (f !== "name" && r[f]) company[f] = cap(r[f], f === "notes" ? 2000 : 300);
    out.push(company);
  });
  return { rows: out, skipped };
}

export function mapPeople(rows: string[][], mapping: ColumnMapping, hasHeader = true): MappedRows<ImportedPerson> {
  const out: ImportedPerson[] = [];
  const skipped: { line: number; reason: string }[] = [];
  rows.slice(hasHeader ? 1 : 0).forEach((row, i) => {
    const line = i + (hasHeader ? 2 : 1);
    const r = pick(row, mapping);
    const full = r.full_name ?? ([r.first_name, r.last_name].filter(Boolean).join(" ") || null);
    const email = r.email?.toLowerCase() ?? null;
    if (email && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return void skipped.push({ line, reason: `"${email.slice(0, 60)}" isn't an email address.` });
    if (!full && !email) return void skipped.push({ line, reason: "No name or email." });
    out.push({
      full_name: full ? full.slice(0, 200) : null,
      email,
      phone: cap(r.phone, 60) ?? null,
      role: cap(r.role, 120) ?? null,
      linkedin: r.linkedin && /linkedin\.com\/in\//i.test(r.linkedin) ? r.linkedin.slice(0, 300) : null,
      company: cap(r.company, 200) ?? null,
      company_website: cap(r.company_website, 300) ?? null,
      consent: parseConsent(r.consent),
      consent_source: cap(r.consent_source, 300) ?? null,
    });
  });
  return { rows: out, skipped };
}
