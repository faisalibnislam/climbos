// Parsing for the CRM edit forms. Plain functions so they can be tested.

/** "website.com" -> "https://website.com"; empty stays null. */
export function cleanWebsite(v: string | null): string | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

export function domainOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** "£1,200.50" -> 120050 (minor units). Empty is 0; anything else unreadable is null. */
export function parseMoney(v: string): number | null {
  const raw = v.replace(/[\s,]/g, "");
  if (!raw) return 0;
  // A currency sign or code in front is fine ("£1200", "USD 90").
  const s = raw.replace(/^(\p{Sc}|[A-Za-z]{3})/u, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Math.round(Number(s) * 100);
  return Number.isSafeInteger(n) ? n : null;
}

/** A real YYYY-MM-DD day. */
export function validDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
