// schema.org LocalBusiness structured data (JSON-LD) from the business's own
// details, a validator for it, and the helpers that turn what the owner typed
// (an address line, "Mon-Fri 9am-5pm") into schema.org's shapes.

export const BUSINESS_TYPES = [
  "LocalBusiness", "ProfessionalService", "Dentist", "MedicalBusiness", "Physician", "LegalService", "Attorney", "AccountingService",
  "FinancialService", "InsuranceAgency", "RealEstateAgent", "HomeAndConstructionBusiness", "Plumber", "Electrician", "HVACBusiness",
  "RoofingContractor", "GeneralContractor", "HousePainter", "Locksmith", "MovingCompany", "AutoRepair", "HairSalon", "BeautySalon",
  "DaySpa", "HealthClub", "Restaurant", "CafeOrCoffeeShop", "Bakery", "Store", "ChildCare", "AnimalShelter", "VeterinaryCare",
  "TravelAgency", "EmploymentAgency", "Florist", "Photographer",
] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/** A readable label for the owner: "HomeAndConstructionBusiness" -> "Home and construction business". */
export function typeLabel(t: string): string {
  if (t === "HVACBusiness") return "Heating and air conditioning";
  const s = t.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A schema.org type guessed from what the business sells. The owner confirms it. */
export function guessBusinessType(text: string | null | undefined): BusinessType {
  const t = (text ?? "").toLowerCase();
  const rules: [RegExp, BusinessType][] = [
    [/dentist|dental|orthodont/, "Dentist"], [/vet\b|veterinar/, "VeterinaryCare"], [/doctor|clinic|physio|medical|gp\b/, "MedicalBusiness"],
    [/lawyer|solicitor|attorney|law firm|legal/, "LegalService"], [/account|bookkeep|tax/, "AccountingService"], [/insurance/, "InsuranceAgency"],
    [/estate agent|realtor|real estate/, "RealEstateAgent"], [/plumb/, "Plumber"], [/electric/, "Electrician"], [/hvac|heating|boiler|air con/, "HVACBusiness"],
    [/roof/, "RoofingContractor"], [/builder|construction|renovat|remodel/, "GeneralContractor"], [/paint/, "HousePainter"], [/locksmith/, "Locksmith"],
    [/removal|moving/, "MovingCompany"], [/garage|mechanic|car repair|auto/, "AutoRepair"], [/hair|barber/, "HairSalon"], [/beauty|nail|lash/, "BeautySalon"],
    [/spa\b|massage/, "DaySpa"], [/gym|fitness|yoga|pilates/, "HealthClub"], [/restaurant|bistro|takeaway/, "Restaurant"], [/cafe|coffee/, "CafeOrCoffeeShop"],
    [/bakery|cake/, "Bakery"], [/nursery|childcare|daycare/, "ChildCare"], [/florist|flower/, "Florist"], [/photograph/, "Photographer"], [/travel/, "TravelAgency"],
    [/recruit|staffing/, "EmploymentAgency"], [/shop|store|retail/, "Store"], [/agency|consult|marketing|design|studio/, "ProfessionalService"],
  ];
  return rules.find(([re]) => re.test(t))?.[1] ?? "LocalBusiness";
}

export type AddressParts = { streetAddress: string; addressLocality: string; addressRegion: string; postalCode: string; addressCountry: string };

const US_STATE = /^[A-Z]{2}$/;
const POSTCODE = /\b(\d{5}(?:-\d{4})?|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|[A-Z]\d[A-Z]\s?\d[A-Z]\d|\d{4})\b/i;

/** "1 Congress Ave, Austin, TX 78701" -> parts. A guess the owner confirms; nothing is invented. */
export function parseAddress(line: string | null | undefined): AddressParts {
  const parts = (line ?? "").split(/,|\n/).map((s) => s.trim()).filter(Boolean);
  const out: AddressParts = { streetAddress: "", addressLocality: "", addressRegion: "", postalCode: "", addressCountry: "" };
  if (!parts.length) return out;
  out.streetAddress = parts.shift()!;
  const last = parts[parts.length - 1];
  if (last && /^(usa|us|united states|uk|united kingdom|gb|canada|ca|australia|au|ireland|ie)$/i.test(last)) {
    out.addressCountry = countryCode(parts.pop()!);
  }
  const rest = parts.join(", ");
  const pc = POSTCODE.exec(rest);
  if (pc) out.postalCode = pc[1]!.toUpperCase();
  const withoutPc = (pc ? rest.replace(pc[0], "") : rest).split(",").map((s) => s.trim()).filter(Boolean);
  if (withoutPc.length >= 2) {
    out.addressLocality = withoutPc[0]!;
    out.addressRegion = withoutPc.slice(1).join(", ");
  } else if (withoutPc.length === 1) {
    const words = withoutPc[0]!.split(/\s+/);
    if (words.length > 1 && US_STATE.test(words[words.length - 1]!)) {
      out.addressRegion = words.pop()!;
      out.addressLocality = words.join(" ");
    } else out.addressLocality = withoutPc[0]!;
  }
  if (!out.addressCountry && US_STATE.test(out.addressRegion) && /^\d{5}/.test(out.postalCode)) out.addressCountry = "US";
  if (!out.addressCountry && /^[A-Z]{1,2}\d/i.test(out.postalCode)) out.addressCountry = "GB";
  return out;
}

function countryCode(s: string): string {
  const t = s.toLowerCase();
  if (/^(usa|us|united states)$/.test(t)) return "US";
  if (/^(uk|united kingdom|gb)$/.test(t)) return "GB";
  if (/^(canada|ca)$/.test(t)) return "CA";
  if (/^(australia|au)$/.test(t)) return "AU";
  if (/^(ireland|ie)$/.test(t)) return "IE";
  return s.toUpperCase().slice(0, 2);
}

const DAYS: Record<string, string> = { mon: "Mo", tue: "Tu", wed: "We", thu: "Th", fri: "Fr", sat: "Sa", sun: "Su", mo: "Mo", tu: "Tu", we: "We", th: "Th", fr: "Fr", sa: "Sa", su: "Su" };

function time(s: string): string | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(s.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? "0");
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 24 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/**
 * Opening hours in schema.org's short form ("Mo-Fr 09:00-17:00"), from what
 * the owner typed: one rule per line or semicolon, e.g. "Mon-Fri 9am-5pm;
 * Sat 10:00-14:00". Rules it can't read are returned separately.
 */
export function openingHours(text: string | null | undefined): { hours: string[]; unread: string[] } {
  const hours: string[] = [];
  const unread: string[] = [];
  for (const raw of (text ?? "").split(/[;\n]/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z]{2,9}(?:\s*[-–]\s*[a-z]{2,9})?(?:\s*,\s*[a-z]{2,9})*)\s+(.+?)\s*[-–]\s*(.+)$/i.exec(raw.replace(/\bto\b/gi, "-"));
    const days = m?.[1]?.split(",").map((d) =>
      d
        .split(/[-–]/)
        .map((x) => DAYS[x.trim().toLowerCase().slice(0, 3)] ?? DAYS[x.trim().toLowerCase().slice(0, 2)] ?? null)
    );
    const from = m ? time(m[2]!) : null;
    const to = m ? time(m[3]!) : null;
    if (!days || days.some((d) => d.some((x) => !x)) || !from || !to) {
      unread.push(raw.slice(0, 80));
      continue;
    }
    hours.push(`${days.map((d) => d.join("-")).join(",")} ${from}-${to}`);
  }
  return { hours, unread };
}

export type LocalBusinessInput = {
  type: string;
  name: string;
  url: string | null;
  phone: string | null;
  email: string | null;
  address: AddressParts;
  hours: string[];
  areaServed: string[];
  priceRange?: string | null;
};

/** The JSON-LD object. Empty fields are left out rather than sent blank. */
export function localBusinessJsonLd(i: LocalBusinessInput): Record<string, unknown> {
  const address = Object.fromEntries(Object.entries(i.address).filter(([, v]) => v && v.trim()).map(([k, v]) => [k, v.trim()]));
  return {
    "@context": "https://schema.org",
    "@type": i.type,
    name: i.name.trim(),
    ...(i.url ? { url: i.url, "@id": `${i.url.replace(/#.*$/, "").replace(/\/?$/, "/")}#business` } : {}),
    ...(i.phone ? { telephone: i.phone.trim() } : {}),
    ...(i.email ? { email: i.email.trim() } : {}),
    ...(Object.keys(address).length ? { address: { "@type": "PostalAddress", ...address } } : {}),
    ...(i.hours.length ? { openingHours: i.hours } : {}),
    ...(i.areaServed.length ? { areaServed: i.areaServed.map((a) => ({ "@type": "Place", name: a })) } : {}),
    ...(i.priceRange ? { priceRange: i.priceRange } : {}),
  };
}

const HOURS_RE = /^(Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?(,(Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?)* ([01]\d|2[0-4]):[0-5]\d-([01]\d|2[0-4]):[0-5]\d$/;

/**
 * Checks a LocalBusiness JSON-LD object against what Google's rich results
 * need: a schema.org context and business type, a name, a postal address with
 * street and town, and well-formed optional fields. Returns the problems.
 */
export function validateLocalBusiness(obj: unknown): string[] {
  const problems: string[] = [];
  const o = (obj ?? {}) as Record<string, unknown>;
  if (o["@context"] !== "https://schema.org") problems.push("@context must be https://schema.org");
  if (typeof o["@type"] !== "string" || !(BUSINESS_TYPES as readonly string[]).includes(o["@type"])) problems.push("@type must be a LocalBusiness type");
  if (typeof o.name !== "string" || !o.name.trim()) problems.push("name is required");
  const a = o.address as Record<string, unknown> | undefined;
  if (!a || a["@type"] !== "PostalAddress") problems.push("address must be a PostalAddress");
  else {
    if (typeof a.streetAddress !== "string" || !a.streetAddress) problems.push("address.streetAddress is required");
    if (typeof a.addressLocality !== "string" || !a.addressLocality) problems.push("address.addressLocality is required");
    if (a.addressCountry !== undefined && !/^[A-Z]{2}$/.test(String(a.addressCountry))) problems.push("address.addressCountry must be a two-letter code");
  }
  if (o.telephone !== undefined && !/^\+?[\d\s().-]{7,20}$/.test(String(o.telephone))) problems.push("telephone doesn't look like a phone number");
  if (o.email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(o.email))) problems.push("email doesn't look like an email address");
  if (o.url !== undefined) {
    try {
      if (!/^https?:$/.test(new URL(String(o.url)).protocol)) problems.push("url must be http(s)");
    } catch {
      problems.push("url must be a full address");
    }
  }
  if (o.openingHours !== undefined && (!Array.isArray(o.openingHours) || o.openingHours.some((h) => !HOURS_RE.test(String(h))))) problems.push("openingHours must look like 'Mo-Fr 09:00-17:00'");
  for (const [k, v] of Object.entries(o)) if (v === "" || v === null || v === undefined) problems.push(`${k} is empty`);
  return problems;
}

/** The <script> tag to paste into the page's <head>. "<" is escaped so the data can never close the tag. */
export function jsonLdScript(obj: Record<string, unknown>): string {
  return `<script type="application/ld+json">\n${JSON.stringify(obj, null, 2).replace(/</g, "\\u003c")}\n</script>`;
}
