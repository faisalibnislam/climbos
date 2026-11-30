// Phone numbers in imported contact files: the country code added from the
// row's country when the number is written the local way, numbers too short
// or long for their country and fake ones (000…, 123456789, 555-01xx)
// dropped, and mobile or landline told apart where the number itself says so.
//
// There's no phone library in the repo, so the data is a small in-repo table
// (from the ITU numbering plans and each country's regulator): dialling
// codes, number lengths, the local trunk prefix and mobile ranges for the
// countries contact files mostly hold. Other countries get the general
// 6-15 digit check and no mobile/landline answer.

export type DialPlan = {
  /** Dialling code. */
  dial: string;
  /** Digits after the dialling code. */
  min: number;
  max: number;
  /** What a number starts with when written the local way ("0" in most places), or "" when nothing. */
  trunk: string;
  /** Starts of mobile numbers after the dialling code. */
  mobile?: string[];
  /** Starts of landline numbers after the dialling code. */
  landline?: string[];
};

export const DIAL_PLANS: Readonly<Record<string, DialPlan>> = {
  US: { dial: "1", min: 10, max: 10, trunk: "1" },
  CA: { dial: "1", min: 10, max: 10, trunk: "1" },
  GB: { dial: "44", min: 9, max: 10, trunk: "0", mobile: ["7"], landline: ["1", "2", "3"] },
  IE: { dial: "353", min: 7, max: 9, trunk: "0", mobile: ["83", "85", "86", "87", "89"], landline: ["1", "2", "4", "5", "6", "7", "9"] },
  AU: { dial: "61", min: 9, max: 9, trunk: "0", mobile: ["4"], landline: ["2", "3", "7", "8"] },
  NZ: { dial: "64", min: 8, max: 10, trunk: "0", mobile: ["2"], landline: ["3", "4", "6", "7", "9"] },
  DE: { dial: "49", min: 6, max: 13, trunk: "0", mobile: ["15", "16", "17"], landline: ["2", "3", "4", "5", "6", "7", "8", "9"] },
  FR: { dial: "33", min: 9, max: 9, trunk: "0", mobile: ["6", "7"], landline: ["1", "2", "3", "4", "5"] },
  ES: { dial: "34", min: 9, max: 9, trunk: "", mobile: ["6", "7"], landline: ["8", "9"] },
  IT: { dial: "39", min: 6, max: 11, trunk: "", mobile: ["3"], landline: ["0"] },
  NL: { dial: "31", min: 9, max: 9, trunk: "0", mobile: ["6"], landline: ["1", "2", "3", "4", "5", "7"] },
  BE: { dial: "32", min: 8, max: 9, trunk: "0", mobile: ["4"], landline: ["1", "2", "3", "5", "6", "7", "8", "9"] },
  CH: { dial: "41", min: 9, max: 9, trunk: "0", mobile: ["7"], landline: ["2", "3", "4", "5", "6", "9"] },
  AT: { dial: "43", min: 4, max: 13, trunk: "0", mobile: ["6"], landline: ["1", "2", "3", "4", "5", "7"] },
  SE: { dial: "46", min: 7, max: 9, trunk: "0", mobile: ["7"], landline: ["1", "2", "3", "4", "5", "6", "8", "9"] },
  NO: { dial: "47", min: 8, max: 8, trunk: "", mobile: ["4", "9"], landline: ["2", "3", "5", "6", "7"] },
  DK: { dial: "45", min: 8, max: 8, trunk: "" },
  FI: { dial: "358", min: 5, max: 12, trunk: "0", mobile: ["4", "50"] },
  PT: { dial: "351", min: 9, max: 9, trunk: "", mobile: ["9"], landline: ["2"] },
  PL: { dial: "48", min: 9, max: 9, trunk: "" },
  GR: { dial: "30", min: 10, max: 10, trunk: "", mobile: ["69"], landline: ["2"] },
  CZ: { dial: "420", min: 9, max: 9, trunk: "", mobile: ["6", "7"] },
  RO: { dial: "40", min: 9, max: 9, trunk: "0", mobile: ["7"] },
  HU: { dial: "36", min: 8, max: 9, trunk: "06" },
  IN: { dial: "91", min: 10, max: 10, trunk: "0", mobile: ["6", "7", "8", "9"] },
  SG: { dial: "65", min: 8, max: 8, trunk: "", mobile: ["8", "9"], landline: ["6"] },
  HK: { dial: "852", min: 8, max: 8, trunk: "", mobile: ["5", "6", "9"], landline: ["2", "3"] },
  JP: { dial: "81", min: 9, max: 10, trunk: "0", mobile: ["70", "80", "90"] },
  CN: { dial: "86", min: 10, max: 11, trunk: "0", mobile: ["13", "14", "15", "16", "17", "18", "19"] },
  KR: { dial: "82", min: 8, max: 10, trunk: "0", mobile: ["10"] },
  TW: { dial: "886", min: 8, max: 9, trunk: "0", mobile: ["9"] },
  MX: { dial: "52", min: 10, max: 10, trunk: "" },
  BR: { dial: "55", min: 10, max: 11, trunk: "0" },
  AR: { dial: "54", min: 10, max: 11, trunk: "0" },
  CL: { dial: "56", min: 9, max: 9, trunk: "", mobile: ["9"] },
  CO: { dial: "57", min: 10, max: 10, trunk: "", mobile: ["3"] },
  PE: { dial: "51", min: 8, max: 9, trunk: "0", mobile: ["9"] },
  ZA: { dial: "27", min: 9, max: 9, trunk: "0", mobile: ["6", "7", "8"], landline: ["1", "2", "3", "4", "5"] },
  AE: { dial: "971", min: 8, max: 9, trunk: "0", mobile: ["5"] },
  IL: { dial: "972", min: 8, max: 9, trunk: "0", mobile: ["5"] },
  SA: { dial: "966", min: 8, max: 9, trunk: "0", mobile: ["5"] },
  PH: { dial: "63", min: 8, max: 10, trunk: "0", mobile: ["9"] },
  MY: { dial: "60", min: 8, max: 10, trunk: "0", mobile: ["1"] },
  TH: { dial: "66", min: 8, max: 9, trunk: "0", mobile: ["6", "8", "9"] },
  ID: { dial: "62", min: 8, max: 12, trunk: "0", mobile: ["8"] },
  VN: { dial: "84", min: 9, max: 10, trunk: "0" },
  PK: { dial: "92", min: 9, max: 10, trunk: "0", mobile: ["3"] },
  NG: { dial: "234", min: 8, max: 10, trunk: "0" },
  KE: { dial: "254", min: 9, max: 9, trunk: "0", mobile: ["7", "1"] },
  EG: { dial: "20", min: 9, max: 10, trunk: "0", mobile: ["1"] },
  TR: { dial: "90", min: 10, max: 10, trunk: "0", mobile: ["5"] },
  RU: { dial: "7", min: 10, max: 10, trunk: "8", mobile: ["9"] },
  UA: { dial: "380", min: 9, max: 9, trunk: "0" },
};

// Dialling codes to countries for codes outside DIAL_PLANS (or shared with
// territories); +1 is split by area code (nanpCountry).
const EXTRA_DIAL: [string, string][] = [
  ["262", "RE"], ["298", "FO"], ["299", "GL"], ["350", "GI"], ["352", "LU"], ["354", "IS"], ["356", "MT"], ["357", "CY"],
  ["359", "BG"], ["370", "LT"], ["371", "LV"], ["372", "EE"], ["385", "HR"], ["386", "SI"], ["421", "SK"], ["423", "LI"],
  ["590", "GP"], ["594", "GF"], ["596", "MQ"], ["974", "QA"], ["880", "BD"], ["94", "LK"],
];

/** Dialling code -> country, longest codes first. */
export const DIAL_COUNTRY: readonly [string, string][] = (() => {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const [cc, p] of Object.entries(DIAL_PLANS)) if (p.dial !== "1" && !seen.has(p.dial)) (seen.add(p.dial), out.push([p.dial, cc]));
  for (const [d, cc] of EXTRA_DIAL) if (!seen.has(d)) (seen.add(d), out.push([d, cc]));
  return out.sort((a, b) => b[0].length - a[0].length);
})();

/** Canadian area codes (CRTC). */
export const CA_AREA_CODES: ReadonlySet<string> = new Set(
  ("204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 387 403 416 418 428 431 437 438 450 460 468 474 506 514 519 548 579 " +
    "581 584 587 600 604 613 622 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942").split(" "),
);
/** Area codes of the other +1 countries and territories. */
export const NANP_OTHER: Readonly<Record<string, string>> = {
  "242": "BS", "246": "BB", "264": "AI", "268": "AG", "284": "VG", "340": "VI", "345": "KY", "441": "BM", "473": "GD", "649": "TC",
  "658": "JM", "664": "MS", "670": "MP", "671": "GU", "684": "AS", "721": "SX", "758": "LC", "767": "DM", "784": "VC", "787": "PR",
  "809": "DO", "829": "DO", "849": "DO", "868": "TT", "869": "KN", "876": "JM", "939": "PR",
};

/** The country of a +1 number from its area code: Canada, a Caribbean or Pacific territory, else the US. */
export function nanpCountry(area: string): string | null {
  if (!/^[2-9]\d\d$/.test(area)) return null;
  if (CA_AREA_CODES.has(area)) return "CA";
  return NANP_OTHER[area] ?? "US";
}

/** The country a "+..." number belongs to, from its dialling code (and area code for +1). */
export function phoneCountry(phone: string | null | undefined): string | null {
  if (!phone?.startsWith("+")) return null;
  const d = phone.slice(1);
  if (d.startsWith("1")) return d.length >= 4 ? nanpCountry(d.slice(1, 4)) : null;
  return DIAL_COUNTRY.find(([code]) => d.startsWith(code))?.[1] ?? null;
}

export type PhoneType = "mobile" | "landline";

/**
 * What the first five digits of a "+..." number say: its country, how long the
 * whole number may be (digits, with the dialling code) and whether it is a
 * mobile or a landline. The DuckDB import keeps this as a table of every
 * five-digit start, so both read numbers the same way.
 */
export function phonePrefixInfo(digits5: string): { country: string | null; dialLength: number; minDigits: number; maxDigits: number; type: PhoneType | null } {
  const cc = phoneCountry(`+${digits5}`);
  const plan = cc ? DIAL_PLANS[cc] : undefined;
  const dial = digits5.startsWith("1") ? "1" : (DIAL_COUNTRY.find(([code]) => digits5.startsWith(code))?.[0] ?? "");
  if (!plan || plan.dial !== dial) return { country: cc, dialLength: dial.length, minDigits: 6, maxDigits: 15, type: null };
  const rest = digits5.slice(dial.length);
  const type: PhoneType | null = plan.mobile?.some((m) => rest.startsWith(m))
    ? "mobile"
    : plan.landline?.some((m) => rest.startsWith(m))
      ? "landline"
      : null;
  return { country: cc, dialLength: dial.length, minDigits: dial.length + plan.min, maxDigits: dial.length + plan.max, type };
}

/** Digits that are a sequence or one repeated digit: 0000000, 1234567890, 987654321. */
export function isFakeDigits(national: string): boolean {
  if (national.length < 4) return true;
  if ([...national].every((c) => c === national[0])) return true;
  return /^(0123456|1234567|2345678|9876543|8765432)/.test(national) || /(0123456789|1234567890|9876543210)$/.test(national);
}

/** A US or Canadian number that can't be real: area or exchange starting 0 or 1, area 555, N11 codes, or 555-0100 to 555-0199 (kept for films). */
export function isFakeNanp(ten: string): boolean {
  if (!/^\d{10}$/.test(ten)) return true;
  const area = ten.slice(0, 3);
  const exch = ten.slice(3, 6);
  if (/^[01]/.test(area) || /^[01]/.test(exch)) return true;
  if (area === "555" || /^[2-9]11$/.test(area) || /^[2-9]11$/.test(exch)) return true;
  if (exch === "555" && /^01\d\d$/.test(ten.slice(6))) return true;
  return false;
}

export type CleanPhone = {
  phone: string | null;
  type: PhoneType | null;
  /** Its country, from the dialling code. */
  country: string | null;
  /** The country code was added from the row's country. */
  added: boolean;
  /** Dropped as fake, or too short or long for its country. */
  rejected: "fake" | "length" | null;
};

/**
 * A phone column's value as "+<digits>" when its country is known (from the
 * number, or from `hint`, the row's country), else digits as written.
 * "(512) 555-0100 ext 12" with US -> +15125550100; "020 7946 0958" with GB
 * -> +442079460958; "0412 345 678" with AU -> +61412345678 (mobile).
 */
export function cleanPhone(raw: string | null | undefined, hint: string | null): CleanPhone {
  const none: CleanPhone = { phone: null, type: null, country: null, added: false, rejected: null };
  if (!raw) return none;
  const t = raw.trim().replace(/\s*(?:ext\.?|x|#)\s*\d+$/i, "");
  let plus = t.startsWith("+");
  let d = t.replace(/\D/g, "");
  if (!plus && d.startsWith("00")) {
    plus = true;
    d = d.slice(2);
  }
  let added = false;
  const plan = hint ? DIAL_PLANS[hint] : undefined;
  if (!plus && (hint === "US" || hint === "CA")) {
    if (d.startsWith("011") && d.length > 10) {
      plus = true;
      d = d.slice(3);
    } else if (d.length === 10) {
      plus = true;
      added = true;
      d = `1${d}`;
    } else if (d.length === 11 && d.startsWith("1")) plus = true;
  } else if (!plus && plan) {
    const n = d.length;
    if (plan.trunk && d.startsWith(plan.dial) && n - plan.dial.length >= plan.min && n - plan.dial.length <= plan.max) {
      plus = true;
    } else if (plan.trunk && d.startsWith(plan.trunk) && !d.startsWith("00") && n - plan.trunk.length >= plan.min && n - plan.trunk.length <= plan.max) {
      plus = true;
      added = true;
      d = plan.dial + d.slice(plan.trunk.length);
    } else if (!plan.trunk && n >= plan.min && n <= plan.max) {
      plus = true;
      added = true;
      d = plan.dial + d;
    }
  }
  if (d.length < 6 || d.length > 15) return { ...none, rejected: d.length ? "length" : null };
  if (!plus) return isFakeDigits(d) ? { ...none, rejected: "fake" } : { ...none, phone: d };
  const info = phonePrefixInfo(d.slice(0, 5));
  if (d.length < info.minDigits || d.length > info.maxDigits) return { ...none, rejected: "length" };
  const national = d.slice(info.dialLength);
  if (isFakeDigits(national) || (d.startsWith("1") && isFakeNanp(national))) return { ...none, rejected: "fake" };
  return { phone: `+${d}`, type: info.type, country: info.country, added, rejected: null };
}
