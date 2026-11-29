// Climbos background worker: Graphile Worker jobs against Supabase Postgres,
// plus a health endpoint. Run locally with `DATABASE_URL=... pnpm worker:dev`.

import { once } from "node:events";
import { Logger, run, type LogLevel, type Runner } from "graphile-worker";
import { findLocalBusinesses, OSM_ATTRIBUTION } from "@climbos/leads";
import { auditSite, pageSpeed } from "@climbos/seo";
import { ConfigError, readConfig } from "./config";
import { CRONTAB } from "./crontab";
import { createDatabase, createPool, pgTransact } from "./db";
import { createHealthServer, makeHealthCheck, type HealthState } from "./health";
import { makeRunDue } from "./journeys";
import { createLog, parseLevel, type Level } from "./log";
import { buildTaskList } from "./tasks/index";

const SHUTDOWN_TIMEOUT_MS = 25_000;

async function main() {
  let config;
  try {
    config = readConfig();
  } catch (e) {
    const log = createLog({ level: parseLevel(process.env.LOG_LEVEL) });
    log.error(e instanceof ConfigError ? e.message : "Could not read settings", { error: e });
    process.exit(1);
  }
  const log = createLog({ level: config.logLevel });
  const pool = createPool(config);
  pool.on("error", (e) => log.error("database pool error", { error: e }));
  pool.on("connect", (client) => client.on("error", (e) => log.error("database client error", { error: e })));
  const db = createDatabase(pgTransact(pool));

  let state: HealthState = "starting";
  const health = createHealthServer(
    makeHealthCheck({ state: () => state, ping: () => pool.query("select 1").then(() => undefined) }),
  );
  health.listen(config.port, "0.0.0.0");
  await once(health, "listening");
  log.info("health endpoint listening", { port: config.port });

  const levels: Record<LogLevel, Level> = { error: "error", warning: "warn", info: "info", debug: "debug" };
  const logger = new Logger((scope) => (level, message, meta) =>
    log[levels[level] ?? "info"](message, { source: "graphile-worker", ...scope, ...meta }),
  );

  const taskList = buildTaskList({
    db,
    log,
    leads: { find: (input) => findLocalBusinesses(input), attribution: OSM_ATTRIBUTION },
    audits: {
      audit: (url) => auditSite(url, { maxPages: 30, timeBudgetMs: 40_000 }),
      speed: (url) => pageSpeed(url, { strategy: "mobile", apiKey: config.pagespeedApiKey }),
    },
    // Without the journeys settings the tick does nothing (see tasks/journey-tick.ts).
    journeys: config.journeys ? { runDue: makeRunDue(config.journeys, log) } : {},
  });

  let runner: Runner;
  try {
    runner = await run({
      pgPool: pool,
      taskList,
      crontab: CRONTAB,
      concurrency: config.concurrency,
      noHandleSignals: true,
      logger,
    });
  } catch (e) {
    log.error("could not start the job runner", { error: e });
    health.close();
    await pool.end().catch(() => {});
    process.exit(1);
  }
  state = "running";
  log.info("worker running", { concurrency: config.concurrency });

  // Pick up anything recorded before the queue existed.
  await runner.addJob("sweep_job_requests", {}, { jobKey: "sweep_job_requests" }).catch((e) =>
    log.warn("could not queue the startup sweep", { error: e }),
  );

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
      await pool.end().catch(() => {});
      log.info("stopped");
      process.exit(code);
    })();
    return stopping;
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => {
    log.error("unhandled rejection", { error: e });
    void shutdown("unhandledRejection", 1);
  });
  runner.promise.catch((e) => {
    log.error("job runner crashed", { error: e });
    void shutdown("runner crashed", 1);
  });
}

void main();
