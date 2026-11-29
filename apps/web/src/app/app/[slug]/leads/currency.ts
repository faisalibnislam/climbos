import type { SupabaseClient } from "@supabase/supabase-js";

// The currency a workspace quotes deals in. There's no setting for it yet, so
// it comes from what the workspace already told us: a connected store's
// currency first, then the countries in the business profile, then GBP.

const COUNTRY_CURRENCY: [RegExp, string][] = [
  [/\b(uk|united kingdom|england|scotland|wales|northern ireland|great britain|gb)\b/i, "GBP"],
  [/\b(usa?|united states|america)\b/i, "USD"],
  [/\bcanada\b/i, "CAD"],
  [/\baustralia\b/i, "AUD"],
  [/\bnew zealand\b/i, "NZD"],
  [/\bireland\b/i, "EUR"],
  [/\b(germany|france|spain|italy|netherlands|belgium|portugal|austria|finland|greece|luxembourg|estonia|latvia|lithuania|slovakia|slovenia|malta|cyprus|croatia|europe|eu)\b/i, "EUR"],
  [/\bindia\b/i, "INR"],
  [/\b(uae|united arab emirates|dubai)\b/i, "AED"],
  [/\bsingapore\b/i, "SGD"],
  [/\bswitzerland\b/i, "CHF"],
  [/\bsweden\b/i, "SEK"],
  [/\bnorway\b/i, "NOK"],
  [/\bdenmark\b/i, "DKK"],
  [/\bsouth africa\b/i, "ZAR"],
  [/\bbangladesh\b/i, "BDT"],
];

export const DEFAULT_CURRENCY = "GBP";

/** A currency guessed from free-text locations such as "Leeds, UK". */
export function currencyFromLocations(locations: readonly string[] | null | undefined): string | null {
  for (const loc of locations ?? []) {
    for (const [re, cur] of COUNTRY_CURRENCY) if (re.test(loc)) return cur;
  }
  return null;
}

const valid = (c: unknown): c is string => typeof c === "string" && /^[A-Z]{3}$/.test(c);

export async function workspaceCurrency(supabase: SupabaseClient, workspaceId: string): Promise<string> {
  const [{ data: conns }, { data: profile }] = await Promise.all([
    supabase.from("connections").select("provider, settings").eq("workspace_id", workspaceId).in("provider", ["shopify", "woocommerce", "stripe"]).limit(5),
    supabase.from("business_profiles").select("locations").eq("workspace_id", workspaceId).maybeSingle(),
  ]);
  for (const c of conns ?? []) {
    const cur = (c.settings as { currency?: unknown } | null)?.currency;
    if (valid(cur)) return cur;
  }
  return currencyFromLocations(profile?.locations as string[] | null) ?? DEFAULT_CURRENCY;
}

/** "£", "$", "€"… for labels such as "Value (£)". */
export function currencySymbol(currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
  } catch {
    return currency;
  }
}
