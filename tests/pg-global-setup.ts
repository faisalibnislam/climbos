// Starts one native PostgreSQL cluster for the whole vitest run, with the template every test database is cloned from
// (tests/pg-cluster.ts). CLIMBOS_TEST_PG=pglite runs the suite on PGlite instead (the 1.5.00 fallback path).
import { buildTemplate, initCluster, startCluster, stopCluster, type Cluster } from "./pg-cluster";
import { SUPABASE_SHIM } from "./db-shim";

export function testPgMode(): "native" | "pglite" {
  return process.env.CLIMBOS_TEST_PG === "pglite" ? "pglite" : "native";
}

let cluster: Cluster | null = null;

export async function setup(): Promise<void> {
  if (testPgMode() !== "native" || process.env.CLIMBOS_TEST_PG_SOCKET) return;
  const t0 = Date.now();
  cluster = initCluster();
  try {
    startCluster(cluster);
    await buildTemplate(cluster, SUPABASE_SHIM);
  } catch (e) {
    stopCluster(cluster, false);
    throw new Error(`${e instanceof Error ? e.message : String(e)} (cluster kept at ${cluster.dir})`);
  }
  process.env.CLIMBOS_TEST_PG_SOCKET = cluster.socketDir;
  process.env.CLIMBOS_TEST_PG_PORT = String(cluster.port);
  if (process.env.CLIMBOS_TEST_PG_VERBOSE) console.log(`[pg] test cluster ready in ${Date.now() - t0} ms at ${cluster.dir}`);
}

export async function teardown(): Promise<void> {
  if (cluster && !process.env.CLIMBOS_TEST_PG_KEEP) stopCluster(cluster);
  cluster = null;
}
