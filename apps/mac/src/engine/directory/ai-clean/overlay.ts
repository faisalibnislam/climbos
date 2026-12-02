import type { PGlite } from "@electric-sql/pglite";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCKED_COUNTRIES } from "@climbos/leads/directory";
import { CLEAN_FIELDS, type CleanField } from "@climbos/leads/directory-clean";
import type { DuckDBConnection } from "../duck";
import { lit, rows } from "../duck";

// How the clean-up reaches searches without touching a merged record: the
// applied suggestions (applied on their own or accepted, field switched on) are
// written as small Parquet files under <directory>/aiclean/, one per field,
// keyed like the values were collected (aic_key()). The search table joins them
// when it builds its rows (searchtable.ts), so the seniority, department,
// industry, place and company name filters see the cleaned values, and the
// people's own values stay as they were. Junk flags are a file of person ids
// that searches leave out unless someone asks to see flagged rows.
//
// Each write makes new versioned files, works out which keys changed against
// the files before, and leaves the ids of the people they touch in a temp table
// (aic_ids) so the search table refreshes just those (or rebuilds when many).

export type OverlaySql = Record<CleanField, string | null>;

type Manifest = { version: number; files: Partial<Record<CleanField | "flags", string>>; updated_at: string };

/** Columns each field's file holds, besides key. */
const COLS: Record<CleanField, [string, string][]> = {
  title: [["seniority", "varchar"], ["department", "varchar"]],
  company: [["name", "varchar"]],
  industry: [["industry", "varchar"]],
  place: [["city", "varchar"], ["state", "varchar"], ["country", "varchar"]],
};

/** The blocked places' codes as a DuckDB list (a cleaned place in one of them hides the person, never shows them). */
export const BLOCKED_LIST_SQL = `[${[...BLOCKED_COUNTRIES].map(lit).join(", ")}]`;

/** A person's company key for the company file: domain and name, or (without a domain) city, country and name. */
export const COMPANY_VALUE_KEY_SQL = (p: string) =>
  `case when ${p}.company_name is null then null when ${p}.company_domain is not null then aic_key(${p}.company_domain || '|' || ${p}.company_name)
    else aic_key('@' || coalesce(${p}.city, '') || '|' || coalesce(${p}.country, '') || '|' || ${p}.company_name) end`;

export class AiCleanLayer {
  private m: Manifest;
  private file: string;

  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
    this.file = join(root, "manifest.json");
    this.m = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Manifest) : { version: 0, files: {}, updated_at: new Date().toISOString() };
  }

  /** Reads the manifest again (a backup restore put back the files). */
  reload(): void {
    mkdirSync(this.root, { recursive: true });
    this.m = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Manifest) : { version: 0, files: {}, updated_at: new Date().toISOString() };
  }

  get workRoot(): string {
    return join(this.root, "work");
  }

  /** Junk candidates of the whole directory (id, reason, key, confidence), worked out by each run. */
  get candidatesFile(): string {
    return join(this.root, "junk-candidates.parquet");
  }

  private rel(f: string | undefined): string | null {
    return f && existsSync(join(this.root, f)) ? join(this.root, f) : null;
  }

  /** The applied suggestions per field, as relations for the search table (null where none). */
  sql(): OverlaySql | null {
    const out = {} as OverlaySql;
    let any = false;
    for (const f of CLEAN_FIELDS) {
      const p = this.rel(this.m.files[f]);
      out[f] = p ? `(select * from read_parquet(${lit(p)}))` : null;
      any ||= !!p;
    }
    return any ? out : null;
  }

  /** Flagged people (id, reason), or null when none. */
  flagsSql(): string | null {
    const p = this.rel(this.m.files.flags);
    return p ? `(select * from read_parquet(${lit(p)}))` : null;
  }

  flagsFile(): string | null {
    return this.rel(this.m.files.flags);
  }

  private save(files: Manifest["files"]): void {
    const old = this.m.files;
    this.m = { version: this.m.version + 1, files, updated_at: new Date().toISOString() };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.m, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
    // The files before the last ones go (a search still reading the previous version finishes with it).
    for (const f of Object.values(old)) if (f && !Object.values(files).includes(f)) setTimeout(() => rmSync(join(this.root, f), { force: true }), 30_000).unref?.();
  }

  /**
   * Writes the applied suggestions of the switched-on fields, and leaves in temp tables aic_ch_<field> (key) the keys
   * whose applied value changed since the last write. Returns how many keys changed per field.
   */
  async write(c: DuckDBConnection, db: PGlite, on: Record<CleanField, boolean>): Promise<Record<CleanField, number>> {
    const changed = {} as Record<CleanField, number>;
    const files: Manifest["files"] = { ...this.m.files };
    const v = this.m.version + 1;
    for (const f of CLEAN_FIELDS) {
      const cols = COLS[f];
      const target = `${f}-v${v}.parquet`;
      const json = join(this.root, `${f}-v${v}.ndjson`);
      let n = 0;
      if (on[f]) {
        // Paged by key, so a large cache never sits in memory at once.
        const lines: string[] = [];
        let after = "";
        for (;;) {
          const r = await db.query<{ value_key: string; suggestion: Record<string, unknown> }>(
            `select value_key, suggestion from public.directory_clean_values
              where field = $1 and status in ('auto', 'accepted') and suggestion is not null and value_key > $2 order by value_key limit 5000`,
            [f, after],
          );
          for (const row of r.rows) {
            const s = row.suggestion;
            lines.push(JSON.stringify({ key: row.value_key, ...Object.fromEntries(cols.map(([c]) => [c, s[c] ?? null])) }));
          }
          if (r.rows.length < 5000) break;
          after = r.rows[r.rows.length - 1]!.value_key;
          // The engine answers what's waiting between pages.
          await new Promise<void>((res) => setImmediate(res));
        }
        n = lines.length;
        writeFileSync(json, lines.join("\n"));
      }
      const colSpec = `{'key': 'VARCHAR', ${cols.map(([c, t]) => `'${c}': '${t.toUpperCase()}'`).join(", ")}}`;
      const fresh = n ? `(select * from read_json(${lit(json)}, format = 'newline_delimited', columns = ${colSpec}))` : `(select null::varchar as key, ${cols.map(([c, t]) => `null::${t} as ${c}`).join(", ")} where false)`;
      const old = this.rel(this.m.files[f]);
      const before = old ? `(select * from read_parquet(${lit(old)}))` : `(select null::varchar as key, ${cols.map(([c, t]) => `null::${t} as ${c}`).join(", ")} where false)`;
      // Keys whose applied value is new, gone or different.
      await c.run(`create or replace temp table aic_ch_${f} as
        select coalesce(a.key, b.key) as key from ${fresh} a full outer join ${before} b on a.key = b.key
        where a.key is null or b.key is null or ${cols.map(([col]) => `a.${col} is distinct from b.${col}`).join(" or ")}`);
      changed[f] = Number((await rows<{ n: number }>(c, `select count(*) as n from aic_ch_${f}`))[0]!.n);
      if (n) {
        await c.run(`copy (select * from ${fresh} order by key) to ${lit(join(this.root, target))} (format parquet, compression zstd)`);
        files[f] = target;
      } else delete files[f];
      rmSync(json, { force: true });
    }
    // Flags keep their file (writeFlags() replaces it).
    this.save(files);
    return changed;
  }

  /** The people whose search rows the changed keys touch, as temp table aic_ids (id); returns how many. */
  async affectedIds(c: DuckDBConnection, people: string, companies: string | null): Promise<number> {
    const parts = [
      `select id from ${people} p where aic_key(p.title) in (select key from aic_ch_title)`,
      `select id from ${people} p where ${COMPANY_VALUE_KEY_SQL("p")} in (select key from aic_ch_company)`,
      `select id from ${people} p where aic_place_key(p.city, p.state, p.country) in (select key from aic_ch_place)
         or (regexp_matches(coalesce(p.city, '') || coalesce(p.state, ''), '[0-9]') and 'h:' || sha256(aic_place_key(p.city, p.state, p.country)) in (select key from aic_ch_place))`,
    ];
    if (companies) parts.push(`select p.id from ${people} p join ${companies} co on co.key = 'd:' || p.company_domain where aic_key(co.industry) in (select key from aic_ch_industry)`);
    await c.run(`create or replace temp table aic_ids as select distinct id from (${parts.join(" union all ")})`);
    return Number((await rows<{ n: number }>(c, "select count(*) as n from aic_ids"))[0]!.n);
  }

  /** Writes the flagged people: the run's junk candidates whose pattern is applied (on its own or accepted). */
  async writeFlags(c: DuckDBConnection, db: PGlite, on: boolean): Promise<number> {
    const files: Manifest["files"] = { ...this.m.files };
    const v = this.m.version + 1;
    let n = 0;
    if (on && existsSync(this.candidatesFile)) {
      const pats = (await db.query<{ reason: string; value_key: string }>("select reason, value_key from climbos_local.directory_clean_junk where status in ('auto', 'accepted')")).rows;
      if (pats.length) {
        const json = join(this.root, `flags-v${v}.ndjson`);
        writeFileSync(json, pats.map((p) => JSON.stringify({ reason: p.reason, key: p.value_key })).join("\n"));
        const target = `flags-v${v}.parquet`;
        await c.run(`copy (select distinct j.id, j.reason from read_parquet(${lit(this.candidatesFile)}) j
            semi join (select * from read_json(${lit(json)}, format = 'newline_delimited', columns = {'reason': 'VARCHAR', 'key': 'VARCHAR'})) p on p.reason = j.reason and p.key = j.key
            order by j.id) to ${lit(join(this.root, target))} (format parquet, compression zstd)`);
        rmSync(json, { force: true });
        n = Number((await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(join(this.root, target))})`))[0]!.n);
        if (n) files.flags = target;
        else {
          rmSync(join(this.root, target), { force: true });
          delete files.flags;
        }
      } else delete files.flags;
    } else delete files.flags;
    this.save(files);
    return n;
  }

  /** Everything the layer wrote (for the Directory's storage counts and a full reset). */
  clear(): void {
    rmSync(this.root, { recursive: true, force: true });
    mkdirSync(this.root, { recursive: true });
    this.m = { version: 0, files: {}, updated_at: new Date().toISOString() };
  }
}
