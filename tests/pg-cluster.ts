// A throwaway native PostgreSQL cluster for the test suite (docs/native-rust-plan.md section 2, "Tests"): one cluster
// per vitest run (pg-global-setup.ts starts it), a template database with the Supabase shim and every migration, and a
// fresh database per freshDatabase() call, cloned from the template in milliseconds. The cluster listens on a Unix
// socket only, in a short folder under /tmp (macOS caps socket paths at 104 bytes).
//
// The binaries are the ones climbOS ships: apps/mac/src-tauri/postgres (node apps/mac/scripts/build-postgres.mjs),
// or its build cache, or CLIMBOS_PG_BIN.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_ROLE_SQL } from "../apps/mac/src/engine/local-supabase/native-sql";
import { pg } from "../apps/mac/src/engine/local-supabase/pg-native";

export { APP_ROLE_SQL };

export const OWNER = "climbos_owner";
export const APP_ROLE = "climbos_app";
export const TEMPLATE_DB = "climbos_template";

const ROOT = join(__dirname, "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
}

export function migrationSql(file: string): string {
  return readFileSync(join(MIGRATIONS, file), "utf8");
}

/** The folder with postgres, initdb and pg_ctl. */
export function pgBinDir(): string {
  const candidates = [process.env.CLIMBOS_PG_BIN, join(ROOT, "apps", "mac", "src-tauri", "postgres", "bin")].filter((p): p is string => !!p);
  const cache = join(homedir(), "Library", "Caches", "climbos");
  if (existsSync(cache)) {
    const builds = readdirSync(cache)
      .filter((d) => /^postgres-\d/.test(d) && existsSync(join(cache, d, ".complete")))
      .map((d) => join(cache, d, "bin"))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    candidates.push(...builds);
  }
  const found = candidates.find((d) => existsSync(join(d, "postgres")) && existsSync(join(d, "initdb")));
  if (!found) throw new Error("No PostgreSQL build for the tests. Run: node apps/mac/scripts/build-postgres.mjs");
  return found;
}


/** Server settings for tests: durability off (a test cluster is thrown away), PGlite's time zone and search path. */
const TEST_SETTINGS = {
  listen_addresses: "",
  fsync: "off",
  full_page_writes: "off",
  synchronous_commit: "off",
  max_connections: "400",
  shared_buffers: "128MB",
  timezone: "UTC",
  search_path: "public",
  log_min_messages: "warning",
  autovacuum: "off",
};

export type Cluster = { dir: string; socketDir: string; port: number; bin: string };

export function initCluster(bin = pgBinDir()): Cluster {
  const dir = mkdtempSync("/tmp/climbos-pgt-");
  const data = join(dir, "data");
  execFileSync(join(bin, "initdb"), ["-D", data, "-U", OWNER, "-A", "trust", "-E", "UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8", "--no-sync", "--no-instructions"], { stdio: ["ignore", "ignore", "pipe"] });
  return { dir, socketDir: dir, port: 5432, bin };
}

export function startCluster(c: Cluster, settings: Record<string, string> = TEST_SETTINGS): void {
  const opts = [`-k ${c.socketDir}`, `-p ${c.port}`, ...Object.entries(settings).map(([k, v]) => `-c ${k}=${v === "" ? "''" : v}`)].join(" ");
  execFileSync(join(c.bin, "pg_ctl"), ["-D", join(c.dir, "data"), "-l", join(c.dir, "postgres.log"), "-o", opts, "-w", "-t", "60", "start"], { stdio: ["ignore", "ignore", "pipe"] });
}

export function stopCluster(c: Cluster, remove = true): void {
  try {
    execFileSync(join(c.bin, "pg_ctl"), ["-D", join(c.dir, "data"), "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
  } catch {
    // Already stopped.
  }
  if (remove) rmSync(c.dir, { recursive: true, force: true });
}

export async function adminClient(c: Pick<Cluster, "socketDir" | "port">, database = "postgres", user = OWNER): Promise<pg.Client> {
  const client = new pg.Client({ host: c.socketDir, port: c.port, database, user });
  await client.connect();
  return client;
}

/** Creates the template database: Supabase's pieces and every migration, applied as the owner like the app does. */
export async function buildTemplate(c: Cluster, shim: string): Promise<void> {
  const admin = await adminClient(c);
  try {
    await admin.query(APP_ROLE_SQL);
    await admin.query(`create database ${TEMPLATE_DB}`);
  } finally {
    await admin.end();
  }
  const t = await adminClient(c, TEMPLATE_DB);
  try {
    await t.query(shim);
    for (const f of migrationFiles()) {
      try {
        await t.query(migrationSql(f));
      } catch (e) {
        throw new Error(`Migration ${f} failed on native Postgres: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } finally {
    await t.end();
  }
  const admin2 = await adminClient(c);
  try {
    await admin2.query(`alter database ${TEMPLATE_DB} with is_template true`);
  } finally {
    await admin2.end();
  }
}
