// Amounts of money as whole numbers of the currency's smallest unit. Keep in step with digits() in apps/cloud/convex/invoices.ts.
const NONE = new Set("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ")), THREE = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
export const digits = (currency: string) => (NONE.has(currency) ? 0 : THREE.has(currency) ? 3 : 2);
/** 1250 in USD is "$12.50". Whole amounts lose their cents when `short`. */
export function written(n: number, currency: string, short = false) {
  const d = digits(currency), whole = short && n % 10 ** d === 0;
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: whole ? 0 : d, maximumFractionDigits: whole ? 0 : d }).format(n / 10 ** d); } catch { return `${(n / 10 ** d).toFixed(d)} ${currency}`; }
}
/** "1,250.5" in USD is 125050. Null when it isn't an amount, or has more decimals than the currency. */
export function parsed(text: string, currency: string): number | null {
  const t = text.replace(/[\s,]/g, ""), d = digits(currency), m = /^(-?)(\d{1,12})(?:\.(\d*))?$/.exec(t);
  if (!m || (m[3]?.length ?? 0) > d) return null;
  return (m[1] ? -1 : 1) * Number(m[2] + (m[3] ?? "").padEnd(d, "0"));
}
