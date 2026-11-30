import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { lit, rows, type Duck } from "./duck";

// The Directory's people on this computer (docs/Plan.md 10.7, 10.17): Parquet
// files under <data>/directory/people/v<N>/part=<country>/, one folder per
// version. A version is never changed in place; an import, an erase or a
// dataset deletion writes the next version (or rewrites only the files that
// held an erased person) and then switches manifest.json, written atomically,
// so a search always reads one whole version.

export const PEOPLE_COLUMNS = [
  ["id", "bigint"],
  ["email", "varchar"],
  ["email_domain", "varchar"],
  ["full_name", "varchar"],
  ["first_name", "varchar"],
  ["last_name", "varchar"],
  ["title", "varchar"],
  ["company_name", "varchar"],
  ["company_domain", "varchar"],
  ["website", "varchar"],
  ["phone", "varchar"],
  ["linkedin_url", "varchar"],
  ["city", "varchar"],
  ["state", "varchar"],
  ["country", "varchar"],
  ["region_blocked", "boolean"],
  ["email_status", "varchar"],
  ["extra", "varchar"],
  ["dataset_ids", "varchar[]"],
  ["created_at", "timestamp"],
  ["updated_at", "timestamp"],
] as const;

/** People per file block (see writeVersion). */
export const BLOCK_IDS = 4_000_000;

export const PEOPLE_COLUMN_LIST = PEOPLE_COLUMNS.map(([c]) => c).join(", ");

export type Totals = { people: number; available: number; blocked: number; invalid_email: number; enriched: number; with_phone: number; with_linkedin: number };

export type Manifest = {
  version: number;
  /** Folder of the current version, relative to the directory root; null before the first import. */
  people: string | null;
  next_id: number;
  totals: Totals;
  bytes: number;
  /** Import jobs whose people are in the current version (so a resumed job doesn't merge twice). */
  applied_jobs: string[];
  /** Emails erased but not yet removed from the files (searches leave them out meanwhile). */
  pending_erase: string[];
  updated_at: string;
};

const EMPTY_TOTALS: Totals = { people: 0, available: 0, blocked: 0, invalid_email: 0, enriched: 0, with_phone: 0, with_linkedin: 0 };

export function dirBytes(dir: string): number {
  let total = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      total += e.isDirectory() ? dirBytes(p) : statSync(p).size;
    }
  } catch {
    // Missing folder.
  }
  return total;
}

export class DirectoryStore {
  manifest: Manifest;
  private chain: Promise<unknown> = Promise.resolve();
  private background: Promise<unknown> = Promise.resolve();
  private busy = false;

  constructor(
    readonly root: string,
    readonly duck: Duck,
  ) {
    for (const d of ["people", "imports", "rejects", "tmp"]) mkdirSync(join(root, d), { recursive: true });
    const file = join(root, "manifest.json");
    this.manifest = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as Manifest)
      : { version: 0, people: null, next_id: 1, totals: EMPTY_TOTALS, bytes: 0, applied_jobs: [], pending_erase: [], updated_at: new Date().toISOString() };
    this.manifest.pending_erase ??= [];
    this.manifest.applied_jobs ??= [];
  }

  get locked(): boolean {
    return this.busy;
  }

  /** Runs `fn` alone among the changes to the directory's files (imports, erasures, deletions). */
  withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      this.busy = true;
      try {
        return await fn();
      } finally {
        this.busy = false;
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  /** Waits for erasures running in the background (tests, shutdown). */
  async settled(): Promise<void> {
    await this.background;
    await this.chain;
  }

  saveManifest(next: Partial<Manifest>): void {
    this.manifest = { ...this.manifest, ...next, updated_at: new Date().toISOString() };
    const file = join(this.root, "manifest.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(this.manifest, null, 2));
    renameSync(`${file}.tmp`, file);
  }

  /** A FROM-able relation with the current people (no rows before the first import). */
  peopleSql(dir: string | null = this.manifest.people): string {
    if (!dir) return `(select ${PEOPLE_COLUMNS.map(([c, t]) => `null::${t} as ${c}`).join(", ")} where false)`;
    return `(select ${PEOPLE_COLUMN_LIST} from read_parquet(${lit(join(this.root, dir, "**", "*.parquet"))}, hive_partitioning = true, union_by_name = true))`;
  }

  /** The people searches may see: the current version without erased emails still waiting to be removed from the files. */
  visibleSql(): string {
    const erased = this.manifest.pending_erase;
    const people = this.peopleSql();
    return erased.length ? `(select * from ${people} p where p.email is null or p.email not in (${erased.map(lit).join(", ")}))` : people;
  }

  nextVersionDir(): string {
    return join("people", `v${this.manifest.version + 1}`);
  }

  async totalsOf(c: DuckDBConnection, relation: string): Promise<Totals & { max_id: number }> {
    const [t] = await rows<Totals & { max_id: number | null }>(
      c,
      `select count(*) as people,
        count(*) filter (where not region_blocked and email_status <> 'invalid') as available,
        count(*) filter (where region_blocked) as blocked,
        count(*) filter (where email_status = 'invalid') as invalid_email,
        0 as enriched,
        count(phone) as with_phone,
        count(linkedin_url) as with_linkedin,
        max(id) as max_id
       from ${relation}`,
    );
    return { ...t!, max_id: t!.max_id ?? 0 };
  }

  /** Writes `relation` (people columns) as version `dir`, partitioned by country and sorted by id. */
  async writeVersion(
    c: DuckDBConnection,
    relation: string,
    dir: string,
    run: (sql: string) => Promise<void> = (s) => c.run(s).then(() => undefined),
    onFile: (done: number, total: number) => void = () => {},
  ): Promise<void> {
    const full = join(this.root, dir);
    rmSync(full, { recursive: true, force: true });
    // Split by country, then into blocks of 4M ids (a few hundred MB a file), so erasing one person rewrites one file.
    // No ORDER BY here: a sorted, partitioned write holds every partition's rows in memory at once.
    await run(`copy (select ${PEOPLE_COLUMN_LIST}, coalesce(country, 'none') as part, id // ${BLOCK_IDS} as block from ${relation})
      to ${lit(full)} (format parquet, compression zstd, partition_by (part, block), row_group_size 100000)`);
    // Then each block is sorted by id on its own (at most 4M rows, so memory stays small), which lets
    // a search skip whole row groups when it pages through ids.
    const leaves: string[] = [];
    for (const part of readdirSync(full)) for (const block of readdirSync(join(full, part))) leaves.push(join(full, part, block));
    let done = 0;
    for (const leaf of leaves) {
      const files = readdirSync(leaf).filter((f) => f.endsWith(".parquet"));
      const sorted = join(leaf, "sorted.tmp");
      await c.run(`copy (select * from read_parquet([${files.map((f) => lit(join(leaf, f))).join(", ")}], hive_partitioning = false) order by id) to ${lit(sorted)} (format parquet, compression zstd, row_group_size 100000)`);
      for (const f of files) rmSync(join(leaf, f));
      renameSync(sorted, join(leaf, "people.parquet"));
      onFile(++done, leaves.length);
    }
  }

  /** Makes `dir` the current version and removes the one before it. */
  async switchTo(c: DuckDBConnection, dir: string, extra: Partial<Manifest> = {}): Promise<void> {
    const t = await this.totalsOf(c, this.peopleSql(dir));
    const old = this.manifest.people;
    const { max_id, ...totals } = t;
    this.saveManifest({
      ...extra,
      version: Number(/v(\d+)$/.exec(dir)?.[1] ?? this.manifest.version + 1),
      people: dir,
      totals,
      next_id: Math.max(this.manifest.next_id, max_id + 1, extra.next_id ?? 0),
      bytes: dirBytes(join(this.root, dir)),
    });
    if (old && old !== dir) rmSync(join(this.root, old), { recursive: true, force: true });
  }

  /**
   * Erases everyone with this email from the files. Searches leave them out at
   * once; the files are rewritten now, or after a running import finishes.
   * Returns how many were found.
   */
  async erase(email: string): Promise<number> {
    const c = await this.duck.connect();
    let found = 0;
    try {
      [{ n: found }] = (await rows<{ n: number }>(c, `select count(*) as n from ${this.peopleSql()} where email = ?`, [email])) as [{ n: number }];
    } finally {
      c.closeSync();
    }
    if (!this.manifest.pending_erase.includes(email)) this.saveManifest({ pending_erase: [...this.manifest.pending_erase, email] });
    const work = this.withLock(() => this.purgeErased());
    this.background = Promise.all([this.background, work]).catch(() => {});
    if (!this.busy) await work;
    return found;
  }

  /** Rewrites the files that still hold erased emails, without them. */
  async purgeErased(): Promise<void> {
    const emails = [...this.manifest.pending_erase];
    if (!emails.length || !this.manifest.people) {
      if (emails.length) this.saveManifest({ pending_erase: [] });
      return;
    }
    const c = await this.duck.connect();
    try {
      const list = emails.map(lit).join(", ");
      const files = await rows<{ f: string }>(
        c,
        `select distinct filename as f from read_parquet(${lit(join(this.root, this.manifest.people, "**", "*.parquet"))}, filename = true) where email in (${list})`,
      );
      for (const { f } of files) {
        await c.run(`copy (select * from read_parquet(${lit(f)}, hive_partitioning = false) where email is null or email not in (${list})) to ${lit(`${f}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
        renameSync(`${f}.tmp`, f);
      }
      const { max_id: _m, ...totals } = await this.totalsOf(c, this.peopleSql());
      this.saveManifest({
        totals,
        bytes: dirBytes(join(this.root, this.manifest.people)),
        pending_erase: this.manifest.pending_erase.filter((e) => !emails.includes(e)),
      });
    } finally {
      c.closeSync();
    }
  }

  /** Removes a dataset: people found only in it go, the rest lose it from their provenance. */
  async deleteDataset(datasetId: string): Promise<{ removed: number; kept: number }> {
    return this.withLock(async () => {
      if (!this.manifest.people) return { removed: 0, kept: 0 };
      const c = await this.duck.connect();
      try {
        const ds = lit(datasetId);
        const [n] = await rows<{ removed: number; kept: number }>(
          c,
          `select count(*) filter (where dataset_ids = [${ds}]) as removed,
             count(*) filter (where list_contains(dataset_ids, ${ds}) and dataset_ids <> [${ds}]) as kept
           from ${this.peopleSql()}`,
        );
        if (!n!.removed && !n!.kept) return { removed: 0, kept: 0 };
        const dir = this.nextVersionDir();
        await this.writeVersion(
          c,
          `(select * replace (list_filter(dataset_ids, x -> x <> ${ds}) as dataset_ids,
              case when list_contains(dataset_ids, ${ds}) then now()::timestamp else updated_at end as updated_at)
            from ${this.peopleSql()} where dataset_ids <> [${ds}])`,
          dir,
        );
        await this.switchTo(c, dir);
        return n!;
      } finally {
        c.closeSync();
      }
    });
  }
}
