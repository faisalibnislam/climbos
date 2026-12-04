// The fields of a person that can be changed by hand (the person page's Edit sheet, Add person), with the same
// rules on both sides: the browser checks a value before autosave sends it, and the server action checks it again
// before update_person() (migration 20261226200000_person_basics), which checks once more. The limits match the
// public API's ContactUpdate (lib/api/spec.ts) and the database.

export type PersonField = "full_name" | "role" | "email" | "other_emails" | "phone" | "other_phones" | "linkedin_url" | "company_id" | "location" | "notes";

export const PERSON_FIELDS: readonly PersonField[] = ["full_name", "role", "email", "other_emails", "phone", "other_phones", "linkedin_url", "company_id", "location", "notes"];

/** What each field is called on the page (and in the "Edited …" history line). */
export const PERSON_FIELD_LABEL: Record<PersonField, string> = {
  full_name: "name",
  role: "job title",
  email: "email",
  other_emails: "other emails",
  phone: "phone",
  other_phones: "other phones",
  linkedin_url: "LinkedIn",
  company_id: "company",
  location: "location",
  notes: "notes",
};

export const PERSON_MAX: Record<Exclude<PersonField, "other_emails" | "other_phones" | "company_id">, number> = {
  full_name: 200,
  role: 120,
  email: 320,
  phone: 40,
  linkedin_url: 300,
  location: 200,
  notes: 4000,
};

export const MAX_OTHER = 20;

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const cleanEmail = (s: string) => s.trim().toLowerCase();
export const validEmail = (s: string) => s.length <= 320 && EMAIL_RE.test(s);
/** A phone as typed: at least three digits, at most 40 characters, only what phone numbers use. */
export const validPhone = (s: string) => s.length <= 40 && /^[+()0-9 .\-/x]+$/i.test(s) && (s.match(/\d/g)?.length ?? 0) >= 3;

export type FieldValue = string | string[] | null;
export type Checked = { ok: true; value: FieldValue } | { ok: false; error: string };

/**
 * Checks and tidies one field's value: trimmed, emails lower-cased, a LinkedIn link in its one stored form
 * (https://www.linkedin.com/in/<name>), empty text as null, lists without blanks or repeats.
 */
export function checkPersonField(field: PersonField, raw: unknown, linkedin: (s: string) => string | null = roughLinkedIn): Checked {
  if (field === "other_emails" || field === "other_phones") {
    if (!Array.isArray(raw)) return { ok: false, error: "Expected a list." };
    const seen: string[] = [];
    for (const r of raw) {
      const v = field === "other_emails" ? cleanEmail(String(r ?? "")) : String(r ?? "").trim();
      if (!v) continue;
      if (field === "other_emails" && !validEmail(v)) return { ok: false, error: `"${v.slice(0, 80)}" doesn't look like an email.` };
      if (field === "other_phones" && !validPhone(v)) return { ok: false, error: `"${v.slice(0, 40)}" doesn't look like a phone number.` };
      if (!seen.includes(v)) seen.push(v);
    }
    if (seen.length > MAX_OTHER) return { ok: false, error: `Keep it to ${MAX_OTHER}.` };
    return { ok: true, value: seen };
  }
  if (raw !== null && typeof raw !== "string") return { ok: false, error: "Expected text." };
  const t = (raw ?? "").trim();
  if (field === "company_id") {
    if (!t) return { ok: true, value: null };
    return UUID_RE.test(t) ? { ok: true, value: t } : { ok: false, error: "Company not found." };
  }
  if (!t) return { ok: true, value: null };
  if (t.length > PERSON_MAX[field]) return { ok: false, error: `Keep it under ${PERSON_MAX[field].toLocaleString("en-GB")} characters.` };
  switch (field) {
    case "email": {
      const e = cleanEmail(t);
      return validEmail(e) ? { ok: true, value: e } : { ok: false, error: "That email doesn't look right." };
    }
    case "phone":
      return validPhone(t) ? { ok: true, value: t } : { ok: false, error: "That phone number doesn't look right." };
    case "linkedin_url": {
      const l = linkedin(t);
      return l ? { ok: true, value: l } : { ok: false, error: "LinkedIn links look like https://www.linkedin.com/in/name." };
    }
    default:
      return { ok: true, value: t };
  }
}

/**
 * The browser's quick LinkedIn check (the server stores normaliseLinkedIn's form from @climbos/leads/directory, which
 * this page doesn't load): a linkedin.com/in/ profile link, with or without https:// and www.
 */
export function roughLinkedIn(s: string): string | null {
  const m = s.trim().match(/^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/?#\s]{2,100})\/?(?:[?#].*)?$/i);
  return m ? `https://www.linkedin.com/in/${m[1]!.toLowerCase()}` : null;
}

/** The browser-side check for autosave: the message, or null when the value can be sent. */
export function personFieldError(field: PersonField, raw: unknown): string | null {
  const r = checkPersonField(field, raw);
  return r.ok ? null : r.error;
}

/** Where a field's value came from, from contacts.enrichment.<field> (the Directory, enrichment, or a hand edit). */
export type FieldSource = { source?: string; manual?: boolean; by?: string | null; at?: string; url?: string };

const SOURCE_LABEL: Record<string, string> = {
  directory: "From the Directory",
  website: "From their website",
  web_search: "Found by web search",
  pattern: "Worked out from the company's email pattern",
  reacher: "Checked with their mail server",
  csv: "From an import",
  import: "From an import",
  form: "From a form",
  api: "From the API",
};

/** One short line about a field's source, or null when nothing is recorded. A hand edit always says so. */
export function fieldSourceLine(src: FieldSource | null | undefined): string | null {
  if (!src) return null;
  if (src.manual) return "Edited by hand";
  if (!src.source) return null;
  if (src.source === "workspace") return "Edited by hand";
  return SOURCE_LABEL[src.source] ?? null;
}

// ---------------------------------------------------------------------------
// The person as the Edit sheet reads them, and what stops climbOS emailing them (person_contact_state).

export type EditablePerson = {
  id: string;
  full_name: string | null;
  role: string | null;
  email: string | null;
  other_emails: string[];
  phone: string | null;
  other_phones: string[];
  linkedin_url: string | null;
  company_id: string | null;
  company_name: string | null;
  location: string | null;
  notes: string | null;
  enrichment: Record<string, unknown>;
};

export const PERSON_EDIT_COLUMNS = "id, full_name, role, email, other_emails, phone, other_phones, linkedin_url, company_id, location, notes, enrichment, companies(name)";

export function toEditablePerson(row: Record<string, unknown>): EditablePerson {
  const company = row.companies as { name?: string } | null;
  return {
    id: row.id as string,
    full_name: (row.full_name as string | null) ?? null,
    role: (row.role as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    other_emails: (row.other_emails as string[] | null) ?? [],
    phone: (row.phone as string | null) ?? null,
    other_phones: (row.other_phones as string[] | null) ?? [],
    linkedin_url: (row.linkedin_url as string | null) ?? null,
    company_id: (row.company_id as string | null) ?? null,
    company_name: company?.name ?? null,
    location: (row.location as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    enrichment: (row.enrichment as Record<string, unknown> | null) ?? {},
  };
}

export type ContactBlock = { value: string; reason: string; kind: "address" | "domain" | "erased"; manual: boolean; at: string };
export type ContactState = { addresses: string[]; unsubscribed_at: string | null; outreach_status: string | null; blocks: ContactBlock[]; never_contact: boolean };

