// Reversible placeholders for people's emails and phone numbers (owner
// decision 2026-12-01: "send only what's needed"). Everything the assistant
// sends to a cloud model goes through a Masker first: each email becomes
// [[email-N]] and each phone number [[phone-N]], the same value always the
// same placeholder within a conversation. The real values stay in the window;
// when the model asks for an action with a placeholder in its input, the
// Masker puts the real value back before the action runs (locally, as the
// person).
//
// Structured data is masked by key as well as by pattern: a field named
// email/phone/mobile… is masked whatever it looks like, and id fields are
// never mistaken for phone numbers.

export type MaskKind = "email" | "phone";

export const PLACEHOLDER = /\[\[(email|phone)-(\d{1,5})\]\]/g;

const EMAIL = /(?<![\w.%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}(?![\w-])/g;
/** A phone-looking run: an optional +, then digits with spaces, dots, dashes or brackets. */
const PHONE_RUN = /(?<![\w+\-/.:,[])(?:\+|00)?\(?\d[\d\s().-]{5,22}\d(?![\w\-/:])/g;
const DATE = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}$|^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DECIMAL = /^\d+\.\d+$/;
const MONEYISH = /^\d{1,3}(?:[ .]\d{3})+$/;

/** Field names whose values are always masked. */
const EMAIL_KEY = /(^|_)(e?mails?|email_address|address_email)$/i;
const PHONE_KEY = /(^|_)(phones?|phone_display|phone_number|mobile|mobiles|tel|telephone|whatsapp|fax)$/i;
/** Field names never treated as phone numbers (ids, counts, money, dates). */
const NOT_PHONE_KEY = /(^|_)(ids?|uuid|count|total|n|rows|ms|amount|revenue|employees|cents|credits|score|year|founded|cursor|hlc|seq|hash|sha256|size|bytes)$/i;

function digitsOf(s: string): string {
  return s.replace(/\D/g, "");
}

/** Whether a run of digits and separators reads as a phone number (7 to 15 digits, not a date, an IP or a big number). */
export function looksLikePhone(raw: string): boolean {
  const s = raw.trim();
  const d = digitsOf(s);
  if (d.length < 7 || d.length > 15) return false;
  if (DATE.test(s) || IPV4.test(s) || DECIMAL.test(s) || MONEYISH.test(s)) return false;
  if (/,/.test(s)) return false;
  const plus = s.startsWith("+") || s.startsWith("00");
  const separated = /[\s().-]/.test(s);
  // Bare digit runs: only long ones (10+), so counts and years stay readable.
  if (!plus && !separated) return d.length >= 10;
  // Two short groups ("12 345") are numbers, not phones.
  const groups = s.split(/[\s().-]+/).filter(Boolean);
  if (!plus && groups.length < 2) return false;
  if (!plus && groups.every((g) => g.length <= 3) && groups.length <= 2) return false;
  return true;
}

const normEmail = (v: string) => v.trim().toLowerCase();
const normPhone = (v: string) => (v.trim().startsWith("+") ? "+" : "") + digitsOf(v);

export class Masker {
  private byKey = new Map<string, string>();
  private byPlaceholder = new Map<string, string>();
  private counts: Record<MaskKind, number> = { email: 0, phone: 0 };

  /** The placeholder for one value (made on first sight). */
  placeholder(kind: MaskKind, value: string): string {
    const key = `${kind}:${kind === "email" ? normEmail(value) : normPhone(value)}`;
    const known = this.byKey.get(key);
    if (known) return known;
    const p = `[[${kind}-${++this.counts[kind]}]]`;
    this.byKey.set(key, p);
    this.byPlaceholder.set(p, value.trim());
    return p;
  }

  /** Masks every email and phone number found in free text. */
  maskText(text: string): string {
    let out = text.replace(EMAIL, (m) => this.placeholder("email", m));
    out = out.replace(PHONE_RUN, (m) => {
      // Keep the separators around the number as they were.
      const lead = m.match(/^\s*/)?.[0] ?? "";
      const trail = m.match(/\s*$/)?.[0] ?? "";
      const core = m.trim();
      return looksLikePhone(core) ? `${lead}${this.placeholder("phone", core)}${trail}` : m;
    });
    return out;
  }

  /**
   * Masks a value deeply: strings by pattern, fields named like emails or phones whatever they hold, and id-like
   * fields by email only. Returns a copy; the input is not changed.
   */
  mask<T>(value: T, key = ""): T {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") {
      if (key && EMAIL_KEY.test(key) && value.trim()) return (value.includes("@") ? this.maskText(value) : value) as T;
      if (key && PHONE_KEY.test(key) && digitsOf(value).length >= 5) return this.placeholder("phone", value) as T;
      if (key && NOT_PHONE_KEY.test(key)) return value.replace(EMAIL, (m) => this.placeholder("email", m)) as T;
      return this.maskText(value) as T;
    }
    if (typeof value === "number") {
      if (key && PHONE_KEY.test(key) && String(value).length >= 7) return this.placeholder("phone", String(value)) as unknown as T;
      return value;
    }
    if (Array.isArray(value)) return value.map((v) => this.mask(v, key)) as T;
    if (typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = this.mask(v, k);
      return out as T;
    }
    return value;
  }

  /** Puts the real values back in text. Placeholders this conversation never made are left as they are. */
  unmaskText(text: string): string {
    return text.replace(PLACEHOLDER, (m) => this.byPlaceholder.get(m) ?? m);
  }

  /** Puts the real values back, deeply (a tool's input before it runs locally). */
  unmask<T>(value: T): T {
    if (typeof value === "string") return this.unmaskText(value) as T;
    if (Array.isArray(value)) return value.map((v) => this.unmask(v)) as T;
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = this.unmask(v);
      return out as T;
    }
    return value;
  }

  /** Placeholders in `value` that this conversation never made (the model invented them). */
  unknownPlaceholders(value: unknown): string[] {
    const found = new Set<string>();
    const walk = (v: unknown) => {
      if (typeof v === "string") {
        for (const m of v.matchAll(PLACEHOLDER)) if (!this.byPlaceholder.has(m[0])) found.add(m[0]);
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(value);
    return [...found];
  }

  get size(): number {
    return this.byPlaceholder.size;
  }
}

/**
 * One-way masking for a server that never sees the map: anything that still looks like an email or a phone number
 * in a request bound for the cloud is replaced (defence in depth behind the window's Masker).
 */
export function maskOneWay<T>(value: T): T {
  return new Masker().mask(value);
}

/** Whether text still holds an email address or a phone number. */
export function holdsContactDetails(text: string): boolean {
  const m = new Masker();
  return m.maskText(text) !== text;
}
