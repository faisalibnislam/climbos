/*
 * Copyright (c) 2026 Duke. MIT License (see packages/leads/LICENSE-leadgen).
 * Adapted from Dukotah/leadgen (MIT), https://github.com/Dukotah/leadgen
 * (the _US_STATES table in leadgen/sources.py).
 */

import type { SearchArea } from "./osm";

/** US state and DC names to their two-letter postal codes. */
export const US_STATES: Readonly<Record<string, string>> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT",
  delaware: "DE", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA",
  kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI",
  minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC",
  "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY", "district of columbia": "DC",
};

const CODES = new Set(Object.values(US_STATES));

/** "TX", "tx" or "Texas" -> "TX"; anything else -> null. */
export function usStateCode(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (v.length === 2 && CODES.has(v.toUpperCase())) return v.toUpperCase();
  return US_STATES[v.toLowerCase()] ?? null;
}

/** A US town or city and its state, as the NPI registry and city licence data look places up. */
export type UsLocality = { name: string; city: string; state: string };

/**
 * The US places a search covers: the place itself, or each of the largest
 * cities of a US state or of the whole country. Empty outside the US or when
 * the state isn't known.
 */
export function usLocalities(area: SearchArea): UsLocality[] {
  if (area.countryCode !== "US") return [];
  const out: UsLocality[] = [];
  for (const l of area.localities ?? []) {
    const state = usStateCode(l.region);
    if (!state || !l.name.trim()) continue;
    out.push({ name: l.name.trim(), city: (l.city ?? l.name).trim(), state });
  }
  return out;
}
