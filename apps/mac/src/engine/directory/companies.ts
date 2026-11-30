import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { lit, rows } from "./duck";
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

  private save(next: Partial<Manifest>): void {
    this.manifest = { ...this.manifest, ...next, updated_at: new Date().toISOString() };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.manifest, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** The current companies (version overlaid with deltas). */
  sql(): string {
    const m = this.manifest;
    const base = m.base
      ? `(select ${COLS} from read_parquet(${lit(join(this.root, m.base))}, union_by_name = true))`
      : `(select ${COMPANY_COLUMNS.map(([c, t]) => `null::${t} as ${c}`).join(", ")} where false)`;
    if (!m.delta.length) return base;
    const delta = `(select * from read_parquet([${m.delta.map((f) => lit(join(this.root, f))).join(", ")}], union_by_name = true) qualify row_number() over (partition by key order by seq desc) = 1)`;
    return `(select ${COLS} from ${base} b anti join ${delta} x on x.key = b.key union all by name select ${COLS} from ${delta} d where not d.deleted)`;
  }

  /**
   * The SELECT that builds companies with these keys (all when `keys` is
   * null) from `people` and `changes` (wide company change rows: key, sk,
   * tok, and one column per field), with `alias` (key -> root key) applied.
   */
  static buildSql(people: string, changes: string, alias: string, keys: string | null): string {
    const fieldTok = (f: string) => `case when ${f} is not null then t end`;
    const pick = (f: string) => `arg_max(coalesce(${f}, ''), tok_rank(t_${f}, -sk)) filter (where t_${f} is not null) as v_${f}, arg_max(t_${f}, tok_rank(t_${f}, -sk)) filter (where t_${f} is not null) as p_${f}`;
    const fromPeople = `
      select coalesce(a.root, k0) as key, k0, 'row' as src, id as sk, region_blocked,
        company_name as name, company_domain as domain, website, null::varchar as phone, city, state, country,
        extra_of(extra, '(company[ _-]?)?(industry|sector)') as industry,
        extra_of(extra, '(employees|employee[ _-]?count|company[ _-]?size|headcount|staff)') as employees,
        extra_of(extra, '((annual|company)[ _-]?)?revenue') as revenue,
        extra_of(extra, '(founded|founded[ _-]?year|year[ _-]?founded|established)') as founded,
        norm_social('linkedin.com/company', extra_of(extra, 'company[ _-]?linkedin([ _-]?(url|page))?')) as linkedin_url,
        coalesce(prov.company_name, prov.company_domain, prov.email, legacy_tok(dataset_ids, created_at)) as t
      from (select ${COMPANY_KEY_SQL} as k0, * from ${people}) p left join ${alias} a on a.key = p.k0
      where k0 is not null`;
    const rowsSql = `
      select key, k0, src, sk, region_blocked, ${COMPANY_FIELDS.join(", ")}, ${COMPANY_FIELDS.map((f) => `${fieldTok(f)} as t_${f}`).join(", ")} from (${fromPeople})
      union all by name
      select coalesce(a.root, c.key) as key, c.key as k0, 'change' as src, c.sk, null::boolean as region_blocked, ${COMPANY_FIELDS.map((f) => `c.${f}`).join(", ")},
        ${COMPANY_FIELDS.map((f) => `case when c.${f} is not null then c.tok end as t_${f}`).join(", ")}
      from ${changes} c left join ${alias} a on a.key = c.key`;
    const filtered = keys ? `(select * from (${rowsSql}) where key in (select key from ${keys}))` : `(${rowsSql})`;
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
    ${["city", "state", "country"].map((f) => `arg_max(coalesce(${f}, ''), tok_rank(t_${f}, -sk)) filter (where t_${f} is not null and src = 'change') as v_${f}, arg_max(t_${f}, tok_rank(t_${f}, -sk)) filter (where t_${f} is not null and src = 'change') as p_${f}, mode(${f}) filter (where src = 'row') as m_${f}`).join(",\n    ")},
    count(*) filter (where src = 'row') as people,
    count(*) filter (where src = 'row' and not region_blocked) as visible_people,
    list_distinct(list(k0)) as keys_all
  from ${filtered}
  group by key
)
where people > 0 or v_name is not null`;
  }

  /** Builds every company from scratch. */
  async build(c: DuckDBConnection, people: string, changes: string, alias: string): Promise<number> {
    const version = this.manifest.version + 1;
    const rel = `v${version}.parquet`;
    const out = join(this.root, rel);
    await c.run(`copy (${CompanyStore.buildSql(people, changes, alias, null)} order by key) to ${lit(`${out}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
    renameSync(`${out}.tmp`, out);
    const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(out)})`);
    const old = this.manifest.base;
    for (const f of this.manifest.delta) rmSync(join(this.root, f), { force: true });
    this.save({ version, base: rel, delta: [], companies: n!.n, bytes: statSync(out).size });
    if (old && old !== rel) rmSync(join(this.root, old), { force: true });
    return n!.n;
  }

  /** Recomputes only the companies with these keys (a table with column key) into a delta file. */
  async update(c: DuckDBConnection, people: string, changes: string, alias: string, keys: string): Promise<number> {
    if (!this.manifest.base) return 0;
    const seq = this.manifest.delta_seq;
    const rel = join("delta", `d${String(seq).padStart(6, "0")}.parquet`);
    const out = join(this.root, rel);
    // Keys that end up with nobody (and no edits) are deleted; keys merged into another go too.
    await c.run(`copy (
        select *, false as deleted, ${seq} as seq from (${CompanyStore.buildSql(people, changes, alias, keys)})
        union all by name
        select k.key, true as deleted, ${seq} as seq from ${keys} k
        anti join (${CompanyStore.buildSql(people, changes, alias, keys)}) b on b.key = k.key
      ) to ${lit(`${out}.tmp`)} (format parquet, compression zstd)`);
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
