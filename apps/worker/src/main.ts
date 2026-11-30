// climbOS background worker: Graphile Worker jobs against Supabase Postgres,
// plus a health endpoint. Run locally with `DATABASE_URL=... pnpm worker:dev`.

import { once } from "node:events";
import { Logger, run, type LogLevel, type Runner } from "graphile-worker";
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
import { makeBlueskyOpener } from "./bluesky";
import { ConfigError, readConfig } from "./config";
import { CRONTAB, QUEUES } from "./crontab";
import { createDatabase, createPool, pgTransact } from "./db";
import { startErrorTracking } from "./errors";
import {
  createHealthServer,
  makeHealthCheck,
  type HealthState,
} from "./health";
import { makeRunDue } from "./journeys";
import { makeCombinedFind, OVERTURE_TIMEOUT_MS } from "./lead-sources";
import { createLog, parseLevel, type Level } from "./log";
import { makeOvertureQuery } from "./overture";
import { loadSearchConfig } from "./tasks/enrich-company";
import { storageFiles } from "./tasks/directory";
import { buildTaskList } from "./tasks/index";

// Must stay below kill_timeout in fly.toml (120 s) so the worker exits on its
// own terms. Running jobs see their abort signal at once and stop before their
// next send; this only covers one step that is already in flight.
const SHUTDOWN_TIMEOUT_MS = 110_000;

async function main() {
  let config;
  try {
    config = readConfig();
  } catch (e) {
    const log = createLog({ level: parseLevel(process.env.LOG_LEVEL) });
    log.error(
      e instanceof ConfigError ? e.message : "Could not read settings",
      { error: e },
    );
    process.exit(1);
  }
  const log = createLog({ level: config.logLevel });
  // Reports to GlitchTip only when SENTRY_DSN is set.
  const errors = await startErrorTracking().catch((e) => {
    log.warn("error tracking could not start", { error: e });
    return { capture: () => {}, flush: async () => {} };
  });
  const pool = createPool(config);
  pool.on("error", (e) => log.error("database pool error", { error: e }));
  pool.on("connect", (client) =>
    client.on("error", (e) => log.error("database client error", { error: e })),
  );
  const db = createDatabase(pgTransact(pool));

  let state: HealthState = "starting";
  const health = createHealthServer(
    makeHealthCheck({
      state: () => state,
      ping: () => pool.query("select 1").then(() => undefined),
    }),
  );
  // "::" is dual-stack: Fly's proxy checks over IPv4, and Uptime Kuma reaches
  // climbos-worker.internal over the IPv6 private network.
  health.listen(config.port, "::");
  await once(health, "listening");
  log.info("health endpoint listening", { port: config.port });

  const levels: Record<LogLevel, Level> = {
    error: "error",
    warning: "warn",
    info: "info",
    debug: "debug",
  };
  const logger = new Logger(
    (scope) => (level, message, meta) =>
      log[levels[level] ?? "info"](message, {
        source: "graphile-worker",
        ...scope,
        ...meta,
      }),
  );

  // OpenStreetMap and Overture in parallel; either one failing still gives an answer.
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

  let runner: Runner;
  try {
    runner = await run({
      pgPool: pool,
      taskList,
      crontab: CRONTAB,
      concurrency: config.concurrency,
      noHandleSignals: true,
      // On shutdown, running jobs' abort signal fires after a second: tasks
      // then stop before their next side effect instead of being cut off.
      gracefulShutdownAbortTimeout: 1_000,
      logger,
    });
  } catch (e) {
    log.error("could not start the job runner", { error: e });
    errors.capture(e);
    await errors.flush();
    health.close();
    await pool.end().catch(() => {});
    process.exit(1);
  }
  state = "running";
  // Report a job only when it has failed for good, never with its payload.
  runner.events.on("job:failed", ({ job, error }) =>
    errors.capture(error, {
      task: job.task_identifier,
      jobId: String(job.id),
      attempts: job.attempts,
    }),
  );
  log.info("worker running", { concurrency: config.concurrency });

  // Pick up anything recorded before the queue existed.
  await runner
    .addJob(
      "sweep_job_requests",
      {},
      { jobKey: "sweep_job_requests", queueName: QUEUES.maintenance },
    )
    .catch((e) => log.warn("could not queue the startup sweep", { error: e }));

  let stopping: Promise<void> | null = null;
  const shutdown = (reason: string, code = 0) => {
    if (stopping) return stopping;
    state = "stopping";
    log.info("shutting down", { reason });
    const force = setTimeout(() => {
      log.error("shutdown took too long; exiting");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    stopping = (async () => {
      try {
        await runner.stop(reason); // waits for running jobs
      } catch (e) {
        log.error("job runner did not stop cleanly", { error: e });
        code = code || 1;
      }
      await new Promise<void>((r) => health.close(() => r()));
      overtureQuery?.close();
      await pool.end().catch(() => {});
      await errors.flush();
      log.info("stopped");
      process.exit(code);
    })();
    return stopping;
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => {
    log.error("unhandled rejection", { error: e });
    errors.capture(e);
    void shutdown("unhandledRejection", 1);
  });
  runner.promise.catch((e) => {
    log.error("job runner crashed", { error: e });
    errors.capture(e);
    void shutdown("runner crashed", 1);
  });
}

void main();
