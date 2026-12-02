import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { MemfsFrontendFS } from "@electric-sql/pglite/memfs-frontend";
import { PG_SETTINGS, prepareLocalPg, type LocalPg } from "../engine/local-supabase/pg-core";
import type { LaunchProgress } from "../engine/protocol";
import { ShellFilesBackend } from "./pg-files";
import { ShellDirectFS, xhrTransport } from "./pg-direct";
import { parkAt } from "./mem-trace";
import { shell } from "./shell";
import { dbStatus, nativeLocalPg } from "./db-native";

// The workspace database in the background window. Since 1.5.00 it's native PostgreSQL, run by the shell
// (src-tauri/src/postgres.rs) and reached through its database service (db-native.ts); the shell also moves a PGlite
// database over once. Until that move has happened, if native PostgreSQL can't start or the move fails, the window
// falls back to what follows (kept for this release only):
//
// PGlite on its in-memory
// filesystem, saved to `<data>/pg` by the shell after every query (pg-files.ts),
// with the bundled migrations. These are the Node engine's own files, so an
// existing Mac's database opens as it is. The first time the window opens a
// database the Node engine made, it copies `<data>/pg` to
// `<data>/pg-backups/before-window-<time>` first (with progress), and records
// that in window-runtime.json.

/** PGlite's first WebAssembly heap in the window (it grows as Postgres needs). */
export const WINDOW_PG_INITIAL_MEMORY = 32 * 1024 * 1024;

/**
 * Postgres's buffer pool in the window: 16 MB instead of the engine's 32. The pool lives in the WebAssembly heap, which
 * JavaScriptCore counts as live heap when it decides how much garbage to let pile up before a full collection (a heap
 * snapshot after a page tour: 105 MB live, 80 of it this heap), so every MB here allows about one more MB of garbage.
 * Pages missing from the pool come from the shell's read-ahead (pg-direct.ts), which keeps its own 16 MB.
 */
export const WINDOW_PG_SETTINGS = ["-c", "shared_buffers=16MB"];

export type WindowDb = { pg: LocalPg; backend: ShellFilesBackend | null; adoptedFrom: string | null; fsStats: () => ShellDirectFS["stats"] | null; native: boolean };

type RuntimeFile = { adoptedAt?: string; backup?: string };

export async function openWindowDb(setLaunch: (p: LaunchProgress) => void, pgFs: "direct" | "memfs" = "direct"): Promise<WindowDb> {
  // The shell starts native PostgreSQL before this window (and moves a PGlite database over first); wait for it.
  const status = await dbStatus(true).catch((e: unknown) => ({ state: "fallback" as const, detail: `No database service: ${String(e)}` }));
  if (status.state === "ready") {
    console.log("[db] native PostgreSQL");
    return { pg: nativeLocalPg(), backend: null, adoptedFrom: null, fsStats: () => null, native: true };
  }
  if (status.state === "failed") throw new Error(`The database couldn't start: ${status.detail}`);
  console.log(`[db] on PGlite: ${status.detail}`);
  return openPglite(setLaunch, pgFs);
}

/** The PGlite fallback (1.2's database), for a Mac whose data hasn't moved to native PostgreSQL. */
async function openPglite(setLaunch: (p: LaunchProgress) => void, pgFs: "direct" | "memfs"): Promise<WindowDb> {
  const state = JSON.parse((await shell.readFile("window-runtime.json")) ?? "{}") as RuntimeFile;
  let adoptedFrom: string | null = null;
  if (!state.adoptedAt) {
    // A database the Node engine made: back it up before the window writes to it.
    const backup = `pg-backups/before-window-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    setLaunch({ step: "opening_workspace", detail: "Backing up your database before the update" });
    let backingUp = true;
    const off = await shell.on<{ done: number; total: number }>("climbos://backup", (p) =>
      backingUp &&
      setLaunch({ step: "opening_workspace", detail: "Backing up your database", done: p.done, total: p.total, unit: "bytes" }),
    );
    try {
      const copied = await shell.pgBackup("pg", backup);
      backingUp = false;
      adoptedFrom = backup;
      console.log(`[db] backed up ${copied.files} files (${copied.bytes} bytes) to ${backup}`);
    } catch (e) {
      // No database yet (a new Mac): nothing to back up.
      if (!/No such file|not found|cannot find/i.test(String(e))) throw new Error(`Couldn't back up your database, so climbOS didn't open it: ${String(e)}`);
    } finally {
      // Progress events still queued (the database opens right after, keeping this thread busy) arrive later:
      // let them land on a live listener instead of warning once each.
      setTimeout(off, 60_000);
    }
    await shell.writeFile("window-runtime.json", JSON.stringify({ ...state, adoptedAt: new Date().toISOString(), ...(adoptedFrom ? { backup: adoptedFrom } : {}) } satisfies RuntimeFile));
  }

  setLaunch({ step: "opening_workspace", detail: "Opening your database" });
  // Stage 5: PGlite reads and writes <data>/pg on demand through the shell (pg-direct.ts). CLIMBOS_PG_FS=memfs keeps
  // stage 3's in-memory copy of every file (pg-files.ts), which costs the database's size in memory.
  let backend: ShellFilesBackend | null = null;
  let fs: ShellDirectFS | MemfsFrontendFS;
  if (pgFs === "memfs") {
    backend = new ShellFilesBackend({ load: shell.pgLoad, apply: shell.pgApply }, "pg");
    backend.onLoad = (bytes) => setLaunch({ step: "opening_workspace", detail: `Opening your database · ${Math.round(bytes / 1e6)} MB` });
    fs = new MemfsFrontendFS(backend);
  } else {
    fs = new ShellDirectFS(xhrTransport("pg"));
  }
  // PGlite's WebAssembly heap starts at 128 MB unless told otherwise. JavaScriptCore counts that whole buffer as live
  // heap and runs a full collection only when the heap has doubled since the last one, so 128 MB of mostly untouched
  // database memory let ~150 MB of the window's garbage pile up between collections (a heap snapshot at 30 s: 154 MB
  // live, 128 MB of it this buffer). Starting small, the heap grows in place to what Postgres uses (shared_buffers
  // 32 MB plus its caches, ~50-70 MB), and the collector runs that much sooner.
  const db = await PGlite.create({ fs, extensions: { pg_trgm }, initialMemory: WINDOW_PG_INITIAL_MEMORY, startParams: [...PGlite.defaultStartParams, ...PG_SETTINGS, ...WINDOW_PG_SETTINGS] });
  console.log(`[db] files: ${pgFs}`);
  logSlowQueries(db);
  await parkAt("migrations");
  const migrations = await shell.migrations();
  const sql = new Map(migrations.map((m) => [m.name, m.sql]));
  const pg = await prepareLocalPg(db, [...sql.keys()], (n) => sql.get(n)!, (done, total, name) => {
    if (total > 0) setLaunch({ step: "updating_database", detail: name ? `Updating your database · ${name.replace(/\.sql$/, "")}` : "Database up to date", done, total });
  });
  await db.exec(`
    create table if not exists climbos_local.settings (key text primary key, value text not null);
    create table if not exists climbos_local.outbox (
      id bigserial primary key, idempotency_key text not null unique, kind text not null, payload jsonb not null,
      created_at timestamptz not null default now(), attempts int not null default 0, rejected_reason text
    );
  `);
  return { pg, backend, adoptedFrom, fsStats: () => (fs instanceof ShellDirectFS ? fs.stats : null), native: false };
}

/** A statement this slow (waiting for its turn included: PGlite runs one at a time) goes to climbOS's log. */
export const SLOW_QUERY_MS = 3000;

/** The start of a statement, whitespace folded: enough to tell which one it was (no parameters are logged). */
export function statementHead(sql: string, max = 90): string {
  const flat = sql.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * Logs statements that take SLOW_QUERY_MS or longer, with how long and where they start, so a slow or stuck window
 * says what held the database (on 2026-12-02 pages waited minutes behind the Directory AI clean-up with nothing in
 * the log to show it).
 */
export function logSlowQueries(db: Pick<PGlite, "query" | "exec">, log: (line: string) => void = (l) => console.log(l)): void {
  const wrap = <F extends (...a: never[]) => Promise<unknown>>(fn: F): F =>
    (async (...args: Parameters<F>) => {
      const t0 = performance.now();
      try {
        return await fn(...args);
      } finally {
        const ms = Math.round(performance.now() - t0);
        if (ms >= SLOW_QUERY_MS) log(`[db] slow ${ms} ms: ${statementHead(String(args[0] ?? ""))}`);
      }
    }) as F;
  db.query = wrap(db.query.bind(db)) as typeof db.query;
  db.exec = wrap(db.exec.bind(db)) as typeof db.exec;
}
