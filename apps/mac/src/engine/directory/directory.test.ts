import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CsvStream, guessDirectoryMapping, mergeRows, normaliseDirectoryRow, personKey, type DirectoryRow } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryDelete } from "./delete-job";
import { makeLocalDirectoryImport, type ImportTask } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryModel } from "./merged";
import { DirectoryStore } from "./store";
import { MERGE_FIELDS } from "./model";

// The Mac app's Directory end to end on PGlite (all migrations) and DuckDB:
// importing CSV, SQL dump and SQLite files through the directory_import job,
// progress, rejects, de-duplication, resuming after an interruption, and the
// RPC overrides answering exactly like the SQL functions.

/** Each field's provenance token, expanded from the sparse form (prov + src_tok). */
const EFF = `{${MERGE_FIELDS.map((f) => `'${f}': eff_tok(prov.${f}, src_tok, ${f === "email_status" ? "nullif(email_status, 'unverified')" : f})`).join(", ")}} as prov`;

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let overrides: ReturnType<typeof directoryRpcOverrides>;
let task: ImportTask;
let admin: string;
let ws: string;
let tmp: string;

function req(method: string, path: string, body?: unknown): RestRequest {
  return { method, path, query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub: admin, email: "owner@example.com" } };
}
const viaSql = (path: string, body?: unknown) => handleRest(pg, () => schema, req("POST", path, body));
const viaEngine = (path: string, body?: unknown) => handleRest(pg, () => schema, req("POST", path, body), overrides);
const rpc = async <T = unknown>(name: string, body: unknown = {}) => (await viaEngine(`rpc/${name}`, body)).body as T;

const helpers = (signal?: AbortSignal) => ({ job: { attempts: 1, max_attempts: 3 }, abortSignal: signal });

/** Starts an import of a file on this computer and returns the job and dataset ids. */
async function startImport(path: string, name: string, extra: Record<string, unknown> = {}) {
  const pv = await rpc<{ headers: string[]; table?: string | null }>("climbos_directory_preview", { path, table: extra.table ?? null });
  return rpc<{ dataset_id: string; job_id: string }>("climbos_directory_import_local", {
    name,
    path,
    mapping: guessDirectoryMapping(pv.headers),
    keep_blocked: true,
    ...extra,
  });
}

const job = async (id: string) =>
  (await pg.db.query<{ status: string; progress: Record<string, unknown>; error: string | null }>("select status, progress, error from public.directory_jobs where id = $1", [id])).rows[0]!;
const dataset = async (id: string) => (await pg.db.query<Record<string, unknown>>("select * from public.directory_datasets where id = $1", [id])).rows[0]!;

async function parquet<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const c = await duck.connect();
  try {
    return await rows<T>(c, sql.replace("$people", store.peopleSql()));
  } finally {
    c.closeSync();
  }
}

const CSV1 = [
  "Name,Email,Company,Website,Title,Phone,LinkedIn,City,State,Country",
  "Jane Doe,jane@acme.com,Acme,acme.com,CEO,(512) 867-5309,,Austin,TX,US",
  "Jane D.,JANE@acme.com,,,VP,,https://linkedin.com/in/janedoe,,,",
  "Bob Smith,bob@shop.co.uk,Shop,,Owner,,,London,,United Kingdom",
  '"Multi\nLine",multi@beta.io,Beta,,"Head of ""Growth""",,,Denver,CO,USA',
  "Bad Email,not-an-email,,,,,,,,",
  "No Key,,,,,,,,,",
  "Sup Person,sup@spam.com,Spam,,,,,,,US",
  "Temp Person,temp@mailinator.com,,,,,,,,US",
  "Li Only,,Solo,,Founder,,https://www.linkedin.com/in/li-only,,,US",
  ...Array.from({ length: 30 }, (_, i) => `Person ${i},p${i}@corp${i % 3}.com,Corp ${i % 3},,Engineer,,,Austin,TX,US`),
].join("\n");

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  schema = await loadSchema(pg.db);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  ws = (await viaSql("rpc/create_workspace", { ws_name: "Formkit", ws_slug: "formkit" })).body as string;
  await pg.db.query("insert into public.outreach_platform_suppressions (value, reason, source) values ('sup@spam.com', 'test', 'admin')");
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  overrides = directoryRpcOverrides({ pg, store, model });
  task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, chunkBytes: 400, progressEveryMs: 10, freeBytes: () => 1e12, model });
}, 120_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("importing a CSV on this computer", () => {
  let ds1: string;

  it("reads, normalises, de-duplicates and rejects, reporting progress as it goes", async () => {
    const f = join(tmp, "people.csv");
    writeFileSync(f, CSV1);
    const { job_id, dataset_id } = await startImport(f, "Test people");
    ds1 = dataset_id;
    // What the admin page sees while it runs.
    const seen: Record<string, unknown>[] = [];
    const watch = setInterval(() => void job(job_id).then((j) => seen.push(j.progress)), 2);
    await task({ directory_job_id: job_id }, helpers());
    clearInterval(watch);
    const j = await job(job_id);
    expect(j.status).toBe("done");
    const stages = new Set(seen.map((p) => p.stage));
    expect(stages).toContain("Reading rows");
    expect(seen.some((p) => /^\d+ of ~\d+ rows · .* of .* · .*\/s/.test(String(p.detail)))).toBe(true);
    expect(seen.some((p) => typeof p.percent === "number" && (p.percent as number) > 0 && (p.percent as number) < 100)).toBe(true);
    expect(j.progress.history).toEqual(expect.arrayContaining(["Reading rows", "Removing duplicates", "Writing Parquet"]));
    expect(j.progress).toMatchObject({ percent: 100, rows_read: 39, invalid: 3, suppressed: 1, merged: 1, blocked: 1, inserted: 34 });
    expect(await dataset(dataset_id)).toMatchObject({ status: "ready", rows_read: 39, rows_imported: 34, rows_merged: 1, rows_invalid: 3, rows_suppressed: 1, rows_blocked: 1 });
    // What the clean-up did, for the summary (and the throwaway inbox refused).
    expect(j.progress.cleaned).toMatchObject({ title: 2, throwaway_email: 1, phone_code: 1 });
    expect((j.progress.history as string[]).some((h) => /^Clean-up: .*wrote out abbreviations in 2 job titles.*rejected 1 throwaway emails/.test(h))).toBe(true);

    // Jane: one person, the first row's values kept, the second's LinkedIn filling the gap.
    const [jane] = await parquet(`select * from $people where email = 'jane@acme.com'`);
    expect(jane).toMatchObject({ full_name: "Jane Doe", title: "Chief Executive Officer", linkedin_url: "https://www.linkedin.com/in/janedoe", phone: "+15128675309", country: "US", dataset_ids: [dataset_id] });
    const [bob] = await parquet(`select region_blocked, country from $people where email = 'bob@shop.co.uk'`);
    expect(bob).toEqual({ region_blocked: true, country: "GB" });
    const [multi] = await parquet(`select full_name, title from $people where email = 'multi@beta.io'`);
    expect(multi).toEqual({ full_name: "Multi Line", title: 'Head of "Growth"' });
    expect(await parquet(`select count(*) as n from $people where email = 'sup@spam.com'`)).toEqual([{ n: 0 }]);
    expect(store.manifest.totals).toMatchObject({ people: 34, blocked: 1, available: 33 });

    // Rejects, with reasons; the suppressed row keeps nothing about the person.
    const rejects = readFileSync(join(store.root, "rejects", `${dataset_id}.csv`), "utf8");
    expect(rejects).toContain("The email address isn't valid.");
    expect(rejects).toContain("No email address or LinkedIn profile.");
    expect(rejects).toContain("On the suppression list");
    expect(rejects).toContain("Throwaway email address");
    expect(rejects).not.toContain("Sup Person");
    expect(String(j.progress.note)).toContain("4 rejected rows");
  });

  it("merges a second dataset into the people already there", async () => {
    const f = join(tmp, "more.csv");
    writeFileSync(f, ["Email,Name,Title,Country", "jane@acme.com,Jane Other,CTO,", "new@acme.com,New Person,Analyst,US"].join("\n"));
    const { job_id, dataset_id } = await startImport(f, "More people");
    await task({ directory_job_id: job_id }, helpers());
    expect((await job(job_id)).progress).toMatchObject({ inserted: 1, merged: 1 });
    // Field rules (Plan 10.17): same trust, so the newer dataset's values win; what it doesn't have stays, and every field says where it came from.
    const [jane] = await parquet<{ title: string; full_name: string; phone: string; dataset_ids: string[]; id: number; prov: Record<string, string> }>(
      `select title, full_name, phone, dataset_ids, id, ${EFF} from $people where email = 'jane@acme.com'`,
    );
    expect(jane).toMatchObject({ title: "Chief Technology Officer", full_name: "Jane Other", phone: "+15128675309", dataset_ids: [ds1, dataset_id] });
    expect(jane!.prov.title).toMatch(new RegExp(`^ds:${dataset_id}\\|\\d+\\|0\\|1\\|$`));
    expect(jane!.prov.phone).toMatch(new RegExp(`^ds:${ds1}\\|`));
    const [fresh] = await parquet<{ id: number }>(`select id from $people where email = 'new@acme.com'`);
    expect(fresh!.id).toBeGreaterThan(34);
    expect(store.manifest.totals.people).toBe(35);
  });

  it("answers directory_search, company matches and the admin overview like the SQL functions", async () => {
    // The same file through the web worker's path into PGlite, for comparison.
    // As apps/worker/src/tasks/directory.ts does: CsvStream, normaliseDirectoryRow, merge within the chunk, directory_import_rows.
    const csv = new CsvStream();
    const [headers, ...cells] = [...csv.push(CSV1), ...csv.end()];
    const mapping = guessDirectoryMapping(headers!);
    const merged = new Map<string, DirectoryRow>();
    for (const c of cells) {
      const r = normaliseDirectoryRow(c, mapping, headers!);
      if (!r.ok) continue;
      const had = merged.get(personKey(r.row));
      merged.set(personKey(r.row), had ? mergeRows(had, r.row) : r.row);
    }
    await pg.db.query("select public.directory_import_rows($1, $2::jsonb, true)", [ds1, JSON.stringify([...merged.values()])]);
    await pg.db.query("insert into public.suppressions (workspace_id, value, reason) values ($1, 'corp1.com', 'test')", [ws]).catch(async () => {
      await pg.db.query("insert into public.suppressions (workspace_id, value) values ($1, 'corp1.com')", [ws]);
    });
    await pg.db.query("insert into public.contacts (workspace_id, full_name, email) values ($1, 'P0', 'p0@corp0.com')", [ws]);
    // Leave out the people only the second dataset added (the SQL table doesn't have them) and Jane's merged title and name (newer wins here).
    // The engine also sends the full email, phone and LinkedIn (climbOS is team-only); the hosted SQL still masks, so those are compared apart.
    const FULL = ["email", "phone", "phone_display", "linkedin_url"];
    const sqlShape = <T extends Record<string, unknown>>(r: T) => Object.fromEntries(Object.entries(r).filter(([k]) => !FULL.includes(k)));
    const tidy = (rs: Record<string, unknown>[]) =>
      rs
        .filter((r) => r.email_masked !== "n•••@acme.com")
        .map(sqlShape)
        .map(({ person_id: _p, contact_id, job_title, full_name, ...r }): Record<string, unknown> => ({
          ...r,
          contact: contact_id ? "yes" : "no",
          job_title: r.email_masked === "j•••@acme.com" ? "-" : job_title,
          full_name: r.email_masked === "j•••@acme.com" ? "-" : full_name,
        }))
        .sort((a, b) => String(a.email_masked ?? a.full_name).localeCompare(String(b.email_masked ?? b.full_name)));
    for (const filters of [{}, { q: "jane" }, { q: "eng corp" }, { country_q: "us" }, { company_q: "acme.com" }, { title_q: "growth" }, { city_q: "aust", state_q: "tx" }, { domain_q: "https://www.corp2.com" }]) {
      const body = { ws, lim: 100, ...filters };
      const a = (await viaSql("rpc/directory_search", body)).body as Record<string, unknown>[];
      const b = (await viaEngine("rpc/directory_search", body)).body as Record<string, unknown>[];
      expect(a.length, JSON.stringify(filters)).toBeGreaterThan(0);
      expect(tidy(b), JSON.stringify(filters)).toEqual(tidy(a));
      expect(Object.keys(b[0] ?? {}).sort(), JSON.stringify(filters)).toEqual([...Object.keys(a[0] ?? {}), ...FULL].sort());
    }
    const jane = ((await viaEngine("rpc/directory_search", { ws, q: "jane" })).body as Record<string, unknown>[]).find((r) => r.email_masked === "j•••@acme.com");
    expect(jane).toMatchObject({ email: "jane@acme.com", phone: "+15128675309", phone_display: "+1 512 867 5309", linkedin_url: "https://www.linkedin.com/in/janedoe" });
    // Paging with after_id walks the whole list without repeats.
    const page1 = (await viaEngine("rpc/directory_search", { ws, lim: 10 })).body as { person_id: number }[];
    const page2 = (await viaEngine("rpc/directory_search", { ws, lim: 10, after_id: page1.at(-1)!.person_id })).body as { person_id: number }[];
    expect(page1).toHaveLength(10);
    expect(page2[0]!.person_id).toBeGreaterThan(page1.at(-1)!.person_id);

    const company = (await pg.db.query<{ id: string }>("insert into public.companies (workspace_id, name, domain) values ($1, 'Corp', 'corp0.com') returning id", [ws])).rows[0]!.id;
    const ca = (await viaSql("rpc/directory_company_matches", { ws, company, lim: 5 })).body as { total: number; people: Record<string, unknown>[] };
    const cb = (await viaEngine("rpc/directory_company_matches", { ws, company, lim: 5 })).body as { total: number; people: Record<string, unknown>[] };
    expect({ ...cb, people: cb.people.map(({ person_id: _p, ...r }) => sqlShape(r)) }).toEqual({ ...ca, people: ca.people.map(({ person_id: _p, ...r }) => r) });
    expect(cb.people.every((p) => typeof p.email === "string" && !String(p.email).includes("•"))).toBe(true);
    expect(cb.total).toBe(10);

    const oa = (await viaSql("rpc/admin_directory_overview")).body as Record<string, Record<string, unknown>>;
    const ob = (await viaEngine("rpc/admin_directory_overview")).body as Record<string, Record<string, unknown>>;
    // The Mac adds its merged companies (Admin › Directory's Companies count); everything else has the SQL shape.
    expect(Object.keys(ob).filter((k) => k !== "companies").sort()).toEqual(Object.keys(oa).sort());
    expect(ob).toHaveProperty("companies");
    expect(Object.keys(ob.totals!).sort()).toEqual(Object.keys(oa.totals!).sort());
    expect(Object.keys(ob.size_bytes!).sort()).toEqual(Object.keys(oa.size_bytes!).sort());
    expect(ob.totals).toMatchObject({ people: 35, blocked: 1 });
    await pg.db.query("delete from public.directory_people");
  });

  it("adds people to leads through the database function, and erases people from the files", async () => {
    const [jane] = await parquet<{ id: number }>(`select id from $people where email = 'jane@acme.com'`);
    const [bob] = await parquet<{ id: number }>(`select id from $people where email = 'bob@shop.co.uk'`);
    const r = (await viaEngine("rpc/directory_add_to_leads", { ws, people: [jane!.id, bob!.id] })).body as { added: number; skipped: number };
    expect(r).toMatchObject({ added: 1, skipped: 1 });
    const contact = (await pg.db.query("select email, full_name from public.contacts where workspace_id = $1 and email = 'jane@acme.com'", [ws])).rows[0];
    expect(contact).toEqual({ email: "jane@acme.com", full_name: "Jane Other" });
    expect((await viaEngine("rpc/directory_add_to_leads", { ws, people: [jane!.id] })).body).toMatchObject({ added: 0, already: 1 });

    const erased = (await viaEngine("rpc/admin_directory_erase", { email_in: "Jane@Acme.com" })).body;
    expect(erased).toEqual({ removed: 1, suppressed: true });
    await store.settled();
    expect(await parquet(`select count(*) as n from $people where email = 'jane@acme.com'`)).toEqual([{ n: 0 }]);
    expect(store.manifest.pending_erase).toEqual([]);
    const hits = (await viaEngine("rpc/directory_search", { ws, q: "jane" })).body as unknown[];
    expect(hits).toEqual([]);
  });

  it("deletes a dataset: people only in it go, the rest stay", async () => {
    const [{ id }] = (await pg.db.query<{ id: string }>("select id from public.directory_datasets where name = 'More people'")).rows as [{ id: string }];
    const r = (await viaEngine("rpc/admin_directory_delete_dataset", { dataset_in: id })).body as { job_id: string; queued: boolean };
    expect(r.queued).toBe(true);
    // The deletion runs as a job (delete-job.test.ts covers its progress and resuming).
    await makeLocalDirectoryDelete({ pg, store, log: { info: () => {}, warn: () => {} }, progressEveryMs: 10 })({ directory_job_id: r.job_id }, helpers());
    expect((await job(r.job_id)).progress).toMatchObject({ people_removed: 1, people_kept: 0, stage: "Done" });
    expect(await parquet(`select count(*) as n from $people where email = 'new@acme.com'`)).toEqual([{ n: 0 }]);
    expect(store.manifest.totals.people).toBe(33);
  });
});

describe("resuming", () => {
  it("carries on from its checkpoint after climbOS closes mid-import, without counting rows twice", async () => {
    const f = join(tmp, "big.csv");
    writeFileSync(f, ["email,name", ...Array.from({ length: 400 }, (_, i) => `r${i}@resume.com,Resume ${i}`)].join("\n"));
    const { job_id, dataset_id } = await startImport(f, "Resume test");
    const stop = new AbortController();
    const watch = setInterval(() => void job(job_id).then((j) => ((j.progress.checkpoint as { chunk?: number } | undefined)?.chunk ?? 0) >= 3 && stop.abort()), 1);
    await expect(task({ directory_job_id: job_id }, helpers(stop.signal))).rejects.toThrow(/carries on/);
    clearInterval(watch);
    const paused = await job(job_id);
    expect(paused.status).toBe("queued");
    expect(paused.progress.stage).toBe("Paused");
    const cp = paused.progress.checkpoint as { chunk: number; phase: string };
    expect(cp.phase).toBe("read");
    expect(cp.chunk).toBeGreaterThanOrEqual(3);
    expect(paused.progress.rows_read).toBeLessThan(400);

    await task({ directory_job_id: job_id }, helpers());
    const done = await job(job_id);
    expect(done.status).toBe("done");
    expect(done.progress).toMatchObject({ rows_read: 400, inserted: 400, merged: 0 });
    expect(await parquet(`select count(*) as n, count(distinct email) as d from $people where list_contains(dataset_ids, '${dataset_id}')`)).toEqual([{ n: 400, d: 400 }]);
    expect(existsSync(join(store.root, "imports", job_id))).toBe(false);
  });
});

describe("SQL dumps and SQLite files", () => {
  it("imports a pg_dump table without running it", async () => {
    const f = join(tmp, "dump.sql");
    writeFileSync(
      f,
      [
        "-- PostgreSQL database dump",
        "CREATE TABLE public.leads (id integer, email text, full_name text, country text);",
        "CREATE TABLE public.other (x int);",
        "COPY public.leads (id, email, full_name, country) FROM stdin;",
        "1\tdump1@sql.com\tDump One\tUS",
        "2\tdump2@sql.com\tDump\\tTwo\tCA",
        "\\.",
        "DROP TABLE public.leads;",
        "",
      ].join("\n"),
    );
    const pv = await rpc<{ kind: string; tables: { name: string }[]; headers: string[] }>("climbos_directory_preview", { path: f });
    expect(pv.kind).toBe("sql");
    expect(pv.tables.map((t) => t.name)).toEqual(["public.leads", "public.other"]);
    const { job_id } = await startImport(f, "Dump", { table: "public.leads" });
    await task({ directory_job_id: job_id }, helpers());
    expect((await job(job_id)).status).toBe("done");
    expect(await parquet(`select email, full_name, country from $people where email like 'dump%' order by email`)).toEqual([
      { email: "dump1@sql.com", full_name: "Dump One", country: "US" },
      { email: "dump2@sql.com", full_name: "Dump Two", country: "CA" },
    ]);
  });

  it("imports a SQLite table", async () => {
    const f = join(tmp, "leads.sqlite");
    const { DatabaseSync } = (await import("node:sqlite")) as unknown as { DatabaseSync: new (p: string) => { exec(s: string): void; close(): void } };
    const db = new DatabaseSync(f);
    db.exec("create table people (email text, name text, title text); insert into people values ('lite1@db.com', 'Lite One', 'CEO'), ('lite2@db.com', 'Lite Two', null);");
    db.close();
    const pv = await rpc<{ kind: string; table: string; headers: string[] }>("climbos_directory_preview", { path: f });
    expect(pv).toMatchObject({ kind: "sqlite", table: "people", headers: ["email", "name", "title"] });
    const { job_id } = await startImport(f, "SQLite", { table: "people" });
    await task({ directory_job_id: job_id }, helpers());
    expect((await job(job_id)).status).toBe("done");
    expect(await parquet(`select email, full_name, title from $people where email like 'lite%' order by email`)).toEqual([
      { email: "lite1@db.com", full_name: "Lite One", title: "Chief Executive Officer" },
      { email: "lite2@db.com", full_name: "Lite Two", title: null },
    ]);
  });

  it("refuses imports from non-staff and bad mappings", async () => {
    const f = join(tmp, "people.csv");
    await expect(rpc("climbos_directory_import_local", { name: "x", path: f, mapping: { "0": "full_name" } })).rejects.toThrow(/Email or LinkedIn/);
    const stranger = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('x@example.com', '{}') returning id")).rows[0]!.id;
    await expect(
      handleRest(pg, () => schema, { ...req("POST", "rpc/climbos_directory_preview", { path: f }), claims: { sub: stranger } }, overrides),
    ).rejects.toThrow(/staff/);
  });
});
