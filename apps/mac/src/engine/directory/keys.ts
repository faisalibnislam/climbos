import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "./duck";
import { lit, partitionedCopy, rows } from "./duck";
import { dirBytes } from "./store";

// Key indexes (docs/Plan.md 10.17, layer 4): one table per match key, split
// into buckets by a stable hash of the key (md5), so looking up one key reads
// one small file and a batch of 10,000 keys reads only the buckets they fall
// in. Layout: index/v<N>/ix=<name>/b=<bucket>/*.parquet with columns (k, id).
//
// Indexes only grow between full builds: an import or a batch of changes
// appends the keys of the records it wrote (a new file in each bucket it
// touches), and records merged away are listed in removed_ids until the next
// build. So an entry can be stale (a record whose phone was corrected still
// shows under the old number): lookupPeople() checks the hits against the
// merged records. Erasure is the exception: it rewrites the buckets that held
// the person's keys, so nothing about them is left (Plan 10.17).

export const INDEXES = ["email", "domain", "phone", "social", "name_company", "name_postcode"] as const;
export type IndexName = (typeof INDEXES)[number];

type IndexManifest = {
  version: number;
  buckets: number;
  rows: Record<string, number>;
  /** Appended files since the last full build (a full build is due when this grows large). */
  appends: number;
  /** Records merged away or deleted since the last build: never returned. */
  removed_ids: number[];
  bytes: number;
  built_at: string;
};

/** Social profile links as keys: "linkedin.com/in/<slug>", "x.com/<handle>", "facebook.com/<path>", "instagram.com/<handle>". */
export const KEY_MACROS = String.raw`
create or replace macro social_path(raw) as lower(regexp_replace(regexp_replace(regexp_replace(jtrim(raw), '^[a-zA-Z]+://', ''), '^(www\.|m\.|mobile\.)', ''), '[?#].*$|/+$', ''));
create or replace macro norm_social(kind, raw) as case when raw is null or jtrim(raw) = '' then null
  when starts_with(jtrim(raw), '@') and kind is not null then kind || '/' || lower(substr(jtrim(raw), 2))
  when regexp_matches(social_path(raw), '^(twitter\.com|x\.com)/[^/]+') then 'x.com/' || split_part(social_path(raw), '/', 2)
  when regexp_matches(social_path(raw), '^(facebook\.com|fb\.com)/.+') then 'facebook.com/' || regexp_replace(social_path(raw), '^[^/]+/', '')
  when regexp_matches(social_path(raw), '^instagram\.com/[^/]+') then 'instagram.com/' || split_part(social_path(raw), '/', 2)
  when regexp_matches(social_path(raw), '^([a-z]+\.)?linkedin\.com/(in|company)/[^/]+') then 'linkedin.com/' || split_part(regexp_replace(social_path(raw), '^[a-z]+\.linkedin', 'linkedin'), '/', 2) || '/' || try(url_decode(split_part(regexp_replace(social_path(raw), '^[a-z]+\.linkedin', 'linkedin'), '/', 3)))
  when kind is not null and regexp_full_match(jtrim(raw), '[A-Za-z0-9_.-]{2,60}') then kind || '/' || lower(jtrim(raw))
  end;
`;

/** Every (ix, k, id) of the people in `relation` (people columns). */
export function keysSql(relation: string): string {
  const social = `[
      case when linkedin_url is not null then 'linkedin.com/in/' || split_part(linkedin_url, '/in/', 2) end,
      norm_social('x.com', extra_of(extra, '(twitter|x)([ _-]?(url|handle|profile|link))?')),
      norm_social('facebook.com', extra_of(extra, 'facebook([ _-]?(url|page|profile|link))?')),
      norm_social('instagram.com', extra_of(extra, 'instagram([ _-]?(url|handle|profile|link))?'))]`;
  // One pass over the people (a CTE read six times was materialised whole: 48M rows with their extras, spilled to
  // disk); each person gives a list of (ix, k) that is unnested.
  const kv = (ix: string, k: string) => `{'ix': '${ix}', 'k': ${k}}`;
  return `(
  select e.ix as ix, e.k as k, id from (
    select id, unnest(list_concat(
      list_transform(list_distinct(list_filter([email] || coalesce(other_emails, []), e -> e is not null)), x -> ${kv("email", "x")}),
      case when company_domain is not null then [${kv("domain", "company_domain")}] else [] end,
      list_transform(list_distinct(list_filter([phone] || coalesce(other_phones, []), x -> starts_with(x, '+'))), x -> ${kv("phone", "x")}),
      case when linkedin_url is not null or (extra is not null and extra <> '{}') then list_transform(list_distinct(list_filter(${social}, s -> s is not null)), x -> ${kv("social", "x")}) else [] end,
      case when nk is not null and ck is not null then [${kv("name_company", "nk || '|' || ck")}] else [] end,
      case when nk is not null and extra is not null and extra <> '{}' and postcode_of(extra) is not null then [${kv("name_postcode", "nk || '|' || postcode_of(extra)")}] else [] end
    )) as e
    from (select id, email, other_emails, company_domain, phone, other_phones, linkedin_url, extra, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk,
      coalesce(company_domain, co_key(company_name)) as ck from ${relation})
  )
)`;
}

/** How a caller's raw value becomes a key, in SQL (`v` is the raw text). */
export function normaliseKeySql(ix: IndexName, v: string): string {
  switch (ix) {
    case "email":
      return `norm_email(${v})`;
    case "domain":
      return `domain_from(${v})`;
    case "phone":
      return `case when starts_with(jtrim(${v}), '+') then norm_phone(${v}, null) end`;
    case "social":
      return `coalesce(norm_social(null, ${v}), case when norm_linkedin(${v}) is not null then 'linkedin.com/in/' || split_part(norm_linkedin(${v}), '/in/', 2) end)`;
    case "name_company":
      // "<name>|<company or domain>"
      return `name_key(split_part(${v}, '|', 1)) || '|' || coalesce(domain_from(split_part(${v}, '|', 2)), co_key(split_part(${v}, '|', 2)))`;
    case "name_postcode":
      return `name_key(split_part(${v}, '|', 1)) || '|' || upper(regexp_replace(split_part(${v}, '|', 2), '\\s+', '', 'g'))`;
  }
}

const bucketOf = (k: string, buckets: number) => `(md5_number(${k}) % ${buckets})::int`;

export class KeyIndexes {
  manifest: IndexManifest | null;
  private file: string;

  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
    this.file = join(root, "manifest.json");
    this.manifest = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as IndexManifest) : null;
  }

  get ready(): boolean {
    return !!this.manifest;
  }

  /** Reads the manifest again (a backup restore put back the files). */
  reload(): void {
    mkdirSync(this.root, { recursive: true });
    this.manifest = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as IndexManifest) : null;
  }

  private save(m: IndexManifest | null): void {
    this.manifest = m;
    if (!m) return void rmSync(this.file, { force: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(m, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }

  private dir(version = this.manifest?.version ?? 0): string {
    return join(this.root, `v${version}`);
  }

  /** Bucket count for about `people` people: ~60k keys a bucket, a power of two from 16 to 4,096 (4,096 at 300M). */
  static bucketsFor(people: number): number {
    let b = 16;
    while (b < 4096 && people / b > 60_000) b *= 2;
    return b;
  }

  /** Builds every index from scratch from `people` (a people relation). */
  async build(c: DuckDBConnection, people: string, peopleCount: number, onStep: (done: number, total: number, ix: IndexName) => void = () => {}): Promise<void> {
    const version = (this.manifest?.version ?? 0) + 1;
    const buckets = KeyIndexes.bucketsFor(peopleCount);
    const out = this.dir(version);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    // The keys once, then one partitioned write per index (sorted by bucket so each bucket's file is written in one go).
    const tmp = join(this.root, `keys-${version}.parquet`);
    await c.run(`copy (select ix, k, id from ${keysSql(people)} where k is not null and length(k) <= 400) to ${lit(tmp)} (format parquet, compression zstd)`);
    const counts: Record<string, number> = {};
    let i = 0;
    for (const ix of INDEXES) {
      onStep(i, INDEXES.length, ix);
      const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(tmp)}) where ix = ${lit(ix)}`);
      counts[ix] = n!.n;
      // Bucket files, at most 64 written at a time (memory and open files stay the same at any size).
      await partitionedCopy(c, {
        select: `select k, id, ${bucketOf("k", buckets)} as b from read_parquet(${lit(tmp)}) where ix = ${lit(ix)}`,
        col: "b",
        n: buckets,
        out: join(out, `ix=${ix}`),
        tmp: join(this.root, `split-${version}-${ix}`),
        options: "format parquet, compression zstd",
        rowBytes: 64,
        rows: counts[ix],
      });
      // An empty file in bucket 0 keeps every index readable, even with no keys.
      mkdirSync(join(out, `ix=${ix}`, "b=0"), { recursive: true });
      await c.run(`copy (select null::varchar as k, null::bigint as id where false) to ${lit(join(out, `ix=${ix}`, "b=0", "empty.parquet"))} (format parquet)`);
      i++;
    }
    onStep(INDEXES.length, INDEXES.length, "name_postcode");
    rmSync(tmp, { force: true });
    const old = this.manifest ? this.dir() : null;
    this.save({ version, buckets, rows: counts, appends: 0, removed_ids: [], bytes: dirBytes(out), built_at: new Date().toISOString() });
    if (old) rmSync(old, { recursive: true, force: true });
  }

  /** Adds the keys of these people (an import's new and changed people, a batch's merged records) without rewriting what's there. */
  async append(c: DuckDBConnection, people: string, opts: { removed?: number[] } = {}): Promise<number> {
    const m = this.manifest;
    if (!m) return 0;
    const seq = m.appends + 1;
    const tmp = join(this.root, `append-${seq}.parquet`);
    await c.run(`copy (select ix, k, id, ${bucketOf("k", m.buckets)} as b from ${keysSql(people)} where k is not null and length(k) <= 400) to ${lit(tmp)} (format parquet, compression zstd)`);
    const [n] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(tmp)})`);
    const counts = { ...m.rows };
    if (n!.n) {
      for (const ix of INDEXES) {
        const [k] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(tmp)}) where ix = ${lit(ix)}`);
        if (!k!.n) continue;
        // A file name of its own in each bucket, next to the bucket's other files.
        await partitionedCopy(c, {
          select: `select k, id, b from read_parquet(${lit(tmp)}) where ix = ${lit(ix)}`,
          col: "b",
          n: m.buckets,
          out: join(this.dir(), `ix=${ix}`),
          tmp: join(this.root, `split-append-${seq}-${ix}`),
          options: `format parquet, compression zstd, filename_pattern 'a${seq}_{i}'`,
          rowBytes: 64,
          rows: k!.n,
        });
        counts[ix] = (counts[ix] ?? 0) + k!.n;
      }
    }
    rmSync(tmp, { force: true });
    const removed = [...new Set([...m.removed_ids, ...(opts.removed ?? [])])];
    this.save({ ...m, appends: seq, rows: counts, removed_ids: removed, bytes: dirBytes(this.dir()) });
    return n!.n;
  }

  /** Physically removes these people's entries: rewrites only the buckets their keys are in (`keys` is a keysSql relation of their records). */
  async erase(c: DuckDBConnection, ids: number[], keys: string): Promise<number> {
    const m = this.manifest;
    if (!m || !ids.length) return 0;
    const hit = await rows<{ ix: string; b: number }>(c, `select distinct ix, ${bucketOf("k", m.buckets)} as b from ${keys} where k is not null`);
    const idList = ids.join(", ");
    let rewritten = 0;
    for (const { ix, b } of hit) {
      const files = this.bucketFiles(ix as IndexName, b);
      if (!files.length) continue;
      const out = join(this.dir(), `ix=${ix}`, `b=${b}`, `data_0.parquet`);
      await c.run(`copy (select * from read_parquet([${files.map(lit).join(", ")}], union_by_name = true, hive_partitioning = false) where id not in (${idList})) to ${lit(`${out}.tmp`)} (format parquet, compression zstd)`);
      for (const f of files) rmSync(f, { force: true });
      renameSync(`${out}.tmp`, out);
      rewritten++;
    }
    this.save({ ...m, removed_ids: m.removed_ids.filter((i) => !ids.includes(i)), bytes: dirBytes(this.dir()) });
    return rewritten;
  }

  bucketFiles(ix: IndexName, b: number): string[] {
    const d = join(this.dir(), `ix=${ix}`, `b=${b}`);
    try {
      return readdirSync(d)
        .filter((f) => f.endsWith(".parquet"))
        .map((f) => join(d, f));
    } catch {
      return [];
    }
  }

  /** The whole index as a relation (k, id), without records merged away. */
  fullRelation(ix: IndexName): string {
    const removed = this.manifest?.removed_ids.length ? ` where id not in (${this.manifest.removed_ids.join(", ")})` : "";
    return `(select k, id from read_parquet(${this.allFiles(ix)}, hive_partitioning = false)${removed})`;
  }

  /** Every file of an index (for joins over a large batch). */
  allFiles(ix: IndexName): string {
    return lit(join(this.dir(), `ix=${ix}`, "*", "*.parquet"));
  }

  /**
   * Ids for keys already normalised (as keysSql makes them). Reads only the
   * buckets the keys fall in; a batch is one query. Returns key -> ids.
   */
  async lookup(c: DuckDBConnection, ix: IndexName, keys: readonly string[]): Promise<Map<string, number[]>> {
    const m = this.manifest;
    const out = new Map<string, number[]>();
    const uniq = [...new Set(keys.filter((k) => typeof k === "string" && k.length > 0 && k.length <= 400))];
    if (!m || !uniq.length) return out;
    const table = `lk_${Math.random().toString(36).slice(2, 10)}`;
    await c.run(`create temp table ${table} (k varchar)`);
    try {
      for (let i = 0; i < uniq.length; i += 5000) await c.run(`insert into ${table} values ${uniq.slice(i, i + 5000).map((k) => `(${lit(k)})`).join(",")}`);
      const buckets = (await rows<{ b: number }>(c, `select distinct ${bucketOf("k", m.buckets)} as b from ${table}`)).map((r) => r.b);
      const files = buckets.flatMap((b) => this.bucketFiles(ix, b));
      if (!files.length) return out;
      const removed = m.removed_ids.length ? `and i.id not in (${m.removed_ids.join(", ")})` : "";
      const hits = await rows<{ k: string; ids: number[] }>(
        c,
        // One statement over the batch's buckets: each bucket is read once, whatever the batch size.
        `select i.k, list(distinct i.id order by i.id) as ids from read_parquet([${files.map(lit).join(", ")}], union_by_name = true) i semi join ${table} q on q.k = i.k where true ${removed} group by i.k`,
      );
      for (const h of hits) out.set(h.k, h.ids);
      return out;
    } finally {
      await c.run(`drop table if exists ${table}`);
    }
  }

  /** A relation (k, id) of the index restricted to the buckets of the keys in `keyTable` (a table or relation with column k), or all of it for a large batch. */
  async relationFor(c: DuckDBConnection, ix: IndexName, keyTable: string, maxBuckets = 512): Promise<string | null> {
    const m = this.manifest;
    if (!m) return null;
    const removed = m.removed_ids.length ? ` where id not in (${m.removed_ids.join(", ")})` : "";
    const buckets = (await rows<{ b: number }>(c, `select distinct ${bucketOf("k", m.buckets)} as b from ${keyTable} where k is not null`)).map((r) => r.b);
    if (buckets.length > maxBuckets) return `(select k, id from read_parquet(${this.allFiles(ix)}, hive_partitioning = false)${removed})`;
    const files = buckets.flatMap((b) => this.bucketFiles(ix, b));
    if (!files.length) return `(select null::varchar as k, null::bigint as id where false)`;
    return `(select k, id from read_parquet([${files.map(lit).join(", ")}], hive_partitioning = false)${removed})`;
  }

  drop(): void {
    if (this.manifest) rmSync(this.dir(), { recursive: true, force: true });
    this.save(null);
  }
}
