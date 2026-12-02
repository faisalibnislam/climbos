// Which block leads the Overview (owner decision 2026-12-02, UX audit): for a team that sells to
// businesses, the leads to act on (hot companies and opportunities, ranked from the business
// profile) come first; local businesses and shops keep the website check first.

type Profile = { business_model?: string | null; profile?: unknown } | null | undefined;

const LEADS_MODELS = new Set(["b2b", "saas", "agency", "manufacturer", "wholesale", "public_sector"]);
const SITE_MODELS = new Set(["ecommerce", "local_services", "b2c"]);

/** True when the Overview should open with leads rather than the website check. */
export function leadsFirst(p: Profile): boolean {
  const model = p?.business_model ?? null;
  if (model && SITE_MODELS.has(model)) return false;
  if (model && LEADS_MODELS.has(model)) return true;
  // "Something else" or not set: who buys, from the business profile (icp.models).
  const models = ((p?.profile as { icp?: { models?: unknown } } | null)?.icp?.models ?? []) as unknown[];
  const list = models.filter((m): m is string => typeof m === "string");
  if (!list.length) return false;
  return list.some((m) => LEADS_MODELS.has(m)) && !list.some((m) => SITE_MODELS.has(m));
}
