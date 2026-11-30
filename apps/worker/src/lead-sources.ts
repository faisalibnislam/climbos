// The map search behind lead_search: OpenStreetMap and Overture Maps Places
// asked in parallel for the same boxes (the place, or the largest cities of a
// country or state), then merged and de-duplicated. Web search, the US NPI
// registry (healthcare kinds in the US) and city licence data (configured US
// cities) join when they apply. One source failing or running out of time
// never fails the search; the others' answers are used.

import type { Bbox, Company, SearchArea } from "@climbos/leads";
import type { FoundBusinesses } from "./tasks/lead-search";

export type LeadSource = "openstreetmap" | "overture" | "web" | "npi" | "licence";

/** A public register asked only when it covers the search (a kind of business and a place). */
export type RegisterSource = {
  /** For the progress text, e.g. "the NPI registry". */
  label: string;
  applies: (category: string, area: SearchArea) => boolean;
  /** Businesses found, with one credit line per dataset that answered. */
  search: (
    category: string,
    area: SearchArea,
    limit: number,
  ) => Promise<{ companies: Company[]; attributions: string[] }>;
};

/** What the search is doing, for the progress bar. */
export type FindProgress = (update: {
  stage: string;
  detail?: string;
  percent?: number;
}) => void;

export type CombinedFindDeps = {
  /** Geocodes the place and picks the boxes (Nominatim, plus Overpass for a state's cities). */
  area: (input: { category: string; place: string }) => Promise<SearchArea>;
  osm: (
    category: string,
    area: SearchArea,
    limit: number,
  ) => Promise<Company[]>;
  /** Businesses per box; boxes it had no time for come back empty. Leave out to search OSM only. */
  overture?: (
    category: string,
    boxes: Bbox[],
    limit: number,
  ) => Promise<Company[][]>;
  /** Companies found by web search (needs the admin's search key); leave out to skip. */
  web?: (category: string, place: string, limit: number, workspaceId?: string | null) => Promise<Company[]>;
  /** US healthcare organisations from the NPI registry; leave out to skip. */
  npi?: RegisterSource;
  /** Recently licensed businesses from city open data; leave out to skip. */
  licences?: RegisterSource;
  merge: (
    lists: Company[][],
    boxes: Bbox[],
    limit: number,
    areas?: string[],
  ) => Company[];
  attributions: Record<"openstreetmap" | "overture", string> &
    Partial<Record<"web", string>>;
  /** Boxes Overture searches at most: a whole country's 5 cities take too long. */
  overtureMaxBoxes?: number;
  /** Overture's whole time budget. */
  overtureTimeoutMs?: number;
  /** Each register's time budget. */
  registerTimeoutMs?: number;
  onSourceError?: (source: LeadSource, error: unknown) => void;
};

export const OVERTURE_MAX_BOXES = 3;
export const REGISTER_TIMEOUT_MS = 20_000;
/** The share of the limit each register may fill. */
export const REGISTER_SHARE = 0.25;
export const OVERTURE_TIMEOUT_MS = 40_000;
/**
 * For a country or state, Overture searches the middle of each city box only
 * (about 22 km across instead of 33): Overture lists far more places than OSM,
 * and a dense box like New York's otherwise reads too much to finish in time.
 */
export const OVERTURE_CITY_SPAN_DEG = 0.2;

export function centreOf([s, w, n, e]: Bbox, span: number): Bbox {
  const lat = (s + n) / 2;
  const lon = (w + e) / 2;
  const h = span / 2;
  return [
    Math.max(s, lat - h),
    Math.max(w, lon - h),
    Math.min(n, lat + h),
    Math.min(e, lon + h),
  ].map((x) => Math.round(x * 1e6) / 1e6) as Bbox;
}

const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(
      () =>
        reject(
          new Error(`${what} took longer than ${Math.round(ms / 1000)} s`),
        ),
      ms,
    );
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });

export function makeCombinedFind(deps: CombinedFindDeps) {
  return async (
    input: { category: string; place: string; limit: number; workspaceId?: string | null },
    onProgress?: FindProgress,
  ): Promise<FoundBusinesses> => {
    const report: FindProgress = (u) => {
      try {
        onProgress?.(u);
      } catch {
        // Progress never breaks a search.
      }
    };
    report({ stage: "Looking up the place", detail: input.place, percent: 5 });
    // Geocoding can take a while when the public servers are busy: keep the bar moving.
    let lookup = 5;
    const lookupTicker = setInterval(() => {
      lookup = Math.min(14, lookup + (14 - lookup) * 0.2);
      report({
        stage: "Looking up the place",
        detail: input.place,
        percent: lookup,
      });
    }, 2_000);
    const area = await deps
      .area(input)
      .finally(() => clearInterval(lookupTicker));
    if (area.areas?.length)
      report({
        stage: "Picking the largest cities",
        detail: area.areas.join(", "),
        percent: 15,
      });
    const base = {
      place: area.place,
      ...(area.areas ? { areas: area.areas } : {}),
      ...(area.notice ? { notice: area.notice } : {}),
    };
    if (!area.boxes.length)
      return { ...base, companies: [], sources: [], attributions: [] };

    const maxBoxes = deps.overtureMaxBoxes ?? OVERTURE_MAX_BOXES;
    const overtureBoxes =
      area.boxes.length > 1
        ? area.boxes
            .slice(0, maxBoxes)
            .map((b) => centreOf(b, OVERTURE_CITY_SPAN_DEG))
        : area.boxes;
    // Enough per box that merging still fills the limit.
    const perBox = Math.ceil(input.limit / overtureBoxes.length) + 10;
    const where = area.areas?.length
      ? `${area.areas.length} cities`
      : (area.place.name.split(",")[0] ?? input.place);
    // Registers only join the search they cover; asking whether is cheap and never fails the search.
    const applies = (r: RegisterSource | undefined) => {
      try {
        return Boolean(r?.applies(input.category, area));
      } catch {
        return false;
      }
    };
    const npi = applies(deps.npi) ? deps.npi : undefined;
    const licences = applies(deps.licences) ? deps.licences : undefined;
    const names = [
      "OpenStreetMap",
      ...(deps.overture ? ["Overture Maps"] : []),
      ...(npi ? [npi.label] : []),
      ...(licences ? [licences.label] : []),
    ];
    const detail = `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]} · ${where}`;
    report({ stage: "Searching the map", detail, percent: 25 });
    // The bar creeps forward while the sources answer (they report nothing themselves).
    let creep = 25;
    const ticker = setInterval(() => {
      creep = Math.min(85, creep + (85 - creep) * 0.12);
      report({ stage: "Searching the map", detail, percent: creep });
    }, 2_000);
    const registerMs = deps.registerTimeoutMs ?? REGISTER_TIMEOUT_MS;
    // Register records have no website but rank with the ones that do, so each register
    // gets a quarter of the limit: the map's businesses keep most of the list.
    const registerLimit = Math.max(5, Math.ceil(input.limit * REGISTER_SHARE));
    const [osm, overture, web, npiAnswer, licenceAnswer] = await Promise.allSettled([
      deps.osm(input.category, area, input.limit),
      deps.overture
        ? withTimeout(
            deps.overture(input.category, overtureBoxes, perBox),
            (deps.overtureTimeoutMs ?? OVERTURE_TIMEOUT_MS) + 5_000,
            "Overture",
          )
        : Promise.reject(new Error("Overture is off")),
      deps.web
        ? withTimeout(
            deps.web(input.category, input.place, 20, input.workspaceId ?? null),
            20_000,
            "Web search",
          )
        : Promise.reject(new Error("Web search is off")),
      npi
        ? withTimeout(
            npi.search(input.category, area, registerLimit),
            registerMs,
            "NPI registry",
          )
        : Promise.reject(new Error("NPI registry doesn't apply")),
      licences
        ? withTimeout(
            licences.search(input.category, area, registerLimit),
            registerMs,
            "Licence data",
          )
        : Promise.reject(new Error("Licence data doesn't apply")),
    ]).finally(() => clearInterval(ticker));
    if (npiAnswer.status === "rejected" && npi)
      deps.onSourceError?.("npi", npiAnswer.reason);
    if (licenceAnswer.status === "rejected" && licences)
      deps.onSourceError?.("licence", licenceAnswer.reason);
    if (web.status === "rejected" && deps.web)
      deps.onSourceError?.("web", web.reason);
    if (osm.status === "rejected")
      deps.onSourceError?.("openstreetmap", osm.reason);
    if (overture.status === "rejected" && deps.overture)
      deps.onSourceError?.("overture", overture.reason);
    if (
      osm.status === "rejected" &&
      overture.status === "rejected" &&
      web.status === "rejected" &&
      npiAnswer.status === "rejected" &&
      licenceAnswer.status === "rejected"
    )
      throw osm.reason;
    report({
      stage: "Tidying the results",
      detail: "merging sources and removing duplicates",
      percent: 92,
    });

    const sources: LeadSource[] = [];
    const lists: Company[][] = [];
    if (osm.status === "fulfilled") {
      sources.push("openstreetmap");
      lists.push(osm.value);
    }
    if (overture.status === "fulfilled") {
      sources.push("overture");
      lists.push(overture.value.flat());
    }
    if (web.status === "fulfilled" && web.value.length) {
      sources.push("web");
      lists.push(web.value);
    }
    // Each register credits the datasets that answered (one line per city for licences).
    const registerCredits: string[] = [];
    for (const [kind, answer] of [
      ["npi", npiAnswer],
      ["licence", licenceAnswer],
    ] as const) {
      if (answer.status !== "fulfilled" || !answer.value.companies.length)
        continue;
      sources.push(kind);
      lists.push(answer.value.companies);
      registerCredits.push(...answer.value.attributions);
    }
    // Merged records can mix the sources' fields, so credit every source that answered.
    const attributions = sources
      .map((s) =>
        s === "npi" || s === "licence" ? "" : (deps.attributions[s] ?? ""),
      )
      .filter(Boolean);
    return {
      ...base,
      companies: deps.merge(lists, area.boxes, input.limit, area.areas),
      sources,
      attributions: [...new Set([...attributions, ...registerCredits])],
    };
  };
}
