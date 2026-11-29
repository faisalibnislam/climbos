// UTM tags for ad landing pages, so visits and sales can be joined back to
// the campaign that brought them.

export type Utm = {
  source: string;
  medium: string;
  campaign: string;
  content?: string;
  term?: string;
};

/** Lowercase, hyphenated, ASCII-only; what most analytics tools group best. */
export function utmSlug(text: string, max = 100): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9{}_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max);
}

/** The defaults climbOS uses for each platform. */
export function defaultUtm(platform: "meta" | "google", campaignName: string): Utm {
  return platform === "meta"
    ? { source: "facebook", medium: "paid_social", campaign: utmSlug(campaignName) }
    : { source: "google", medium: "cpc", campaign: utmSlug(campaignName) };
}

/** Just the query string (no "?"), for Meta's url_tags or Google's final_url_suffix. */
export function utmQuery(utm: Utm): string {
  const p = new URLSearchParams();
  p.set("utm_source", utmSlug(utm.source));
  p.set("utm_medium", utmSlug(utm.medium));
  p.set("utm_campaign", utmSlug(utm.campaign));
  if (utm.content) p.set("utm_content", utmSlug(utm.content));
  if (utm.term) p.set("utm_term", utmSlug(utm.term));
  return p.toString();
}

/**
 * Adds UTM tags to an https landing page, replacing any utm_* already there
 * and keeping everything else (including the #fragment).
 */
export function buildUtmUrl(url: string, utm: Utm): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("That isn't a full web address.");
  }
  if (u.protocol !== "https:") throw new Error("Landing pages must start with https://.");
  for (const k of [...u.searchParams.keys()]) if (k.startsWith("utm_")) u.searchParams.delete(k);
  for (const [k, v] of new URLSearchParams(utmQuery(utm))) u.searchParams.set(k, v);
  return u.toString();
}
