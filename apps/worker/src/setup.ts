// Builds the worker's task list and its services from settings. Shared by
// the Fly worker (main.ts, on Graphile Worker and Postgres) and the climbOS
// Mac app's engine (apps/mac, on its local Postgres).
import type { ProfileSuggestDeps } from "./tasks/business-profile-suggest";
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
import { makeBrowserRenderer, type BrowserLauncher } from "./browser-render";
import type { OvertureQuery, PageRenderer } from "@climbos/leads";
import { searchFor } from "./search";
import { enrichDepsFromEnv, knownWebsite, type EnrichEnvOptions } from "./tasks/enrich-company";
import { intentWatchDepsFromEnv, type IntentWatchDeps } from "./tasks/intent-watch";
import type { IntelDeps } from "./tasks/intel";
import type { TopicsDeps } from "./tasks/topics";
import { storageFiles } from "./tasks/directory";
import { buildTaskList } from "./tasks/index";
import { outreachDepsFromEnv } from "./tasks/outreach";
import type { PublicLinks } from "./outreach/deps";

export type BuildWorkerOptions = {
  /** Starts the browser used for pages scripts build (servers and tests; config.render). */
  launchBrowser?: BrowserLauncher;
  /**
   * Reads pages scripts build with this instead of a headless browser: the Mac app passes its own page reader
   * (a hidden app window, apps/mac/src/engine/page-reader.ts), so no Chrome or Playwright is involved.
   */
  render?: PageRenderer | null;
  /** The Directory's most common domain for a company name (the Mac app's Parquet Directory); default directory_people. */
  directoryDomain?: (name: string) => Promise<string | null>;
  /** The Mac app's local AI models (stage 2b): run after a website is read, and for news headlines the rules can't place. */
  refineFacts?: EnrichEnvOptions["refineFacts"];
  classifyHeadlines?: IntentWatchDeps["classifyHeadlines"];
  /** The intelligence engine's local steps (e5 topics, Qwen problems), from the Mac's models. */
  intel?: Pick<IntelDeps, "embed" | "localProblems">;
  /** Where outreach unsubscribe links point (the Mac app: its team's relay); default UNSUBSCRIBE_SECRET with OUTREACH_PUBLIC_URL or APP_URL. */
  outreachLinks?: () => PublicLinks | null;
  /** Topic groups and look-alikes (stage 2c item 12): the Mac's e5, its neighbour search (models.knn) and Qwen's names. */
  topics?: Omit<TopicsDeps, "db">;
  /** Overture queries on another DuckDB (the Mac app's Rust one); default this worker's own @duckdb/node-api. */
  overtureQuery?: (OvertureQuery & { close: () => void }) | null;
  /** Business profile suggestions: the Mac's GLiNER, e5 and Qwen (packages/leads/src/business-profile/suggest.ts). */
  businessProfile?: Omit<ProfileSuggestDeps, "db">;
  /** True while this Mac's background work is paused (Admin › Devices): the profile re-rank waits. */
  computePaused?: () => Promise<boolean>;
};

export function buildWorker(config: Config, db: Database, log: Log, options: BuildWorkerOptions = {}): { taskList: TaskList; close: () => void } {
  const searches = searchFor(db);
  // Pages that build themselves in the browser: the Mac app passes its own page reader (options.render);
  // elsewhere they're read through an installed Chrome/Edge/Brave/Chromium when CLIMBOS_RENDER says so (config.render).
  const render = options.render !== undefined
    ? options.render ? { render: options.render, close: async () => undefined } : null
    : config.render.enabled
    ? makeBrowserRenderer({
        executablePath: config.render.executablePath,
        ...(options.launchBrowser ? { launch: options.launchBrowser } : {}),
        onError: (error) => log.warn("page rendering unavailable", { error }),
      })
    : null;
  const overtureQuery = !config.overture.enabled
  ? undefined
  : options.overtureQuery !== undefined
  ? options.overtureQuery ?? undefined
  : makeOvertureQuery({
      memoryLimit: `${config.overture.memoryLimitMb}MB`,
      threads: config.overture.threads,
    });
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
  enrich: {
    ...enrichDepsFromEnv(process.env, { render: render?.render ?? null, ...(options.refineFacts ? { refineFacts: options.refineFacts } : {}) }),
    ...(options.directoryDomain ? { findKnownWebsite: knownWebsite({ db, offline: false, directoryDomain: options.directoryDomain }) } : {}),
  },
  watch: { render: render?.render ?? null },
  ...(options.classifyHeadlines ? { intentWatch: { ...intentWatchDepsFromEnv(), classifyHeadlines: options.classifyHeadlines } } : {}),
  ...(options.intel ? { intel: options.intel } : {}),
  ...(options.outreachLinks ? { outreach: { ...outreachDepsFromEnv(db), unsubscribe: options.outreachLinks } } : {}),
  ...(options.topics ? { topics: options.topics } : {}),
  ...(options.businessProfile ? { businessProfile: options.businessProfile } : {}),
  ...(options.computePaused ? { computePaused: options.computePaused } : {}),
});
  return {
    taskList,
    close: () => {
      overtureQuery?.close();
      void render?.close();
    },
  };
}
