import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirBytes } from "./store";
import { join } from "node:path";
import type { DuckDBConnection } from "./duck";
import { latestPerKey, lit, partitionedCopy, rows } from "./duck";
import { COMPANY_FIELDS, COMPANY_PROV_TYPE } from "./model";

// Merged companies (docs/Plan.md 10.17): one record per company, built from
// the merged people who work there plus company change rows (edits and
// findings), with the same field rules and provenance as people. A company's
// key is its domain ("d:acme.com") or, without one, its name and place
// ("n:acme|US|austin"). Stored as companies/v<N>.parquet plus small delta
// files for batches of changes, like people.

export const COMPANY_COLUMNS = [
  ["key", "varchar"],
  ...COMPANY_FIELDS.map((f) => [f, "varchar"] as const),
  ["people", "bigint"],
  ["visible_people", "bigint"],
  ["prov", COMPANY_PROV_TYPE],
  ["merged_keys", "varchar[]"],
  ["updated_at", "timestamp"],
] as const;
const COLS = COMPANY_COLUMNS.map(([c]) => c).join(", ");

/** A person's company key, from people columns. */
export const COMPANY_KEY_SQL = `case when company_domain is not null then 'd:' || company_domain
  when co_key(company_name) is not null then 'n:' || co_key(company_name) || '|' || coalesce(country, '') || '|' || coalesce(lower(city), '') end`;

type Manifest = { version: number; base: string | null; delta: string[]; delta_seq: number; companies: number; bytes: number; updated_at: string };

export class CompanyStore {
  manifest: Manifest;
  private file: string;

  constructor(readonly root: string) {
    mkdirSync(join(root, "delta"), { recursive: true });
    this.file = join(root, "manifest.json");
    this.manifest = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as Manifest)
      : { version: 0, base: null, delta: [], delta_seq: 1, companies: 0, bytes: 0, updated_at: new Date().toISOString() };
  }

  /** Reads the manifest again (a backup restore put back the files). */
  reload(): void {
    mkdirSync(join(this.root, "delta"), { recursive: true });
    this.manifest = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as Manifest)
      : { version: 0, base: null, delta: [], delta_seq: 1, companies: 0, bytes: 0, updated_at: new Date().toISOString() };
  }

  private save(next: Partial<Manifest>): void {
    this.manifest = { ...this.manifest, ...next, updated_at: new Date().toISOString() };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.manifest, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** The current companies (version overlaid with deltas). */
  sql(): string {
    const m = this.manifest;
    const base = m.base
      ? `(select ${COLS} from read_parquet(${lit(m.base.endsWith(".parquet") ? join(this.root, m.base) : join(this.root, m.base, "*.parquet"))}, union_by_name = true))`
      : `(select ${COMPANY_COLUMNS.map(([c, t]) => `null::${t} as ${c}`).join(", ")} where false)`;
    if (!m.delta.length) return base;
    const delta = latestPerKey(`read_parquet([${m.delta.map((f) => lit(join(this.root, f))).join(", ")}], union_by_name = true)`, "key");
    return `(select ${COLS} from ${base} b anti join ${delta} x on x.key = b.key union all by name select ${COLS} from ${delta} d where not d.deleted)`;
  }

  /**
   * The SELECT that builds companies with these keys (all when `keys` is
   * null) from `people` and `changes` (wide company change rows: key, sk,
   * tok, and one column per field), with `alias` (key -> root key) applied.
   */
  /** Company rows from people (and company change rows), before merging: key, k0, src, sk, the fields and their tokens. */
  static rowsSql(people: string, changes: string, alias: string): string {
    const fieldTok = (f: string) => `case when ${f} is not null then t end`;
    const fromPeople = `
      select coalesce(a.root, k0) as key, k0, 'row' as src, id as sk, region_blocked,
        company_name as name, company_domain as domain, website, null::varchar as phone, city, state, country,
        extra_of(extra, '(company[ _-]?)?(industry|sector)') as industry,
        extra_of(extra, '(employees|employee[ _-]?count|company[ _-]?size|headcount|staff)') as employees,
        extra_of(extra, '((annual|company)[ _-]?)?revenue') as revenue,
        extra_of(extra, '(founded|founded[ _-]?year|year[ _-]?founded|established)') as founded,
        norm_social('linkedin.com/company', extra_of(extra, 'company[ _-]?linkedin([ _-]?(url|page))?')) as linkedin_url,
        coalesce(prov.company_name, src_tok, prov.company_domain, prov.email, legacy_tok(dataset_ids, created_at)) as t
      from (select ${COMPANY_KEY_SQL} as k0, * from ${people}) p left join ${alias} a on a.key = p.k0
      where k0 is not null`;
    return `
      select key, k0, src, sk, region_blocked, ${COMPANY_FIELDS.join(", ")}, ${COMPANY_FIELDS.map((f) => `${fieldTok(f)} as t_${f}`).join(", ")} from (${fromPeople})
      union all by name
      select coalesce(a.root, c.key) as key, c.key as k0, 'change' as src, c.sk, null::boolean as region_blocked, ${COMPANY_FIELDS.map((f) => `c.${f}`).join(", ")},
        ${COMPANY_FIELDS.map((f) => `case when c.${f} is not null then c.tok end as t_${f}`).join(", ")}
      from ${changes} c left join ${alias} a on a.key = c.key`;
  }

  static buildSql(people: string, changes: string, alias: string, keys: string | null, rowsOverride?: string): string {
    const pick = (f: string) => `arg_max(coalesce(${f}, ''), tok_rank(t_${f}, -sk)) filter (where t_${f} is not null) as v_${f}, arg_max(t_${f}, tok_rank(t_${f}, -sk)) filter (where t_${f} is not null) as p_${f}`;
    const rowsSql = CompanyStore.rowsSql(people, changes, alias);
    const filtered = rowsOverride ?? (keys ? `(select * from (${rowsSql}) where key in (select key from ${keys}))` : `(${rowsSql})`);
    // Where most of a company's people are: counted per place first (this spills to disk; mode() per company doesn't).
    const places = `(select key as pkey, arg_max(city, n) as m_city, arg_max(state, n) as m_state, arg_max(country, n) as m_country from (
        select key, city, state, country, count(*) as n from ${filtered} where src = 'row' and (city is not null or country is not null) group by all)
      group by key)`;
    return `
select key,
  nullif(v_name, '') as name, coalesce(nullif(v_domain, ''), case when starts_with(key, 'd:') then substr(key, 3) end) as domain,
  nullif(v_website, '') as website, nullif(v_phone, '') as phone,
  coalesce(nullif(v_city, ''), m_city) as city, coalesce(nullif(v_state, ''), m_state) as state, coalesce(nullif(v_country, ''), m_country) as country,
  ${["industry", "employees", "revenue", "founded", "linkedin_url"].map((f) => `nullif(v_${f}, '') as ${f}`).join(", ")},
  people, visible_people,
  {${COMPANY_FIELDS.map((f) => `'${f}': ${["city", "state", "country"].includes(f) ? `coalesce(p_${f}, case when m_${f} is not null then 'people|0|0|1|' end)` : `p_${f}`}`).join(", ")}}::${COMPANY_PROV_TYPE} as prov,
  nullif(list_filter(keys_all, x -> x <> key), []) as merged_keys,
  now()::timestamp as updated_at
from (
  select key,
    ${COMPANY_FIELDS.filter((f) => !["city", "state", "country"].includes(f)).map(pick).join(",\n    ")},
    ${["city", "state", "country"].map((f) => `arg_max(coalesce(${f}, ''), tok_rank(t_${f}, -sk)) filter (where t_${f} is not null and src = 'change') as v_${f}, arg_max(t_${f}, tok_rank(t_${f}, -sk)) filter (where t_${f} is not null and src = 'change') as p_${f}`).join(",\n    ")},
    count(*) filter (where src = 'row') as people,
    count(*) filter (where src = 'row' and not region_blocked) as visible_people,
    list_distinct(list(k0)) as keys_all
  from ${filtered}
  group by key
) g left join ${places} pl on pl.pkey = g.key
where people > 0 or v_name is not null`;
  }

  /** Builds every company from scratch. */
  /**
   * Builds every company from scratch: the people's company rows are split
   * into batches by a hash of the company key, and each batch is merged on its
   * own, so memory stays within the cap at any size (the aggregates per
   * company hold text and don't spill well).
   */
  async build(c: DuckDBConnection, people: string, changes: string, alias: string, peopleCount = 0, perBucket = 1_500_000): Promise<number> {
    const version = this.manifest.version + 1;
    const rel = `v${version}`;
    const out = join(this.root, rel);
    const split = join(this.root, `split-${version}`);
    rmSync(out, { recursive: true, force: true });
    rmSync(split, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const buckets = Math.max(1, Math.ceil(peopleCount / perBucket));
    // The rows (people and change rows) once, as buildSql's input, split by key.
    const marker = "__ROWS__";
    const sql = CompanyStore.buildSql(people, changes, alias, null, marker);
    await partitionedCopy(c, {
      select: `select *, hash(key) % ${buckets} as bucket from (${CompanyStore.rowsSql(people, changes, alias)})`,
      col: "bucket",
      n: buckets,
      out: split,
      tmp: `${split}.tmp`,
      options: "format parquet, compression zstd, row_group_size 20000",
    });
    const parts = existsSync(split) ? readdirSync(split) : [];
    for (let i = 0; i < parts.length; i++) {
      const input = `(select * from read_parquet(${lit(join(split, parts[i]!, "*.parquet"))}, hive_partitioning = false))`;
      await c.run(`copy (${sql.replaceAll(marker, input)}) to ${lit(join(out, `part-${i}.parquet`))} (format parquet, compression zstd, row_group_size 100000)`);
    }
    if (!parts.length) await c.run(`copy (${sql.replaceAll(marker, `(select * from (${CompanyStore.rowsSql(people, changes, alias)}) where false)`)}) to ${lit(join(out, "part-0.parquet"))} (format parquet)`);
    rmSync(split, { recursive: true, force: true });
    const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(join(out, "*.parquet"))})`);
    const old = this.manifest.base;
    for (const f of this.manifest.delta) rmSync(join(this.root, f), { force: true });
    this.save({ version, base: rel, delta: [], companies: n!.n, bytes: dirBytes(out) });
    if (old && old !== rel) rmSync(join(this.root, old), { recursive: true, force: true });
    return n!.n;
  }

  /**
   * Recomputes only the companies with these keys (a table with column key) into a delta file: in batches of keys by
   * hash when `people` holds more than `perBucket` rows (a batch of 20,000 merges touched 800,000 people at 40,000
   * companies, out of memory at 488 MB in one go), each batch built once.
   */
  async update(c: DuckDBConnection, people: string, changes: string, alias: string, keys: string, perBucket = 1_500_000): Promise<number> {
    if (!this.manifest.base) return 0;
    const seq = this.manifest.delta_seq;
    const rel = join("delta", `d${String(seq).padStart(6, "0")}.parquet`);
    const out = join(this.root, rel);
    const [rowsIn] = await rows<{ n: number }>(c, `select count(*) as n from ${people}`);
    const buckets = Math.max(1, Math.ceil(rowsIn!.n / perBucket));
    const parts: string[] = [];
    try {
      for (let b = 0; b < buckets; b++) {
        const part = `${out}.part-${b}`;
        const k = buckets === 1 ? keys : `(select key from ${keys} where hash(key) % ${buckets} = ${b})`;
        await c.run(`copy (select *, false as deleted, ${seq} as seq from (${CompanyStore.buildSql(people, changes, alias, k)})) to ${lit(part)} (format parquet, compression zstd)`);
        parts.push(part);
      }
      const built = `read_parquet([${parts.map(lit).join(", ")}])`;
      // Keys that end up with nobody (and no edits) are deleted; keys merged into another go too.
      await c.run(`copy (
          select * from ${built}
          union all by name
          select k.key, true as deleted, ${seq} as seq from ${keys} k anti join ${built} b on b.key = k.key
        ) to ${lit(`${out}.tmp`)} (format parquet, compression zstd)`);
    } finally {
      for (const p of parts) rmSync(p, { force: true });
    }
    renameSync(`${out}.tmp`, out);
    const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(out)})`);
    if (!n!.n) {
      rmSync(out, { force: true });
      return 0;
    }
    this.save({ delta: [...this.manifest.delta, rel], delta_seq: seq + 1, bytes: this.manifest.bytes + statSync(out).size });
    const [t] = await rows<{ n: number }>(c, `select count(*) as n from ${this.sql()}`);
    this.save({ companies: t!.n });
    return n!.n;
  }
}
