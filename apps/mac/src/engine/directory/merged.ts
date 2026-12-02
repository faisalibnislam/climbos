import { noteArrived } from "../sync/arrivals";
import { AiCleanLayer } from "./ai-clean/overlay";
import { AI_CLEAN_SQL } from "./ai-clean/schema";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { DuckDBConnection } from "./duck";
import { BLOCKED_COUNTRIES } from "@climbos/leads/directory";
import { CompanyStore, COMPANY_KEY_SQL } from "./companies";
import { lit, parseBytes, partitionedCopy, rows, runWithProgress, type QueryProgress } from "./duck";
import { KeyIndexes, KEY_MACROS, keysSql } from "./keys";
import { allLinkedIds, linkedIds, LINK_SQL, propagate, rewire, type MergedPerson } from "./links";
import { AUTO_MERGE, companyPairs, MATCH_LIMITS, NEAR_MATCH_MAX_SCOPE, personPairs } from "./match";
import { COMPANY_FIELDS, EMAILS_TYPE, MERGE_FIELDS, sourceTkSql, mergeGroupSql, MODEL_SQL, PROV_TYPE, rankMacros, recordCandidates, token, type MergeField } from "./model";
import { freeMailFromDefinition } from "./normalise";
import { dirHost } from "./host";
import { PEOPLE_COLUMN_LIST, PEOPLE_COLUMNS, type DirectoryStore } from "./store";
import { ensureStub, specOf, typedEmpty, withStub } from "./schema";
import { SEARCH_SQL } from "./search";
import { SEARCH_COLUMNS, SearchTable, searchRowsSql } from "./searchtable";
import { TAXONOMY_MACROS } from "./taxonomy";

// The Directory's layers on this computer (docs/Plan.md 10.17; see model.ts):
// source rows, change rows, merged people and companies, key indexes, and the
// links to workspace contacts. DirectoryModel keeps them in step:
//
//   afterImport()  an import wrote new source rows and a new people version:
//                  extend the indexes, update companies, look for duplicates
//                  under other keys, refresh linked contacts
//   applyPending() change rows not yet folded in here (made on this Mac or
//                  received from teammates): fold them into the records they
//                  touch, written as a small delta, then indexes, companies, links
//   rebuild()      every merged record from all source and change rows (after
//                  the owner changes the trust ranking)
//   recompute()    only some records from their sources (after a dataset is deleted)
//   purge()        an erased person out of every layer
//
// Undo for merges (docs/ux-audit.md decision 7): an "unmerge" change row names the merge row it undoes
// (detail.merge). personAlias() and companyAlias() leave undone merges out, so every rebuild keeps them undone;
// applyBatch() splits the records an unmerge touches by recomputing them from their source rows, moves workspace
// links back to the record each contact was added from, and refreshes companies and the search table. Each
// person merge is resolved to source-row person ids ("atoms", which never change) when it's folded in, and kept in
// climbos_local.directory_merge_ids, so the merged records can be rebuilt (and split again) exactly.

export type ChangeKind = "edit" | "note" | "finding" | "merge" | "separate" | "unmerge";

export type ChangeInput = {
  record_type?: "person" | "company";
  record_key: string;
  person_id?: number | null;
  kind: ChangeKind;
  field?: string | null;
  value?: string | null;
  source: string;
  confidence?: number;
  verified?: boolean;
  detail?: Record<string, unknown>;
  made_by?: string | null;
  workspace_id?: string | null;
};

type Pending = {
  id: string;
  /** For an unmerge: the merge row it undoes. */
  merge_id: string | null;
  record_type: "person" | "company";
  record_key: string;
  person_id: string | null;
  kind: ChangeKind;
  field: string | null;
  value: string | null;
  source: string;
  confidence: number;
  verified: boolean;
  at: string;
};

type MergeRow = { id: string; a: string; b: string; pid: string | null; a_id: string | null; b_id: string | null; applied: boolean };

export type ApplyResult = { applied: number; records: number; merged: number; unresolved: number; contacts: number; unmerged: number };

const BLOCKED = `[${[...BLOCKED_COUNTRIES].map(lit).join(", ")}]`;

/** A person's stable key ('e:<email>' or 'l:<linkedin>'), the same on every Mac. */
export const personKey = (p: { email: string | null; linkedin_url: string | null; other_emails?: string[] | null }) =>
  p.email ? `e:${p.email}` : p.linkedin_url ? `l:${p.linkedin_url}` : p.other_emails?.[0] ? `e:${p.other_emails[0]}` : null;
export const PERSON_KEY_SQL = "case when email is not null then 'e:' || email when linkedin_url is not null then 'l:' || linkedin_url when other_emails[1] is not null then 'e:' || other_emails[1] end";

/** Source rows: every imported row as it arrived (normalised), with the person it went to. */
export const SOURCE_COLUMNS = `person_id, dataset_id, row, imported_at, ${MERGE_FIELDS.join(", ")}, tok, tk, region_blocked, extra`;

/** In a dataset's source folder: its source rows weren't kept (a very large file). */
export const NOT_KEPT_FILE = "NOT_KEPT.json";

/**
 * Stand-in source rows for datasets whose rows weren't kept: one per person and such dataset, from the merged record,
 * each field only when its provenance says that dataset gave it (SOURCE_COLUMNS). The email and LinkedIn link always:
 * they are how the dataset's rows found the person (with the dataset's own token when another source won them).
 */
export function standInSourcesSql(people: string, datasets: readonly string[], ids: string | null = null): string {
  const list = `[${datasets.map(lit).join(", ")}]`;
  const eff = (f: string) => `coalesce(p.prov.${f}, case when p.${f} is not null${f === "email_status" ? " and p.email_status <> 'unverified'" : ""} then coalesce(p.src_tok, legacy_tok(p.dataset_ids, p.created_at)) end)`;
  const own = (f: string) => `starts_with(${eff(f)}, 'ds:' || p.nk_ds || '|')`;
  const key = (f: string) => f === "email" || f === "linkedin_url";
  const dsTok = "'ds:' || p.nk_ds || '|' || epoch_ms(p.created_at) || '|0|1|'";
  return `select p.id as person_id, p.nk_ds as dataset_id, 0::bigint as row, p.created_at as imported_at,
      ${MERGE_FIELDS.map((f) => (key(f) ? `p.${f}` : `case when ${own(f)} then p.${f} end as ${f}`)).join(", ")}, null::varchar as tok,
      {${MERGE_FIELDS.map((f) => `'${f}': case when ${own(f)} then ${eff(f)}${key(f) ? ` when p.${f} is not null then ${dsTok}` : ""} end`).join(", ")}}::${PROV_TYPE} as tk, p.region_blocked, p.extra
    from (select *, unnest(list_filter(dataset_ids, x -> list_contains(${list}, x))) as nk_ds from ${people} where list_has_any(dataset_ids, ${list})${ids ? ` and id in ${ids}` : ""}) p`;
}

/** People columns from mergeGroupSql()'s output; `newId` gives ids to groups without a stored record. */
export function mergedPeopleSql(groups: string, newId = "null::bigint", passthrough: readonly string[] = []): string {
  return `select coalesce(old_id, ${newId}) as id, email, case when email is not null then split_part(email, '@', 2) end as email_domain,
    full_name, first_name, last_name, title, company_name, company_domain, website, phone, linkedin_url, city, state, country,
    region_blocked or coalesce(list_contains(${BLOCKED}, country), false) as region_blocked, email_status, coalesce(extra, '{}') as extra, dataset_ids,
    coalesce(created_at, now()::timestamp) as created_at, case when changed or old_updated is null then now()::timestamp else old_updated end as updated_at,
    prov, src_tok, other_emails, other_phones, merged_ids, emails, job_start_date, seniority, department, geo${passthrough.map((x) => `, ${x}`).join("")}
  from (${groups})`;
}

/** Wide candidate rows from a table of change rows (g, field, value, tok). */
const changeCandidates = (table: string) => `(select g, 0::bigint as sk, 'change' as src, null::bigint as id,
    ${MERGE_FIELDS.map((f) => `case when field = '${f}' then value end as ${f}`).join(", ")},
    {${MERGE_FIELDS.map((f) => `'${f}': case when field = '${f}' then tok end`).join(", ")}}::${PROV_TYPE} as tk,
    false as region_blocked, null::varchar as extra, null::varchar[] as dataset_ids, null::varchar[] as other_emails,
    null::varchar[] as other_phones, null::bigint[] as merged_ids, null::${EMAILS_TYPE} as emails, null::timestamp as created_at, null::timestamp as updated_at
  from ${table})`;

const EMPTY_CHANGES = "(select null::varchar as g, null::varchar as field, null::varchar as value, null::varchar as tok where false)";

export type RebuildOptions = {
  onProgress: (stage: string, detail: string, percent: number) => void;
  shouldStop?: () => boolean;
  every?: number;
  /** "full" re-merges everyone; by default only the people whose rows changed since the last rebuild. */
  mode?: "auto" | "full";
};

type RebuildState = { trust: string | null; dirty: string[]; seq: number };

/** Incremental rebuilds count changed people by block of 1M ids and re-merge them in id order, up to 150k a pass. */
const INCREMENTAL_BLOCK = 1_000_000;
const INCREMENTAL_BATCH = 150_000;
/** Past this share of the directory (and at least 2M people) a full rebuild is quicker than re-merging people one batch at a time. */
const INCREMENTAL_MAX_SHARE = 0.3;
const INCREMENTAL_MIN_FULL = 2_000_000;

export type ModelLog = { info(msg: string, meta?: object): void; warn(msg: string, meta?: object): void };

export class DirectoryModel {
  readonly indexes: KeyIndexes;
  readonly companies: CompanyStore;
  readonly search: SearchTable;
  readonly clean: AiCleanLayer;
  readonly sourceRoot: string;
  trust: Record<string, number> = {};
  /** Free and consumer mail domains (public.is_free_mail()), never a company's domain. */
  freeMail: string[] = [];
  private macros = "";
  private timer: ReturnType<typeof setInterval> | null = null;
  private applying: Promise<unknown> | null = null;

  private constructor(
    readonly store: DirectoryStore,
    readonly db: PGlite,
    readonly log: ModelLog,
  ) {
    this.indexes = new KeyIndexes(join(store.root, "index"));
    this.companies = new CompanyStore(join(store.root, "companies"));
    this.search = new SearchTable(join(store.root, "search"));
    // The AI clean-up's applied suggestions reach searches through the search table's rows (ai-clean/overlay.ts).
    this.clean = new AiCleanLayer(join(store.root, "aiclean"));
    this.search.overlay = () => this.clean.sql();
    this.sourceRoot = join(store.root, "source");
    mkdirSync(this.sourceRoot, { recursive: true });
  }

  static async open(store: DirectoryStore, db: PGlite, log: ModelLog = { info: () => {}, warn: () => {} }): Promise<DirectoryModel> {
    await db.exec(MODEL_SQL);
    await db.exec(AI_CLEAN_SQL);
    await db.exec(LINK_SQL);
    await db.exec(SEARCH_SQL);
    const m = new DirectoryModel(store, db, log);
    const def = (await db.query<{ d: string }>("select pg_get_functiondef('public.is_free_mail(text)'::regprocedure) as d")).rows[0]?.d ?? "";
    m.freeMail = freeMailFromDefinition(def);
    await m.loadTrust();
    await m.ensureSchemaStubs();
    store.onPurge = (erased) => m.purge(erased);
    store.onDatasetDeleted = (id) => m.datasetDeleted(id);
    return m;
  }

  /** The owner's trust ranking from PGlite, baked into the ranking macros. */
  async loadTrust(): Promise<Record<string, number>> {
    const r = await this.db.query<{ source: string; trust: number }>("select source, trust from public.directory_source_trust");
    this.trust = Object.fromEntries(r.rows.map((x) => [x.source, x.trust]));
    const sql = rankMacros(this.trust, this.freeMail) + KEY_MACROS + TAXONOMY_MACROS;
    if (sql !== this.macros) {
      // Replayed whenever DuckDB's process restarts (macros live in the instance).
      await this.store.duck.define("model", sql);
      this.macros = sql;
    }
    return this.trust;
  }

  /** The empty files with today's columns every read lists beside the real ones (schema.ts). */
  async ensureSchemaStubs(): Promise<void> {
    const c = await this.connect();
    try {
      const root = this.store.root;
      const delta = [...PEOPLE_COLUMNS, ["deleted", "boolean"], ["seq", "bigint"]] as const;
      await ensureStub(c, root, "people", typedEmpty(PEOPLE_COLUMNS), specOf(PEOPLE_COLUMNS));
      await ensureStub(c, root, "people-delta", typedEmpty(delta), specOf(delta));
      const source: [string, string][] = [["person_id", "bigint"], ["dataset_id", "varchar"], ["row", "bigint"], ["imported_at", "timestamp"],
        ...MERGE_FIELDS.map((f) => [f, "varchar"] as [string, string]), ["tok", "varchar"], ["tk", PROV_TYPE], ["region_blocked", "boolean"], ["extra", "varchar"]];
      await ensureStub(c, root, "source", typedEmpty(source), specOf(source));
      const rowsSql = `select ${SEARCH_COLUMNS.join(", ")} from ${searchRowsSql(`(${typedEmpty(PEOPLE_COLUMNS)})`, null)}`;
      await ensureStub(c, this.search.root, "search", rowsSql, SEARCH_COLUMNS.join(","));
      await ensureStub(c, this.search.root, "search-delta", `select *, false as deleted, 0::bigint as seq from (${rowsSql})`, `${SEARCH_COLUMNS.join(",")},deleted,seq`);
    } finally {
      c.closeSync();
    }
  }

  /**
   * After a backup restore put back the Directory's files (data/backups.ts): every layer reads its manifest again, the
   * keyword index's readers for `textPaths` are dropped (the same folder may now hold other files), and the schema stubs
   * are written again. Call inside the store's lock.
   */
  async reloadFiles(textPaths: string[] = []): Promise<void> {
    this.store.reload();
    this.indexes.reload();
    this.companies.reload();
    this.search.reload();
    this.clean.reload();
    mkdirSync(this.sourceRoot, { recursive: true });
    const now = this.search.textPath();
    for (const path of new Set([...textPaths, ...(now ? [now] : [])])) await dirHost().request("dir.index.forget", { path }).catch(() => {});
    await this.ensureSchemaStubs();
  }

  async connect(): Promise<DuckDBConnection> {
    if (!this.macros) await this.loadTrust();
    return this.store.duck.connect();
  }

  /**
   * A directory built before the search index existed gets one, in the background (keyword searches scan the search
   * table's words until it's there).
   */
  async ensureText(): Promise<void> {
    if (!this.search.ready || this.search.textPath()) return;
    await this.store.withLock(async () => {
      if (!this.search.ready || this.search.textPath()) return;
      const c = await this.connect();
      try {
        const t = Date.now();
        const docs = await this.search.buildText(c);
        this.log.info("search index built", { docs, ms: Date.now() - t });
      } finally {
        c.closeSync();
      }
    });
  }

  // ------------------------------------------------------------------ source rows

  /**
   * Every source row: the kept files, plus for a dataset whose rows weren't kept (a very large file, notKeptDatasets())
   * one stand-in row per person in it, made from their merged record with only the fields that dataset gave them
   * (by provenance). So rebuilds, recomputes and deletes keep what such a dataset contributed, though not the values
   * of it that lost to another source (those were never kept).
   */
  sourcesSql(ids: string | null = null): string {
    const files = this.sourceFiles();
    const notKept = this.notKeptDatasets();
    if (!files.length && !notKept.length)
      return `(select null::bigint as person_id, null::varchar as dataset_id, null::bigint as row, null::timestamp as imported_at, ${MERGE_FIELDS.map((f) => `null::varchar as ${f}`).join(", ")},
        null::varchar as tok, null::${PROV_TYPE} as tk, null::boolean as region_blocked, null::varchar as extra where false)`;
    const parts: string[] = [];
    // Kept files are read with the schema stub (schema.ts), so files written by older versions get today's columns.
    if (files.length) parts.push(`select ${SOURCE_COLUMNS} from read_parquet(${withStub(this.store.root, "source", files)}, union_by_name = true, hive_partitioning = false)`);
    // `ids` (a relation of merged ids) narrows the stand-ins to those people, when only they are recomputed.
    if (notKept.length) parts.push(standInSourcesSql(this.store.peopleSql(), notKept, ids));
    return `(${parts.join(" union all by name ")})`;
  }

  /**
   * Of these person keys (e:<email>, l:<LinkedIn>), the ones whose merged record holds people from a dataset whose source
   * rows weren't kept: merges of those can't be split again (there are no rows to rebuild each side from).
   */
  async notKeptKeys(keys: readonly string[]): Promise<Set<string>> {
    const ds = this.notKeptDatasets();
    const out = new Set<string>();
    const emails = [...new Set(keys.filter((k) => k.startsWith("e:")).map((k) => k.slice(2)))];
    const links = [...new Set(keys.filter((k) => k.startsWith("l:")).map((k) => k.slice(2)))];
    if (!ds.length || (!emails.length && !links.length)) return out;
    const c = await this.connect();
    try {
      await c.run("create or replace temp table nk_keys (k varchar)");
      const all = [...emails.map((e) => `e:${e}`), ...links.map((l) => `l:${l}`)];
      for (let i = 0; i < all.length; i += 5000) await c.run(`insert into nk_keys values ${all.slice(i, i + 5000).map((k) => `(${lit(k)})`).join(", ")}`);
      const hit = await rows<{ k: string }>(
        c,
        `with p as (select email, other_emails, linkedin_url from ${this.store.peopleSql()} where list_has_any(dataset_ids, [${ds.map(lit).join(", ")}])),
         pk as (select 'e:' || unnest(list_filter([email] || coalesce(other_emails, []), x -> x is not null)) as k from p
                union all select 'l:' || linkedin_url from p where linkedin_url is not null)
         select distinct k from pk semi join nk_keys using (k)`,
      );
      for (const h of hit) out.add(h.k);
      await c.run("drop table if exists nk_keys");
    } finally {
      c.closeSync();
    }
    return out;
  }

  /** Datasets imported without their source rows (a very large file): a NOT_KEPT.json in their source folder. */
  notKeptDatasets(): string[] {
    if (!existsSync(this.sourceRoot)) return [];
    return readdirSync(this.sourceRoot)
      .filter((d) => d.startsWith("ds=") && existsSync(join(this.sourceRoot, d, NOT_KEPT_FILE)))
      .map((d) => d.slice(3));
  }

  /** Records that this dataset's source rows weren't kept (rows and bytes of the file, for the record). */
  markSourceNotKept(datasetId: string, info: { rows: number; bytes: number; job: string }): void {
    const dir = join(this.sourceRoot, `ds=${datasetId}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, NOT_KEPT_FILE), JSON.stringify({ ...info, reason: "very large file", at: new Date().toISOString() }, null, 2));
  }

  sourceFiles(): string[] {
    const out: string[] = [];
    for (const d of existsSync(this.sourceRoot) ? readdirSync(this.sourceRoot) : []) {
      if (!d.startsWith("ds=")) continue;
      for (const f of readdirSync(join(this.sourceRoot, d))) if (f.endsWith(".parquet")) out.push(join(this.sourceRoot, d, f));
    }
    return out;
  }

  /** Writes an import's source rows (SOURCE_COLUMNS) as one file of the dataset; idempotent for a job. */
  async writeSourceRows(c: DuckDBConnection, relation: string, datasetId: string, jobId: string, run: (sql: string) => Promise<void> = (s) => c.run(s).then(() => undefined)): Promise<void> {
    const dir = join(this.sourceRoot, `ds=${datasetId}`);
    mkdirSync(dir, { recursive: true });
    const out = join(dir, `${jobId}.parquet`);
    // As they come (a sort of every new row by person took memory that grew with the import; the rebuild splits by person itself).
    await run(`copy (select ${SOURCE_COLUMNS} from ${relation}) to ${lit(`${out}.tmp`)} (format parquet, compression zstd, row_group_size 50000)`);
    renameSync(`${out}.tmp`, out);
  }

  /** A directory imported before source rows were kept: its people become the source rows, once. */
  async ensureSourceLayer(c: DuckDBConnection): Promise<void> {
    const marker = join(this.sourceRoot, ".ready");
    if (existsSync(marker)) return;
    // (A directory whose only data is a very large file has no source files either, on purpose: no copy then.)
    if (this.store.manifest.people && !this.sourceFiles().length && !this.notKeptDatasets().length) {
      const dir = join(this.sourceRoot, "ds=legacy");
      mkdirSync(dir, { recursive: true });
      await c.run(`copy (select id as person_id, coalesce(dataset_ids[1], 'legacy') as dataset_id, 0::bigint as row, created_at as imported_at, ${MERGE_FIELDS.join(", ")},
          null::varchar as tok, tk, region_blocked, extra from ${recordCandidates(this.store.peopleSql())}) to ${lit(join(dir, "legacy.parquet"))} (format parquet, compression zstd)`);
    }
    writeFileSync(marker, new Date().toISOString());
  }

  // ------------------------------------------------------------------ change rows

  /**
   * Records change rows (shared with the team through sync). Fold them in with applyPending(). `via` is a
   * transaction to write them in (a bulk decision claims its pairs and records them together).
   */
  async addChanges(changes: readonly ChangeInput[], via: Pick<PGlite, "query"> = this.db): Promise<string[]> {
    if (!changes.length) return [];
    const ids: string[] = [];
    for (let i = 0; i < changes.length; i += 1000) {
      const part = changes.slice(i, i + 1000).map((x) => ({
        record_type: x.record_type ?? "person",
        record_key: x.record_key,
        person_id: x.person_id ?? null,
        kind: x.kind,
        field: x.field ?? null,
        value: x.value ?? null,
        source: x.source,
        confidence: Math.min(1, Math.max(0, x.confidence ?? 1)),
        verified: !!x.verified,
        detail: x.detail ?? {},
        made_by: x.made_by ?? null,
        workspace_id: x.workspace_id ?? null,
      }));
      const r = await via.query<{ id: string }>(
        `insert into public.directory_changes (record_type, record_key, person_id, kind, field, value, source, confidence, verified, detail, made_by, workspace_id)
         select record_type, record_key, person_id, kind, field, value, source, confidence, verified, detail, made_by, workspace_id
         from jsonb_to_recordset($1::jsonb) as x(record_type text, record_key text, person_id bigint, kind text, field text, value text, source text,
           confidence real, verified boolean, detail jsonb, made_by uuid, workspace_id uuid)
         returning id`,
        [JSON.stringify(part)],
      );
      ids.push(...r.rows.map((x) => x.id));
    }
    return ids;
  }

  /** How many change rows wait to be folded in on this computer. */
  async pendingCount(): Promise<number> {
    const r = await this.db.query<{ n: number }>(
      "select count(*)::int as n from public.directory_changes c where not exists (select 1 from climbos_local.directory_applied a where a.change_id = c.id)",
    );
    return r.rows[0]!.n;
  }

  /** Folds pending change rows in, in batches, until none are left (or `max` batches). */
  async applyPending(opts: { batch?: number; max?: number; onProgress?: (detail: string) => void } = {}): Promise<ApplyResult> {
    const total: ApplyResult = { applied: 0, records: 0, merged: 0, unresolved: 0, contacts: 0, unmerged: 0 };
    for (let i = 0; i < (opts.max ?? 1000); i++) {
      // Folding changes in rewrites deltas, indexes and companies: the heavy-job memory cap, not the search one.
      const r = await this.store.withLock(() => this.store.duck.heavy(() => this.applyBatch(opts.batch ?? 20_000, opts.onProgress)));
      for (const k of Object.keys(total) as (keyof ApplyResult)[]) total[k] += r[k];
      if (r.applied === 0) break;
    }
    return total;
  }

  /** Checks for change rows (from this Mac or teammates) every `ms` and folds them in. */
  startAutoApply(ms = 2000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.applying || this.store.locked) return;
      this.applying = this.pendingCount()
        .then((n) => (n > 0 ? this.applyPending() : null))
        // Teammates' changes (or this Mac's own, from a trigger) are folded in: the window reloads its views.
        .then((r) => void (r && noteArrived(r.applied)))
        .catch((e: unknown) => this.log.warn("directory changes not applied", { error: e instanceof Error ? e.message : String(e) }))
        .finally(() => (this.applying = null));
    }, ms);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.applying;
  }

  private async pending(limit: number): Promise<Pending[]> {
    return (
      await this.db.query<Pending>(
        `select c.id, c.detail ->> 'merge' as merge_id, c.record_type, c.record_key, c.person_id::text as person_id, c.kind, c.field, c.value, c.source, c.confidence, c.verified,
           (extract(epoch from c.made_at) * 1000)::bigint::text as at
         from public.directory_changes c
         where not exists (select 1 from climbos_local.directory_applied a where a.change_id = c.id)
         order by c.made_at, c.id limit $1`,
        [limit],
      )
    ).rows;
  }

  private async markApplied(done: readonly Pending[], unresolved: ReadonlySet<string>): Promise<void> {
    if (!done.length) return;
    await this.db.query(
      `insert into climbos_local.directory_applied (change_id, record_key, resolved)
       select x.id, x.k, x.ok from jsonb_to_recordset($1::jsonb) as x(id uuid, k text, ok boolean) on conflict (change_id) do update set resolved = excluded.resolved`,
      [JSON.stringify(done.map((p) => ({ id: p.id, k: p.record_key, ok: !unresolved.has(p.id) })))],
    );
  }

  /**
   * Person keys -> current merged ids, through the indexes when they're built
   * (else a scan), checked against the records. 'i:<id>' keys pass through
   * when that record exists.
   */
  async resolvePeople(c: DuckDBConnection, keys: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const wanted = new Set(keys);
    const emails = [...new Set(keys.filter((k) => k.startsWith("e:")).map((k) => k.slice(2)))];
    const links = [...new Set(keys.filter((k) => k.startsWith("l:")).map((k) => k.slice(2)))];
    const ids = [...new Set(keys.filter((k) => k.startsWith("i:")).map((k) => Number(k.slice(2))).filter(Number.isSafeInteger))];
    if (!emails.length && !links.length && !ids.length) return out;
    const people = this.store.visibleSql();
    const fill = async (table: string, type: string, values: readonly (string | number)[]) => {
      await c.run(`create or replace temp table ${table} (v ${type})`);
      for (let i = 0; i < values.length; i += 5000)
        await c.run(`insert into ${table} values ${values.slice(i, i + 5000).map((v) => `(${typeof v === "number" ? v : lit(v)})`).join(",")}`);
    };
    let where: string;
    if (this.indexes.ready) {
      const cand = new Set<number>(ids);
      for (const v of (await this.indexes.lookup(c, "email", emails)).values()) v.forEach((x) => cand.add(x));
      const slugs = links.map((l) => `linkedin.com/in/${l.split("/in/")[1] ?? ""}`);
      for (const v of (await this.indexes.lookup(c, "social", slugs)).values()) v.forEach((x) => cand.add(x));
      if (!cand.size) return out;
      await fill("rp_ids", "bigint", [...cand]);
      where = "id in (select v from rp_ids)";
    } else {
      await fill("rp_emails", "varchar", emails);
      await fill("rp_links", "varchar", links);
      await fill("rp_ids", "bigint", ids);
      where = `email in (select v from rp_emails) or linkedin_url in (select v from rp_links) or id in (select v from rp_ids)
        or (other_emails is not null and list_has_any(other_emails, (select coalesce(list(v), []) from rp_emails)))`;
    }
    try {
      const found = await rows<{ id: number; email: string | null; other_emails: string[] | null; linkedin_url: string | null }>(
        c,
        `select id, email, other_emails, linkedin_url from ${people} where ${where} order by id`,
      );
      const set = (k: string, id: number) => {
        if (wanted.has(k) && !out.has(k)) out.set(k, id);
      };
      for (const p of found) {
        if (p.email) set(`e:${p.email}`, p.id);
        for (const e of p.other_emails ?? []) set(`e:${e}`, p.id);
        if (p.linkedin_url) set(`l:${p.linkedin_url}`, p.id);
        set(`i:${p.id}`, p.id);
      }
      return out;
    } finally {
      await c.run("drop table if exists rp_ids; drop table if exists rp_emails; drop table if exists rp_links");
    }
  }

  private async applyBatch(limit: number, onProgress?: (detail: string) => void): Promise<ApplyResult> {
    const res: ApplyResult = { applied: 0, records: 0, merged: 0, unresolved: 0, contacts: 0, unmerged: 0 };
    const pend = await this.pending(limit);
    if (!pend.length) return res;
    res.applied = pend.length;
    const unresolved = new Set<string>();
    if (!this.store.manifest.people) {
      pend.forEach((p) => p.kind !== "note" && unresolved.add(p.id));
      res.unresolved = unresolved.size;
      await this.markApplied(pend, unresolved);
      return res;
    }
    const c = await this.connect();
    try {
      onProgress?.(`Folding in ${pend.length.toLocaleString("en-GB")} changes`);
      // Merges undone already (their unmerge row came first, or in this batch) aren't folded in.
      const undone = await this.undoneMerges(pend.filter((p) => p.kind === "merge").map((p) => p.id));
      const live = pend.filter((p) => !(p.kind === "merge" && undone.has(p.id)));
      const person = live.filter((p) => p.record_type === "person" && (p.kind === "edit" || p.kind === "finding" || p.kind === "merge"));
      const company = live.filter((p) => p.record_type === "company" && (p.kind === "edit" || p.kind === "finding" || p.kind === "merge" || p.kind === "unmerge"));
      const unmerges = live.filter((p) => p.record_type === "person" && p.kind === "unmerge");
      const keys = [...new Set(person.flatMap((p) => (p.kind === "merge" ? [p.record_key, p.value ?? ""] : [p.record_key])))];
      const resolved = await this.resolvePeople(c, keys);
      // Fall back to the id the change was made against when its key isn't here (yet).
      const hinted = person.filter((p) => !resolved.has(p.record_key) && p.person_id).map((p) => `i:${p.person_id}`);
      const byHint = hinted.length ? await this.resolvePeople(c, hinted) : new Map<string, number>();
      const idOf = (p: Pending) => resolved.get(p.record_key) ?? (p.person_id ? byHint.get(`i:${p.person_id}`) : undefined);

      // Merges: connected records become one, keeping the smallest id.
      const parent = new Map<number, number>();
      const find = (x: number): number => {
        let r = x;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
        parent.set(x, r);
        return r;
      };
      const union = (a: number, b: number) => {
        const [ra, rb] = [find(a), find(b)];
        if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
      };
      const fields: { g: string; field: string; value: string; tok: string }[] = [];
      const atoms: { change_id: string; a_id: number; b_id: number }[] = [];
      for (const p of person) {
        const id = idOf(p);
        if (id === undefined) {
          unresolved.add(p.id);
          continue;
        }
        if (p.kind === "merge") {
          const other = resolved.get(p.value ?? "");
          if (other === undefined) unresolved.add(p.id);
          else {
            // Both sides as they are now (each is the smallest source-row id of its record): what undo splits.
            atoms.push({ change_id: p.id, a_id: other, b_id: id });
            if (other !== id) {
              find(id);
              find(other);
              union(id, other);
            }
          }
        } else if (p.field && (MERGE_FIELDS as readonly string[]).includes(p.field)) {
          find(id);
        }
      }
      for (const p of person) {
        const id = idOf(p);
        if (id === undefined || p.kind === "merge" || !p.field || !(MERGE_FIELDS as readonly string[]).includes(p.field)) continue;
        fields.push({ g: `i:${find(id)}`, field: p.field, value: p.value ?? "", tok: token({ source: p.source, at: Number(p.at), verified: p.verified, confidence: p.confidence, ref: p.id }) });
      }
      await this.recordAtoms(atoms);
      const touched = [...parent.keys()];
      if (touched.length) {
        res.merged = touched.filter((x) => find(x) !== x).length;
        await this.foldPeople(c, touched.map((id) => ({ id, root: find(id) })), fields);
        res.records = touched.length - res.merged;
        const moved = touched.filter((x) => find(x) !== x);
        const newRows = await rows<MergedPerson & { key: string | null }>(c, `select *, ${PERSON_KEY_SQL} as key from m_new`);
        const keyOf = new Map(newRows.map((r) => [r.id, r.key]));
        await rewire(this.db, moved.map((x) => ({ from: x, to: find(x), key: keyOf.get(find(x)) ?? null })));
        const linked = new Set(await linkedIds(this.db, newRows.map((r) => r.id)));
        res.contacts = await propagate(this.db, newRows.filter((r) => linked.has(r.id)));
      }
      if (company.length || touched.length) await this.foldCompanies(c, company, touched.length > 0);
      // The search table: the people recomputed (and merged away) and everyone at a company whose facts changed.
      if (this.search.ready && (touched.length || company.length)) {
        await c.run("create or replace temp table m_sids (id bigint)");
        if (touched.length) await c.run(`insert into m_sids select unnest([${touched.join(", ")}]::bigint[])`);
        if (company.length)
          await c.run(`insert into m_sids select id from ${this.store.visibleSql()} where company_domain in (select substr(key, 3) from m_ck where starts_with(key, 'd:'))`);
        await this.search.refresh(c, "m_sids", this.store.visibleSql(), this.companies.sql());
      }
      // The people these changes touched are re-merged by the next rebuild.
      if (touched.length) await this.markDirty(c, `(select unnest([${touched.join(", ")}]::bigint[]) as id)`);
      if (unmerges.length) {
        onProgress?.(`Splitting ${unmerges.length.toLocaleString("en-GB")} undone merges back into separate records`);
        const split = await this.splitUndone(c, unmerges);
        res.unmerged += split.records;
        res.contacts += split.contacts;
      }
      res.unresolved = unresolved.size;
      await this.markApplied(pend, unresolved);
      return res;
    } finally {
      await c.run("drop table if exists m_alias; drop table if exists m_chg; drop table if exists m_old; drop table if exists m_new").catch(() => {});
      c.closeSync();
    }
  }

  /** Recomputes these records (id -> root after merges) with these field changes on top; writes the delta and extends the indexes. Leaves m_old and m_new. */
  private async foldPeople(c: DuckDBConnection, alias: { id: number; root: number }[], fields: { g: string; field: string; value: string; tok: string }[]): Promise<void> {
    await c.run("create or replace temp table m_alias (id bigint, root bigint)");
    for (let i = 0; i < alias.length; i += 5000)
      await c.run(`insert into m_alias values ${alias.slice(i, i + 5000).map((a) => `(${a.id}, ${a.root})`).join(", ")}`);
    await this.loadChanges(c, "m_chg", fields);
    await c.run(`create or replace temp table m_old as select * from ${this.store.visibleSql()} where id in (select id from m_alias)`);
    const input = `(select * from ${recordCandidates("(select o.*, a.root from m_old o join m_alias a on a.id = o.id)", "'i:' || root")}
      union all by name select * from ${changeCandidates("m_chg")})`;
    await c.run(`create or replace temp table m_new as ${mergedPeopleSql(mergeGroupSql(input))}`);
    await this.store.writeDelta(
      c,
      `(select *, false as deleted from m_new union all by name
        select o.*, true as deleted from m_old o join m_alias a on a.id = o.id where a.root <> a.id)`,
    );
    const removed = alias.filter((a) => a.root !== a.id).map((a) => a.id);
    await this.indexes.append(c, "m_new", { removed });
  }

  /** Loads field changes (g, field, value, tok) into a DuckDB temp table through a JSON file. */
  private async loadChanges(c: DuckDBConnection, table: string, fields: readonly Record<string, unknown>[], columns = "g varchar, field varchar, value varchar, tok varchar"): Promise<void> {
    await c.run(`create or replace temp table ${table} (${columns})`);
    if (!fields.length) return;
    const file = join(this.store.root, "tmp", `${table}-${process.pid}-${Date.now()}.json`);
    writeFileSync(file, fields.map((f) => JSON.stringify(f)).join("\n"));
    try {
      const cols = columns.split(",").map((x) => x.trim().split(/\s+/));
      await c.run(`insert into ${table} select * from read_json(${lit(file)}, format = 'newline_delimited', columns = {${cols.map(([n, t]) => `'${n}': '${t!.toUpperCase()}'`).join(", ")}})`);
    } finally {
      rmSync(file, { force: true });
    }
  }

  // ------------------------------------------------------------------ companies

  /** Company merges: key -> root key (a domain key wins over a name key, then the smaller key). */
  private async companyAlias(c: DuckDBConnection): Promise<void> {
    const r = await this.db.query<{ a: string; b: string }>(
      `select m.record_key as a, m.value as b from public.directory_changes m
       where m.record_type = 'company' and m.kind = 'merge' and m.value is not null
         and not exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text)`,
    );
    const parent = new Map<string, string>();
    const better = (x: string, y: string) => ((x.startsWith("d:") ? 0 : 1) - (y.startsWith("d:") ? 0 : 1) || (x < y ? -1 : 1)) < 0;
    const find = (x: string): string => {
      let k = x;
      while (parent.has(k) && parent.get(k) !== k) k = parent.get(k)!;
      return k;
    };
    for (const { a, b } of r.rows) {
      const [ra, rb] = [find(a), find(b)];
      if (ra === rb) continue;
      if (better(ra, rb)) parent.set(rb, ra);
      else parent.set(ra, rb);
    }
    await c.run("create or replace temp table m_calias (key varchar, root varchar)");
    const pairs = [...parent.keys()].map((k) => [k, find(k)] as const).filter(([k, v]) => k !== v);
    for (let i = 0; i < pairs.length; i += 5000) await c.run(`insert into m_calias values ${pairs.slice(i, i + 5000).map(([k, v]) => `(${lit(k)}, ${lit(v)})`).join(", ")}`);
  }

  /** Company change rows (edits and findings) for these keys, or all, as wide rows in m_cchg. */
  private async companyChanges(c: DuckDBConnection, keys: string[] | null): Promise<void> {
    const r = await this.db.query<{ id: string; key: string; field: string; value: string; source: string; confidence: number; verified: boolean; at: string }>(
      `select id, record_key as key, field, value, source, confidence, verified, (extract(epoch from made_at) * 1000)::bigint::text as at
       from public.directory_changes where record_type = 'company' and kind in ('edit', 'finding') and field = any($1::text[]) ${keys ? "and record_key = any($2::text[])" : ""}`,
      keys ? [[...COMPANY_FIELDS], keys] : [[...COMPANY_FIELDS]],
    );
    await this.loadChanges(
      c,
      "m_cchg_long",
      r.rows.map((x) => ({ key: x.key, field: x.field, value: x.value ?? "", tok: token({ source: x.source, at: Number(x.at), verified: x.verified, confidence: x.confidence, ref: x.id }) })),
      "key varchar, field varchar, value varchar, tok varchar",
    );
    await c.run(`create or replace temp table m_cchg_db as select key, 0::bigint as sk, tok, ${COMPANY_FIELDS.map((f) => `case when field = '${f}' then value end as ${f}`).join(", ")} from m_cchg_long`);
    // Company-only datasets (1.1.02, People Data Labs' free company dataset): read where they are, never copied into memory.
    // Their files are sorted by key, so a short key list skips most of each file (row-group statistics).
    const files = this.companySourceFiles();
    const sources = files.length
      ? ` union all by name select key, sk, tok, ${COMPANY_FIELDS.join(", ")} from read_parquet([${files.map(lit).join(", ")}], union_by_name = true)${keys ? (keys.length <= 2000 ? ` where key in (${keys.map(lit).join(", ") || "null"})` : " where key in (select key from m_ck)") : ""}`
      : "";
    await c.run(`create or replace temp view m_cchg as select * from m_cchg_db${sources}`);
  }

  /** Where company-only datasets keep their rows (one Parquet file per dataset). */
  get companySourceRoot(): string {
    return join(this.companies.root, "sources");
  }

  /** The company-only datasets' files. */
  companySourceFiles(): string[] {
    const dir = this.companySourceRoot;
    return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".parquet")).map((n) => join(dir, n)) : [];
  }

  /** Rows in the company-only datasets (their counts are kept next to the files), for sizing the company build. */
  companySourceRows(): number {
    const dir = this.companySourceRoot;
    if (!existsSync(dir)) return 0;
    return readdirSync(dir)
      .filter((n) => n.endsWith(".rows"))
      .reduce((sum, n) => sum + (Number(readFileSync(join(dir, n), "utf8")) || 0), 0);
  }

  /** Brings companies up to date after a batch: the companies of the people in m_old / m_new and of these company changes. */
  private async foldCompanies(c: DuckDBConnection, changes: readonly Pending[], peopleChanged: boolean): Promise<void> {
    await this.companyAlias(c);
    const keys = new Set<string>(changes.map((p) => p.record_key));
    for (const p of changes) if (p.kind === "merge" && p.value) keys.add(p.value);
    await c.run("create or replace temp table m_ck (key varchar)");
    if (keys.size) await c.run(`insert into m_ck values ${[...keys].map((k) => `(${lit(k)})`).join(", ")}`);
    if (peopleChanged) await c.run(`insert into m_ck select distinct ${COMPANY_KEY_SQL} from (select * from m_old union all by name select * from m_new) where ${COMPANY_KEY_SQL} is not null`);
    await c.run("insert into m_ck select root from m_calias where key in (select key from m_ck) union select key from m_calias where root in (select key from m_ck)");
    await c.run("create or replace temp table m_ck as select distinct key from m_ck");
    if (!this.companies.manifest.base) return this.buildCompanies(c);
    await this.companyChanges(c, (await rows<{ key: string }>(c, "select key from m_ck")).map((r) => r.key));
    await this.companies.update(c, this.peopleForCompanies("m_ck"), "m_cchg", "m_calias", "m_ck", this.companyBatchRows() / 2);
  }

  /** People whose company key (before aliases) is in `keys`, read without working out every person's key. */
  private peopleForCompanies(keys: string): string {
    return `(select * from ${this.store.visibleSql()}
      where company_domain in (select substr(key, 3) from ${keys} where starts_with(key, 'd:'))
         or (company_domain is null and company_name is not null and co_key(company_name) in (select split_part(substr(key, 3), '|', 1) from ${keys} where starts_with(key, 'n:'))))`;
  }

  /**
   * Rows (people and company-only source rows) merged into companies in one go: 1.5M at a 2 GB cap, fewer under a
   * smaller one (1M rows at once ran out of memory at 488 MB; the aggregates per company hold text and spill badly).
   * Updates after a batch of changes take half (the batch's own tables are still held).
   */
  private companyBatchRows(): number {
    return Math.max(100_000, Math.floor((1_500_000 * parseBytes(this.store.duck.memoryLimit)) / 2 ** 31));
  }

  async buildCompanies(c: DuckDBConnection): Promise<void> {
    await this.companyAlias(c);
    await this.companyChanges(c, null);
    // Buckets are sized by every row the build reads: the people and the company-only datasets.
    await this.companies.build(c, this.store.visibleSql(), "m_cchg", "m_calias", this.store.manifest.totals.people + this.companySourceRows(), this.companyBatchRows());
  }

  // ------------------------------------------------------------------ after an import

  /**
   * After an import switched to its new version: extend (or build) the key
   * indexes, update companies, look for the same people and companies under
   * other keys (merging the sure ones, listing the rest for review) and
   * refresh contacts linked to people the import changed. `scope` is the
   * import's new and changed people (a people relation).
   */
  async afterImport(opts: { newFrom: number; touchedFile: string | null; onProgress: (detail: string, part: number) => void; shouldStop?: () => boolean }): Promise<{ autoMerged: number; review: number; contacts: number }> {
    const out = await this.store.withLock(async () => {
      let c = await this.connect();
      try {
        await this.ensureSourceLayer(c);
        const touched = opts.touchedFile && existsSync(opts.touchedFile) ? `(select id from read_parquet(${lit(opts.touchedFile)}))` : "(select null::bigint as id where false)";
        // A view, not a copy: after a first import the scope is the whole directory.
        const scopeSql = `create or replace temp view m_scope as select * from ${this.store.visibleSql()} where id >= ${opts.newFrom} or id in ${touched}`;
        await c.run(scopeSql);
        const [{ n: scopeN }] = (await rows<{ n: number }>(c, "select count(*) as n from m_scope")) as [{ n: number }];
        const total = this.store.manifest.totals.people;
        // The next rebuild re-merges these people only (a first import starts the rebuild state as merged now).
        if (this.rebuildState().trust === null && scopeN >= total) this.resetRebuildState();
        else await this.markDirty(c, "m_scope");
        const people = this.store.visibleSql();
        const watch = (what: string, from: number, span: number) => (q: QueryProgress) =>
          opts.onProgress(`${what}${q.percent !== null ? ` · ${Math.round(q.percent)}%` : ""}`, from + ((q.percent ?? 0) / 100) * span);
        // 1. Indexes: a full build when most of the directory is new, else the new keys are appended.
        const m = this.indexes.manifest;
        if (!m || m.appends >= 16 || scopeN > total * 0.3) {
          opts.onProgress(`Building key indexes for ${total.toLocaleString("en-GB")} people`, 0);
          await this.indexes.build(c, people, total, (d, t, ix) => opts.onProgress(`Building key indexes: ${ix.replace("_", " + ")} (${Math.min(d + 1, t)} of ${t})`, (d / t) * 40));
        } else {
          opts.onProgress(`Adding ${scopeN.toLocaleString("en-GB")} people to the key indexes`, 10);
          await this.indexes.append(c, "m_scope");
        }
        // 2. Companies.
        opts.onProgress("Updating merged companies", 40);
        if (!this.companies.manifest.base || scopeN > total * 0.05) await this.buildCompanies(c);
        else {
          await c.run("create or replace temp table m_old as select * from m_scope where false; create or replace temp table m_new as select * from m_scope");
          // (scope is under 5% of the directory here)
          await this.foldCompanies(c, [], true);
        }
        // The search table: built again after a big import, else the new and changed people are refreshed.
        if (!this.search.ready || scopeN > total * 0.05 || this.search.manifest.delta.length >= 50) {
          opts.onProgress(`Building the search table for ${total.toLocaleString("en-GB")} people`, 47);
          await this.search.build(c, people, this.companies.sql(), (sql) =>
            runWithProgress(c, sql, (q) => opts.onProgress(`Building the search table${q.percent !== null ? ` · ${Math.round(q.percent)}%` : ""}`, 47 + ((q.percent ?? 0) / 100) * 8), { shouldStop: opts.shouldStop }),
          );
        } else {
          opts.onProgress(`Updating the search table for ${scopeN.toLocaleString("en-GB")} people`, 50);
          await this.search.refresh(c, "(select id from m_scope)", people, this.companies.sql());
        }
        // A fresh connection (and, past its cap, a fresh DuckDB process) for matching: the builds above leave memory
        // behind in the process that only a restart gives back.
        c.closeSync();
        await this.store.duck.relieve();
        c = await this.connect();
        await c.run(scopeSql);
        // 3. Duplicates under other keys.
        opts.onProgress(`Looking for the same people under other keys (${scopeN.toLocaleString("en-GB")} new or changed)`, 55);
        const near = scopeN <= NEAR_MATCH_MAX_SCOPE;
        if (!near) this.log.info("directory: near-match pass skipped for a batch this large", { people: scopeN });
        const pairs = await personPairs(c, this.indexes, "m_scope", people, { near, work: join(this.store.root, "tmp") });
        const sep = await this.separated();
        // Pairs whose merge staff undid are listed for review again, never merged automatically.
        const undid = await this.unmergedPairs();
        const keyRows = await rows<{ id: number; key: string | null }>(
          c,
          `select id, ${PERSON_KEY_SQL} as key from ${people} where id in (${[...new Set(pairs.flatMap((p) => [p.a, p.b]))].join(", ") || "null"})`,
        );
        const keyOf = new Map(keyRows.map((r) => [r.id, r.key]));
        const merges: ChangeInput[] = [];
        const review: { a: string; b: string; a_id: number; b_id: number; score: number; reasons: string[] }[] = [];
        for (const p of pairs) {
          const [a, b] = [keyOf.get(p.a), keyOf.get(p.b)];
          if (!a || !b || sep.has(`${a}\n${b}`) || sep.has(`${b}\n${a}`)) continue;
          if (p.score >= AUTO_MERGE && !undid.has(`${a}\n${b}`)) merges.push({ record_key: b, person_id: p.b, kind: "merge", value: a, source: "match", confidence: p.score, detail: { reasons: p.reasons } });
          else review.push({ a, b, a_id: p.a, b_id: p.b, score: p.score, reasons: p.reasons });
        }
        opts.onProgress("Looking for the same companies under other names", 75);
        await c.run(`create or replace temp table m_sck as select distinct ${COMPANY_KEY_SQL} as key from m_scope`);
        const cpairs = await companyPairs(c, this.companies.sql(), scopeN > total * 0.3 ? null : "m_sck");
        for (const p of cpairs) {
          if (sep.has(`${p.a}\n${p.b}`) || sep.has(`${p.b}\n${p.a}`)) continue;
          if (p.score >= AUTO_MERGE && !undid.has(`${p.a}\n${p.b}`)) merges.push({ record_type: "company", record_key: p.b, kind: "merge", value: p.a, source: "match", confidence: p.score, detail: { reasons: p.reasons } });
        }
        await this.addChanges(merges);
        const companyReview = cpairs.filter((p) => p.score < AUTO_MERGE || undid.has(`${p.a}\n${p.b}`));
        const reviewed = await this.saveCandidates("person", review.slice(0, MATCH_LIMITS.MAX_REVIEW)) + (await this.saveCandidates("company", companyReview.slice(0, MATCH_LIMITS.MAX_REVIEW).map((p) => ({ ...p, a_id: null, b_id: null }))));
        // 4. Contacts linked to people the import changed.
        opts.onProgress("Updating linked workspace contacts", 90);
        const changedIds = (await rows<{ id: number }>(c, `select id from ${touched}`)).map((r) => r.id);
        const linked = await linkedIds(this.db, changedIds);
        let contacts = 0;
        if (linked.length) contacts = await propagate(this.db, await rows<MergedPerson>(c, `select * from ${people} where id in (${linked.join(", ")})`));
        // Changes that couldn't find their record before may find it now.
        await this.db.query("delete from climbos_local.directory_applied where not resolved");
        await c.run("drop view if exists m_scope; drop table if exists m_sck");
        return { autoMerged: merges.length, review: reviewed, contacts };
      } finally {
        c.closeSync();
      }
    });
    if (out.autoMerged || (await this.pendingCount())) {
      opts.onProgress(`Merging ${out.autoMerged.toLocaleString("en-GB")} people and companies found under other keys`, 95);
      await this.applyPending();
    }
    return out;
  }

  /** Pairs staff said are different (never merged automatically), as "a\nb". */
  private async separated(): Promise<Set<string>> {
    const r = await this.db.query<{ a: string; b: string }>(
      `select record_key as a, value as b from public.directory_changes where kind = 'separate'
       union select a_key, b_key from public.directory_match_candidates where status = 'separate'`,
    );
    return new Set(r.rows.map((x) => `${x.a}\n${x.b}`));
  }

  /** Pairs (either way round, as "a\nb") whose merge was undone. */
  private async unmergedPairs(): Promise<Set<string>> {
    const r = await this.db.query<{ a: string; b: string }>("select record_key as a, value as b from public.directory_changes where kind = 'unmerge' and value is not null");
    return new Set(r.rows.flatMap((x) => [`${x.a}\n${x.b}`, `${x.b}\n${x.a}`]));
  }

  private async saveCandidates(type: "person" | "company", list: readonly { a: string; b: string; a_id: number | null; b_id: number | null; score: number; reasons: string[] }[]): Promise<number> {
    if (!list.length) return 0;
    const r = await this.db.query(
      `insert into public.directory_match_candidates (record_type, a_key, b_key, a_id, b_id, score, reasons)
       select $1, a, b, a_id, b_id, score, reasons from jsonb_to_recordset($2::jsonb) as x(a text, b text, a_id bigint, b_id bigint, score real, reasons jsonb)
       on conflict (record_type, a_key, b_key) do update set score = excluded.score, reasons = excluded.reasons, a_id = excluded.a_id, b_id = excluded.b_id
         where public.directory_match_candidates.status = 'open'`,
      [type, JSON.stringify(list)],
    );
    return r.affectedRows ?? list.length;
  }

  // ------------------------------------------------------------------ full rebuild and recompute

  /**
   * Every merge decision still standing (not undone) as id -> root id (smallest id of each group), over source-row
   * person ids. A merge folded in on this Mac is resolved from directory_merge_ids; one not folded in yet, through the
   * current records; one folded in before those were kept, from the source rows that carry its keys (and kept).
   */
  private async personAlias(c: DuckDBConnection): Promise<{ id: number; root: number }[]> {
    const r = await this.db.query<MergeRow>(
      `select m.id::text as id, m.record_key as b, m.value as a, m.person_id::text as pid, x.a_id::text as a_id, x.b_id::text as b_id, coalesce(ap.resolved, false) as applied
       from public.directory_changes m
       left join climbos_local.directory_merge_ids x on x.change_id = m.id
       left join climbos_local.directory_applied ap on ap.change_id = m.id
       where m.record_type = 'person' and m.kind = 'merge' and m.value is not null
         and not exists (select 1 from public.directory_changes u where u.kind = 'unmerge' and u.detail ->> 'merge' = m.id::text)`,
    );
    if (!r.rows.length) return [];
    const pairs: [number, number][] = [];
    const fresh: MergeRow[] = [];
    const old: MergeRow[] = [];
    for (const x of r.rows) {
      if (x.a_id !== null && x.b_id !== null) pairs.push([Number(x.a_id), Number(x.b_id)]);
      else if (x.applied) old.push(x);
      else fresh.push(x);
    }
    if (fresh.length) {
      const resolved = await this.resolvePeople(c, [...new Set(fresh.flatMap((x) => [x.a, x.b]))]);
      for (const x of fresh) {
        const [ia, ib] = [resolved.get(x.a), resolved.get(x.b)];
        if (ia !== undefined && ib !== undefined) pairs.push([ia, ib]);
      }
    }
    if (old.length) pairs.push(...(await this.backfillAtoms(c, old)).map((x) => [x.a_id, x.b_id] as [number, number]));
    const parent = new Map<number, number>();
    const find = (x: number): number => {
      let k = x;
      while (parent.has(k) && parent.get(k) !== k) k = parent.get(k)!;
      return k;
    };
    for (const [ia, ib] of pairs) {
      const [ra, rb] = [find(ia), find(ib)];
      if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
    }
    return [...parent.keys()].map((id) => ({ id, root: find(id) })).filter((x) => x.id !== x.root);
  }

  /** Keeps both sides of merges as they were folded in (source-row ids), for rebuilds and undo. */
  private async recordAtoms(list: readonly { change_id: string; a_id: number; b_id: number }[]): Promise<void> {
    for (let i = 0; i < list.length; i += 5000)
      await this.db.query(
        `insert into climbos_local.directory_merge_ids (change_id, a_id, b_id) select x.change_id, x.a_id, x.b_id
         from jsonb_to_recordset($1::jsonb) as x(change_id uuid, a_id bigint, b_id bigint) on conflict (change_id) do nothing`,
        [JSON.stringify(list.slice(i, i + 5000))],
      );
  }

  /**
   * Merges folded in before their sides were kept: each key is the source-row person id that first carried it (the
   * id its record had before it was merged), the merged-away side falling back to the id the merge was made against.
   */
  private async backfillAtoms(c: DuckDBConnection, list: readonly MergeRow[]): Promise<{ change_id: string; a_id: number; b_id: number }[]> {
    const atoms = await this.atomsOf(c, [...new Set(list.flatMap((x) => [x.a, x.b]))]);
    const missingA = list.filter((x) => !atoms.has(x.a)).map((x) => x.a);
    const now = missingA.length ? await this.resolvePeople(c, missingA) : new Map<string, number>();
    const out: { change_id: string; a_id: number; b_id: number }[] = [];
    for (const x of list) {
      const a = atoms.get(x.a) ?? now.get(x.a);
      const b = atoms.get(x.b) ?? (x.pid ? Number(x.pid) : undefined);
      if (a !== undefined && b !== undefined && Number.isSafeInteger(b)) out.push({ change_id: x.id, a_id: a, b_id: b });
    }
    await this.recordAtoms(out);
    return out;
  }

  /** Person keys ('e:' / 'l:') -> the person id of the first source row that carried each. */
  async atomsOf(c: DuckDBConnection, keys: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const emails = [...new Set(keys.filter((k) => k.startsWith("e:")).map((k) => k.slice(2)))];
    const links = [...new Set(keys.filter((k) => k.startsWith("l:")).map((k) => k.slice(2)))];
    if ((!emails.length && !links.length) || !this.sourceFiles().length) return out;
    const fill = async (table: string, values: readonly string[]) => {
      await c.run(`create or replace temp table ${table} (v varchar)`);
      for (let i = 0; i < values.length; i += 5000) await c.run(`insert into ${table} values ${values.slice(i, i + 5000).map((v) => `(${lit(v)})`).join(",")}`);
    };
    await fill("ra_e", emails);
    await fill("ra_l", links);
    try {
      const src = this.sourcesSql();
      const found = await rows<{ k: string; id: number }>(
        c,
        `select k, first(person_id order by imported_at, row) as id from (
           select 'e:' || email as k, person_id, imported_at, row from ${src} where email in (select v from ra_e)
           union all select 'l:' || linkedin_url as k, person_id, imported_at, row from ${src} where linkedin_url in (select v from ra_l)
         ) where person_id is not null group by k`,
      );
      for (const f of found) out.set(f.k, Number(f.id));
      return out;
    } finally {
      await c.run("drop table if exists ra_e; drop table if exists ra_l");
    }
  }

  /** Which of these merge rows an unmerge row has undone. */
  private async undoneMerges(ids: readonly string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const r = await this.db.query<{ id: string }>("select distinct detail ->> 'merge' as id from public.directory_changes where kind = 'unmerge' and detail ->> 'merge' = any($1::text[])", [ids]);
    return new Set(r.rows.map((x) => x.id));
  }

  /**
   * Splits the records that undone merges had joined: every source-row id of the records holding them now is
   * recomputed from its source rows and change rows (twice: the second pass lets an edit made to a split-off record,
   * found by its key, reach it), then workspace contacts go back to the record they were added from.
   */
  private async splitUndone(c: DuckDBConnection, unmerges: readonly Pending[]): Promise<{ records: number; contacts: number }> {
    const mergeIds = [...new Set(unmerges.map((u) => u.merge_id).filter((x): x is string => !!x))];
    if (!mergeIds.length) return { records: 0, contacts: 0 };
    const r = await this.db.query<MergeRow>(
      `select m.id::text as id, m.record_key as b, m.value as a, m.person_id::text as pid, x.a_id::text as a_id, x.b_id::text as b_id, coalesce(ap.resolved, false) as applied
       from public.directory_changes m
       left join climbos_local.directory_merge_ids x on x.change_id = m.id
       left join climbos_local.directory_applied ap on ap.change_id = m.id
       where m.id = any($1::uuid[]) and m.record_type = 'person' and m.kind = 'merge'`,
      [mergeIds],
    );
    const pairs: { a_id: number; b_id: number }[] = r.rows.filter((x) => x.a_id !== null && x.b_id !== null).map((x) => ({ a_id: Number(x.a_id), b_id: Number(x.b_id) }));
    // Folded in before sides were kept: from the source rows. (A merge never folded in here has nothing to split.)
    const old = r.rows.filter((x) => (x.a_id === null || x.b_id === null) && x.applied);
    if (old.length) pairs.push(...(await this.backfillAtoms(c, old)));
    const ids = new Set<number>();
    for (const p of pairs) {
      ids.add(p.a_id);
      ids.add(p.b_id);
    }
    if (!ids.size) return { records: 0, contacts: 0 };
    const list = [...ids].join(", ");
    const holders = await rows<{ id: number; merged_ids: number[] | null }>(
      c,
      `select id, merged_ids from ${this.store.visibleSql()} where id in (${list}) or list_has_any(coalesce(merged_ids, []::bigint[]), [${list}]::bigint[])`,
    );
    for (const h of holders) {
      ids.add(Number(h.id));
      for (const x of h.merged_ids ?? []) ids.add(Number(x));
    }
    const all = [...ids];
    await this.recompute(c, all);
    await this.recompute(c, all);
    const alias = new Map((await this.personAlias(c)).map((a) => [a.id, a.root]));
    const roots = new Set(all.map((x) => alias.get(x) ?? x));
    const contacts = await this.relink(c, [...new Set([...holders.map((h) => Number(h.id)), ...roots])], alias);
    await this.markDirty(c, `(select unnest([${[...roots].join(", ")}]::bigint[]) as id)`);
    return { records: Math.max(0, roots.size - holders.length), contacts };
  }

  /**
   * Workspace contacts linked to these records go back to the record they were added from (source.origin_key, kept
   * by rewire(); for links rewired before that, the id they were moved from), when that record is a different one
   * now. Their directory fields are refreshed from it.
   */
  private async relink(c: DuckDBConnection, ids: readonly number[], alias: Map<number, number>): Promise<number> {
    if (!ids.length) return 0;
    const r = await this.db.query<{ id: string; pid: string; okey: string | null; oid: string | null; mfrom: string | null }>(
      `select id::text, source ->> 'person_id' as pid, source ->> 'origin_key' as okey, source ->> 'origin_id' as oid, source ->> 'merged_from' as mfrom
       from public.contacts where source ->> 'kind' = 'directory' and source ->> 'person_id' = any($1::text[])`,
      [ids.map(String)],
    );
    if (!r.rows.length) return 0;
    const keys = [...new Set(r.rows.flatMap((x) => (x.okey ? [x.okey] : [])))];
    const byKey = keys.length ? await this.resolvePeople(c, keys) : new Map<string, number>();
    const moves: { contact: string; to: number }[] = [];
    for (const x of r.rows) {
      let to = x.okey ? byKey.get(x.okey) : undefined;
      const origin = x.oid ?? x.mfrom;
      if (to === undefined && origin && Number.isSafeInteger(Number(origin))) to = alias.get(Number(origin)) ?? Number(origin);
      if (to !== undefined && String(to) !== x.pid) moves.push({ contact: x.id, to });
    }
    if (!moves.length) return 0;
    const targets = await rows<MergedPerson & { key: string | null }>(
      c,
      `select *, ${PERSON_KEY_SQL} as key from ${this.store.visibleSql()} where id in (${[...new Set(moves.map((m) => m.to))].join(", ")})`,
    );
    const keyOf = new Map(targets.map((t) => [Number(t.id), t.key]));
    const ok = moves.filter((m) => keyOf.has(m.to));
    if (!ok.length) return 0;
    await this.db.transaction(async (tx) => {
      await tx.query("select set_config('climbos.directory_propagating', '1', true)");
      await tx.query(
        `update public.contacts c set source = (c.source - 'merged_from') || jsonb_strip_nulls(jsonb_build_object('person_id', m.to_id, 'record_key', m.key))
         from jsonb_to_recordset($1::jsonb) as m(contact uuid, to_id bigint, key text) where c.id = m.contact`,
        [JSON.stringify(ok.map((m) => ({ contact: m.contact, to_id: m.to, key: keyOf.get(m.to) ?? null })))],
      );
    });
    await propagate(this.db, targets.filter((t) => ok.some((m) => m.to === Number(t.id))));
    return ok.length;
  }

  /** Every field change, resolved to the record it belongs to now, as m_chg (g, field, value, tok). */
  private async allFieldChanges(c: DuckDBConnection, alias: Map<number, number>, onlyIds?: Set<number>): Promise<void> {
    const r = await this.db.query<Pending>(
      `select id, record_type, record_key, person_id::text as person_id, kind, field, value, source, confidence, verified, (extract(epoch from made_at) * 1000)::bigint::text as at
       from public.directory_changes where record_type = 'person' and kind in ('edit', 'finding') and field = any($1::text[])`,
      [[...MERGE_FIELDS]],
    );
    const resolved = await this.resolvePeople(c, [...new Set(r.rows.map((p) => p.record_key))]);
    const out: { g: string; field: string; value: string; tok: string }[] = [];
    for (const p of r.rows) {
      const id = resolved.get(p.record_key) ?? (p.person_id ? Number(p.person_id) : undefined);
      if (id === undefined) continue;
      const root = alias.get(id) ?? id;
      if (onlyIds && !onlyIds.has(root)) continue;
      out.push({ g: `i:${root}`, field: p.field!, value: p.value ?? "", tok: token({ source: p.source, at: Number(p.at), verified: p.verified, confidence: p.confidence, ref: p.id }) });
    }
    await this.loadChanges(c, "m_chg", out);
  }

  /**
   * Rebuilds every merged person from the source rows and change rows, in
   * buckets so memory stays within the cap, then the indexes and companies,
   * and refreshes linked contacts. For a change of trust ranking.
   */
  async rebuild(opts: RebuildOptions): Promise<{ people: number; mode: "full" | "incremental"; remerged: number }> {
    await this.loadTrust();
    const state = this.rebuildState();
    // Incremental when there was a rebuild (or a first import) to start from: only the people whose rows changed since,
    // plus, after a change of trust ranking, the people with more than one source or with changes (one source row and
    // nothing else can't be ranked differently).
    if (opts.mode !== "full" && state.trust !== null && this.store.manifest.people && this.search.ready) {
      const r = await this.incrementalRebuild(opts, state);
      if (r) return r;
    }
    const full = await this.fullRebuild(opts);
    return { ...full, mode: "full", remerged: full.people };
  }

  /** Every merged person from all source and change rows (a first rebuild, or when most people changed). */
  private async fullRebuild(opts: RebuildOptions): Promise<{ people: number }> {
    const result = await this.store.withLock(async () => {
      let c = await this.connect();
      // Between phases: a fresh connection and, past its cap, a fresh DuckDB process (macOS keeps what a phase freed).
      const fresh = async () => {
        c.closeSync();
        await this.store.duck.relieve();
        c = await this.connect();
      };
      const work = join(this.store.root, "tmp", `rebuild-${Date.now()}`);
      try {
        await this.ensureSourceLayer(c);
        opts.onProgress("Reading source rows", "Resolving merge decisions", 2);
        const alias = await this.personAlias(c);
        await c.run("create or replace temp table m_alias (id bigint, root bigint)");
        for (let i = 0; i < alias.length; i += 5000) await c.run(`insert into m_alias values ${alias.slice(i, i + 5000).map((a) => `(${a.id}, ${a.root})`).join(", ")}`);
        await this.allFieldChanges(c, new Map(alias.map((a) => [a.id, a.root])));
        const [{ n: srcRows, hi }] = (await rows<{ n: number; hi: number | null }>(c, `select count(*) as n, max(person_id) as hi from ${this.sourcesSql()}`)) as [{ n: number; hi: number | null }];
        // One pass splits every source row (and change row) by its person's block of 1M ids (the person it was merged
        // into, for merged people); then each block is merged on its own, in id ranges of about 150k rows (the
        // per-field aggregates hold text and don't spill well). Memory doesn't grow with the directory, and no step
        // reads all source rows more than once.
        const BLOCK = 1_000_000;
        const blocks = Math.max(1, Math.ceil(((hi ?? 0) + 1) / BLOCK));
        const halt = () => !!opts.shouldStop?.();
        mkdirSync(join(work, "merged"), { recursive: true });
        const root = "coalesce(a.root, s.person_id)";
        opts.onProgress("Reading source rows", `Splitting ${srcRows.toLocaleString("en-GB")} source rows into ${blocks} blocks of people`, 5);
        await partitionedCopy(c, {
          select: `select * from (
             select 'i:' || ${root} as g, s.row as sk, 'row' as src, s.person_id as id, ${MERGE_FIELDS.map((f) => `s.${f}`).join(", ")}, ${sourceTkSql("s")} as tk,
               s.region_blocked, s.extra, [s.dataset_id] as dataset_ids, null::varchar[] as other_emails, null::varchar[] as other_phones, null::bigint[] as merged_ids,
               null::${EMAILS_TYPE} as emails, s.imported_at as created_at, s.imported_at as updated_at, ${root} as rid, ${root} // ${BLOCK} as blk
             from ${this.sourcesSql()} s left join m_alias a on a.id = s.person_id
             union all by name
             select *, try_cast(substr(g, 3) as bigint) as rid, try_cast(substr(g, 3) as bigint) // ${BLOCK} as blk from ${changeCandidates("m_chg")})`,
          col: "blk",
          n: blocks,
          out: join(work, "split"),
          tmp: join(work, "split-groups"),
          options: "format parquet, compression zstd, row_group_size 20000",
          threads: this.store.duck.threads,
          run: (sql) =>
            runWithProgress(c, sql, (q) => opts.onProgress("Reading source rows", `Splitting source rows into blocks of people · ${Math.round(q.percent ?? 0)}%`, 5 + ((q.percent ?? 0) / 100) * 15), {
              everyMs: opts.every ?? 500,
              shouldStop: halt,
            }),
        });
        const per = Math.max(1, Math.round(srcRows / Math.max(1, blocks)));
        const sub = Math.max(1, Math.ceil(per / 150_000));
        const t0 = Date.now();
        let done = 0;
        const blockDirs = existsSync(join(work, "split")) ? readdirSync(join(work, "split")).filter((d) => d.startsWith("blk=")) : [];
        const total = blockDirs.length * sub;
        for (const d of blockDirs) {
          const b = Number(d.slice(4));
          const files = lit(join(work, "split", d, "*.parquet"));
          for (let j = 0; j < sub; j++) {
            if (halt()) throw new Error("Stopped by staff.");
            const lo = b * BLOCK + Math.floor((j * BLOCK) / sub);
            const top = b * BLOCK + Math.floor(((j + 1) * BLOCK) / sub) - 1;
            await c.run(
              `copy (${mergedPeopleSql(mergeGroupSql(`(select * exclude (rid) from read_parquet(${files}, hive_partitioning = false) where rid between ${lo} and ${top})`))})
               to ${lit(join(work, "merged", `m-${b}-${j}.parquet`))} (format parquet, compression zstd)`,
            );
            done++;
            const left = ((Date.now() - t0) / done) * (total - done);
            opts.onProgress("Merging records", `Batch ${done} of ${total}${left > 1000 ? ` · about ${Math.ceil(left / 1000)} s left` : ""}`, 20 + (done / total) * 45);
          }
          rmSync(join(work, "split", d), { recursive: true, force: true });
        }
        const parts = readdirSync(join(work, "merged"));
        const dir = this.store.nextVersionDir();
        // The write needs m_alias, a temp table: made again on the new connection.
        await fresh();
        await c.run("create or replace temp table m_alias (id bigint, root bigint)");
        for (let i = 0; i < alias.length; i += 5000) await c.run(`insert into m_alias values ${alias.slice(i, i + 5000).map((a) => `(${a.id}, ${a.root})`).join(", ")}`);
        opts.onProgress("Writing Parquet", "Writing the merged people, split by country", 66);
        const merged = parts.length
          ? `(select ${PEOPLE_COLUMN_LIST} from read_parquet(${lit(join(work, "merged", "*.parquet"))}, union_by_name = true) where id not in (select id from m_alias) and (email is not null or linkedin_url is not null))`
          : this.store.baseSql(null);
        await this.store.writeVersion(c, merged, dir, undefined, (d, t) => opts.onProgress("Writing Parquet", `Sorting file ${d} of ${t}`, 66 + (d / t) * 14));
        await this.store.switchTo(c, dir);
        if (this.store.manifest.pending_erase.length || (this.store.manifest.pending_erase_ids ?? []).length) await this.store.purgeErased();
        await fresh();
        opts.onProgress("Building indexes", "Key indexes", 82);
        await this.indexes.build(c, this.store.visibleSql(), this.store.manifest.totals.people, (d, t, ix) => opts.onProgress("Building indexes", `Key indexes: ${ix.replace("_", " + ")} (${Math.min(d + 1, t)} of ${t})`, 82 + (d / t) * 8));
        opts.onProgress("Building indexes", "Merged companies", 90);
        await this.buildCompanies(c);
        opts.onProgress("Building indexes", "Search table", 93);
        await this.search.build(c, this.store.visibleSql(), this.companies.sql(), (sql) =>
          runWithProgress(c, sql, (q) => opts.onProgress("Building indexes", `Search table${q.percent !== null ? ` · ${Math.round(q.percent)}%` : ""}`, 93 + ((q.percent ?? 0) / 100) * 3)),
        );
        await this.db.query("insert into climbos_local.directory_applied (change_id, record_key, resolved) select id, record_key, true from public.directory_changes on conflict (change_id) do update set resolved = true");
        this.resetRebuildState();
        return { people: this.store.manifest.totals.people, linked: await allLinkedIds(this.db) };
      } finally {
        rmSync(work, { recursive: true, force: true });
        c.closeSync();
      }
    });
    opts.onProgress("Updating linked contacts", `${result.linked.length.toLocaleString("en-GB")} linked people`, 96);
    await this.propagateIds(result.linked);
    return { people: result.people };
  }

  // ------------------------------------------------------------------ incremental rebuild
  //
  // rebuild-state.json beside the directory: the trust ranking the stored records were last merged with, and files of
  // person ids whose rows changed since (rebuild-dirty/*.parquet: each import's new and touched people, each batch of
  // changes). An incremental rebuild re-merges just those people (only their blocks' rows), as deltas.

  private get stateFile(): string {
    return join(this.store.root, "rebuild-state.json");
  }

  private get dirtyDir(): string {
    return join(this.store.root, "rebuild-dirty");
  }

  rebuildState(): RebuildState {
    try {
      return { trust: null, dirty: [], seq: 1, ...(JSON.parse(readFileSync(this.stateFile, "utf8")) as Partial<RebuildState>) };
    } catch {
      return { trust: null, dirty: [], seq: 1 };
    }
  }

  /**
   * Whether a rebuild has work to do (Admin › Directory › Settings says so beside Rebuild): the trust ranking
   * changed since the records were merged (call loadTrust first), or people changed since the last rebuild.
   */
  rebuildPending(): { trust_changed: boolean; people_changed: boolean } {
    const st = this.rebuildState();
    return { trust_changed: st.trust !== null && st.trust !== this.trustKey(), people_changed: st.dirty.length > 0 };
  }

  private saveRebuildState(st: RebuildState): void {
    writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(st, null, 2));
    renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }

  /** The trust ranking as a stable string (what the stored records were merged with). */
  private trustKey(): string {
    return JSON.stringify(Object.entries(this.trust).sort(([a], [b]) => a.localeCompare(b)));
  }

  /** After a full rebuild or a first import: everything is merged with today's ranking, nothing is dirty. */
  private resetRebuildState(): void {
    rmSync(this.dirtyDir, { recursive: true, force: true });
    this.saveRebuildState({ trust: this.trustKey(), dirty: [], seq: 1 });
  }

  /** Notes these people (a relation with column id) as changed since the last rebuild. */
  async markDirty(c: DuckDBConnection, ids: string): Promise<void> {
    const st = this.rebuildState();
    mkdirSync(this.dirtyDir, { recursive: true });
    const rel = `d${String(st.seq).padStart(6, "0")}.parquet`;
    const file = join(this.dirtyDir, rel);
    await c.run(`copy (select distinct id from ${ids} where id is not null) to ${lit(`${file}.tmp`)} (format parquet)`);
    renameSync(`${file}.tmp`, file);
    // A first rebuild state: the records as they are now were merged with today's ranking.
    this.saveRebuildState({ trust: st.trust ?? this.trustKey(), dirty: [...st.dirty, rel], seq: st.seq + 1 });
  }

  /**
   * Re-merges only the people whose rows changed since the last rebuild (and, after a trust change, those with more
   * than one source or with changes), in id order up to 150k a pass, each pass one delta. Null when too many changed: a full
   * rebuild is then quicker.
   */
  private async incrementalRebuild(opts: RebuildOptions, state: RebuildState): Promise<{ people: number; mode: "incremental"; remerged: number } | null> {
    const trustChanged = state.trust !== this.trustKey();
    const out = await this.store.withLock(async () => {
      const c = await this.connect();
      try {
        opts.onProgress("Reading source rows", "Finding the people whose rows changed", 2);
        const alias = await this.personAlias(c);
        await c.run("create or replace temp table m_alias (id bigint, root bigint)");
        for (let i = 0; i < alias.length; i += 5000) await c.run(`insert into m_alias values ${alias.slice(i, i + 5000).map((a) => `(${a.id}, ${a.root})`).join(", ")}`);
        const files = state.dirty.map((f) => join(this.dirtyDir, f)).filter((f) => existsSync(f));
        const parts = [files.length ? `select id from read_parquet([${files.map(lit).join(", ")}])` : "select null::bigint as id where false"];
        if (trustChanged) {
          // More than one source row, or any change row: the ranking can pick a different value for them.
          parts.push(`select coalesce(a.root, s.person_id) as id from ${this.sourcesSql()} s left join m_alias a on a.id = s.person_id group by 1 having count(*) > 1`);
          const changed = await this.db.query<{ person_id: string | null; record_key: string }>(
            "select distinct person_id::text as person_id, record_key from public.directory_changes where record_type = 'person' and kind in ('edit', 'finding')",
          );
          const resolved = await this.resolvePeople(c, [...new Set(changed.rows.map((r) => r.record_key))]);
          const ids = [...new Set(changed.rows.map((r) => resolved.get(r.record_key) ?? (r.person_id ? Number(r.person_id) : null)).filter((x): x is number => x !== null))];
          await c.run("create or replace temp table m_chg_ids (id bigint)");
          for (let i = 0; i < ids.length; i += 5000) await c.run(`insert into m_chg_ids values ${ids.slice(i, i + 5000).map((x) => `(${x})`).join(", ")}`);
          parts.push("select id from m_chg_ids");
        }
        // Roots only (a merged-away id is rebuilt with its root).
        await c.run(`create or replace temp table m_targets as select distinct coalesce(a.root, t.id) as id from (${parts.join(" union all ")}) t left join m_alias a on a.id = t.id where t.id is not null`);
        const [{ n, blocks }] = (await rows<{ n: number; blocks: number }>(c, `select count(*) as n, count(distinct id // ${INCREMENTAL_BLOCK}) as blocks from m_targets`)) as [{ n: number; blocks: number }];
        const people = this.store.manifest.totals.people;
        if (n > Math.max(INCREMENTAL_MIN_FULL, people * INCREMENTAL_MAX_SHARE)) return null;
        // In id order, up to 150k people per pass: neighbouring blocks share a pass, and each pass is one delta (a pass
        // per block would leave one delta per block for every search to overlay).
        const all = (await rows<{ id: number }>(c, "select id from m_targets order by id")).map((r) => r.id);
        const t0 = Date.now();
        let done = 0;
        for (let j = 0; j < all.length; j += INCREMENTAL_BATCH) {
          if (opts.shouldStop?.()) throw new Error("Stopped by staff.");
          const part = all.slice(j, j + INCREMENTAL_BATCH);
          await this.recompute(c, part);
          done += part.length;
          const leftMs = ((Date.now() - t0) / done) * (n - done);
          opts.onProgress(
            "Merging records",
            `${done.toLocaleString("en-GB")} of ${n.toLocaleString("en-GB")} changed people in ${blocks.toLocaleString("en-GB")} block${blocks === 1 ? "" : "s"} of 1M ids${leftMs > 1000 ? ` · about ${Math.ceil(leftMs / 1000)} s left` : ""}`,
            5 + (done / Math.max(1, n)) * 90,
          );
        }
        await this.db.query("insert into climbos_local.directory_applied (change_id, record_key, resolved) select id, record_key, true from public.directory_changes on conflict (change_id) do update set resolved = true");
        this.resetRebuildState();
        return { people: this.store.manifest.totals.people, mode: "incremental" as const, remerged: n };
      } finally {
        c.closeSync();
      }
    });
    return out;
  }

  /** Copies the merged values of these people into their linked contacts. */
  async propagateIds(ids: readonly number[]): Promise<number> {
    if (!ids.length) return 0;
    const c = await this.connect();
    try {
      let n = 0;
      for (let i = 0; i < ids.length; i += 5000) {
        const part = ids.slice(i, i + 5000);
        n += await propagate(this.db, await rows<MergedPerson>(c, `select * from ${this.store.visibleSql()} where id in (${part.join(", ")})`));
      }
      return n;
    } finally {
      c.closeSync();
    }
  }

  /** Rebuilds these people from their source rows and every change (e.g. after a dataset is deleted), as a delta. */
  async recompute(c: DuckDBConnection, ids: readonly number[]): Promise<number> {
    if (!ids.length) return 0;
    const alias = await this.personAlias(c);
    const am = new Map(alias.map((a) => [a.id, a.root]));
    const roots = new Set(ids.map((i) => am.get(i) ?? i));
    await c.run("create or replace temp table m_alias (id bigint, root bigint)");
    if (alias.length) await c.run(`insert into m_alias values ${alias.map((a) => `(${a.id}, ${a.root})`).join(", ")}`);
    await c.run(`create or replace temp table m_ids as select unnest([${[...roots].join(", ")}]::bigint[]) as id`);
    await this.allFieldChanges(c, am, roots);
    await c.run(`create or replace temp table m_old as select * from ${this.store.visibleSql()} where id in (select id from m_ids)`);
    const src = `(select 'i:' || coalesce(a.root, s.person_id) as g, s.row as sk, 'row' as src, s.person_id as id, ${MERGE_FIELDS.map((f) => `s.${f}`).join(", ")}, ${sourceTkSql("s")} as tk,
        s.region_blocked, s.extra, [s.dataset_id] as dataset_ids, null::varchar[] as other_emails, null::varchar[] as other_phones, null::bigint[] as merged_ids, null::${EMAILS_TYPE} as emails,
        s.imported_at as created_at, s.imported_at as updated_at
      from ${this.sourcesSql("(select id from m_ids)")} s left join m_alias a on a.id = s.person_id where coalesce(a.root, s.person_id) in (select id from m_ids))`;
    await c.run(`create or replace temp table m_new as ${mergedPeopleSql(mergeGroupSql(`(select * from ${src} union all by name select * from ${changeCandidates("m_chg")})`))}`);
    // People left with no source rows at all go.
    await this.store.writeDelta(
      c,
      `(select *, false as deleted from m_new where email is not null or linkedin_url is not null
        union all by name select o.*, true as deleted from m_old o where o.id not in (select id from m_new where email is not null or linkedin_url is not null))`,
    );
    await this.indexes.append(c, "m_new");
    await this.foldCompanies(c, [], true);
    if (this.search.ready) await this.search.refresh(c, "m_ids", this.store.visibleSql(), this.companies.sql());
    const linked = await linkedIds(this.db, [...roots]);
    if (linked.length) await propagate(this.db, await rows<MergedPerson>(c, `select * from m_new where id in (${linked.join(", ")})`));
    return roots.size;
  }

  /** After DirectoryStore.deleteDataset(): drop the dataset's source rows and recompute the people whose fields came from it. */
  async datasetDeleted(datasetId: string): Promise<void> {
    const c = await this.connect();
    try {
      // A company-only dataset: its file goes and the companies are rebuilt without it.
      const companyFile = join(this.companySourceRoot, `${datasetId}.parquet`);
      if (existsSync(companyFile)) {
        rmSync(companyFile, { force: true });
        rmSync(join(this.companySourceRoot, `${datasetId}.rows`), { force: true });
        await this.buildCompanies(c);
        return;
      }
      const prefix = lit(`ds:${datasetId}|`);
      const ids = (
        await rows<{ id: number }>(
          c,
          `select id from ${this.store.visibleSql()} where starts_with(src_tok, ${prefix}) or ${MERGE_FIELDS.map((f) => `starts_with(prov.${f}, ${prefix})`).join(" or ")}`,
        )
      ).map((r) => r.id);
      rmSync(join(this.sourceRoot, `ds=${datasetId}`), { recursive: true, force: true });
      for (let i = 0; i < ids.length; i += 50_000) await this.recompute(c, ids.slice(i, i + 50_000));
      // People who were only in the dataset are gone: out of the search table too.
      if (this.search.ready) {
        await c.run(`create or replace temp table m_gone as select s.id from ${this.search.sql()} s anti join ${this.store.peopleSql()} p on p.id = s.id`);
        await this.search.refresh(c, "m_gone", this.store.visibleSql(), this.companies.sql());
      }
    } finally {
      c.closeSync();
    }
  }

  // ------------------------------------------------------------------ erasure

  /**
   * Removes erased people from every other layer (Plan 10.17): their keys
   * from the indexes (rewriting only the buckets that held them), their
   * source rows, their change rows and review entries, their company counts,
   * and the link from workspace contacts (the contacts themselves stay, and
   * the suppression list stops all outreach to them). Called by the store,
   * inside its lock, before it rewrites the people files.
   */
  async purge(erased: { emails: string[]; ids: number[] }): Promise<void> {
    const c = await this.connect();
    try {
      const el = erased.emails.length ? erased.emails.map(lit).join(", ") : "null";
      const idl = erased.ids.length ? erased.ids.join(", ") : "null";
      await c.run(
        `create or replace temp table m_er as select * from ${this.store.peopleSql()} where id in (${idl}) or email in (${el}) or list_has_any(coalesce(other_emails, []), [${el}]::varchar[])`,
      );
      const er = await rows<{ id: number; email: string | null; other_emails: string[] | null; linkedin_url: string | null }>(c, "select id, email, other_emails, linkedin_url from m_er");
      const ids = [...new Set([...erased.ids, ...er.map((p) => p.id)])];
      const emails = [...new Set([...erased.emails, ...er.flatMap((p) => [p.email, ...(p.other_emails ?? [])]).filter((e): e is string => !!e)])];
      const keys = [...new Set([...emails.map((e) => `e:${e}`), ...er.flatMap((p) => (p.linkedin_url ? [`l:${p.linkedin_url}`] : []))])];
      // Indexes: the buckets of their keys.
      await this.indexes.erase(c, ids, keysSql("m_er"));
      await this.search.erase(c, ids);
      // Source rows: rewrite the files that hold them.
      const elist = emails.length ? emails.map(lit).join(", ") : "null";
      const ilist = ids.length ? ids.join(", ") : "null";
      for (const f of this.sourceFiles()) {
        const [hit] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet(${lit(f)}) where coalesce(person_id in (${ilist}) or email in (${elist}), false)`);
        if (!hit!.n) continue;
        await c.run(`copy (select * from read_parquet(${lit(f)}) where not coalesce(person_id in (${ilist}) or email in (${elist}), false)) to ${lit(`${f}.tmp`)} (format parquet, compression zstd, row_group_size 100000)`);
        renameSync(`${f}.tmp`, f);
      }
      // Change rows and review entries (deleting them syncs the deletion to the team).
      const idText = ids.map(String);
      await this.db.query(
        `delete from public.directory_changes where record_type = 'person' and (record_key = any($1::text[]) or person_id::text = any($2::text[]) or (kind in ('merge', 'separate', 'unmerge') and value = any($1::text[])))`,
        [keys, idText],
      );
      await this.db.query(`delete from public.directory_match_candidates where record_type = 'person' and (a_key = any($1::text[]) or b_key = any($1::text[]) or a_id::text = any($2::text[]) or b_id::text = any($2::text[]))`, [keys, idText]);
      await this.db.query("delete from climbos_local.directory_applied a where a.record_key = any($1::text[])", [keys]);
      await this.db.query("delete from public.directory_people where id::text = any($1::text[]) or email = any($2::text[])", [idText, emails]);
      // Workspace contacts keep what the workspace has, but are no longer linked.
      await this.db.transaction(async (tx) => {
        await tx.query("select set_config('climbos.directory_propagating', '1', true)");
        await tx.query(
          `update public.contacts set source = (source - 'person_id' - 'record_key') || '{"erased_from_directory": true}'::jsonb
           where source ->> 'kind' = 'directory' and (source ->> 'person_id' = any($1::text[]) or source ->> 'record_key' = any($2::text[]))`,
          [idText, keys],
        );
      });
      // Companies: recount the companies they were at.
      if (this.companies.manifest.base) {
        await c.run(`create or replace temp table m_ck as select distinct ${COMPANY_KEY_SQL} as key from m_er where ${COMPANY_KEY_SQL} is not null`);
        await this.companyAlias(c);
        await this.companyChanges(c, (await rows<{ key: string }>(c, "select key from m_ck")).map((r) => r.key));
        await this.companies.update(c, `(select * from ${this.peopleForCompanies("m_ck")} where id not in (${ilist}))`, "m_cchg", "m_calias", "m_ck", this.companyBatchRows() / 2);
      }
      await c.run("drop table if exists m_er");
    } finally {
      c.closeSync();
    }
  }

  // ------------------------------------------------------------------ reading

  /**
   * The Directory's domain for a company of this name, for enrichment's website
   * lookup (findKnownWebsite): the merged company with that name, a domain and
   * the most visible people. Null when there is none.
   */
  async companyDomain(name: string): Promise<string | null> {
    const n = name.trim().toLowerCase();
    if (!n || !this.companies.manifest.base) return null;
    const c = await this.connect();
    try {
      const [r] = await rows<{ d: string }>(
        c,
        `select domain as d from ${this.companies.sql()} where lower(name) = ? and domain is not null and visible_people > 0 order by visible_people desc, domain limit 1`,
        [n],
      );
      return r?.d ?? null;
    } finally {
      c.closeSync();
    }
  }

  /** One merged person with where each field came from and the change history of the record. */
  async person(id: number): Promise<Record<string, unknown> | null> {
    const c = await this.connect();
    try {
      const [p] = await rows<Record<string, unknown> & { prov: Record<string, string | null> | null }>(c, `select * from ${this.store.visibleSql()} where id = ?`, [id]);
      if (!p) return null;
      const keys = [personKey(p as never), ...((p.other_emails as string[] | null) ?? []).map((e) => `e:${e}`)].filter((k): k is string => !!k);
      const history = (
        await this.db.query(
          `select id, kind, field, value, source, confidence, verified, made_at, made_by, workspace_id, detail from public.directory_changes
           where record_type = 'person' and (record_key = any($1::text[]) or person_id = $2) order by made_at desc limit 200`,
          [keys, id],
        )
      ).rows;
      const datasets = new Map(
        (await this.db.query<{ id: string; name: string }>("select id::text, name from public.directory_datasets")).rows.map((d) => [`ds:${d.id}`, d.name]),
      );
      const sources = Object.fromEntries(
        MERGE_FIELDS.map((f: MergeField) => {
          const t = p.prov?.[f] ?? (p[f] !== null && p[f] !== undefined && !(f === "email_status" && p[f] === "unverified") ? (p.src_tok as string | null) : null);
          if (!t) return [f, null];
          const [source = "", at = "0", v = "0", conf = "1", ref = ""] = t.split("|");
          return [f, { source, label: datasets.get(source) ?? source, at: new Date(Number(at)).toISOString(), verified: v === "1", confidence: Number(conf), change_id: ref || null }];
        }),
      );
      return { ...p, key: keys[0] ?? null, sources, history };
    } finally {
      c.closeSync();
    }
  }
}
