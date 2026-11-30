// Which found businesses are probably not prospects: a branch of a big chain
// (decisions are made at head office, not at the branch) or a public body (a
// post office, a council, a government department). They stay in the results,
// since some customers do sell to franchisees, but rank last, carry a plain
// tag, and are left out of Make it happen shortlists.
//
// Signals, strongest first:
// - map data: OpenStreetMap's brand / brand:wikidata / operator tags (from the
//   Name Suggestion Index) and government tags; Overture's brand field;
// - a .gov / .mil website;
// - clear public-body names ("United States Postal Service", "City of …");
// - the same name three or more times in one set of results.

import type { Company, ProspectFlag } from "./types";

/** OSM amenities and offices that are public services, not businesses. */
const PUBLIC_AMENITY = new Set([
  "post_office",
  "townhall",
  "courthouse",
  "police",
  "fire_station",
  "library",
  "prison",
  "public_building",
  "social_facility",
]);
/** Overture categories that are public bodies. */
const PUBLIC_CATEGORY =
  /(^|_)(government|post_office|public_service|town_hall|city_hall|courthouse|police|fire_department|embassy|public_library|military)(_|$)/i;

const PUBLIC_NAME =
  /\b(united states postal service|u\.?s\.? postal service|usps|post office|postal service|royal mail|canada post|department of|dept\.? of|ministry of|county (of|clerk|court|sheriff|health)|city of|town of|state of|village of|borough of|municipal(ity)?|federal (bureau|agency|reserve)|police (department|station)|sheriff'?s? office|fire (department|station|rescue)|courthouse|city hall|town hall|public library|school district|social security|internal revenue service|veterans affairs|dmv|department of motor vehicles)\b/i;

const PUBLIC_DOMAIN =
  /(^|\.)(gov|mil)(\.[a-z]{2})?$|\.k12\.[a-z]{2}\.us$|(^|\.)(usps\.com|usps\.gov)$/i;

const brandName = (v: string | null | undefined): string | null => {
  const s = v?.trim();
  return s && s.length <= 120 ? s : null;
};

/** A public-body flag from what every source has: name, website and category. */
export function publicFlag(
  name: string,
  domain: string | null,
  category: string | null,
): ProspectFlag | null {
  if (domain && PUBLIC_DOMAIN.test(domain))
    return { kind: "public", reason: `A public body (${domain})` };
  if (PUBLIC_NAME.test(name))
    return { kind: "public", reason: "A public body, not a business" };
  if (category && PUBLIC_CATEGORY.test(category.replace(/^[a-z]+=/, "")))
    return { kind: "public", reason: "A public service, not a business" };
  return null;
}

/** OpenStreetMap: brand and operator tags mark a chain's branch; government tags a public body. */
export function flagFromOsmTags(
  tags: Record<string, string>,
  name: string,
  domain: string | null,
): ProspectFlag | null {
  if (
    tags.office === "government" ||
    tags.government ||
    tags["operator:type"] === "government" ||
    tags["operator:type"] === "public" ||
    (tags.amenity && PUBLIC_AMENITY.has(tags.amenity))
  ) {
    return { kind: "public", reason: "A public body, not a business" };
  }
  const pub = publicFlag(name, domain, null);
  if (pub) return pub;
  const brand =
    brandName(tags.brand) ??
    (tags["brand:wikidata"] ? (brandName(tags.operator) ?? name) : null);
  if (brand) return { kind: "chain", reason: `A branch of ${brand}` };
  if (
    tags["operator:wikidata"] &&
    brandName(tags.operator) &&
    brandName(tags.operator)!.toLowerCase() !== name.toLowerCase()
  ) {
    return { kind: "chain", reason: `Run by ${brandName(tags.operator)}` };
  }
  return null;
}

/** Overture: the brand field (from the Name Suggestion Index and partners) marks a chain's branch. */
export function flagFromOverture(
  row: {
    brand?: string | null;
    brand_wikidata?: string | null;
    category: string | null;
  },
  name: string,
  domain: string | null,
): ProspectFlag | null {
  const pub = publicFlag(name, domain, row.category);
  if (pub) return pub;
  const brand = brandName(row.brand) ?? (row.brand_wikidata ? name : null);
  return brand ? { kind: "chain", reason: `A branch of ${brand}` } : null;
}

const nameKey = (n: string) =>
  n
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(
      /\b(inc|llc|ltd|co|corp|corporation|company|store|branch|location)\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();

/** Minimum copies of one name in a set of results to call it a chain. */
export const CHAIN_REPEAT = 3;

/**
 * Adds flags every source can earn (public names, .gov sites, a name seen
 * CHAIN_REPEAT or more times) to records that have none yet. Returns new objects.
 */
export function flagProspects(companies: readonly Company[]): Company[] {
  const counts = new Map<string, number>();
  for (const c of companies) {
    const k = nameKey(c.name);
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return companies.map((c) => {
    if (c.prospectFlag) return c;
    const pub = publicFlag(c.name, c.domain, c.category);
    if (pub) return { ...c, prospectFlag: pub };
    const n = counts.get(nameKey(c.name)) ?? 0;
    if (n >= CHAIN_REPEAT)
      return {
        ...c,
        prospectFlag: {
          kind: "chain",
          reason: `${n} locations in these results: probably a chain`,
        },
      };
    return c;
  });
}

/** True when a found business is a good prospect to shortlist (no chain or public-body flag). */
export const isLikelyProspect = (c: Pick<Company, "prospectFlag">): boolean =>
  !c.prospectFlag;
