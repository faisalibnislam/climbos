import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "./duck";
import { latestPerKey, lit, partitionBudgetSql, rows } from "./duck";
import { dirBytes } from "./store";
import { dirHost } from "./host";
import { indexResources } from "../compute/boost";
import { withStub } from "./schema";
import { BLOCKED_LIST_SQL, COMPANY_VALUE_KEY_SQL, type OverlaySql } from "./ai-clean/overlay";

// The search table (docs/Plan.md 10.17, "searches across the whole database
// in a few seconds"): one narrow row per visible person with everything
// Directory search filters, sorts and counts on already worked out (seniority
// and department from the title, the email class, company facts, keyword
// strings), so a search reads a few small columns instead of working out
// regular expressions and joins over 300M people each time. Region-blocked
// people and invalid emails aren't in it.
//
// Layout like people: search/v<N>/part=<country>/*.parquet (a country filter
// reads only its folders), small delta files for records a batch of changes
// recomputed (newest per id wins, `deleted` hides one), and sample.parquet,
// about 1% of rows, for facet counts on very large directories (marked as
// estimates). Built after an import or a rebuild; erasure rewrites the files
// that held the person.
//
// Beside each version, text/ holds a Tantivy index of the keyword strings
// (kn, kt, kc) on disk (src-tauri/directory/src/text_index.rs): keyword and
// name searches ask it for the matching ids instead of scanning every
// person's words. It's kept in step with deltas and erasure.

type Manifest = {
  version: number;
  base: string | null;
  delta: string[];
  delta_seq: number;
  rows: number;
  sample_rows: number;
  bytes: number;
  updated_at: string;
  /** The keyword and name index (Tantivy) of this version, relative to the root: "v<N>/text" (absent on older builds). */
  text?: string | null;
};

/** A stored job start ("2017-06-01", "2017-06", "2017") as the day filters use: a month's 1st, a year's 1 January. */
export const JOB_START_DAY = (col: string) =>
  `case length(${col}) when 10 then try_cast(${col} as date) when 7 then try_cast(${col} || '-01' as date) when 4 then try_cast(${col} || '-01-01' as date) end`;

/** Lower-case words of a text, as " word word " so a word prefix is `contains(x, ' ' || prefix)`. */
const words = (col: string) => `' ' || trim(regexp_replace(lower(strip_accents(coalesce(${col}, ''))), '[^a-z0-9]+', ' ', 'g')) || ' '`;

export const SEARCH_COLUMNS = [
  "id", "full_name", "title", "company_name", "company_domain", "city", "state", "country", "email", "email_domain", "email_status", "has_phone",
  "linkedin_url", "sources", "updated_at", "seniority", "department", "email_class", "has_work_email", "technologies", "industry", "employees_n",
  "revenue_n", "founded_y", "kn", "kt", "kc",
  // Job start (as stored, with its precision, and the day filters use) and the rounded centre of the geo location.
  "job_start_date", "job_start_d", "geo_lat", "geo_lng",
] as const;
const COLS = SEARCH_COLUMNS.join(", ");

/**
 * The search rows of `people` (people columns), with company facts from `companies`. With `clean` (the AI clean-up's
 * applied suggestions, ai-clean/overlay.ts) a cleaned title's seniority and department, a cleaned place, a company name's
 * group name and a cleaned industry replace what the rules worked out; the merged records themselves never change. A
 * cleaned place in a blocked region hides the person (it never shows anyone the import blocked).
 */
export function searchRowsSql(people: string, companies: string | null, clean: OverlaySql | null = null): string {
  const t = clean?.title ?? null;
  const cn = clean?.company ?? null;
  const pl = clean?.place ?? null;
  const ind = clean?.industry ?? null;
  // A place with a street was cleaned under a hash of its key (ai-clean/job.ts streetKey()): only those rows compute it.
  const place = (col: "city" | "state" | "country") => (pl ? `case when op.key is not null then op.${col} when oh.key is not null then oh.${col} else p.${col} end` : `p.${col}`);
  const company = cn ? "coalesce(oc.name, p.company_name)" : "p.company_name";
  return `(
  select p.id, p.full_name, p.title, ${company} as company_name, p.company_domain, ${place("city")} as city, ${place("state")} as state, ${place("country")} as country,
    p.email, p.email_domain, p.email_status,
    p.phone is not null as has_phone, p.linkedin_url, len(p.dataset_ids) as sources, p.updated_at,
    -- A seniority or department column of the file wins; then the AI clean-up's reading of the title, then the title rules.
    coalesce(p.seniority, ${t ? "ot.seniority, seniority_of(p.title)" : "seniority_of(p.title)"}) as seniority, coalesce(p.department, ${t ? "ot.department, department_of(p.title)" : "department_of(p.title)"}) as department,
    coalesce(email_class(p.email, p.company_domain, p.company_name), case when p.other_emails is not null then 'role' end) as email_class,
    coalesce(list_bool_or(list_transform(p.emails, e -> e.kind = 'work')), email_class(p.email, p.company_domain, p.company_name) = 'work', false) as has_work_email,
    technologies_of(p.extra) as technologies,
    ${companies ? "co.industry, co.employees_n, co.revenue_n, co.founded_y" : "null::varchar as industry, null::bigint as employees_n, null::bigint as revenue_n, null::integer as founded_y"},
    ${words("p.full_name")} as kn, ${words("p.title")} as kt, ${words(company)} as kc,
    p.job_start_date, ${JOB_START_DAY("p.job_start_date")} as job_start_d,
    -- The centre, already rounded to two decimals when stored (never more precise).
    round(try_cast(split_part(split_part(p.geo, ';', 1), ',', 1) as double), 2) as geo_lat, round(try_cast(split_part(split_part(p.geo, ';', 1), ',', 2) as double), 2) as geo_lng
  from ${people} p
  ${companies ? `left join (select c.key, ${ind ? "coalesce(oi.industry, industry_std(c.industry))" : "industry_std(c.industry)"} as industry, employees_num(c.employees) as employees_n, revenue_num(c.revenue) as revenue_n, founded_year(c.founded) as founded_y
    from ${companies} c ${ind ? `left join ${ind} oi on oi.key = aic_key(c.industry)` : ""}) co on co.key = 'd:' || p.company_domain` : ""}
  ${t ? `left join ${t} ot on ot.key = aic_key(p.title)` : ""}
  ${cn ? `left join ${cn} oc on oc.key = ${COMPANY_VALUE_KEY_SQL("p")}` : ""}
  ${pl ? `left join ${pl} op on op.key = aic_place_key(p.city, p.state, p.country)` : ""}
  ${pl ? `left join (select * from ${pl} where starts_with(key, 'h:')) oh on oh.key = case when regexp_matches(coalesce(p.city, '') || coalesce(p.state, ''), '[0-9]') then 'h:' || sha256(aic_place_key(p.city, p.state, p.country)) end` : ""}
  where not p.region_blocked and p.email_status <> 'invalid'${pl ? ` and (coalesce(op.country, oh.country) is null or not list_contains(${BLOCKED_LIST_SQL}, coalesce(op.country, oh.country)))` : ""}
)`;
}

export class SearchTable {
  manifest: Manifest;
  private file: string;
  /** The AI clean-up's applied suggestions, joined when rows are built (ai-clean/overlay.ts). */
  overlay: (() => OverlaySql | null) | null = null;

  constructor(readonly root: string) {
    mkdirSync(join(root, "delta"), { recursive: true });
    this.file = join(root, "manifest.json");
    this.manifest = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as Manifest)
      : { version: 0, base: null, delta: [], delta_seq: 1, rows: 0, sample_rows: 0, bytes: 0, updated_at: new Date().toISOString() };
  }

  get ready(): boolean {
    return !!this.manifest.base;
  }

  /** Reads the manifest again (a backup restore put back the files). */
  reload(): void {
    mkdirSync(join(this.root, "delta"), { recursive: true });
    if (existsSync(this.file)) this.manifest = JSON.parse(readFileSync(this.file, "utf8")) as Manifest;
    else this.manifest = { version: 0, base: null, delta: [], delta_seq: 1, rows: 0, sample_rows: 0, bytes: 0, updated_at: new Date().toISOString() };
  }

  private save(next: Partial<Manifest>): void {
    this.manifest = { ...this.manifest, ...next, updated_at: new Date().toISOString() };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.manifest, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }

  private deltaSql(): string | null {
    const d = this.manifest.delta;
    if (!d.length) return null;
    return latestPerKey(`read_parquet(${withStub(this.root, "search-delta", d.map((f) => join(this.root, f)))}, union_by_name = true, hive_partitioning = false)`, "id");
  }

  /** The current search rows (version overlaid with deltas), with `part` (country or 'none') for folder pruning. */
  sql(): string {
    const m = this.manifest;
    const base = `(select ${COLS}, part from read_parquet(${withStub(this.root, "search", [join(this.root, m.base!, "rows", "**", "*.parquet")])}, hive_partitioning = true, union_by_name = true))`;
    const delta = this.deltaSql();
    if (!delta) return base;
    return `(select * from ${base} b anti join ${delta} x on x.id = b.id
      union all by name select ${COLS}, coalesce(country, 'none') as part from ${delta} d where not d.deleted)`;
  }

  /** The keyword index folder, when this version has one. */
  textPath(): string | null {
    const t = this.manifest.text;
    return this.manifest.base && t && t.startsWith(`${this.manifest.base}/`) ? join(this.root, t) : null;
  }

  /** Builds the keyword index of the current version (after build(), or for a version made before stage 2). */
  async buildText(c: DuckDBConnection, onDocs?: (docs: number) => void): Promise<number> {
    if (!this.manifest.base) return 0;
    const base = this.manifest.base;
    const path = join(this.root, base, "text");
    const off = onDocs ? dirHost().on("dir.index.progress", (e) => e.path === path && onDocs(Number(e.docs))) : () => {};
    try {
      const sql = `select id, kn, kt, kc from read_parquet(${lit(join(this.root, base, "rows", "**", "*.parquet"))}, hive_partitioning = false)`;
      const r = await dirHost().request<{ docs: number }>("dir.index.build", { db: c.db, sql, path, ...indexResources() });
      // The deltas made since are folded in too.
      for (const d of this.manifest.delta) await this.indexDelta(c, join(this.root, d));
      if (this.manifest.base === base) this.save({ text: `${base}/text` });
      return r.docs;
    } finally {
      off();
    }
  }

  private async indexDelta(c: DuckDBConnection, file: string): Promise<void> {
    const path = this.textPath() ?? (this.manifest.base ? join(this.root, this.manifest.base, "text") : null);
    if (!path || !existsSync(path)) return;
    await dirHost().request("dir.index.update", { db: c.db, path, sql: `select id, kn, kt, kc, deleted from read_parquet(${lit(file)})` });
  }

  /** About 1% of the rows (at least 50,000, at most 3M), for facet estimates. */
  sampleSql(): string | null {
    const m = this.manifest;
    if (!m.base || !m.sample_rows) return null;
    return `(select ${COLS}, coalesce(country, 'none') as part from read_parquet(${withStub(this.root, "search", [join(this.root, m.base, "sample.parquet")])}, union_by_name = true, hive_partitioning = false))`;
  }

  /** Builds the whole table from people and companies (one pass, written by country). */
  async build(c: DuckDBConnection, people: string, companies: string | null, run: (sql: string) => Promise<void> = (s) => c.run(s).then(() => undefined)): Promise<number> {
    const version = this.manifest.version + 1;
    const rel = `v${version}`;
    const out = join(this.root, rel);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    await c.run(partitionBudgetSql(16));
    await run(
      `copy (select ${COLS}, coalesce(country, 'none') as part from ${searchRowsSql(people, companies, this.overlay?.() ?? null)})
       to ${lit(join(out, "rows"))} (format parquet, compression zstd, partition_by (part), row_group_size 50000)`,
    );
    // Nobody to show (everyone region-blocked or invalid): an empty file, so the rows can still be read.
    const rowsDir = join(out, "rows");
    if (!existsSync(rowsDir) || !(readdirSync(rowsDir, { recursive: true }) as string[]).some((f) => f.endsWith(".parquet"))) {
      mkdirSync(join(rowsDir, "part=none"), { recursive: true });
      await c.run(`copy (select ${COLS} from ${searchRowsSql(people, companies)} where false) to ${lit(join(rowsDir, "part=none", "empty.parquet"))} (format parquet)`);
    }
    const [{ n }] = (await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(join(out, "rows", "**", "*.parquet"))})`)) as [{ n: number }];
    const sampleRows = Math.min(3_000_000, Math.max(50_000, Math.ceil(n * 0.01)));
    let sample = 0;
    if (n > sampleRows * 2) {
      await c.run(`copy (select * exclude (part) from read_parquet(${lit(join(out, "rows", "**", "*.parquet"))}, hive_partitioning = true) using sample ${sampleRows} rows (reservoir, 7))
        to ${lit(join(out, "sample.parquet"))} (format parquet, compression zstd)`);
      sample = sampleRows;
    }
    // The keyword index of the new rows, before the version switches (searches use the old one meanwhile).
    await dirHost().request("dir.index.build", {
      db: c.db,
      sql: `select id, kn, kt, kc from read_parquet(${lit(join(out, "rows", "**", "*.parquet"))}, hive_partitioning = false)`,
      path: join(out, "text"),
      ...indexResources(),
    });
    // The rows' folder is what sql() reads: base = v<N> (rows/ and sample.parquet below it).
    const old = this.manifest.base;
    for (const f of this.manifest.delta) rmSync(join(this.root, f), { force: true });
    this.save({ version, base: rel, delta: [], rows: n, sample_rows: sample, bytes: dirBytes(out), text: `${rel}/text` });
    if (old && old !== rel) {
      await dirHost().request("dir.index.forget", { path: join(this.root, old, "text") }).catch(() => {});
      rmSync(join(this.root, old), { recursive: true, force: true });
    }
    return n;
  }

  /** Recomputes the search rows of these people (a relation with column id) into a delta; ids no longer visible are hidden. */
  async refresh(c: DuckDBConnection, ids: string, people: string, companies: string | null): Promise<number> {
    if (!this.manifest.base) return 0;
    const seq = this.manifest.delta_seq;
    const rel = join("delta", `d${String(seq).padStart(6, "0")}.parquet`);
    const file = join(this.root, rel);
    // The rows first: a person no longer visible (blocked, invalid, or hidden by a cleaned place) is marked deleted.
    await c.run(`create or replace temp table st_rows as select ${COLS}, false as deleted, ${seq} as seq
      from ${searchRowsSql(`(select * from ${people} where id in (select id from ${ids}))`, companies, this.overlay?.() ?? null)}`);
    await c.run(`copy (
        select * from st_rows
        union all by name
        select i.id, true as deleted, ${seq} as seq from (select distinct id from ${ids}) i anti join st_rows v on v.id = i.id
      ) to ${lit(`${file}.tmp`)} (format parquet, compression zstd)`);
    await c.run("drop table if exists st_rows");
    renameSync(`${file}.tmp`, file);
    const [{ n }] = (await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(file)})`)) as [{ n: number }];
    if (!n) {
      rmSync(file, { force: true });
      return 0;
    }
    this.save({ delta: [...this.manifest.delta, rel], delta_seq: seq + 1, bytes: this.manifest.bytes + statSync(file).size });
    // The keyword index follows: these people's words replaced, hidden ones removed.
    await this.indexDelta(c, file);
    return n;
  }

  /** Erasure: rewrites the files (version, sample, deltas) that hold these people. */
  async erase(c: DuckDBConnection, ids: number[]): Promise<void> {
    if (!this.manifest.base || !ids.length) return;
    const list = ids.join(", ");
    const base = join(this.root, this.manifest.base);
    const files = (await rows<{ f: string }>(c, `select distinct filename as f from read_parquet(${lit(join(base, "rows", "**", "*.parquet"))}, filename = true, hive_partitioning = false) where id in (${list})`)).map((r) => r.f);
    const extra = [join(base, "sample.parquet"), ...this.manifest.delta.map((d) => join(this.root, d))].filter((f) => existsSync(f));
    for (const f of [...files, ...extra]) {
      await c.run(`copy (select * from read_parquet(${lit(f)}, hive_partitioning = false) where id not in (${list})) to ${lit(`${f}.tmp`)} (format parquet, compression zstd)`);
      renameSync(`${f}.tmp`, f);
    }
    // Erased people leave the keyword index too (merged out of its files).
    const text = this.textPath();
    if (text && existsSync(text)) await dirHost().request("dir.index.erase", { path: text, ids });
  }

  /** Files of the current version (tests). */
  files(): string[] {
    if (!this.manifest.base) return [];
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".parquet") && out.push(join(d, e.name));
    };
    walk(join(this.root, this.manifest.base));
    return out;
  }
}
