import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// The workspace database on this Mac: one SQLite file, opened inside the
// engine (no database server; docs/Plan.md 10.9).

type Migration = { version: number; sql: string };

// Append only. Each runs once, in order, inside a transaction.
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      create table meta (key text primary key, value text not null) strict;
      -- Changes made on this Mac that the sync service hasn't accepted yet.
      -- Never dropped: a row leaves only when the server acknowledges it
      -- (docs/Plan.md 10.5). The idempotency key makes a retried change apply once.
      create table outbox (
        id integer primary key,
        idempotency_key text not null unique,
        kind text not null,
        payload text not null,
        created_at integer not null,
        attempts integer not null default 0,
        rejected_reason text
      ) strict;
    `,
  },
];

export type WorkspaceDb = {
  path: string;
  db: DatabaseSync;
  pendingChanges(): number;
  rejectedChanges(): number;
  sizeBytes(): number;
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  close(): void;
};

export function openWorkspaceDb(path: string): WorkspaceDb {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on;");
  migrate(db);

  return {
    path,
    db,
    pendingChanges: () => Number((db.prepare("select count(*) as n from outbox where rejected_reason is null").get() as { n: number }).n),
    rejectedChanges: () => Number((db.prepare("select count(*) as n from outbox where rejected_reason is not null").get() as { n: number }).n),
    sizeBytes: () => {
      if (path === ":memory:") return 0;
      let total = 0;
      for (const f of [path, `${path}-wal`]) {
        try {
          total += statSync(f).size;
        } catch {
          // The WAL file only exists while there are unchecked-in writes.
        }
      }
      return total;
    },
    getMeta: (key) => (db.prepare("select value from meta where key = ?").get(key) as { value: string } | undefined)?.value,
    setMeta: (key, value) => {
      db.prepare("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value").run(key, value);
    },
    close: () => db.close(),
  };
}

function migrate(db: DatabaseSync): void {
  db.exec("create table if not exists schema_version (version integer not null) strict");
  const row = db.prepare("select max(version) as v from schema_version").get() as { v: number | null };
  const current = row.v ?? 0;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    db.exec("begin");
    try {
      db.exec(m.sql);
      db.prepare("insert into schema_version (version) values (?)").run(m.version);
      db.exec("commit");
    } catch (e) {
      db.exec("rollback");
      throw e;
    }
  }
}

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
