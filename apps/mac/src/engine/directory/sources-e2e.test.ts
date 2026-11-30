import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { SourceError } from "./chunks";
import { checkReadQuery, connectPostgres, dbChunks, listTables, mysqlClient, pgClient, type Connector, type DbClient, type MyLike } from "./databases";
import { findPgRestore } from "./pg-restore";
import { memorySecrets } from "./secrets";
import { openKit, type Kit } from "./testkit";
import { writeXlsx, type XCell } from "./xlsx-write";

// Every new import source end to end through the directory_import job on
// PGlite and DuckDB: Excel, JSON, NDJSON, Parquet, pg_dump archives (via
// pg_restore), live Postgres (PGlite as the server, and a real server when
// PostgreSQL's tools are installed) and MySQL (a recorded driver), each
// resumed after climbOS quits mid-import; read-only enforcement; passwords
// only in the secret store.

const dir = () => mkdtempSync(join(tmpdir(), "e2e-"));
const JSON_ARRAY = `[\n  {"email": "a@x.com", "name": {"first": "Ann"}, "tags": ["x"]},\n  {"email": "b@x.com", "note": "comma, and } brace"},\n  {"email": "c@x.com",\n   "name": {"first": "Cy"}}\n]\n`;
const N = 300;

// ------------------------------------------------------------ fake remote databases

let remote: PGlite;
const mysqlLog: string[] = [];
const slow = () => new Promise((r) => setTimeout(r, 8));
const MY_ROWS = Array.from({ length: N }, (_, i) => [String(i + 1), `my${i}@mysql.io`, `My Person ${i}`, i % 2 ? "2024-01-02 03:04:05" : null]);

function fakeMysql(): MyLike {
  return {
    async query(sql, params = []) {
      mysqlLog.push(sql);
      if (/^(start transaction|commit|rollback|set session)/i.test(sql)) return { rows: [], fields: [] };
      if (/information_schema\.TABLES/.test(sql)) return { rows: [["contacts", N], ["notes", null]], fields: ["TABLE_NAME", "TABLE_ROWS"] };
      if (/KEY_COLUMN_USAGE/.test(sql)) return { rows: params[0] === "contacts" ? [["id"]] : [], fields: ["COLUMN_NAME"] };
      await slow();
      const limit = Number(/limit (\d+)\s*$/i.exec(sql)?.[1] ?? 1e9);
      let rows = MY_ROWS;
      if (/where \(`id`\) > \(\?\)/.test(sql)) rows = rows.filter((r) => Number(r[0]) > Number(params[0]));
      return { rows: rows.slice(0, limit), fields: ["id", "email", "full_name", "seen_at"] };
    },
    stream(sql) {
      mysqlLog.push(`stream: ${sql}`);
      return {
        rows: (async function* () {
          for (const r of MY_ROWS) yield r;
        })(),
        fields: Promise.resolve(["id", "email", "full_name", "seen_at"]),
        cancel: () => {},
      };
    },
    close: async () => {},
  };
}

const connector: Connector = async (info, password) => {
  if (password !== "s3cret") throw new SourceError(`${info.engine} refused the user ${info.user} with that password.`, false);
  if (info.engine === "mysql") return mysqlClient(fakeMysql());
  // A little network time per query, so a test can quit mid-import.
  return pgClient(async (sql, params) => (await slow(), remote.query(sql, params as unknown[], { rowMode: "array" }) as never), async () => {});
};

let kit: Kit;

beforeAll(async () => {
  remote = await PGlite.create();
  await remote.exec(`
    create table people (id serial primary key, email text, full_name text, company text, joined date, profile jsonb);
    insert into people (email, full_name, company, joined, profile)
      select 'pg' || i || '@remote.io', 'PG Person ' || i, 'Co ' || (i % 7), date '2024-01-01' + i, jsonb_build_object('n', i)
      from generate_series(1, ${N}) i;
    create table loose (email text, note text);
    insert into loose select 'loose' || i || '@remote.io', 'note ' || i from generate_series(1, ${N}) i;
    create schema crm;
    create table crm."Contacts" ("E-mail" text primary key, "Full name" text);
    insert into crm."Contacts" values ('z@crm.io', 'Zed'), ('a@crm.io', 'Ann');
  `);
  kit = await openKit({ connector });
}, 120_000);

afterAll(async () => {
  await kit?.close();
  await remote?.close();
});

async function startFile(path: string, name: string, extra: Record<string, unknown> = {}) {
  const pv = await kit.rpc<{ headers: string[]; table?: string | null }>("climbos_directory_preview", { path, table: extra.table ?? null });
  return kit.rpc<{ dataset_id: string; job_id: string }>("climbos_directory_import_local", { name, path, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true, ...extra });
}

const chunkAtLeast = (n: number) => (p: Record<string, unknown>) => ((p.checkpoint as { chunk?: number } | undefined)?.chunk ?? 0) >= n;

/** Quits mid-import, checks it paused with part of the rows, then lets it finish. */
async function quitAndResume(jobId: string, total: number) {
  const paused = await kit.interrupt(kit.importTask, jobId, chunkAtLeast(2));
  expect(paused.status).toBe("queued");
  expect(paused.progress.stage).toBe("Paused");
  expect((paused.progress.checkpoint as { phase: string }).phase).toBe("read");
  expect(paused.progress.rows_read as number).toBeLessThan(total);
  const seen = await kit.watching(jobId, () => kit.importTask({ directory_job_id: jobId }, kit.helpers()));
  const done = await kit.job(jobId);
  expect(done.error).toBeNull();
  expect(done.status).toBe("done");
  return { done, seen };
}

// ------------------------------------------------------------ files

describe("Excel", () => {
  it("imports a sheet (dates, empty cells, other sheets ignored) and resumes after quitting mid-sheet", async () => {
    const f = join(dir(), "people.xlsx");
    const rows: XCell[][] = [["Name", "Email", "Company", "Joined", "Score"]];
    for (let i = 0; i < N; i++) rows.push([`XL Person ${i}`, `xl${i}@sheet.io`, i % 3 ? `Firm ${i % 5}` : null, new Date(Date.UTC(2024, 0, 1 + i)), i % 4 ? i : null]);
    writeXlsx(f, [{ name: "Readme", rows: [["About this file"]] }, { name: "People", rows }]);
    const pv = await kit.rpc<{ kind: string; tables: { name: string }[]; table: string; headers: string[] }>("climbos_directory_preview", { path: f });
    expect(pv.kind).toBe("xlsx");
    expect(pv.tables.map((t) => t.name)).toEqual(["Readme", "People"]);
    expect(pv.table).toBe("People");
    const { job_id, dataset_id } = await startFile(f, "Excel people", { table: "People" });
    const { done, seen } = await quitAndResume(job_id, N);
    expect(done.progress).toMatchObject({ rows_read: N, inserted: N, merged: 0 });
    expect(seen.some((p) => /rows · .* of .*/.test(String(p.detail)))).toBe(true);
    const got = await kit.parquet<{ n: number; d: number }>(`select count(*) as n, count(distinct email) as d from $people where list_contains(dataset_ids, '${dataset_id}')`);
    expect(got).toEqual([{ n: N, d: N }]);
    const [p] = await kit.parquet<{ full_name: string; company_name: string | null; extra: string }>(`select full_name, company_name, extra from $people where email = 'xl4@sheet.io'`);
    expect(p).toMatchObject({ full_name: "XL Person 4", company_name: "Firm 4" });
    expect(JSON.parse(p!.extra)).toEqual({ Joined: "2024-01-05" });
  });
});

describe("JSON and NDJSON", () => {
  it("imports NDJSON with nested fields mapped, unreadable lines rejected, and resumes", async () => {
    const f = join(dir(), "people.ndjson");
    const lines: string[] = [];
    for (let i = 0; i < N; i++) {
      lines.push(JSON.stringify({ contact: { email: `nd${i}@json.io`, name: { first: `First${i}`, last: `Last${i}` } }, org: { name: `Org ${i % 4}` }, tags: ["a", i] }));
      if (i % 100 === 50) lines.push("{broken json");
    }
    writeFileSync(f, lines.join("\n"));
    const pv = await kit.rpc<{ kind: string; headers: string[] }>("climbos_directory_preview", { path: f });
    expect(pv.kind).toBe("json");
    expect(pv.headers).toEqual(["contact.email", "contact.name.first", "contact.name.last", "org.name", "tags"]);
    const mapping = { "0": "email", "1": "first_name", "2": "last_name", "3": "company", "4": "extra" };
    const { job_id, dataset_id } = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", { name: "NDJSON", path: f, mapping });
    const { done } = await quitAndResume(job_id, N + 3);
    expect(done.progress).toMatchObject({ rows_read: N + 3, inserted: N, invalid: 3 });
    const [p] = await kit.parquet<{ first_name: string; last_name: string; company_name: string; extra: string }>(`select first_name, last_name, company_name, extra from $people where email = 'nd7@json.io'`);
    expect(p).toMatchObject({ first_name: "First7", last_name: "Last7", company_name: "Org 3" });
    expect(JSON.parse(p!.extra)).toEqual({ tags: '["a",7]' });
    const rejects = readFileSync(join(kit.store.root, "rejects", `${dataset_id}.csv`), "utf8");
    expect(rejects).toMatch(/not valid JSON.*\{broken json/);
  });

  it("imports a pretty-printed JSON array", async () => {
    const f = join(dir(), "people.json");
    writeFileSync(f, JSON_ARRAY);
    const { job_id } = await kit.rpc<{ job_id: string }>("climbos_directory_import_local", { name: "JSON array", path: f, mapping: { "0": "email", "1": "first_name", "2": "extra", "3": "extra" } });
    await kit.importTask({ directory_job_id: job_id }, kit.helpers());
    expect((await kit.job(job_id)).progress).toMatchObject({ rows_read: 3, inserted: 3 });
  });
});

describe("Parquet", () => {
  it("imports a Parquet file by row groups, structs flattened, and resumes", async () => {
    const f = join(dir(), "people.parquet");
    const c = await kit.duck.connect();
    await c.run(
      `copy (select 'pq' || i || '@parquet.io' as email, {'full': 'PQ Person ' || i, 'title': 'CTO'} as person, i as n from range(${N}) t(i))
       to '${f}' (format parquet, row_group_size 40)`,
    );
    c.closeSync();
    const pv = await kit.rpc<{ kind: string; headers: string[]; rows: number }>("climbos_directory_preview", { path: f });
    expect(pv).toMatchObject({ kind: "parquet", headers: ["email", "person.full", "person.title", "n"], rows: N });
    const { job_id } = await kit.rpc<{ job_id: string }>("climbos_directory_import_local", { name: "Parquet", path: f, mapping: { "0": "email", "1": "full_name", "2": "title", "3": "ignore" } });
    const { done } = await quitAndResume(job_id, N);
    expect(done.progress).toMatchObject({ rows_read: N, inserted: N });
    expect(await kit.parquet(`select full_name, title from $people where email = 'pq9@parquet.io'`)).toEqual([{ full_name: "PQ Person 9", title: "Chief Technology Officer" }]);
  });
});

describe("pg_dump archives", () => {
  const PLAIN = `--\n-- PostgreSQL database dump\n--\nCREATE TABLE public.people (\n    id integer NOT NULL,\n    email text,\n    name text\n);\nCOPY public.people (id, email, name) FROM stdin;\n${Array.from(
    { length: 50 },
    (_, i) => `${i}\tarch${i}@dump.io\tArchive ${i}`,
  ).join("\n")}\n\\.\n`;

  it("converts a custom-format archive with pg_restore as a stream (a stand-in pg_restore here)", async () => {
    const d = dir();
    const plain = join(d, "plain.sql");
    writeFileSync(plain, PLAIN);
    const bin = join(d, "pg_restore");
    // Prints the plain dump whatever it's asked (the dump reader skips what it doesn't need).
    writeFileSync(bin, `#!/bin/sh\ncat '${plain}'\n`);
    chmodSync(bin, 0o755);
    const archive = join(d, "people.dump");
    writeFileSync(archive, "PGDMP\u0001\u000e\u0000binary archive stand-in");
    process.env.CLIMBOS_PG_RESTORE = bin;
    try {
      const pv = await kit.rpc<{ kind: string; table: string; headers: string[]; sample: string[][] }>("climbos_directory_preview", { path: archive });
      expect(pv).toMatchObject({ kind: "pgdump", table: "public.people", headers: ["id", "email", "name"] });
      expect(pv.sample[0]).toEqual(["0", "arch0@dump.io", "Archive 0"]);
      const { job_id } = await startFile(archive, "Archive", { table: "public.people" });
      await kit.importTask({ directory_job_id: job_id }, kit.helpers());
      expect((await kit.job(job_id)).progress).toMatchObject({ rows_read: 50, inserted: 50 });
    } finally {
      delete process.env.CLIMBOS_PG_RESTORE;
    }
  });

  it("says to install pg_restore or export plain format when it isn't on this Mac", async () => {
    const archive = join(dir(), "x.dump");
    writeFileSync(archive, "PGDMP\u0001\u000e\u0000");
    process.env.CLIMBOS_PG_RESTORE = "/nonexistent/pg_restore";
    try {
      const r = await kit.call("climbos_directory_preview", { path: archive });
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toMatch(/pg_restore.*--format=plain/);
    } finally {
      delete process.env.CLIMBOS_PG_RESTORE;
    }
  });
});

// ------------------------------------------------------------ live databases

describe("live Postgres (read only)", () => {
  let connection: string;

  it("connects, keeps the password only in the secret store, and lists tables with row counts", async () => {
    const bad = await kit.call("climbos_directory_db_connect", { engine: "postgres", host: "db.example.com", database: "crm", user: "reader", password: "wrong" });
    expect(bad.status).toBe(400);
    expect(kit.connections.list()).toEqual([]);
    const r = await kit.rpc<{ connection: { id: string; port: number; ssl: string }; tables: { name: string; rows: number | null }[] }>("climbos_directory_db_connect", {
      engine: "postgres",
      host: "db.example.com",
      database: "crm",
      user: "reader",
      password: "s3cret",
    });
    connection = r.connection.id;
    expect(r.connection).toMatchObject({ port: 5432, ssl: "verify" });
    expect(r.tables.map((t) => t.name)).toEqual(["loose", "people", "crm.Contacts"]);
    expect(kit.secrets.all.get(connection)).toBe("s3cret");
    expect(readFileSync(join(kit.store.root, "connections.json"), "utf8")).not.toContain("s3cret");
    // Reconnecting with the saved password works without sending it again.
    expect((await kit.call("climbos_directory_db_connect", { id: connection, engine: "postgres", host: "db.example.com", database: "crm", user: "reader" })).status).toBe(200);
    expect(await kit.rpc<unknown[]>("climbos_directory_db_connections")).toHaveLength(1);
  });

  it("previews a table, a quoted name in another schema, and a custom query", async () => {
    const t = await kit.rpc<{ kind: string; headers: string[]; sample: string[][]; rows: number | null }>("climbos_directory_preview", { connection_id: connection, table: "people" });
    expect(t).toMatchObject({ kind: "postgres", headers: ["id", "email", "full_name", "company", "joined", "profile"] });
    expect(t.sample[0]!.slice(0, 2)).toEqual(["1", "pg1@remote.io"]);
    const q = await kit.rpc<{ headers: string[]; sample: string[][] }>("climbos_directory_preview", { connection_id: connection, table: "crm.Contacts" });
    expect(q.headers).toEqual(["E-mail", "Full name"]);
    const custom = await kit.rpc<{ headers: string[]; sample: string[][]; query: string }>("climbos_directory_preview", {
      connection_id: connection,
      query: "select email as \"Email\", note from loose where note like 'note 1%' order by email;",
    });
    expect(custom.headers).toEqual(["Email", "note"]);
    expect(custom.query).toMatch(/^select email/);
  });

  it("imports a table by primary key and resumes from the last key", async () => {
    const pv = await kit.rpc<{ headers: string[] }>("climbos_directory_preview", { connection_id: connection, table: "people" });
    const { job_id, dataset_id } = await kit.rpc<{ job_id: string; dataset_id: string }>("climbos_directory_import_local", {
      name: "Remote people",
      connection_id: connection,
      table: "people",
      mapping: guessDirectoryMapping(pv.headers),
    });
    const j = await kit.job(job_id);
    expect(j.payload).toMatchObject({ format: "postgres", db_table: { schema: "public", name: "people" }, rows_estimate: null });
    expect(JSON.stringify(j.payload)).not.toContain("s3cret");
    const paused = await kit.interrupt(kit.importTask, job_id, chunkAtLeast(2));
    expect(paused.status).toBe("queued");
    const cursor = (paused.progress.checkpoint as { cursor: { key?: string[] } }).cursor;
    expect(cursor.key?.length).toBe(1);
    const seen = await kit.watching(job_id, () => kit.importTask({ directory_job_id: job_id }, kit.helpers()));
    const done = await kit.job(job_id);
    expect(done.status).toBe("done");
    expect(done.progress).toMatchObject({ rows_read: N, inserted: N });
    expect(seen.some((p) => /\d+ rows/.test(String(p.detail)))).toBe(true);
    expect(await kit.parquet(`select count(*) as n, count(distinct email) as d from $people where list_contains(dataset_ids, '${dataset_id}')`)).toEqual([{ n: N, d: N }]);
    const [{ extra }] = (await kit.parquet<{ extra: string }>(`select extra from $people where email = 'pg5@remote.io'`)) as [{ extra: string }];
    // (PGlite hands back dates and JSON parsed; node-postgres is set to the server's text, checked below with a real server.)
    expect(JSON.parse(extra)).toMatchObject({ joined: "2024-01-06T00:00:00.000Z", profile: '{"n":5}' });
    const audit = await kit.pg.db.query<{ details: unknown }>("select details from public.audit_log");
    expect(JSON.stringify(audit.rows)).not.toContain("s3cret");
  });

  it("imports a custom query through a cursor, skipping rows already taken on resume", async () => {
    const { job_id } = await kit.rpc<{ job_id: string }>("climbos_directory_import_local", {
      name: "Loose rows",
      connection_id: connection,
      query: "select email, note from loose",
      mapping: { "0": "email", "1": "extra" },
    });
    const { done } = await quitAndResume(job_id, N);
    expect(done.progress).toMatchObject({ rows_read: N, inserted: N });
  });

  it("never writes: custom queries that write are refused, and every read runs in a read-only transaction", async () => {
    for (const q of [
      "delete from people",
      "select 1; delete from people",
      "with gone as (delete from people returning *) select * from gone",
      "select * into stolen from people",
      "select * from people for update",
      "select pg_terminate_backend(1)",
      "select nextval('people_id_seq')",
      "SELECT * FROM people INTO OUTFILE '/tmp/x'",
    ]) {
      expect(() => checkReadQuery(q), q).toThrow(SourceError);
      const r = await kit.call("climbos_directory_preview", { connection_id: connection, query: q });
      expect(r.status, q).toBe(400);
    }
    expect(checkReadQuery("select 'delete' as \"update\", $$ insert $$ -- drop\nfrom people;")).toMatch(/^select/);
    const client = await kit.connections.open(kit.connections.get(connection)!);
    await expect(client.read("insert into people (email) values ('x@y.z')")).rejects.toThrow(/read-only/);
    const stream = client.stream("select * from people", { skip: 0, page: 10 });
    await stream.next();
    await expect(remote.query("insert into people (email) values ('inside@cursor.io')")).rejects.toThrow(/read-only/);
    await stream.return(undefined);
    expect((await remote.query<{ n: number }>("select count(*)::int as n from people")).rows[0]!.n).toBe(N);
  });

  it("a missing password fails the import for good with a clear message", async () => {
    const { job_id } = await kit.rpc<{ job_id: string }>("climbos_directory_import_local", { name: "No password", connection_id: connection, table: "people", mapping: { "1": "email" } });
    await kit.secrets.delete(connection);
    await kit.importTask({ directory_job_id: job_id }, kit.helpers());
    const j = await kit.job(job_id);
    expect(j.status).toBe("failed");
    expect(j.error).toMatch(/Keychain/);
    await kit.secrets.set(connection, "s3cret");
  });
});

describe("live MySQL (read only, recorded driver)", () => {
  it("lists tables, reads by primary key in read-only transactions, and resumes from the last key", async () => {
    const { connection } = await kit.rpc<{ connection: { id: string; port: number } }>("climbos_directory_db_connect", {
      engine: "mysql",
      host: "mysql.example.com",
      database: "crm",
      user: "reader",
      password: "s3cret",
      ssl: "require",
    });
    expect(connection.port).toBe(3306);
    const pv = await kit.rpc<{ kind: string; tables: { name: string; rows: number | null }[]; headers: string[] }>("climbos_directory_preview", { connection_id: connection.id, table: "contacts" });
    expect(pv.kind).toBe("mysql");
    expect(pv.tables).toEqual([
      { name: "contacts", columns: [], sample: [], rows: N },
      { name: "notes", columns: [], sample: [], rows: null },
    ]);
    mysqlLog.length = 0;
    const { job_id } = await kit.rpc<{ job_id: string }>("climbos_directory_import_local", { name: "MySQL", connection_id: connection.id, table: "contacts", mapping: guessDirectoryMapping(pv.headers) });
    const { done, seen } = await quitAndResume(job_id, N);
    expect(done.progress).toMatchObject({ rows_read: N, inserted: N });
    expect(seen.some((p) => new RegExp(`of ~${N} rows`).test(String(p.detail)))).toBe(true);
    const selects = mysqlLog.map((s, i) => [s, mysqlLog[i - 1]] as const).filter(([s]) => /^select \* from `contacts`.* order by/.test(s));
    expect(selects.length).toBeGreaterThan(2);
    for (const [s, before] of selects) {
      expect(before).toBe("start transaction read only");
      expect(s).toMatch(/order by `id` limit \d+$/);
    }
    // The resumed run started after the saved key, not from the beginning.
    expect(selects.filter(([s]) => !/where/.test(s)).length).toBe(1);
  });

  it("streams a custom query, skipping rows already taken", async () => {
    const out = dir();
    const client: DbClient = mysqlClient(fakeMysql());
    const files = [];
    for await (const ch of dbChunks(client, out, { source: { query: "select * from contacts" }, width: 4, cursor: { rows: 250 }, chunkBytes: 1e6, firstIndex: 0 })) files.push(ch);
    expect(files).toHaveLength(1);
    expect(files[0]!.next).toEqual({ rows: N });
    expect(readFileSync(files[0]!.file, "utf8").trim().split("\n")).toHaveLength(50);
  });
});

describe("secret store", () => {
  it("keeps passwords per connection and forgets them", async () => {
    const s = memorySecrets();
    await s.set("a", "p1");
    expect(await s.get("a")).toBe("p1");
    await s.delete("a");
    expect(await s.get("a")).toBeNull();
  });

  // Writes to the login Keychain, so only when asked: CLIMBOS_TEST_KEYCHAIN=1.
  it.skipIf(process.platform !== "darwin" || process.env.CLIMBOS_TEST_KEYCHAIN !== "1")("round-trips any password through the macOS Keychain", async () => {
    const { macKeychain } = await import("./secrets");
    const k = macKeychain("app.climbos.climbOS.test");
    const pw = `p "a'ss \\ wörd $(x) ;`;
    await k.set("test-account", pw);
    expect(await k.get("test-account")).toBe(pw);
    await k.set("test-account", "");
    expect(await k.get("test-account")).toBe("");
    await k.delete("test-account");
    expect(await k.get("test-account")).toBeNull();
  });
});

// ------------------------------------------------------------ a real PostgreSQL server, when its tools are here

const PG_BIN = (() => {
  const r = spawnSync("sh", ["-c", "command -v initdb pg_ctl pg_dump"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim().split("\n") : null;
})();

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

describe.skipIf(!PG_BIN || !findPgRestore())("a real PostgreSQL server and pg_dump archive", () => {
  let data: string;
  let port: number;
  const env = { ...process.env, PGHOST: "127.0.0.1" };

  beforeAll(async () => {
    data = join(dir(), "pgdata");
    port = await freePort();
    const pw = join(dir(), "pw");
    writeFileSync(pw, "owner-pw\n");
    execFileSync("initdb", ["-D", data, "-U", "owner", "--auth=scram-sha-256", `--pwfile=${pw}`, "-E", "UTF8", "--no-instructions"], { stdio: "ignore" });
    execFileSync("pg_ctl", ["-D", data, "-o", `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, "-w", "-l", join(data, "log"), "start"], { stdio: "ignore" });
    const psql = (sql: string, db = "postgres") => execFileSync("psql", ["-h", "127.0.0.1", "-p", String(port), "-U", "owner", "-d", db, "-v", "ON_ERROR_STOP=1", "-c", sql], { env: { ...env, PGPASSWORD: "owner-pw" }, stdio: "ignore" });
    psql("create database crm");
    psql("create user reader password 'reader-pw'; grant pg_read_all_data to reader;", "crm");
    psql(
      `create table people (id bigint primary key, email text, name text, joined timestamptz);
       insert into people select i, 'real' || i || '@pg.io', 'Real ' || i, timestamptz '2024-01-01 00:00:00+00' + i * interval '1 day' from generate_series(1, 1000) i;`,
      "crm",
    );
  }, 60_000);

  afterAll(() => {
    if (data && existsSync(data)) spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "stop"], { stdio: "ignore" });
  });

  it("reads through node-postgres with keyset pages, as text, read only", async () => {
    const client = await connectPostgres({ id: "x", engine: "postgres", host: "127.0.0.1", port, database: "crm", user: "reader", ssl: "off", created_at: "" }, "reader-pw");
    try {
      expect((await listTables(client)).map((t) => t.label)).toEqual(["people"]);
      const out = dir();
      const chunks = [];
      for await (const ch of dbChunks(client, out, { source: { table: { schema: "public", name: "people" } }, width: 4, cursor: { key: ["990"], rows: 990 }, chunkBytes: 1e6, firstIndex: 0, page: 4 }))
        chunks.push(ch);
      const lines = readFileSync(chunks[0]!.file, "utf8").trim().split("\n");
      expect(lines).toEqual(Array.from({ length: 10 }, (_, i) => `${991 + i},real${991 + i}@pg.io,Real ${991 + i},${new Date(Date.UTC(2024, 0, 1 + 991 + i)).toISOString().slice(0, 10)} 00:00:00+00`));
      expect(chunks.at(-1)!.next).toEqual({ key: ["1000"], rows: 1000 });
      await expect(client.read("create table nope (x int)")).rejects.toThrow(/read-only/);
    } finally {
      await client.close();
    }
    await expect(
      connectPostgres({ id: "x", engine: "postgres", host: "127.0.0.1", port, database: "crm", user: "reader", ssl: "off", created_at: "" }, "wrong"),
    ).rejects.toThrow(/refused the user reader/);
  });

  it("imports a table from a real custom-format pg_dump through pg_restore", async () => {
    const archive = join(dir(), "crm.dump");
    execFileSync("pg_dump", ["-h", "127.0.0.1", "-p", String(port), "-U", "owner", "-Fc", "-f", archive, "crm"], { env: { ...env, PGPASSWORD: "owner-pw" } });
    const pv = await kit.rpc<{ kind: string; table: string; headers: string[]; sample: string[][] }>("climbos_directory_preview", { path: archive });
    expect(pv).toMatchObject({ kind: "pgdump", table: "public.people", headers: ["id", "email", "name", "joined"] });
    expect(pv.sample).toHaveLength(5);
    const { job_id } = await startFile(archive, "Real archive", { table: "public.people" });
    await kit.importTask({ directory_job_id: job_id }, kit.helpers());
    expect((await kit.job(job_id)).progress).toMatchObject({ rows_read: 1000, inserted: 1000 });
  });
});
