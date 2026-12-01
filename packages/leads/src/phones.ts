// Phone numbers checked, locally: parsed, validated and formatted with
// libphonenumber-js (MIT, https://gitlab.com/catamphetamine/libphonenumber-js),
// a port of Google's libphonenumber metadata (Apache-2.0). Its "max" metadata
// tells mobile from fixed line where the numbering plan does.
//
// A number is read with the company's country as the default region (so
// "020 7946 0958" is a London number for a UK company). Valid numbers are kept
// in E.164 (+442079460958) with a display form (+44 20 7946 0958) and their
// type; numbers that fail validation are dropped from what is saved and only
// counted in the enrichment log, never saved as checked.

import { parsePhoneNumberFromString, type CountryCode, type NumberType } from "libphonenumber-js/max";
import { countryFromHost, normaliseCountry } from "./extract";

export type PhoneType = "mobile" | "fixed_line" | "fixed_line_or_mobile" | "toll_free" | "voip" | "shared_cost" | "premium_rate" | "other";

export type CheckedPhone = {
  /** E.164: "+442079460958". */
  e164: string;
  /** For people: "+44 20 7946 0958". */
  display: string;
  /** ISO 3166 country of the number, when the plan says ("GB"). */
  country: string | null;
  /** Mobile or fixed line where the numbering plan tells them apart; null when it doesn't. */
  type: PhoneType | null;
  /** An extension written after the number ("ext. 12"), kept separately. */
  ext?: string;
};

export type PhoneVerdict = ({ valid: true } & CheckedPhone) | { valid: false; raw: string; reason: string };

const TYPE: Partial<Record<NumberType & string, PhoneType>> = {
  MOBILE: "mobile",
  FIXED_LINE: "fixed_line",
  FIXED_LINE_OR_MOBILE: "fixed_line_or_mobile",
  TOLL_FREE: "toll_free",
  VOIP: "voip",
  SHARED_COST: "shared_cost",
  PREMIUM_RATE: "premium_rate",
  PERSONAL_NUMBER: "other",
  PAGER: "other",
  UAN: "other",
  VOICEMAIL: "other",
};

export const PHONE_TYPE_LABEL: Record<PhoneType, string> = {
  mobile: "Mobile",
  fixed_line: "Landline",
  fixed_line_or_mobile: "Landline or mobile",
  toll_free: "Toll-free",
  voip: "Internet phone",
  shared_cost: "Shared cost",
  premium_rate: "Premium rate",
  other: "Other",
};

/** The default region for a company: its country ("United Kingdom", "GB"), else its website's country code domain. */
export function phoneRegion(country: string | null | undefined, domain?: string | null): CountryCode | undefined {
  const c = normaliseCountry(country) ?? (domain ? countryFromHost(domain) : null);
  return c && /^[A-Z]{2}$/.test(c) ? (c as CountryCode) : undefined;
}

/** Parses, validates and formats one number. */
export function checkPhone(raw: string, region?: CountryCode | string | null): PhoneVerdict {
  const text = raw.replace(/^tel:/i, "").trim();
  if (!/\d/.test(text)) return { valid: false, raw, reason: "no digits" };
  let parsed;
  try {
    parsed = parsePhoneNumberFromString(text, { defaultCountry: (region ?? undefined) as CountryCode | undefined, extract: false });
  } catch {
    parsed = undefined;
  }
  if (!parsed) return { valid: false, raw, reason: region ? `not a phone number in ${region}` : "no country to read it by" };
  if (!parsed.isValid()) return { valid: false, raw, reason: parsed.isPossible() ? "not a number in use in its country's plan" : "wrong length for its country" };
  const type = parsed.getType();
  return {
    valid: true,
    e164: parsed.number,
    display: parsed.formatInternational(),
    country: parsed.country ?? null,
    type: type ? (TYPE[type] ?? "other") : null,
    ...(parsed.ext ? { ext: parsed.ext } : {}),
  };
}

export type PhoneCheck = {
  /** Valid numbers, once each (by E.164), in the order found. */
  valid: (CheckedPhone & { raw: string })[];
  /** Numbers that failed, with why (logged, never saved). */
  invalid: { raw: string; reason: string }[];
};

/** Checks every number found, dropping duplicates (the same number written two ways counts once). */
export function checkPhones(raws: readonly string[], region?: CountryCode | string | null): PhoneCheck {
  const valid: PhoneCheck["valid"] = [];
  const invalid: PhoneCheck["invalid"] = [];
  const seen = new Set<string>();
  for (const raw of raws) {
    const v = checkPhone(raw, region);
    if (!v.valid) {
      invalid.push({ raw: v.raw, reason: v.reason });
      continue;
    }
    if (seen.has(v.e164)) continue;
    seen.add(v.e164);
    const { valid: _ok, ...phone } = v;
    valid.push({ ...phone, raw });
  }
  return { valid, invalid };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 phones checked: 2 valid (1 mobile, 1 landline), 1 dropped as invalid." */
export function describePhoneCheck(c: PhoneCheck): string {
  const total = c.valid.length + c.invalid.length;
  if (!total) return "No phone numbers to check.";
  const types = new Map<string, number>();
  for (const p of c.valid) if (p.type) types.set(PHONE_TYPE_LABEL[p.type].toLowerCase(), (types.get(PHONE_TYPE_LABEL[p.type].toLowerCase()) ?? 0) + 1);
  const kinds = [...types].map(([k, n]) => `${n} ${k}`).join(", ");
  return `${plural(total, "phone", "phones")} checked: ${c.valid.length} valid${kinds ? ` (${kinds})` : ""}${c.invalid.length ? `, ${c.invalid.length} dropped as invalid` : ""}.`;
}
