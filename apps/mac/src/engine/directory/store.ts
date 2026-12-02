import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "./duck";
import { latestPerKey, lit, partitionBudgetSql, partitionedCopy, rows, type Duck } from "./duck";
import { EMAILS_TYPE, PROV_TYPE } from "./model";
import { withStub } from "./schema";

// The Directory's people on this computer (docs/Plan.md 10.7, 10.17): Parquet
// files under <data>/directory/people/v<N>/part=<country>/, one folder per
// version. A version is never changed in place; an import, an erase or a
// dataset deletion writes the next version (or rewrites only the files that
// held an erased person) and then switches manifest.json, written atomically,
// so a search always reads one whole version.
//
// These are the merged people of Plan 10.17 (model.ts): every field keeps a
// provenance token in `prov`. A batch of changes doesn't rewrite a version:
// the records it recomputes go into a small delta file (delta/d<N>.parquet,
// the newest row per id wins, `deleted` hides a record), which searches read
// together with the version; the next version written folds the deltas in.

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
  // Where each field's value came from (model.ts).
  ["prov", PROV_TYPE],
  // The token most fields share (prov holds only the fields whose source differs).
  ["src_tok", "varchar"],
  // Other identifiers of the same person, from merged duplicates and other sources.
  ["other_emails", "varchar[]"],
  ["other_phones", "varchar[]"],
  // Ids of records merged into this one.
  ["merged_ids", "bigint[]"],
  // Every address the person has: source, kind (work, personal, role inbox) and verification.
  ["emails", EMAILS_TYPE],
  // Added 2026-12-02 (merge fields, model.ts); older files read them as empty through the schema stub (schema.ts).
  ["job_start_date", "varchar"],
  ["seniority", "varchar"],
  ["department", "varchar"],
  ["geo", "varchar"],
] as const;

/** People per file block (see writeVersion). */
export const BLOCK_IDS = 4_000_000;
/** People delta files folded into one when there are this many (store.compactDeltas). */
export const DELTA_COMPACT_AT = 24;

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
  /** People (by id) erased but not yet removed from the files. */
  pending_erase_ids?: number[];
  /** Delta files over the current version (newest last), relative to the root. */
  delta?: string[];
  /** Number of the next delta file. */
  delta_seq?: number;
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
    for (const d of ["people", "imports", "rejects", "tmp", "delta"]) mkdirSync(join(root, d), { recursive: true });
    const file = join(root, "manifest.json");
    this.manifest = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as Manifest)
      : { version: 0, people: null, next_id: 1, totals: EMPTY_TOTALS, bytes: 0, applied_jobs: [], pending_erase: [], updated_at: new Date().toISOString() };
    this.manifest.pending_erase ??= [];
    this.manifest.pending_erase_ids ??= [];
    this.manifest.applied_jobs ??= [];
    this.manifest.delta ??= [];
    this.manifest.delta_seq ??= 1;
  }

  /** Reads manifest.json again (a backup restore put back the Directory's files). Call inside withLock. */
  reload(): void {
    for (const d of ["people", "imports", "rejects", "tmp", "delta"]) mkdirSync(join(this.root, d), { recursive: true });
    const file = join(this.root, "manifest.json");
    if (!existsSync(file)) return;
    const m = JSON.parse(readFileSync(file, "utf8")) as Manifest;
    m.pending_erase ??= [];
    m.pending_erase_ids ??= [];
    m.applied_jobs ??= [];
    m.delta ??= [];
    m.delta_seq ??= 1;
    this.manifest = m;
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

  /** The people of a version's files alone (no deltas). */
  baseSql(dir: string | null = this.manifest.people): string {
    if (!dir) return `(select ${PEOPLE_COLUMNS.map(([c, t]) => `null::${t} as ${c}`).join(", ")} where false)`;
    return `(select ${PEOPLE_COLUMN_LIST} from read_parquet(${withStub(this.root, "people", [join(this.root, dir, "**", "*.parquet")])}, hive_partitioning = false, union_by_name = true))`;
  }

  /** The newest delta row per id (with `deleted`), or null when there are none. */
  deltaSql(): string | null {
    const files = this.manifest.delta ?? [];
    if (!files.length) return null;
    return latestPerKey(`read_parquet(${withStub(this.root, "people-delta", files.map((f) => join(this.root, f)))}, union_by_name = true, hive_partitioning = false)`, "id");
  }

  /** A FROM-able relation with the current people (no rows before the first import): the version, overlaid with its deltas. */
  peopleSql(dir: string | null = this.manifest.people): string {
    const base = this.baseSql(dir);
    const delta = dir === this.manifest.people ? this.deltaSql() : null;
    if (!delta) return base;
    return `(select ${PEOPLE_COLUMN_LIST} from ${base} b anti join ${delta} x on x.id = b.id
      union all by name select ${PEOPLE_COLUMN_LIST} from ${delta} d where not d.deleted)`;
  }

  /** The people searches may see: the current people without erased ones still waiting to be removed from the files. */
  visibleSql(): string {
    const erased = this.manifest.pending_erase;
    const ids = this.manifest.pending_erase_ids ?? [];
    const people = this.peopleSql();
    const conds: string[] = [];
    if (erased.length) {
      const list = erased.map(lit).join(", ");
      conds.push(`(p.email is null or p.email not in (${list}))`, `not list_has_any(coalesce(p.other_emails, []), [${list}])`);
    }
    if (ids.length) conds.push(`p.id not in (${ids.join(", ")})`);
    return conds.length ? `(select * from ${people} p where ${conds.join(" and ")})` : people;
  }

  /**
   * Adds a delta file with these records (people columns plus `deleted`), so
   * searches see them at once without rewriting the version. Totals move by
   * the difference between the old and new records. Call inside withLock.
   */
  async writeDelta(c: DuckDBConnection, relation: string): Promise<{ rows: number }> {
    const seq = this.manifest.delta_seq ?? 1;
    const rel = join("delta", `d${String(seq).padStart(6, "0")}.parquet`);
    const file = join(this.root, rel);
    await c.run(`copy (select ${PEOPLE_COLUMN_LIST}, coalesce(deleted, false) as deleted, ${seq} as seq from ${relation}) to ${lit(`${file}.tmp`)} (format parquet, compression zstd)`);
    const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(`${file}.tmp`)})`);
    const [bad] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(`${file}.tmp`)}) where id is null`);
    if (bad!.n) {
      rmSync(`${file}.tmp`, { force: true });
      throw new Error("A merged record without an id can't be written.");
    }
    if (!n!.n) {
      rmSync(`${file}.tmp`, { force: true });
      return { rows: 0 };
    }
    // One row per id in a file (reads pick each id's newest file by seq).
    const [dup] = await rows<{ n: number }>(c, `select count(*) - count(distinct id) as n from read_parquet(${lit(`${file}.tmp`)})`);
    if (dup!.n) throw new Error("A change batch holds the same record twice.");
    // Totals: take away the records being replaced, add the new ones.
    const ids = `(select id from read_parquet(${lit(`${file}.tmp`)}))`;
    const before = await this.totalsOf(c, `(select * from ${this.peopleSql()} where id in ${ids})`);
    const after = await this.totalsOf(c, `(select * from read_parquet(${lit(`${file}.tmp`)}) where not deleted)`);
    renameSync(`${file}.tmp`, file);
    const t = this.manifest.totals;
    const totals = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.max(0, v - Number(before[k as keyof Totals] ?? 0) + Number(after[k as keyof Totals] ?? 0))])) as Totals;
    this.saveManifest({
      delta: [...(this.manifest.delta ?? []), rel],
      delta_seq: seq + 1,
      totals,
      bytes: this.manifest.bytes + statSync(file).size,
      next_id: Math.max(this.manifest.next_id, after.max_id + 1),
    });
    if ((this.manifest.delta ?? []).length >= DELTA_COMPACT_AT) await this.compactDeltas(c);
    return { rows: n!.n };
  }

  /**
   * Folds the delta files into one (the newest row per id, `deleted` kept), so reads don't open more files with every
   * change batch: enrichment adds one per batch, and 200 of them made every read of the people slower and larger.
   * Call inside withLock.
   */
  async compactDeltas(c: DuckDBConnection): Promise<void> {
    const old = this.manifest.delta ?? [];
    const sql = this.deltaSql();
    if (old.length < 2 || !sql) return;
    const seq = this.manifest.delta_seq ?? 1;
    const rel = join("delta", `c${String(seq).padStart(6, "0")}.parquet`);
    const file = join(this.root, rel);
    await c.run(`copy (select * from ${sql}) to ${lit(`${file}.tmp`)} (format parquet, compression zstd, row_group_size 20000)`);
    renameSync(`${file}.tmp`, file);
    const oldBytes = old.reduce((sum, r) => sum + (existsSync(join(this.root, r)) ? statSync(join(this.root, r)).size : 0), 0);
    this.saveManifest({ delta: [rel], delta_seq: seq + 1, bytes: Math.max(0, this.manifest.bytes - oldBytes) + statSync(file).size });
    for (const r of old) rmSync(join(this.root, r), { force: true });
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
    // In two passes, so a write never has more than a few dozen partitions open (memory and open files stay the same
    // at any size): by country first, then each country by block.
    mkdirSync(full, { recursive: true });
    const byCountry = `${full}.countries`;
    rmSync(byCountry, { recursive: true, force: true });
    await c.run(partitionBudgetSql(32, this.duck.threads));
    await run(`copy (select ${PEOPLE_COLUMN_LIST}, coalesce(country, 'none') as part from ${relation})
      to ${lit(byCountry)} (format parquet, compression zstd, partition_by (part), row_group_size 50000)`);
    const blocks = Math.ceil(this.manifest.next_id / BLOCK_IDS) + 1;
    for (const part of existsSync(byCountry) ? readdirSync(byCountry) : []) {
      const files = lit(join(byCountry, part, "*.parquet"));
      const [cn] = await rows<{ n: number }>(c, `select coalesce(sum(num_rows), 0)::bigint as n from parquet_file_metadata(${files})`);
      await partitionedCopy(c, {
        select: `select *, id // ${BLOCK_IDS} as block from read_parquet(${files}, hive_partitioning = false)`,
        rows: cn?.n,
        col: "block",
        n: blocks,
        out: join(full, part),
        tmp: `${full}.split`,
        options: "format parquet, compression zstd, row_group_size 50000",
        threads: this.duck.threads,
      });
      rmSync(join(byCountry, part), { recursive: true, force: true });
    }
    rmSync(byCountry, { recursive: true, force: true });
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
    const t = await this.totalsOf(c, this.baseSql(dir));
    const old = this.manifest.people;
    // The new version was written from the people as they were, deltas included, so they're folded in now.
    const oldDelta = dir !== old ? (this.manifest.delta ?? []) : [];
    const { max_id, ...totals } = t;
    this.saveManifest({
      ...extra,
      version: Number(/v(\d+)$/.exec(dir)?.[1] ?? this.manifest.version + 1),
      people: dir,
      totals,
      next_id: Math.max(this.manifest.next_id, max_id + 1, extra.next_id ?? 0),
      bytes: dirBytes(join(this.root, dir)),
      ...(oldDelta.length ? { delta: [] } : {}),
    });
    if (old && old !== dir) rmSync(join(this.root, old), { recursive: true, force: true });
    for (const f of oldDelta) rmSync(join(this.root, f), { force: true });
  }

  /**
   * Called (inside the lock) after erased people are removed from the
   * version's files, to remove them from the other layers too: source rows,
   * key indexes, companies and change rows (merged.ts).
   */
  onPurge: ((erased: { emails: string[]; ids: number[] }) => Promise<void>) | null = null;

  /** Called (inside the lock) after deleteDataset() wrote the new version: recomputes people whose fields came from it (merged.ts). */
  onDatasetDeleted: ((datasetId: string) => Promise<void>) | null = null;

  /**
   * Erases everyone with this email (as their address or one of their other
   * addresses), and the people with these ids, from the files. Searches leave
   * them out at once; the files are rewritten now, or after a running import
   * finishes. Returns how many were found.
   */
  async erase(email: string, ids: number[] = []): Promise<number> {
    const c = await this.duck.connect();
    let found = 0;
    try {
      const idList = ids.length ? ` or id in (${ids.map(Number).join(", ")})` : "";
      [{ n: found }] = (await rows<{ n: number }>(
        c,
        `select count(*) as n from ${this.peopleSql()} where email = ? or list_contains(coalesce(other_emails, []), ?)${idList}`,
        [email, email],
      )) as [{ n: number }];
    } finally {
      c.closeSync();
    }
    const pendingIds = [...new Set([...(this.manifest.pending_erase_ids ?? []), ...ids.map(Number)])];
    if (!this.manifest.pending_erase.includes(email) || pendingIds.length !== (this.manifest.pending_erase_ids ?? []).length)
      this.saveManifest({ pending_erase: [...new Set([...this.manifest.pending_erase, email])], pending_erase_ids: pendingIds });
    const work = this.withLock(() => this.purgeErased());
    this.background = Promise.all([this.background, work]).catch(() => {});
    if (!this.busy) await work;
    return found;
  }

  /** Rewrites the files (version and deltas) that still hold erased people, without them. */
  async purgeErased(): Promise<void> {
    const emails = [...this.manifest.pending_erase];
    const ids = [...(this.manifest.pending_erase_ids ?? [])];
    if ((!emails.length && !ids.length) || !this.manifest.people) {
      if (emails.length || ids.length) this.saveManifest({ pending_erase: [], pending_erase_ids: [] });
      return;
    }
    const c = await this.duck.connect();
    try {
      const list = emails.length ? emails.map(lit).join(", ") : "null";
      // coalesce: "not null" would drop everyone else too.
      const gone = `coalesce(email in (${list}) or list_has_any(coalesce(other_emails, []), [${list}]::varchar[]) or id in (${ids.length ? ids.join(", ") : "null"}), false)`;
      const files = await rows<{ f: string }>(
        c,
        `select distinct filename as f from read_parquet(${lit(join(this.root, this.manifest.people, "**", "*.parquet"))}, filename = true, union_by_name = true) where ${gone}`,
      );
      // Ids of everyone going, for the other layers.
      const delta = this.deltaSql();
      const goneIds = (
        await rows<{ id: number }>(c, `select distinct id from ${this.peopleSql()} where ${gone}${delta ? ` union select distinct id from ${delta} where ${gone}` : ""}`)
      ).map((r) => r.id);
      // The other layers first, while the people's keys can still be read.
      if (this.onPurge) await this.onPurge({ emails, ids: [...new Set([...ids, ...goneIds])] });
      for (const { f } of files) {
        await c.run(`copy (select * from read_parquet(${lit(f)}, hive_partitioning = false) where not ${gone}) to ${lit(`${f}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
        renameSync(`${f}.tmp`, f);
      }
      for (const rel of this.manifest.delta ?? []) {
        const f = join(this.root, rel);
        const [hit] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(f)}) where ${gone}`);
        if (!hit!.n) continue;
        await c.run(`copy (select * from read_parquet(${lit(f)}) where not ${gone}) to ${lit(`${f}.tmp`)} (format parquet, compression zstd)`);
        renameSync(`${f}.tmp`, f);
      }
      const { max_id: _m, ...totals } = await this.totalsOf(c, this.peopleSql());
      this.saveManifest({
        totals,
        bytes: dirBytes(join(this.root, this.manifest.people)) + dirBytes(join(this.root, "delta")),
        pending_erase: this.manifest.pending_erase.filter((e) => !emails.includes(e)),
        pending_erase_ids: (this.manifest.pending_erase_ids ?? []).filter((i) => !ids.includes(i)),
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
        if (this.onDatasetDeleted) await this.onDatasetDeleted(datasetId);
        return n!;
      } finally {
        c.closeSync();
      }
    });
  }
}
