import { execFile } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import type { PGlite } from "@electric-sql/pglite";
import { assertPublicUrl } from "@climbos/leads";
import { countryCode } from "@climbos/leads/directory";
import type { DuckDBConnection } from "./duck";
import { lit, rows } from "./duck";
import type { ImportLog, ImportTask } from "./import";
import type { DirectoryModel } from "./merged";
import { COMPANY_FIELDS, datasetSource, token } from "./model";
import type { DirectoryStore } from "./store";

// A company-only dataset into the Directory (1.1.02): People Data Labs' free
// company dataset, one click from Admin › Directory. The job kind is
// directory_company_import, on the Directory's one queue like every import.
//
// People Data Labs, checked 2026-12-01 (https://docs.peopledatalabs.com/docs/free-company-dataset,
// https://www.peopledatalabs.com/company-dataset): CC BY 4.0, "you may use this data for any
// purpose", crediting People Data Labs; about 22 to 24 million companies with id, name,
// website, industry, size, founded, locality, region, country and linkedin_url; CSV or JSON,
// compressed. It's handed out through a form (country and use case; the download link is shown
// or emailed), so there is no fixed address: the admin pastes the link the form gave them.
//
// Steps, each resumable after climbOS quits:
//   1. Downloading: the size is shown before anything starts (pdlCheck); the file is
//      fetched with HTTP ranges into a .part file, so a stopped download carries on.
//   2. Unpacking: gzip (streamed) and zip (macOS ditto); a 7-Zip archive is refused with
//      what to do instead.
//   3. Reading companies: DuckDB reads the file where it is (never whole into memory)
//      into one Parquet file sorted by company key, under the Directory's memory cap.
//   4. Building companies: the Directory's companies are rebuilt with these rows as
//      company rows (no people), lowest priority below anything people or edits say.
// Companies are keyed by their domain (else name, country and town) like every other
// Directory company, so the same company from people and from this dataset is one record.

export const PDL_DATASET_URL = "https://www.peopledatalabs.com/company-dataset";
export const PDL_LICENCE = "CC BY 4.0: People Data Labs Free Company Dataset (peopledatalabs.com). Credit People Data Labs wherever it is shown.";

export type CompanyImportDeps = {
  db: PGlite;
  store: DirectoryStore;
  model: DirectoryModel;
  log: ImportLog;
  fetch?: typeof fetch;
  progressEveryMs?: number;
  /** Unzips an archive into a folder (default: macOS ditto). */
  unzip?: (file: string, into: string) => Promise<void>;
  /** Public-address check of the download link (tests replace it). */
  checkUrl?: (url: string) => Promise<void>;
};

type Phase = "download" | "unpack" | "read" | "build";
const STAGE: Record<Phase, string> = { download: "Downloading", unpack: "Unpacking", read: "Reading companies", build: "Building companies" };
const ORDER: Phase[] = ["download", "unpack", "read", "build"];
export const COMPANY_IMPORT_STAGES = ORDER.map((p) => STAGE[p]);

class Stopped extends Error {}
class Paused extends Error {}
class Permanent extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(1)} MB`);

/** The link's file: its size (when the server says), name and whether a stopped download can carry on. */
export async function pdlCheck(url: string, deps: { fetch?: typeof fetch; checkUrl?: (url: string) => Promise<void> } = {}): Promise<{ bytes: number | null; filename: string; resumable: boolean }> {
  if (!/^https:\/\//i.test(url)) throw new Permanent("Paste the https download link People Data Labs gave you.");
  await (deps.checkUrl ?? ((u: string) => assertPublicUrl(u, true).then(() => undefined)))(url);
  const f = deps.fetch ?? fetch;
  // Some storage links refuse HEAD: a one-byte range answers the same questions.
  let res = await f(url, { method: "HEAD", redirect: "follow" });
  if (!res.ok) res = await f(url, { headers: { Range: "bytes=0-0" }, redirect: "follow" });
  if (!res.ok && res.status !== 206) throw new Permanent(`The link answered ${res.status}. Links from People Data Labs expire: get a new one from their form.`);
  void res.body?.cancel().catch(() => {});
  const range = res.headers.get("content-range")?.match(/\/(\d+)$/)?.[1];
  const length = range ?? (res.status === 200 ? res.headers.get("content-length") : null);
  const disposition = res.headers.get("content-disposition")?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1];
  const filename = basename(decodeURIComponent(disposition ?? new URL(res.url || url).pathname)).slice(0, 200) || "pdl-company-dataset";
  return { bytes: length && /^\d+$/.test(length) ? Number(length) : null, filename, resumable: res.status === 206 || /bytes/i.test(res.headers.get("accept-ranges") ?? "") };
}

/** What kind of file this is, from its first bytes. */
export function sniff(file: string): "gzip" | "zip" | "7z" | "json" | "csv" {
  const fd = openSync(file, "r");
  const buf = Buffer.alloc(8);
  try {
    readSync(fd, buf, 0, 8, 0);
  } finally {
    closeSync(fd);
  }
  if (buf[0] === 0x1f && buf[1] === 0x8b) return "gzip";
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return "zip";
  if (buf.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return "7z";
  const first = buf.toString("utf8").trimStart()[0];
  return first === "{" || first === "[" ? "json" : "csv";
}

const DATA_FILE = /\.(csv|tsv|txt|json|jsonl|ndjson)$/i;

/** The biggest data file in a folder (an archive's contents). */
function biggestDataFile(dir: string): string | null {
  let best: { path: string; bytes: number } | null = null;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "__MACOSX") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (DATA_FILE.test(e.name)) {
        const bytes = statSync(p).size;
        if (!best || bytes > best.bytes) best = { path: p, bytes };
      }
    }
  };
  walk(dir);
  return (best as { path: string } | null)?.path ?? null;
}

const dittoUnzip = (file: string, into: string) =>
  new Promise<void>((resolve, reject) => execFile("ditto", ["-x", "-k", file, into], { timeout: 6 * 3600_000 }, (err) => (err ? reject(new Error(`Unzipping failed: ${err.message.slice(0, 200)}`)) : resolve())));

/** The columns PDL's dataset has; a file without a name and a website or LinkedIn page isn't it. */
const PDL_COLUMNS = ["id", "name", "website", "industry", "size", "founded", "locality", "region", "country", "linkedin_url"] as const;

/** The SELECT that turns PDL rows (a relation with PDL's columns as text) into the Directory's company rows. */
export function pdlCompanyRowsSql(relation: string, tok: string): string {
  const domain = `nullif(regexp_replace(regexp_replace(lower(trim(coalesce(website, ''))), '^(https?://)?(www\\.)?', ''), '[/?#:].*$', ''), '')`;
  const text = (c: string) => `nullif(trim(${c}), '')`;
  return `
    select key, 0::bigint as sk, ${lit(tok)} as tok, ${COMPANY_FIELDS.join(", ")} from (
      select
        case when domain is not null and contains(domain, '.') then 'd:' || domain
             when co_key(name) is not null then 'n:' || co_key(name) || '|' || coalesce(country, '') || '|' || coalesce(lower(city), '') end as key,
        name, case when contains(coalesce(domain, ''), '.') then domain end as domain,
        case when contains(coalesce(domain, ''), '.') then 'https://' || domain end as website,
        null::varchar as phone, city, state, country, industry, employees, null::varchar as revenue, founded, linkedin_url
      from (
        select ${text("name")} as name, ${domain} as domain, ${text("locality")} as city, ${text("region")} as state,
          m.code as country, ${text("industry")} as industry, ${text("size")} as employees,
          case when regexp_full_match(trim(coalesce(founded, '')), '[0-9]{4}(\\.0)?') then left(trim(founded), 4) end as founded,
          case when nullif(trim(linkedin_url), '') is not null then 'https://www.' || regexp_replace(lower(trim(linkedin_url)), '^(https?://)?(www\\.)?', '') end as linkedin_url
        from ${relation} r left join m_pdl_country m on m.cname = lower(trim(r.country))
      )
    ) where key is not null and name is not null`;
}

type JobRow = { id: string; dataset_id: string; payload: { url?: string; dataset_name?: string; bytes?: number | null }; progress: Record<string, unknown> | null };

export function makeLocalCompanyImport(deps: CompanyImportDeps): ImportTask {
  const every = deps.progressEveryMs ?? 500;
  const unzip = deps.unzip ?? dittoUnzip;
  return async (payload, helpers) => {
    const id = (payload as { directory_job_id?: unknown } | null)?.directory_job_id;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const db = deps.db;
    const job = (
      await db.query<JobRow>(
        `update public.directory_jobs set status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
          where id = $1 and kind = 'directory_company_import' and status in ('queued', 'running')
          returning id, dataset_id, payload, progress`,
        [id],
      )
    ).rows[0];
    if (!job) return;
    const work = join(deps.store.root, "downloads", job.id);
    mkdirSync(work, { recursive: true });
    const prev = job.progress ?? {};
    const cp = { phase: ((prev.checkpoint as { phase?: Phase } | undefined)?.phase ?? "download") as Phase, file: (prev.checkpoint as { file?: string } | undefined)?.file ?? null };
    const history: string[] = Array.isArray(prev.history) ? (prev.history as string[]).slice(-8) : [];
    const p = { stage: STAGE[cp.phase], detail: "Starting", percent: 0, bytes_read: 0, bytes_total: (job.payload.bytes ?? null) as number | null, companies: Number(prev.companies ?? 0) || 0, note: undefined as string | undefined };
    let stopped = false;
    let lastWrite = Promise.resolve();
    const snapshot = () => ({ ...p, history, checkpoint: cp, at: new Date().toISOString() });
    const save = async () => {
      const r = await db.query<{ status: string }>("update public.directory_jobs set progress = $2::jsonb, updated_at = now() where id = $1 returning status", [job.id, JSON.stringify(snapshot())]);
      if (r.rows[0]?.status !== "running") stopped = true;
    };
    const tick = setInterval(() => {
      lastWrite = lastWrite.then(save).catch(() => {});
    }, every);
    const stage = (phase: Phase, detail: string, percent: number) => {
      if (p.stage !== STAGE[phase] && !history.includes(p.stage)) history.push(p.stage);
      p.stage = STAGE[phase];
      p.detail = detail;
      p.percent = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
    };
    const check = () => {
      if (stopped) throw new Stopped("Stopped by staff.");
      if (helpers.abortSignal?.aborted) throw new Paused("climbOS is closing.");
    };
    const at = (phase: Phase, within: number) => (ORDER.indexOf(phase) * 25 + within * 25);
    let c: DuckDBConnection | null = null;
    try {
      const url = job.payload.url;
      const download = join(work, "download.part");
      const done = join(work, "download.bin");

      // ------------------------------------------------------------ 1. download
      if (cp.phase === "download") {
        if (!url) throw new Permanent("The download link is gone. Start the import again with a new link.");
        if (!existsSync(done)) {
          await (deps.checkUrl ?? ((u: string) => assertPublicUrl(u, true).then(() => undefined)))(url);
          const have = existsSync(download) ? statSync(download).size : 0;
          stage("download", have ? `Carrying on from ${size(have)}` : "Connecting", at("download", 0));
          const res = await (deps.fetch ?? fetch)(url, { headers: have ? { Range: `bytes=${have}-` } : {}, redirect: "follow", signal: helpers.abortSignal });
          if (res.status === 416) {
            // Already whole.
          } else if (!res.ok || !res.body) {
            throw new Permanent(`The link answered ${res.status}. Links from People Data Labs expire: get a new one from their form.`);
          } else {
            const resumed = res.status === 206;
            if (have && !resumed) rmSync(download, { force: true });
            const total = Number(res.headers.get("content-range")?.match(/\/(\d+)$/)?.[1] ?? 0) || (Number(res.headers.get("content-length") ?? 0) || 0) + (resumed ? have : 0) || p.bytes_total;
            p.bytes_total = total || null;
            let got = resumed ? have : 0;
            const started = Date.now();
            const out = createWriteStream(download, { flags: resumed ? "a" : "w" });
            const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>);
            body.on("data", (chunk: Buffer) => {
              got += chunk.length;
              p.bytes_read = got;
              const rate = (got - (resumed ? have : 0)) / Math.max(1, (Date.now() - started) / 1000);
              const left = total && rate > 0 ? Math.round((total - got) / rate / 60) : null;
              stage("download", `${size(got)}${total ? ` of ${size(total)}` : ""}${left !== null ? `, about ${left} min left` : ""}; the size of the file is what's slow`, at("download", total ? got / total : 0));
              if (stopped || helpers.abortSignal?.aborted) body.destroy(new Error("interrupted"));
            });
            try {
              await pipeline(body, out);
            } catch (e) {
              check();
              throw e;
            }
            if (total && statSync(download).size < total) throw new Error("The download ended early; it carries on from here on the next try.");
          }
          renameSync(download, done);
        }
        // The link (which may carry a temporary token) isn't kept once the file is here.
        await db.query("update public.directory_jobs set payload = payload - 'url', updated_at = now() where id = $1", [job.id]);
        cp.phase = "unpack";
        await save();
      }
      check();

      // ------------------------------------------------------------ 2. unpack
      if (cp.phase === "unpack") {
        stage("unpack", "Looking at the file", at("unpack", 0));
        const kind = sniff(done);
        if (kind === "7z") throw new Permanent("This is a 7-Zip archive, which climbOS can't unpack. Unpack it with 7-Zip or The Unarchiver, then import the file from Upload a dataset.");
        let data = done;
        if (kind === "gzip") {
          stage("unpack", "Unpacking (gzip)", at("unpack", 0.1));
          data = join(work, "data");
          await pipeline(createReadStream(done), createGunzip(), createWriteStream(data));
        } else if (kind === "zip") {
          stage("unpack", "Unpacking (zip); a big archive takes a few minutes", at("unpack", 0.1));
          const dir = join(work, "unzipped");
          rmSync(dir, { recursive: true, force: true });
          mkdirSync(dir, { recursive: true });
          await unzip(done, dir);
          data = biggestDataFile(dir) ?? "";
          if (!data) throw new Permanent("The archive has no CSV or JSON file in it.");
        }
        if (data !== done) rmSync(done, { force: true });
        cp.file = data;
        cp.phase = "read";
        await save();
      }
      check();

      // ------------------------------------------------------------ 3. read
      const ds = job.dataset_id;
      const outDir = deps.model.companySourceRoot;
      const outFile = join(outDir, `${ds}.parquet`);
      if (cp.phase === "read") {
        const file = cp.file;
        if (!file || !existsSync(file)) throw new Permanent("The downloaded file is gone. Start the import again.");
        stage("read", "Reading the file's columns", at("read", 0));
        c = await deps.model.connect();
        const kind = sniff(file);
        const source =
          kind === "json"
            ? `(select * from read_json(${lit(file)}, format = 'auto', records = true, maximum_object_size = 16777216, ignore_errors = true))`
            : `(select * from read_csv(${lit(file)}, header = true, all_varchar = true, sample_size = 20000, ignore_errors = true, max_line_size = 4194304))`;
        const cols = (await rows<{ column_name: string }>(c, `describe select * from ${source} limit 0`)).map((r) => r.column_name.toLowerCase());
        if (!cols.includes("name") || !(cols.includes("website") || cols.includes("linkedin_url"))) {
          throw new Permanent(`This doesn't look like People Data Labs' company dataset (columns: ${cols.slice(0, 12).join(", ")}).`);
        }
        const relation = `(select ${PDL_COLUMNS.map((k) => (cols.includes(k) ? `cast(${k} as varchar) as ${k}` : `null::varchar as ${k}`)).join(", ")} from ${source})`;
        // Countries as the Directory writes them (two-letter codes).
        const countries = (await rows<{ v: string }>(c, `select distinct lower(trim(country)) as v from ${relation} where country is not null`)).map((r) => r.v).slice(0, 2000);
        await c.run("create or replace temp table m_pdl_country (cname varchar, code varchar)");
        const pairs = countries.map((n) => [n, countryCode(n)] as const).filter((x): x is readonly [string, string] => !!x[1]);
        if (pairs.length) await c.run(`insert into m_pdl_country values ${pairs.map(([n, code]) => `(${lit(n)}, ${lit(code)})`).join(", ")}`);
        stage("read", "Writing companies to Parquet, sorted by company; DuckDB spills to disk to stay within its memory cap", at("read", 0.2));
        mkdirSync(outDir, { recursive: true });
        const tok = token({ source: datasetSource(ds), at: Date.now(), verified: false, confidence: 0.6, ref: ds });
        await c.run(`copy (${pdlCompanyRowsSql(relation, tok)} order by key) to ${lit(`${outFile}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
        renameSync(`${outFile}.tmp`, outFile);
        const [n] = await rows<{ n: number }>(c, `select count(*)::bigint as n from read_parquet(${lit(outFile)})`);
        p.companies = Number(n?.n ?? 0);
        writeFileSync(join(outDir, `${ds}.rows`), String(p.companies));
        c.closeSync();
        c = null;
        rmSync(file, { force: true });
        await db.query("update public.directory_datasets set rows_read = $2, rows_imported = $2, updated_at = now() where id = $1", [ds, p.companies]);
        cp.phase = "build";
        await save();
      }
      check();

      // ------------------------------------------------------------ 4. build
      stage("build", `Building ${p.companies.toLocaleString("en")} companies with the Directory's people; done in batches so memory stays within its cap`, at("build", 0.1));
      await deps.store.withLock(async () => {
        const conn = await deps.model.connect();
        try {
          await deps.model.buildCompanies(conn);
        } finally {
          conn.closeSync();
        }
      });
      await db.query("update public.directory_datasets set status = 'ready', error = null, imported_at = now(), updated_at = now() where id = $1", [ds]);
      clearInterval(tick);
      await lastWrite;
      if (!history.includes(STAGE.build)) history.push(STAGE.build);
      p.stage = "Done";
      p.detail = `${p.companies.toLocaleString("en")} companies from People Data Labs`;
      p.percent = 100;
      const final = { ...snapshot(), checkpoint: undefined };
      await db.query("update public.directory_jobs set status = 'done', result = $2::jsonb, progress = $2::jsonb, error = null, finished_at = now(), updated_at = now() where id = $1 and status = 'running'", [
        job.id,
        JSON.stringify(final),
      ]);
      rmSync(work, { recursive: true, force: true });
      deps.log.info("directory company import done", { job: job.id, companies: p.companies });
    } catch (e) {
      clearInterval(tick);
      await lastWrite;
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof Stopped || (stopped && /interrupt/i.test(message))) return;
      if (e instanceof Paused || helpers.abortSignal?.aborted) {
        p.stage = "Paused";
        p.detail = "climbOS closed. It carries on from here when climbOS opens again.";
        await db.query("update public.directory_jobs set status = 'queued', progress = $2::jsonb, updated_at = now() where id = $1 and status = 'running'", [job.id, JSON.stringify(snapshot())]);
        throw new Error("Paused while climbOS closes; it carries on at the next launch.");
      }
      const final = e instanceof Permanent || helpers.job.attempts >= helpers.job.max_attempts;
      deps.log.warn("directory company import failed", { job: job.id, final, error: message });
      await db.query(
        `update public.directory_jobs set status = $2, error = left($3, 1000), progress = $4::jsonb,
           finished_at = case when $2 = 'failed' then now() end, updated_at = now() where id = $1 and status = 'running'`,
        [job.id, final ? "failed" : "queued", message, JSON.stringify(snapshot())],
      );
      if (final) {
        await db.query("update public.directory_datasets set status = 'failed', error = left($2, 1000), updated_at = now() where id = $1 and status = 'importing'", [job.dataset_id, message]);
        rmSync(work, { recursive: true, force: true });
        return;
      }
      throw e;
    } finally {
      clearInterval(tick);
      c?.closeSync();
    }
  };
}

