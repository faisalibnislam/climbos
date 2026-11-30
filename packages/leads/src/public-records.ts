// Shared helpers for Find's public-record sources (the US NPI registry and
// city business licence data): tidy names, keep business records only.

const KEEP_UPPER = new Set([
  "LLC", "PLLC", "LLP", "LP", "PA", "PC", "PSC", "APC", "DDS", "DMD", "MD", "USA", "BBQ", "II", "III", "IV",
  "NYC", "DFW", "HVAC", "CVS", "YMCA", "KFC", "NE", "NW", "SE", "SW",
]);

/** "360 DENTAL CARE P.A." -> "360 Dental Care P.A."; mixed-case names are kept as they are. */
export function tidyName(raw: string): string {
  const name = raw.replace(/\s+/g, " ").trim();
  if (/[a-z]/.test(name)) return name;
  return name
    .toLowerCase()
    .replace(/[a-z0-9][a-z0-9'’]*/g, (w) => {
      const up = w.toUpperCase();
      if (KEEP_UPPER.has(up)) return up;
      return w[0]!.toUpperCase() + w.slice(1);
    })
    .replace(/\b([A-Za-z])\.([A-Za-z])\./g, (_m, a: string, b: string) => `${a.toUpperCase()}.${b.toUpperCase()}.`);
}

/** Words that mark a registered entity rather than a person's own name. */
const ENTITY_WORDS =
  /\b(l\.?l\.?c|inc|incorporated|corp|corporation|co|company|ltd|limited|l\.?l\.?p|l\.?p|p\.?l\.?l\.?c|p\.?c|p\.?a|group|holdings|partners|associates|enterprises?|services?|restaurant|cafe|bar|grill|kitchen|salon|studio|shop|store|market|clinic|center|centre|dental|medical|health|church|foundation|trust|club|academy|school|bakery|hotel|motel|auto|construction|contractors?|consulting|solutions|systems|management|properties|realty|design|media|labs?|works)\b/i;

/** True when a legal name looks like a business's, not a sole trader's own name. */
export function entityLike(name: string): boolean {
  return ENTITY_WORDS.test(name) || /\d/.test(name) || /&/.test(name);
}

/**
 * The name to show for a licensed business: its trading name when it has one,
 * else its legal name if that is an entity's. A sole trader's own name is never
 * used, so no personal names end up in the results.
 */
export function businessName(tradeName: string | null | undefined, legalName: string | null | undefined): string | null {
  const trade = (tradeName ?? "").trim();
  if (trade && trade.length >= 2) return tidyName(trade);
  const legal = (legalName ?? "").trim();
  if (legal && entityLike(legal)) return tidyName(legal);
  return null;
}

/** "512-327-3631" or "5123273631" -> "+1 512-327-3631"; anything that isn't a US number -> null. */
export function usPhone(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D+/g, "").replace(/^1(?=\d{10}$)/, "");
  if (d.length !== 10 || /^[01]/.test(d)) return null;
  return `+1 ${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
}

/**
 * Addresses that are someone's flat ("452 Oak St Apt 9"): a home-based
 * business there is a person's home address, so those records are skipped.
 */
export function residentialAddress(address: string | null | undefined): boolean {
  return /\b(apt|apartment)\b/i.test(address ?? "");
}

/** "78746-7759" or "787467759" -> "78746". */
export function zip5(raw: string | null | undefined): string | null {
  const m = (raw ?? "").match(/^\s*(\d{5})/);
  return m ? m[1]! : null;
}
