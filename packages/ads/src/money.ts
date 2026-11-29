// Money is always whole minor units (cents, pence) of one ISO 4217 currency.
// Meta takes budgets in minor units of the ad account's currency; Google Ads
// takes "micros" of the major unit (1 USD = 1,000,000 micros).

/** Decimal places per currency. Anything not listed is treated as 2. */
const EXPONENT: Record<string, number> = {
  JPY: 0,
  KRW: 0,
  VND: 0,
  CLP: 0,
  ISK: 0,
  BHD: 3,
  KWD: 3,
  JOD: 3,
  OMR: 3,
  TND: 3,
};

/** The currencies climbOS lets you run ads in (US, UK, Canada, Australia first). Keep in step with the ads migration. */
export const AD_CURRENCIES = ["USD", "GBP", "EUR", "CAD", "AUD", "NZD"] as const;
export type AdCurrency = (typeof AD_CURRENCIES)[number];

export const isAdCurrency = (c: string): c is AdCurrency => (AD_CURRENCIES as readonly string[]).includes(c);

export function currencyExponent(currency: string): number {
  return EXPONENT[currency.toUpperCase()] ?? 2;
}

/** Minor units to Google Ads micros. */
export function minorToMicros(minor: number, currency: string): number {
  if (!Number.isSafeInteger(minor)) throw new RangeError("Amount must be a whole number of minor units.");
  return minor * 10 ** (6 - currencyExponent(currency));
}

/** Google Ads micros to minor units, rounded to the nearest minor unit. */
export function microsToMinor(micros: number, currency: string): number {
  return Math.round(micros / 10 ** (6 - currencyExponent(currency)));
}

/** A major-unit amount ("12.34", as Meta reports spend) to minor units. */
export function majorToMinor(major: number | string, currency: string): number {
  const n = typeof major === "string" ? Number(major) : major;
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10 ** currencyExponent(currency));
}

export function minorToMajor(minor: number, currency: string): number {
  return minor / 10 ** currencyExponent(currency);
}

/** "£12.34" style text for people. */
export function formatMoney(minor: number, currency: string, locale = "en-GB"): string {
  const digits = currencyExponent(currency);
  return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(
    minorToMajor(minor, currency),
  );
}

/** Parses what a person typed ("12", "12.5", "1,200.00") into minor units, or null. */
export function parseMoney(text: string, currency: string): number | null {
  const t = text.replace(/[\s,£$€]/g, "");
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const digits = currencyExponent(currency);
  const [whole, frac = ""] = t.split(".");
  if (frac.length > digits) return null;
  const minor = Number(whole) * 10 ** digits + Number(frac.padEnd(digits, "0") || 0);
  return Number.isSafeInteger(minor) ? minor : null;
}
