// The worker's directory_import and directory_enrich tasks against the real
// migrations (PGlite), with a fake Storage reader that streams a generated CSV
// in uneven pieces and a fake email check and web search.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeDirectoryEnrich, makeDirectoryImport, type DirectoryFiles } from "../apps/worker/src/tasks/directory";
import type { EmailCheck, SearchResult } from "@climbos/leads";

let db: PGlite;
let staff: string;

const quiet = createLog({ level: "error", write: () => {} });
const ctx = (attempts = 1) => ({ log: quiet, attempts, maxAttempts: 3 });
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const svc = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, args)).rows);
const asStaff = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => as(db, { userId: staff }, async (tx) => (await tx.query<T>(sql, args)).rows);

/**
 * A CSV of `n` people: every 10th row repeats an earlier email (with a new
 * title), every 7th is in Germany, every 50th has no email, names have accents
 * so multi-byte characters get cut between pieces.
 */
function makeCsv(n: number, tag = "a"): { text: string; expected: { rows: number; dupes: number; blocked: number; invalid: number } } {
  const lines = ["First Name,Last Name,Email,Company,Website,Title,Phone,City,State,Country,Employees"];
  let dupes = 0;
  let blocked = 0;
  let invalid = 0;
  const blockedEmails = new Set<string>();
  for (let i = 1; i <= n; i++) {
    if (i % 50 === 0) {
      lines.push(`Nö,Email${i},,Some Co,,Clerk,,,,US,1`);
      invalid++;
      continue;
    }
    const dup = i % 10 === 0 && i > 10;
    const k = dup ? i - 9 : i;
    const de = k % 7 === 0;
    const email = `person${k}@${tag}company${k % 500}.com`;
    if (dup) dupes++;
    else if (de) {
      blocked++;
      blockedEmails.add(email);
    }
    lines.push(
      [`Zoë${k}`, `Müller-${k}`, email, `"Company ${k % 500}, Inc"`, `https://${tag}company${k % 500}.com`, dup ? "Director" : "Manager",
        de ? "+49 30 1234567" : "(415) 867-0100", "Austin", "TX", de ? "Deutschland" : "United States", "11-50"].join(","),
    );
  }
  return { text: `${lines.join("\r\n")}\r\n`, expected: { rows: n, dupes, blocked, invalid } };
}

/** Streams the text as UTF-8 in pieces of uneven sizes. failAfter: throws once that many bytes have gone out. */
function fakeFiles(text: string, opts: { failAfter?: number; onPiece?: (sent: number) => Promise<void> } = {}) {
  const removed: string[] = [];
  const files: DirectoryFiles = {
    readFile: async () => {
      const bytes = new TextEncoder().encode(text);
      return (async function* () {
        let at = 0;
        let i = 0;
        while (at < bytes.length) {
          const size = [1, 7, 4096, 333, 65536, 13][i++ % 6]!;
          if (opts.failAfter !== undefined && at >= opts.failAfter) throw new Error("connection reset");
          yield bytes.subarray(at, at + size);
          at += size;
          await opts.onPiece?.(at);
        }
      })();
    },
    removeFile: async (path) => {
      removed.push(path);
    },
  };
  return { files, removed };
}

async function startImport(name: string, keepBlocked = true) {
  const [{ d }] = await asStaff<{ d: { id: string; path: string } }>("select public.admin_directory_create_dataset($1, 'Test', null, 'people.csv', 1000) as d", [name]);
  await svc("insert into storage.objects (bucket_id, name) values ('directory-imports', $1)", [d!.path]);
  const mapping = { 0: "first_name", 1: "last_name", 2: "email", 3: "company", 4: "website", 5: "title", 6: "phone", 7: "city", 8: "state", 9: "country", 10: "extra" };
  const [{ j }] = await asStaff<{ j: string }>("select public.admin_directory_start_import($1, $2::jsonb, '[]', $3) as j", [d!.id, JSON.stringify(mapping), keepBlocked]);
  return { dataset: d!.id, path: d!.path, job: j! };
}

const job = async (id: string) =>
  (await svc<{ status: string; progress: Record<string, number>; result: Record<string, number> | null; error: string | null; attempts: number }>(
    "select status, progress, result, error, attempts from public.directory_jobs where id = $1",
    [id],
  ))[0]!;

beforeAll(async () => {
  db = await freshDatabase();
  staff = await createUser(db, "faisalibnislam@gmail.com");
  await asStaff("select public.claim_first_admin()");
});

describe("directory_import", () => {
  it("streams a big file in chunks, merges duplicates, blocks German rows and removes the file", async () => {
    const { text, expected } = makeCsv(12_000);
    const { dataset, path, job: id } = await startImport("Big");
    const { files, removed } = fakeFiles(text);
    await makeDirectoryImport({ db: workerDb(), files, chunkRows: 2000 })({ directory_job_id: id }, ctx());

    const j = await job(id);
    expect(j.status).toBe("done");
    const unique = expected.rows - expected.invalid - expected.dupes;
    expect(j.result).toMatchObject({ rows_read: expected.rows, inserted: unique, merged: expected.dupes, invalid: expected.invalid, suppressed: 0 });
    // Blocked counts every blocked row, the repeats of blocked people too.
    expect(j.result!.blocked).toBeGreaterThanOrEqual(expected.blocked);
    expect(j.result!.bytes_read).toBe(new TextEncoder().encode(text).length);

    const [counts] = await svc<{ people: number; blocked: number }>(
      "select count(*)::int as people, (count(*) filter (where region_blocked))::int as blocked from public.directory_people where $1 = any (dataset_ids)",
      [dataset],
    );
    expect(counts).toEqual({ people: unique, blocked: expected.blocked });
    // Accents survive being cut between pieces; repeats only filled gaps.
    const [p11] = await svc("select first_name, last_name, title, phone, country, company_name, company_domain, extra from public.directory_people where email = 'person11@acompany11.com'");
    expect(p11).toEqual({
      first_name: "Zoë11", last_name: "Müller-11", title: "Manager", phone: "+14158670100", country: "US",
      company_name: "Company 11, Inc", company_domain: "acompany11.com", extra: { Employees: "11-50" },
    });
    const [p14] = await svc("select country, region_blocked from public.directory_people where email = 'person14@acompany14.com'");
    expect(p14).toEqual({ country: "DE", region_blocked: true });

    const [ds] = await svc("select status, file_path, rows_read, rows_imported, rows_invalid from public.directory_datasets where id = $1", [dataset]);
    expect(ds).toEqual({ status: "ready", file_path: null, rows_read: expected.rows, rows_imported: unique, rows_invalid: expected.invalid });
    expect(removed).toEqual([path]);
  });

  it("carries on after the last saved chunk when a run fails, without counting rows twice", async () => {
    const { text, expected } = makeCsv(5_000, "b");
    const { dataset, job: id } = await startImport("Flaky", false);
    const first = fakeFiles(text, { failAfter: Math.floor(text.length / 2) });
    await expect(makeDirectoryImport({ db: workerDb(), files: first.files, chunkRows: 1000 })({ directory_job_id: id }, ctx(1))).rejects.toThrow(/connection reset/);
    const mid = await job(id);
    expect(mid.status).toBe("queued");
    expect(mid.progress.rows_read).toBeGreaterThan(0);
    expect(mid.progress.rows_read % 1000).toBe(0);

    const second = fakeFiles(text);
    await makeDirectoryImport({ db: workerDb(), files: second.files, chunkRows: 1000 })({ directory_job_id: id }, ctx(2));
    const j = await job(id);
    expect(j.status).toBe("done");
    expect(j.attempts).toBe(2);
    const unique = expected.rows - expected.invalid - expected.dupes;
    // keep_blocked off: blocked people are counted, not stored.
    expect(j.result).toMatchObject({ rows_read: expected.rows, inserted: unique - expected.blocked, invalid: expected.invalid });
    const [counts] = await svc<{ people: number; blocked: number }>(
      "select count(*)::int as people, (count(*) filter (where region_blocked))::int as blocked from public.directory_people where $1 = any (dataset_ids)",
      [dataset],
    );
    expect(counts).toEqual({ people: unique - expected.blocked, blocked: 0 });
  });

  it("stops when staff stop the job, and fails for good without a way to read files", async () => {
    const { text } = makeCsv(6_000, "c");
    const stopped = await startImport("Stopped");
    const { files } = fakeFiles(text, {
      onPiece: async (sent) => {
        if (sent > text.length / 3) await asStaff("select public.admin_directory_stop_job($1) where exists (select 1)", [stopped.job]).catch(() => {});
      },
    });
    await makeDirectoryImport({ db: workerDb(), files, chunkRows: 500 })({ directory_job_id: stopped.job }, ctx());
    const j = await job(stopped.job);
    expect([j.status, j.error]).toEqual(["failed", "Stopped by staff."]);
    expect(j.progress.rows_read).toBeLessThan(6_000);
    expect((await svc("select status from public.directory_datasets where id = $1", [stopped.dataset]))[0]).toEqual({ status: "failed" });

    const noFiles = await startImport("No storage");
    await makeDirectoryImport({ db: workerDb(), files: null })({ directory_job_id: noFiles.job }, ctx());
    const n = await job(noFiles.job);
    expect(n.status).toBe("failed");
    expect(n.error).toMatch(/SUPABASE_URL/);
    expect((await svc("select status, error from public.directory_datasets where id = $1", [noFiles.dataset]))[0]).toMatchObject({ status: "failed" });
  });

  it("ignores payloads that name no job", async () => {
    await expect(makeDirectoryImport({ db: workerDb(), files: null })({ nope: 1 }, ctx())).resolves.toBeUndefined();
  });
});

describe("directory_enrich", () => {
  it("checks emails and finds LinkedIn profiles within the budget, skipping blocked people", async () => {
    const [{ d }] = await asStaff<{ d: { id: string } }>("select public.admin_directory_create_dataset('Small', null, null, 'small.csv', 10) as d");
    await svc("select public.directory_import_rows($1, $2::jsonb)", [
      d!.id,
      JSON.stringify([
        { email: "ok1@good.example", full_name: "Ana Bell", company_name: "Good Co", company_domain: "good.example" },
        { email: "ok2@good.example", full_name: "Cy Dane", company_name: "Good Co", company_domain: "good.example" },
        { email: "bad@nomail.example", full_name: "Ed Fox", company_name: "No Mail" },
        { email: "ok3@good.example", full_name: "Gil Hart", company_name: "Good Co" },
        { email: "eu@firma.de", full_name: "Ida Jung", company_name: "Firma" },
      ]),
    ]);
    const [{ j }] = await asStaff<{ j: string }>("select public.admin_directory_start_enrich($1, 100, 2) as j", [d!.id]);
    const searched: string[] = [];
    const checkEmail = async (email: string): Promise<EmailCheck> => {
      const bad = email.endsWith("@nomail.example");
      return { email, status: bad ? "invalid" : "valid", reason: bad ? "The domain doesn't accept email." : "Looks deliverable.", checks: { syntax: true, disposable: false, role: false, mx: !bad, mxHosts: [] } };
    };
    const webSearch = () => async (query: string): Promise<SearchResult[]> => {
      searched.push(query);
      const name = query.match(/^"([^"]+)"/)![1]!;
      return [{ title: `${name} - Sales - Good Co | LinkedIn`, url: `https://www.linkedin.com/in/${name.toLowerCase().replace(/ /g, "-")}`, snippet: "Good Co" }];
    };
    await makeDirectoryEnrich({
      db: workerDb(),
      checkEmail,
      reacher: null,
      loadSearch: async () => ({ provider: "serper", apiKey: "test" }),
      webSearch,
      batchSize: 2,
    })({ directory_job_id: j }, ctx());

    const done = await job(j!);
    expect(done.status).toBe("done");
    expect(done.result).toMatchObject({ processed: 4, valid: 3, invalid: 1, searches_used: 2, linkedin_found: 2, finished: true });
    expect(searched).toHaveLength(2);
    const people = await svc<{ email: string; email_status: string; linkedin_url: string | null; enriched: boolean }>(
      "select email, email_status, linkedin_url, enriched_at is not null as enriched from public.directory_people where $1 = any (dataset_ids) order by id",
      [d!.id],
    );
    expect(people).toEqual([
      { email: "ok1@good.example", email_status: "valid", linkedin_url: "https://www.linkedin.com/in/ana-bell", enriched: true },
      { email: "ok2@good.example", email_status: "valid", linkedin_url: "https://www.linkedin.com/in/cy-dane", enriched: true },
      { email: "bad@nomail.example", email_status: "invalid", linkedin_url: null, enriched: true },
      // The search budget (2) was spent.
      { email: "ok3@good.example", email_status: "valid", linkedin_url: null, enriched: true },
      // Blocked people are never checked.
      { email: "eu@firma.de", email_status: "unverified", linkedin_url: null, enriched: false },
    ]);
    const [{ enrichment }] = await svc<{ enrichment: Record<string, any> }>("select enrichment from public.directory_people where email = 'ok1@good.example'");
    expect(enrichment!.email_check).toMatchObject({ status: "valid", source: "checks", mx: true });
    expect(enrichment!.linkedin_url).toMatchObject({ source: "web_search" });

    // Run again: nobody is left to check.
    const [{ j: again }] = await asStaff<{ j: string }>("select public.admin_directory_start_enrich($1, 100, 0) as j", [d!.id]);
    await makeDirectoryEnrich({ db: workerDb(), checkEmail, reacher: null })({ directory_job_id: again }, ctx());
    expect((await job(again!)).result).toMatchObject({ processed: 0, finished: true });
  });

  it("stops at its time budget and says so", async () => {
    const [{ j }] = await asStaff<{ j: string }>("select public.admin_directory_start_enrich(null, 100, 0, true) as j");
    let t = 0;
    await makeDirectoryEnrich({
      db: workerDb(),
      checkEmail: async (email) => ({ email, status: "valid", reason: "ok", checks: { syntax: true, disposable: false, role: false, mx: true, mxHosts: [] } }),
      reacher: null,
      batchSize: 1,
      timeBudgetMs: 2_500,
      now: () => (t += 1_000),
    })({ directory_job_id: j }, ctx());
    const r = (await job(j!)).result!;
    expect(r).toMatchObject({ stopped_early: true, finished: false });
    expect(r.processed).toBeGreaterThan(0);
  });
});
