// Builds the worker's task list and its services from settings. Shared by
// the Fly worker (main.ts, on Graphile Worker and Postgres) and the climbOS
// Mac app's engine (apps/mac, on its local Postgres).
import {
  latestOvertureRelease,
  licenceApplies,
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
  webSearchFor,
  WEB_ATTRIBUTION,
} from "@climbos/leads";
import { auditSite, pageSpeed } from "@climbos/seo";
import type { TaskList } from "graphile-worker";
import { makeBlueskyOpener } from "./bluesky";
import type { Config } from "./config";
import type { Database } from "./db";
import { makeRunDue } from "./journeys";
import { makeCombinedFind, OVERTURE_TIMEOUT_MS } from "./lead-sources";
import type { Log } from "./log";
import { makeOvertureQuery } from "./overture";
import { loadSearchConfig } from "./tasks/enrich-company";
import { storageFiles } from "./tasks/directory";
import { buildTaskList } from "./tasks/index";

export function buildWorker(config: Config, db: Database, log: Log): { taskList: TaskList; close: () => void } {
  const overtureQuery = config.overture.enabled
  ? makeOvertureQuery({
      memoryLimit: `${config.overture.memoryLimitMb}MB`,
      threads: config.overture.threads,
    })
  : undefined;
const findBusinesses = makeCombinedFind({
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
  // Web search with the admin's search key (Serper or Brave), when one is set up.
  web: async (category, place, limit) => {
    const search = await db.asService((q) => loadSearchConfig(q));
    return search
      ? discoverCompaniesOnWeb(
          category,
          place,
          webSearchFor(search.provider, search.apiKey),
          limit,
        )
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

const taskList = buildTaskList({
  db,
  log,
  leads: { find: findBusinesses, attribution: OSM_ATTRIBUTION },
  audits: {
    audit: (url, onPage) =>
      auditSite(url, { maxPages: 30, timeBudgetMs: 40_000, onPage }),
    speed: (url) =>
      pageSpeed(url, { strategy: "mobile", apiKey: config.pagespeedApiKey }),
  },
  // Without the journeys settings the tick does nothing (see tasks/journey-tick.ts).
  journeys: config.journeys
    ? { runDue: makeRunDue(config.journeys, log) }
    : {},
  // Without CONNECTIONS_KEY social posts are a dry run (see tasks/publish-posts.ts).
  social: {
    connectionsKey: config.social.connectionsKey,
    refreshClients: config.social.refreshClients,
    storage: config.social.storage,
    ...(config.social.bluesky
      ? { blueskySession: makeBlueskyOpener(config.social.bluesky) }
      : {}),
    // Long enough to download or upload a large video in one request.
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        signal: AbortSignal.timeout(10 * 60_000),
      }) as never,
  },
  // Directory imports stream uploads from Storage with the same service key.
  directory: { files: config.social.storage ? storageFiles(config.social.storage) : null },
});
  return { taskList, close: () => overtureQuery?.close() };
}
