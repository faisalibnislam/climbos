// Find's sources (OpenStreetMap, Overture, web search, US registers) behind one call, from settings. Shared by
// buildWorker (setup.ts) and the Mac app's background window (apps/mac/src/window/worker-tasks.ts), so lead search is
// the same wherever it runs. No Node APIs: Overture's query is passed in (DuckDB in Node, or the Mac's Rust DuckDB).
import {
  licenceApplies,
  latestOvertureRelease,
  mergeCompanies,
  npiApplies,
  NPI_ATTRIBUTION,
  OSM_ATTRIBUTION,
  OVERTURE_ATTRIBUTION,
  resolveSearchArea,
  searchOpenStreetMap,
  searchLicences,
  searchNpi,
  searchOverture,
  discoverCompaniesOnWeb,
  WEB_ATTRIBUTION,
  type OvertureQuery,
} from "@climbos/leads";
import type { Config } from "./config";
import type { Database } from "./db";
import { makeCombinedFind, OVERTURE_TIMEOUT_MS } from "./lead-sources";
import type { Log } from "./log";
import { searchFor } from "./search";

export function makeFindBusinesses(config: Config, db: Database, log: Log, overtureQuery: OvertureQuery | undefined) {
  const searches = searchFor(db);
  return makeCombinedFind({
    area: (input) => resolveSearchArea(input),
    osm: (category, area, limit) => searchOpenStreetMap(category, area, limit),
    ...(overtureQuery
      ? {
          overture: async (category, boxes, limit) =>
            (
              await searchOverture(category, boxes, limit, {
                query: overtureQuery,
                release: () => latestOvertureRelease(),
                deadlineMs: OVERTURE_TIMEOUT_MS,
              })
            ).companies,
        }
      : {}),
    // Web search through the one search service (Serper, Brave or DataForSEO from the admin console),
    // counted on the searching workspace's meter.
    web: async (category, place, limit, workspaceId) => {
      const search = await searches(workspaceId ?? null);
      return search.available
        ? discoverCompaniesOnWeb(category, place, search.forPurpose("discovery"), limit)
        : [];
    },
    // US public registers, asked only when they cover the search.
    npi: {
      label: "the NPI registry",
      applies: npiApplies,
      search: async (category, area, limit) => ({
        companies: await searchNpi(category, area, limit),
        attributions: [NPI_ATTRIBUTION],
      }),
    },
    licences: {
      label: "city licences",
      applies: licenceApplies,
      search: (category, area, limit) =>
        searchLicences(category, area, limit, {
          socrataAppToken: config.socrataAppToken,
        }),
    },
    merge: mergeCompanies,
    attributions: {
      openstreetmap: OSM_ATTRIBUTION,
      overture: OVERTURE_ATTRIBUTION,
      web: WEB_ATTRIBUTION,
    },
    overtureMaxBoxes: config.overture.maxBoxes,
    onSourceError: (source, error) =>
      log.warn("lead source failed", { source, error }),
  });
}
