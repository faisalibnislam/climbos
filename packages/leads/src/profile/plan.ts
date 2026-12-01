// The Strategist's brief and the Growth plan read the same business profile
// as the suggestions (packages/plan BusinessProfile): v2 first, the first
// profile's free text where v2 is empty. Built only from what the team typed or
// accepted. Safe in the browser.

import { EMPLOYEE_BANDS } from "../clean/sizes";
import { cleanProfile } from "./types";

export type PlanProfileRow = { profile?: unknown; offerings?: string | null; customers?: string | null; locations?: string[] | null };
export type PlanProfileFields = { offerings: string | null; customers: string | null; locations: string[] };

/**
 * offerings: the one-line description (else "What you sell");
 * customers: who buys in a sentence ("Logistics, freight forwarders; 51–500 staff; Operations Director",
 *   else "Who buys from you"); locations: countries, regions and markets (else "Where you sell").
 */
export function planProfileFields(row: PlanProfileRow | null | undefined): PlanProfileFields {
  const p = cleanProfile(row?.profile ?? {});
  const icp = p.icp;
  const bands = EMPLOYEE_BANDS.filter((b) => icp.sizes.includes(b.id));
  const sizes = bands.length ? `${bands[0]!.min}–${bands.at(-1)!.max === null ? `${bands.at(-1)!.min}+` : bands.at(-1)!.max} staff` : "";
  const parts = [icp.industries.slice(0, 6).join(", "), sizes, icp.roles.slice(0, 3).map((r) => r.title).filter(Boolean).join(", ")].filter(Boolean);
  const places = [...new Set([...icp.countries, ...icp.regions, ...p.markets])];
  return {
    offerings: p.oneLiner || row?.offerings || null,
    customers: parts.length ? parts.join("; ") : (row?.customers ?? null),
    locations: places.length ? places.slice(0, 20) : (row?.locations ?? []),
  };
}
