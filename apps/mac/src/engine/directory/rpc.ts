import { formatGeoValue, mapDepartmentValue, mapSeniorityValue, parseGeo, parseJobStart } from "@climbos/leads/directory-fields";
import { linkedInDecide } from "./linkedin-review";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { DuckDBValue } from "./duck";
import type { LocalPg, Tx } from "../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../local-supabase/rest";
import { checkReadQuery, ENGINE_LABEL, connectionLabel, listTables, validateConnection, type DbConnections } from "./databases";
import { lit, rows } from "./duck";
import { previewDatabase, previewSource, SourceError, type Preview, type SourcePayload } from "./sources";
import type { DirectoryStore } from "./store";
import { countryCode, DIRECTORY_FIELDS, domainFrom, normaliseEmail, normaliseLinkedIn, normalisePhone, normaliseWebsite } from "@climbos/leads/directory";
import { INDEXES, normaliseKeySql, type IndexName } from "./keys";
import { stampKeys } from "./links";
import { MERGE_FIELDS, COMPANY_FIELDS, DEFAULT_TRUST } from "./model";
import { phoneDisplay, searchOverrides, type AddMatchingTask } from "./search";
import { directoryEnrichNow, type EnrichNowContext } from "./enrich-now";
import { personKey, type DirectoryModel } from "./merged";
import { auditBatch, BULK_INLINE_MAX, BULK_MAX, bulkSummary, filterWhere, groupsOf, parseFilter, PCT_SQL, runBulkDecide } from "./bulk";
import { auditUnmerge, entryMerges, mergeLog, runUnmerge, unmergePreview, unmergeSummary } from "./unmerge";
import { PDL_DATASET_URL, PDL_LICENCE, pdlCheck } from "./company-import";
import { aiCleanRpc } from "./ai-clean/rpc";
import type { WorkingSpace } from "./working-space";
import { datasetsWithPeople, removeEmptyDataset, removeFailedImports } from "./remove-empty";
import { importSpaceCheck, sampleRows } from "./import-space";
import { datasetWeights, measureDisk, type DiskReport, type JobInfo } from "./disk";

// The Directory's RPCs in the Mac app (supabase/migrations/20261130140000_directory.sql),
// answered from the Parquet files with the same JSON as the SQL functions so
// the web app's screens work unchanged. Every rule of the SQL versions is
// kept: the same membership and staff checks (run as the caller, by calling
// the database's own check functions), region-blocked people and invalid
// emails never shown, emails masked, the platform and workspace suppression
// lists (including erased people kept as a hash) applied to every result.
// Adding people still runs public.directory_add_to_leads() itself, after the
// chosen people are copied from Parquet into its table.
//
// Plus the Mac app's own calls for importing a file on this computer or a
// live database: climbos_directory_pick_file, climbos_directory_preview,
// climbos_directory_import_local, climbos_directory_jobs and
// climbos_directory_db_connections|db_connect|db_forget. Deleting a dataset
// queues a directory_delete job (delete-job.ts) instead of rewriting the
// directory inside the request.

export type DirectoryRpcDeps = {
  pg: LocalPg;
  store: DirectoryStore;
  /** The merged-record layers (Plan 10.17); without it only the people files are used. */
  model?: DirectoryModel | null;
  /** Opens the system's file chooser; null when cancelled. */
  pickFile?: () => Promise<string | null>;
  /** Opens the system's folder chooser (the working space for big imports); null when cancelled. */
  pickFolder?: () => Promise<string | null>;
  /** The working space for big imports on this Mac (working-space.ts). */
  workingSpace?: WorkingSpace;
  /** Saved live-database connections (passwords in the Keychain). */
  connections?: DbConnections;
  /** Mailbox checks and web search, for Enrich on Directory people (enrich-now.ts). */
  enrich?: EnrichNowContext["enrich"];
  /** Which local models this Mac has (Admin › Directory › AI clean-up says what runs). */
  modelsInstalled?: () => Promise<{ embed: boolean; entities: boolean; llm: boolean } | null>;
  /** Shows a file in Finder (tests: record it). */
  reveal?: (path: string) => void;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TARGETS = new Set<string>([...DIRECTORY_FIELDS, "extra", "ignore"]);

const str = (v: unknown, max = 200): string | null => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t ? t.slice(0, max) : null;
};
const sha = (s: string) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;

type Person = {
  id: number;
  email: string | null;
  email_domain: string | null;
  full_name: string | null;
  title: string | null;
  company_name: string | null;
  company_domain: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  phone: string | null;
  linkedin_url: string | null;
  has_phone: boolean;
  has_linkedin: boolean;
  email_status: string;
};

const maskEmail = (e: string | null) => (!e || e.indexOf("@") < 1 ? null : `${e[0]}•••@${e.split("@")[1]}`);

export function directoryRpcOverrides(deps: DirectoryRpcDeps): Map<string, RpcOverride> {
  return directoryRpc(deps).rpc;
}

/** The overrides, plus the add-matching job they queue (run by the engine's job queue). */
export function directoryRpc(deps: DirectoryRpcDeps): { rpc: Map<string, RpcOverride>; addMatchingTask: AddMatchingTask; enrichNowTask: ReturnType<typeof directoryEnrichNow>["task"] } {
  const { pg, store } = deps;

  const asCaller = <T>(caller: RpcCaller, fn: (tx: Tx) => Promise<T>) => pg.as(caller.role, caller.claims, fn);
  // The database's internal checks (not granted to signed-in people) run with the engine's rights but the caller's identity: auth.uid() is still theirs.
  const asChecker = <T>(caller: RpcCaller, fn: (tx: Tx) => Promise<T>) => pg.as("service_role", { ...caller.claims, sub: caller.claims.sub ?? "" }, fn);
  const requireAdmin = (caller: RpcCaller, owner = false) =>
    asChecker(caller, async (tx) => (await tx.query<{ me: string }>("select public.require_platform_admin($1) as me", [owner])).rows[0]!.me);
  const requireMember = (caller: RpcCaller, ws: unknown) => {
    if (typeof ws !== "string" || !UUID.test(ws)) throw new RestError(403, "42501", "Workspace not found.");
    return asChecker(caller, (tx) => tx.query("select public.directory_require_member($1::uuid)", [ws]));
  };

  const duckRows = async <T>(sql: string, params: DuckDBValue[] = []) => {
    const c = await store.duck.connect();
    try {
      return await rows<T>(c, sql, params);
    } finally {
      c.closeSync();
    }
  };

  /** Emails (of `people`) the workspace or the platform may not contact: public.directory_suppressed(). */
  async function suppressed(ws: string, people: { email: string | null; email_domain: string | null }[]): Promise<Set<string>> {
    const withEmail = people.filter((p): p is { email: string; email_domain: string | null } => !!p.email);
    if (!withEmail.length) return new Set();
    const platform = [...new Set(withEmail.flatMap((p) => [p.email, p.email_domain ?? p.email]))];
    const workspace = [...new Set(withEmail.flatMap((p) => [p.email, p.email_domain ?? p.email, sha(p.email)]))];
    const hit = new Set(
      (
        await pg.db.query<{ v: string }>(
          `select s.value as v from public.outreach_platform_suppressions s where s.value = any($1::text[])
           union select s.value from public.suppressions s where s.workspace_id = $3 and s.value = any($2::text[])`,
          [platform, workspace, ws],
        )
      ).rows.map((r) => r.v),
    );
    return new Set(withEmail.filter((p) => hit.has(p.email) || (p.email_domain && hit.has(p.email_domain)) || hit.has(sha(p.email))).map((p) => p.email));
  }

  /** The workspace's contacts among these emails: email -> contact id. */
  async function contactsByEmail(ws: string, emails: string[]): Promise<Map<string, string>> {
    if (!emails.length) return new Map();
    const r = await pg.db.query<{ e: string; id: string }>(
      "select distinct on (lower(c.email)) lower(c.email) as e, c.id from public.contacts c where c.workspace_id = $1 and lower(c.email) = any($2::text[]) order by lower(c.email), c.created_at",
      [ws, emails],
    );
    return new Map(r.rows.map((x) => [x.e, x.id]));
  }

  const PERSON = `id, email, email_domain, full_name, title, company_name, company_domain, city, state, country,
    phone, linkedin_url, phone is not null as has_phone, linkedin_url is not null as has_linkedin, email_status`;
  const VISIBLE = "not region_blocked and email_status <> 'invalid'";

  // ------------------------------------------------------------ directory_search
  const directorySearch: RpcOverride = async (a, caller) => {
    const ws = a.ws as string;
    await requireMember(caller, ws);
    const conds: string[] = [VISIBLE];
    const params: DuckDBValue[] = [];
    const words = String(a.q ?? "")
      .slice(0, 200)
      .toLowerCase()
      .split(/[\s\p{P}\p{S}]+/u)
      .filter(Boolean)
      .slice(0, 8);
    for (const w of words) {
      conds.push(`len(list_filter(regexp_split_to_array(lower(concat_ws(' ', full_name, title, company_name)), '[^\\p{L}\\p{N}]+'), t -> starts_with(t, ?))) > 0`);
      params.push(w);
    }
    const contains = (col: string, v: unknown) => {
      const t = str(v, 100);
      if (!t) return;
      conds.push(`contains(lower(${col}), ?)`);
      params.push(t.toLowerCase());
    };
    const company = str(a.company_q, 100);
    if (company) {
      conds.push("(contains(lower(company_name), ?) or company_domain = ?)");
      params.push(company.toLowerCase(), String(a.company_q).trim().toLowerCase());
    }
    contains("title", a.title_q);
    contains("city", a.city_q);
    contains("state", a.state_q);
    const country = String(a.country_q ?? "").trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(country)) {
      conds.push("country = ?");
      params.push(country);
    }
    const domain = String(a.domain_q ?? "").replace(/^(https?:\/\/)?(www\.)?/, "").trim().toLowerCase();
    if (domain) {
      conds.push("company_domain = ?");
      params.push(domain);
    }
    const lim = Math.min(Math.max(Number(a.lim ?? 25) || 25, 1), 101);
    let after = a.after_id === null || a.after_id === undefined || a.after_id === "" ? null : Number(a.after_id);
    const out: Person[] = [];
    // Suppressed people are dropped after the scan, so read a little more than a page and go on until it's full.
    const batch = lim + 50;
    for (let round = 0; round < 50 && out.length < lim; round++) {
      const got = await duckRows<Person>(
        `select ${PERSON} from ${store.visibleSql()} where ${conds.join(" and ")} ${after !== null ? "and id > ?" : ""} order by id limit ${batch}`,
        after !== null ? [...params, after] : params,
      );
      if (!got.length) break;
      const sup = await suppressed(ws, got);
      for (const p of got) {
        if (p.email && sup.has(p.email)) continue;
        out.push(p);
        if (out.length === lim) break;
      }
      if (got.length < batch) break;
      after = got[got.length - 1]!.id;
    }
    const contacts = await contactsByEmail(ws, out.flatMap((p) => (p.email ? [p.email] : [])));
    return out.map((p) => ({
      person_id: p.id,
      full_name: p.full_name,
      job_title: p.title,
      company_name: p.company_name,
      company_domain: p.company_domain,
      city: p.city,
      state: p.state,
      country: p.country,
      // The team's own data: the full email, phone and LinkedIn link (email_masked stays for older callers).
      email: p.email,
      email_masked: maskEmail(p.email),
      phone: p.phone,
      phone_display: phoneDisplay(p.phone, p.country),
      linkedin_url: p.linkedin_url,
      has_email: p.email !== null,
      has_phone: p.has_phone,
      has_linkedin: p.has_linkedin,
      email_status: p.email_status,
      contact_id: (p.email && contacts.get(p.email)) ?? null,
    }));
  };

  // ------------------------------------------------------------ company matches
  const companyMatches: RpcOverride = async (a, caller) => {
    const ws = a.ws as string;
    await requireMember(caller, ws);
    if (typeof a.company !== "string" || !UUID.test(a.company)) return { domain: null, total: 0, people: [] };
    const domain = (await pg.db.query<{ domain: string | null }>("select c.domain from public.companies c where c.id = $1 and c.workspace_id = $2", [a.company, ws])).rows[0]?.domain;
    if (!domain) return { domain: null, total: 0, people: [] };
    const all = await duckRows<{ id: number; email: string | null; email_domain: string | null }>(
      `select id, email, email_domain from ${store.visibleSql()} where company_domain = ? and ${VISIBLE} order by id`,
      [domain],
    );
    const sup = await suppressed(ws, all);
    const visible = all.filter((p) => !(p.email && sup.has(p.email)));
    const lim = Math.min(Math.max(Number(a.lim ?? 10) || 10, 1), 50);
    const known = await contactsByEmail(ws, visible.flatMap((p) => (p.email ? [p.email] : [])));
    const ids = visible.filter((p) => !(p.email && known.has(p.email))).slice(0, lim).map((p) => p.id);
    const people = ids.length ? await duckRows<Person>(`select ${PERSON} from ${store.visibleSql()} where id in (${ids.map(() => "?").join(", ")}) order by id`, ids) : [];
    return {
      domain,
      total: visible.length,
      people: people.map((p) => ({
        person_id: p.id,
        full_name: p.full_name,
        job_title: p.title,
        company_name: p.company_name,
        city: p.city,
        state: p.state,
        country: p.country,
        email: p.email,
        email_masked: maskEmail(p.email),
        phone: p.phone,
        phone_display: phoneDisplay(p.phone, p.country),
        linkedin_url: p.linkedin_url,
        has_email: p.email !== null,
        has_phone: p.has_phone,
        has_linkedin: p.has_linkedin,
        email_status: p.email_status,
      })),
    };
  };

  // ------------------------------------------------------------ add to leads
  const addToLeads: RpcOverride = async (a, caller) => {
    const ws = a.ws;
    const ids = [...new Set((Array.isArray(a.people) ? a.people : []).map(Number).filter((x) => Number.isSafeInteger(x) && x > 0))];
    const canEdit =
      typeof ws === "string" && UUID.test(ws) && (await asChecker(caller, async (tx) => (await tx.query<{ ok: boolean }>("select public.can_edit_workspace($1::uuid) as ok", [ws])).rows[0]?.ok));
    if (canEdit && ids.length && ids.length <= 100) {
      // Copy the chosen people from Parquet into public.directory_people, where the database function finds them.
      const people = await duckRows<Record<string, unknown>>(
        `select id, email, email_domain, full_name, first_name, last_name, title, company_name, company_domain, website, phone, linkedin_url,
           city, state, country, region_blocked, email_status, extra, dataset_ids, job_start_date,
           round(try_cast(split_part(split_part(geo, ';', 1), ',', 1) as double), 2) as geo_lat, round(try_cast(split_part(split_part(geo, ';', 1), ',', 2) as double), 2) as geo_lng
         from ${store.visibleSql()} where id in (${ids.map(() => "?").join(", ")})`,
        ids,
      );
      await pg.db.transaction(async (tx) => {
        for (const p of people) {
          if (p.email) await tx.query("delete from public.directory_people where email = $1 and id <> $2", [p.email, p.id]);
          await tx.query(
            `insert into public.directory_people (id, email, email_domain, full_name, first_name, last_name, title, company_name, company_domain,
               website, phone, linkedin_url, city, state, country, region_blocked, email_status, extra, dataset_ids, job_start_date, geo_lat, geo_lng)
             overriding system value
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19::uuid[], $20, $21, $22)
             on conflict (id) do update set email = excluded.email, email_domain = excluded.email_domain, full_name = excluded.full_name,
               first_name = excluded.first_name, last_name = excluded.last_name, title = excluded.title, company_name = excluded.company_name,
               company_domain = excluded.company_domain, website = excluded.website, phone = excluded.phone, linkedin_url = excluded.linkedin_url,
               city = excluded.city, state = excluded.state, country = excluded.country, region_blocked = excluded.region_blocked,
               email_status = excluded.email_status, extra = excluded.extra, dataset_ids = excluded.dataset_ids, job_start_date = excluded.job_start_date,
               geo_lat = excluded.geo_lat, geo_lng = excluded.geo_lng, updated_at = now()`,
            [
              p.id, p.email, p.email_domain, p.full_name, p.first_name, p.last_name, p.title, p.company_name, p.company_domain, p.website,
              p.phone, p.linkedin_url, p.city, p.state, p.country, p.region_blocked, p.email_status, p.extra ?? "{}",
              `{${(p.dataset_ids as string[]).join(",")}}`,
              p.job_start_date ?? null, p.geo_lat ?? null, p.geo_lng ?? null,
            ],
          );
        }
      });
    }
    const out = await asCaller(caller, async (tx) => (await tx.query<{ v: unknown }>("select public.directory_add_to_leads($1::uuid, $2::bigint[]) as v", [ws, `{${ids.join(",")}}`])).rows[0]!.v);
    // The contacts stay linked to the merged record by its stable key too (links.ts).
    if (canEdit && ids.length && ids.length <= 100) {
      const people = await duckRows<{ id: number; email: string | null; linkedin_url: string | null }>(
        `select id, email, linkedin_url from ${store.visibleSql()} where id in (${ids.map(() => "?").join(", ")})`,
        ids,
      );
      await stampKeys(pg.db, ws as string, people.flatMap((p) => (personKey(p) ? [{ id: p.id, key: personKey(p)! }] : [])));
    }
    return out;
  };

  // ------------------------------------------------------------ staff
  const overview: RpcOverride = async (_a, caller) => {
    const base = await asCaller(caller, async (tx) => (await tx.query<{ v: Record<string, unknown> }>("select public.admin_directory_overview() as v")).rows[0]!.v);
    const pgSize = (base.size_bytes ?? {}) as { total?: number; database?: number };
    const m = store.manifest;
    // Datasets imported without their source rows (a very large file) say so on their row.
    const notKept = new Set(deps.model?.notKeptDatasets() ?? []);
    const datasets = Array.isArray(base.datasets)
      ? (base.datasets as Record<string, unknown>[]).map((d) => ({ ...d, source_rows_kept: !notKept.has(String(d.id)) }))
      : base.datasets;
    return {
      ...base,
      datasets,
      // The merged companies (Plan 10.17), from the company layer's manifest: no query.
      companies: deps.model ? deps.model.companies.manifest.companies : null,
      totals: m.totals,
      size_bytes: { people_table: m.bytes, people_indexes: 0, total: m.bytes + Number(pgSize.total ?? 0), database: m.bytes + Number(pgSize.database ?? 0) },
    };
  };

  const erase: RpcOverride = async (a, caller) => {
    // The database function checks the caller, suppresses the address platform-wide and audits.
    const r = await asCaller(caller, async (tx) => (await tx.query<{ v: { removed: number } }>("select public.admin_directory_erase($1) as v", [a.email_in ?? null])).rows[0]!.v);
    const email = String(a.email_in ?? "").trim().toLowerCase();
    const removed = await store.erase(email);
    return { removed: Math.max(removed, r.removed), suppressed: true };
  };

  const removeDeps = { pg, store, workingSpace: deps.workingSpace ?? null };

  /** One dataset: removed at once when it has no people (remove-empty.ts), otherwise a directory_delete job. */
  const deleteOne = async (id: string, caller: RpcCaller, people?: Set<string>) => {
    const ds = (await pg.db.query<{ name: string }>("select name from public.directory_datasets where id = $1", [id])).rows[0];
    if (!ds) throw new RestError(404, "P0002", "Dataset not found.");
    const running = await pg.db.query("select 1 from public.directory_jobs where dataset_id = $1 and kind = 'directory_import' and status in ('queued', 'running')", [id]);
    if (running.rows.length) throw new RestError(400, "P0001", "This dataset is importing. Stop the import first.");
    // Nothing in the Directory from it (a failed or stopped import): gone now, even if a delete was waiting in the queue.
    if (await removeEmptyDataset(removeDeps, id, { by: caller.claims.sub ?? null, reason: "delete", people })) {
      return { file_path: null, people_removed: 0, people_kept: 0, job_id: null, queued: false, removed: true };
    }
    const already = (await pg.db.query<{ id: string }>("select id from public.directory_jobs where dataset_id = $1 and kind = 'directory_delete' and status in ('queued', 'running')", [id])).rows[0];
    if (already) return { file_path: null, people_removed: 0, people_kept: 0, job_id: already.id, queued: true };
    // Rewriting the directory without the dataset can take minutes at 300M people: it runs as a job with its own progress bar.
    return asChecker(caller, async (tx) => {
      const me = (await tx.query<{ me: string }>("select public.require_platform_admin(true) as me")).rows[0]!.me;
      const job = (
        await tx.query<{ id: string }>(
          `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
           values ('directory_delete', $1, $2, $3::jsonb, $4::jsonb) returning id`,
          [id, me, JSON.stringify({ dataset_id: id, dataset_name: ds.name }), JSON.stringify({ stage: "Waiting to start", detail: `Deleting ${ds.name}`, percent: 0 })],
        )
      ).rows[0]!.id;
      await tx.query("select public.write_platform_audit(null, 'admin.directory_dataset_delete_started', 'directory_dataset', $1, $2::jsonb)", [id, JSON.stringify({ job_id: job, name: ds.name })]);
      await tx.query("select public.dispatch_directory_job($1::uuid)", [job]);
      return { file_path: null, people_removed: 0, people_kept: 0, job_id: job, queued: true };
    });
  };

  const deleteDataset: RpcOverride = async (a, caller) => {
    await requireAdmin(caller, true);
    const id = typeof a.dataset_in === "string" && UUID.test(a.dataset_in) ? a.dataset_in : null;
    if (!id) throw new RestError(404, "P0002", "Dataset not found.");
    return deleteOne(id, caller);
  };

  /** Several datasets at once (Admin › Directory's selection): each removed at once or queued, or skipped with why. */
  const deleteDatasets: RpcOverride = async (a, caller) => {
    await requireAdmin(caller, true);
    const ids = [...new Set((Array.isArray(a.ids) ? a.ids : []).filter((x): x is string => typeof x === "string" && UUID.test(x)))].slice(0, 500);
    if (!ids.length) throw new RestError(400, "22023", "Choose at least one dataset.");
    const people = await datasetsWithPeople(store, ids);
    const out = { removed: 0, queued: 0, skipped: [] as { id: string; why: string }[] };
    for (const id of ids) {
      try {
        const r = await deleteOne(id, caller, people);
        if (r.removed) out.removed++;
        else out.queued++;
      } catch (e) {
        out.skipped.push({ id, why: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  };

  /** "Remove failed imports": every failed dataset with nothing in the Directory, at once. */
  const removeFailed: RpcOverride = async (_a, caller) => {
    await requireAdmin(caller, true);
    const removed = await removeFailedImports(removeDeps, { by: caller.claims.sub ?? null, reason: "failed_imports" });
    return { removed: removed.length, names: removed };
  };

  /** Stop, and an import stopped before it added anything goes at once instead of staying as a failed dataset. */
  const stopJob: RpcOverride = async (a, caller) => {
    const id = typeof a.job_in === "string" && UUID.test(a.job_in) ? a.job_in : null;
    const job = id ? (await pg.db.query<{ kind: string; dataset_id: string | null }>("select kind, dataset_id::text from public.directory_jobs where id = $1", [id])).rows[0] : undefined;
    const r = await asCaller(caller, async (tx) => (await tx.query<{ v: unknown }>("select public.admin_directory_stop_job($1::uuid) as v", [id])).rows[0]!.v);
    if (job?.kind === "directory_import" && job.dataset_id) {
      await removeEmptyDataset(removeDeps, job.dataset_id, { by: caller.claims.sub ?? null, reason: "stopped", importing: "stop", keepStaging: id ?? undefined }).catch(() => null);
    }
    return r;
  };

  // ------------------------------------------------------------ importing a file on this computer
  const expand = (p: unknown) => {
    const t = str(p, 4096);
    if (!t) throw new RestError(400, "22023", "Choose a file.");
    const full = t.startsWith("~/") ? join(homedir(), t.slice(2)) : t;
    if (!full.startsWith("/")) throw new RestError(400, "22023", "Give the file's full path, starting with / or ~/.");
    if (!existsSync(full)) throw new RestError(400, "22023", "There's no file at that path.");
    return full;
  };

  const pick: RpcOverride = async (_a, caller) => {
    await requireAdmin(caller);
    if (!deps.pickFile) throw new RestError(400, "P0001", "Type or paste the file's path instead.");
    const path = await deps.pickFile();
    return { path };
  };

  // ------------------------------------------------------------ working space for big imports (per Mac)
  const needSpace = () => {
    if (!deps.workingSpace) throw new RestError(400, "P0001", "The working space is only on the Mac app.");
    return deps.workingSpace;
  };
  /** climbos_directory_working_space: the folder, its free space, and the Mac's. */
  const workingSpaceView: RpcOverride = async (_a, caller) => {
    await requireAdmin(caller);
    return needSpace().view();
  };
  /** climbos_directory_set_working_space { pick: true } (the system's folder chooser) | { path } | { reset: true }. */
  const setWorkingSpace: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const ws = needSpace();
    if (a.reset === true) return ws.set(null);
    let path = typeof a.path === "string" ? a.path.trim().replace(/^~(?=\/)/, homedir()) : null;
    if (a.pick === true) {
      if (!deps.pickFolder) throw new RestError(400, "P0001", "Type or paste the folder's path instead.");
      path = await deps.pickFolder();
      if (!path) return ws.view();
    }
    if (!path) throw new RestError(400, "22023", "Choose a folder.");
    try {
      return ws.set(path.replace(/\/+$/, "") || "/");
    } catch (e) {
      throw new RestError(400, "22023", e instanceof Error ? e.message : String(e));
    }
  };

  const readable = (e: unknown, fallback: string) => {
    if (e instanceof RestError) return e;
    return new RestError(400, "22023", e instanceof Error ? e.message : fallback);
  };

  /** A file's or a database's preview (columns, sample rows, tables). */
  const previewOf = (a: Record<string, unknown>): Promise<Preview> => {
    const connection = str(a.connection_id, 60);
    if (connection) {
      if (!deps.connections) throw new RestError(400, "P0001", "Database connections aren't available here.");
      const query = str(a.query, 10_000);
      if (query) checkReadQuery(query);
      return previewDatabase(deps.connections, connection, { table: str(a.table, 300), query });
    }
    return previewSource(expand(a.path), str(a.table, 300), { duck: store.duck });
  };

  const preview: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    let pv: Preview;
    try {
      pv = await previewOf(a);
    } catch (e) {
      throw readable(e, "That file can't be read.");
    }
    // The up-front space check for the dialog's check step: the file's size and rows (sampled for text files; about
    // 300 bytes a row for a database) against the disks this import will use.
    try {
      const textFile = !pv.connection_id && ["csv", "sql", "json"].includes(pv.kind) && existsSync(pv.path) && statSync(pv.path).isFile();
      const rows = pv.rows ?? (textFile ? sampleRows(pv.path, pv.bytes) : 0);
      const bytes = pv.connection_id ? Math.max(pv.bytes, rows * 300) : pv.bytes;
      return { ...pv, space: importSpaceCheck({ bytes, rows, directoryRoot: store.root, ws: deps.workingSpace?.view() ?? null }) };
    } catch {
      return pv;
    }
  };

  // ------------------------------------------------------------ live databases (read only)
  const publicConnection = (c: ReturnType<DbConnections["list"]>[number]) => ({ ...c, label: `${ENGINE_LABEL[c.engine]} · ${connectionLabel(c)}` });

  const dbConnections: RpcOverride = async (_a, caller) => {
    await requireAdmin(caller);
    return (deps.connections?.list() ?? []).map(publicConnection);
  };

  const dbConnect: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const conns = deps.connections;
    if (!conns) throw new RestError(400, "P0001", "Database connections aren't available here.");
    try {
      const input = validateConnection(a);
      const password = typeof a.password === "string" && a.password !== "" ? a.password.slice(0, 1000) : null;
      const saved = input.id ? conns.get(input.id) : null;
      // A new connection, or new details, are tried before anything is saved; the password goes to the Keychain only once it works.
      const pw = password ?? (saved ? await conns.password(saved.id) : null);
      if (pw === null) throw new SourceError("Enter the password.");
      const client = await conns.open({ ...input, id: saved?.id ?? "new", created_at: "" }, pw);
      let tables;
      try {
        tables = await listTables(client);
      } finally {
        await client.close().catch(() => {});
      }
      const info = await conns.save({ ...input, id: saved?.id }, password);
      await asChecker(caller, (tx) =>
        tx.query("select public.write_platform_audit(null, 'admin.directory_db_connected', 'directory_connection', $1, $2::jsonb)", [
          info.id,
          JSON.stringify({ engine: info.engine, host: info.host, port: info.port, database: info.database, user: info.user, ssl: info.ssl }),
        ]),
      );
      return { connection: publicConnection(info), tables: tables.map((t) => ({ name: t.label, rows: t.rows })) };
    } catch (e) {
      throw readable(e, "Couldn't connect to the database.");
    }
  };

  const dbForget: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const id = str(a.connection_id, 60);
    if (id && deps.connections?.get(id)) await deps.connections.forget(id);
    return { ok: true };
  };

  const importLocal: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const name = str(a.name, 120);
    if (!name) throw new RestError(400, "22023", "Give the dataset a name.");
    const fromDb = !!str(a.connection_id, 60);
    const path = fromDb ? "" : expand(a.path);
    const mapping = (a.mapping ?? {}) as Record<string, unknown>;
    if (typeof mapping !== "object" || Array.isArray(mapping) || Object.entries(mapping).some(([k, v]) => !/^\d{1,4}$/.test(k) || typeof v !== "string" || !TARGETS.has(v)))
      throw new RestError(400, "22023", "The column mapping is not valid.");
    const targets = Object.values(mapping) as string[];
    if (!targets.some((t) => t === "email" || t === "linkedin")) throw new RestError(400, "22023", "Map a column to Email or LinkedIn: people are matched by them.");
    const used = targets.filter((t) => t !== "extra" && t !== "ignore");
    if (new Set(used).size !== used.length) throw new RestError(400, "22023", "Each field can be used for one column only.");
    const pv = await previewOf(a).catch((e: unknown) => {
      throw readable(e, "That file can't be read.");
    });
    if (["sql", "sqlite", "pgdump", "xlsx"].includes(pv.kind) && !pv.table) throw new RestError(400, "22023", "Choose which table to import.");
    if (fromDb && !pv.query && !pv.db_table) throw new RestError(400, "22023", "Choose a table or write a query.");
    const payload: SourcePayload = fromDb
      ? { format: pv.kind, connection_id: pv.connection_id, db_table: pv.query ? null : pv.db_table, query: pv.query ?? null, rows_estimate: pv.rows ?? null, table: pv.query ? null : (pv.table ?? null) }
      : {
          local_path: path,
          format: pv.kind,
          table: pv.table ?? null,
          encoding: pv.encoding ?? null,
          delimiter: pv.delimiter ?? null,
          fields: pv.fields?.slice(0, 300) ?? null,
          rows_estimate: pv.rows ?? pv.tables?.find((t) => t.name === pv.table)?.rows ?? null,
        };
    const what = fromDb ? `${pv.filename} · ${pv.query ? "custom query" : pv.table}` : basename(path);
    return asChecker(caller, async (tx) => {
      const me = (await tx.query<{ me: string }>("select public.require_platform_admin() as me")).rows[0]!.me;
      const ds = (
        await tx.query<{ id: string }>(
          `insert into public.directory_datasets (name, source, licence, filename, file_bytes, headers, mapping, keep_blocked, status, created_by)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, 'importing', $9) returning id`,
          [name, str(a.source, 2000), str(a.licence, 2000), what.slice(0, 200), pv.bytes, JSON.stringify(pv.headers.slice(0, 300).map((h) => String(h).slice(0, 100))), JSON.stringify(mapping), a.keep_blocked !== false, me],
        )
      ).rows[0]!.id;
      const job = (
        await tx.query<{ id: string }>(
          `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
           values ('directory_import', $1, $2, $3::jsonb, $4::jsonb) returning id`,
          [ds, me, JSON.stringify(payload), JSON.stringify({ bytes_total: fromDb ? null : pv.bytes, stage: "Waiting to start", detail: fromDb ? what : `${what} on this computer` })],
        )
      ).rows[0]!.id;
      await tx.query("select public.write_platform_audit(null, 'admin.directory_import_started', 'directory_dataset', $1, $2::jsonb)", [
        ds,
        JSON.stringify({ job_id: job, source: fromDb ? "local_database" : "local_file", filename: what, format: pv.kind, bytes: pv.bytes, keep_blocked: a.keep_blocked !== false }),
      ]);
      await tx.query("select public.dispatch_directory_job($1::uuid)", [job]);
      return { dataset_id: ds, job_id: job };
    });
  };

  // ------------------------------------------------------------ People Data Labs' free company dataset (1.1.02)

  /** The pasted download link's size and name, before anything is downloaded. */
  const pdlCheckRpc: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const url = str(a.url, 4000);
    if (!url) throw new RestError(400, "22023", "Paste the download link People Data Labs gave you.");
    try {
      return { ...(await pdlCheck(url)), licence: PDL_LICENCE };
    } catch (e) {
      throw new RestError(400, "P0001", e instanceof Error && !/fetch failed/i.test(e.message) ? e.message.slice(0, 300) : "That link couldn't be reached. Check it and try again.");
    }
  };

  /** Downloads and imports the dataset in the background (a directory_company_import job). */
  const pdlImport: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    if (!deps.model) throw new RestError(400, "P0001", "Company imports need the Directory's merged records.");
    const url = str(a.url, 4000);
    if (!url || !/^https:\/\//i.test(url)) throw new RestError(400, "22023", "Paste the https download link People Data Labs gave you.");
    const bytes = Number.isSafeInteger(Number(a.bytes)) && Number(a.bytes) > 0 ? Number(a.bytes) : null;
    const name = str(a.name, 120) ?? "People Data Labs companies";
    return asChecker(caller, async (tx) => {
      const me = (await tx.query<{ me: string }>("select public.require_platform_admin() as me")).rows[0]!.me;
      if ((await tx.query("select 1 from public.directory_jobs where kind = 'directory_company_import' and status in ('queued', 'running')")).rows.length)
        throw new RestError(409, "P0001", "A company dataset is already being imported. Wait for it to finish.");
      let filename = "pdl-company-dataset";
      try {
        filename = basename(new URL(url).pathname).slice(0, 200) || filename;
      } catch {
        // The name is only for the list.
      }
      const ds = (
        await tx.query<{ id: string }>(
          `insert into public.directory_datasets (name, source, licence, filename, file_bytes, headers, mapping, keep_blocked, status, created_by)
           values ($1, $2, $3, $4, $5, '[]', '{}', true, 'importing', $6) returning id`,
          [name, `People Data Labs Free Company Dataset (${PDL_DATASET_URL})`, PDL_LICENCE, filename, bytes ?? 0, me],
        )
      ).rows[0]!.id;
      const job = (
        await tx.query<{ id: string }>(
          `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
           values ('directory_company_import', $1, $2, $3::jsonb, $4::jsonb) returning id`,
          [ds, me, JSON.stringify({ url, dataset_name: name, bytes }), JSON.stringify({ stage: "Waiting to start", detail: bytes ? `${(bytes / 1e9).toFixed(1)} GB to download` : "Size not given by the server", bytes_total: bytes })],
        )
      ).rows[0]!.id;
      // The audit row names the host only: the link may carry a temporary token.
      await tx.query("select public.write_platform_audit(null, 'admin.directory_import_started', 'directory_dataset', $1, $2::jsonb)", [
        ds,
        JSON.stringify({ job_id: job, source: "people_data_labs", host: new URL(url).host, bytes }),
      ]);
      await tx.query("select public.dispatch_directory_job($1::uuid)", [job]);
      return { dataset_id: ds, job_id: job };
    });
  };

  const jobs: RpcOverride = async (_a, caller) => {
    await requireAdmin(caller);
    return (
      await pg.db.query(
        `select id, kind, dataset_id, status, progress, error, started_at, finished_at from public.directory_jobs
          where status in ('queued', 'running') or finished_at > now() - interval '15 seconds' order by created_at desc limit 10`,
      )
    ).rows;
  };

  /**
   * Retry for a failed job (Recent jobs): queued again with fresh attempts. Enrichment keeps its progress and carries
   * on after the last batch it saved; other jobs start their work again (their work files went when they failed).
   */
  const retryJob: RpcOverride = async (a, caller) => {
    const me = await requireAdmin(caller);
    const id = typeof a.job_in === "string" && UUID.test(a.job_in) ? a.job_in : null;
    const job = id ? (await pg.db.query<{ kind: string; status: string; dataset_id: string | null }>("select kind, status, dataset_id from public.directory_jobs where id = $1", [id])).rows[0] : undefined;
    if (!id || !job) throw new RestError(404, "P0002", "Job not found.");
    if (job.status !== "failed") throw new RestError(400, "P0001", "Only a failed job can be retried.");
    const busy = await pg.db.query("select 1 from public.directory_jobs where kind = $1 and status in ('queued', 'running') and id <> $2", [job.kind, id]);
    if (busy.rows.length) throw new RestError(400, "P0001", "A job of this kind is already running. Wait for it or stop it first.");
    return asChecker(caller, async (tx) => {
      await tx.query(
        `update public.directory_jobs set status = 'queued', attempts = 0, error = null, finished_at = null, enqueued_at = null, updated_at = now(),
           progress = case when kind = 'directory_enrich' then coalesce(progress, '{}'::jsonb) else coalesce(progress, '{}'::jsonb) - 'checkpoint' end
             || '{"stage": "Waiting to start", "detail": "Retrying"}'::jsonb
         where id = $1 and status = 'failed'`,
        [id],
      );
      if (job.kind === "directory_import" && job.dataset_id) await tx.query("update public.directory_datasets set status = 'importing', error = null, updated_at = now() where id = $1 and status = 'failed'", [job.dataset_id]);
      await tx.query("select public.write_platform_audit(null, 'admin.directory_job_retried', 'directory_job', $1, $2::jsonb)", [id, JSON.stringify({ kind: job.kind, by: me })]);
      await tx.query("select public.dispatch_directory_job($1::uuid)", [id]);
      return { job_id: id, queued: true };
    });
  };

  // ------------------------------------------------------------ merged records (Plan 10.17), staff only
  const model = deps.model ?? null;
  const needModel = () => {
    if (!model) throw new RestError(400, "P0001", "Merged records aren't available here.");
    return model;
  };

  const person: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const id = Number(a.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new RestError(400, "22023", "Choose a person.");
    const p = await needModel().person(id);
    if (!p) throw new RestError(404, "P0002", "That person isn't in the directory.");
    return p;
  };

  /** A value for a field, normalised like an import's; null when it isn't valid. */
  const cleanValue = (field: string, raw: string, country: string | null): string | null => {
    const t = raw.trim();
    if (t === "") return "";
    switch (field) {
      case "email":
        return normaliseEmail(t);
      case "phone":
        return normalisePhone(t, country);
      case "linkedin_url":
        return normaliseLinkedIn(t);
      case "website":
        return normaliseWebsite(t);
      case "company_domain":
        return domainFrom(t);
      case "country":
        return countryCode(t);
      case "email_status":
        return ["unverified", "valid", "risky", "invalid"].includes(t) ? t : null;
      case "job_start_date": {
        const r = parseJobStart(t);
        return r?.ok ? r.value : null;
      }
      case "seniority":
        return mapSeniorityValue(t);
      case "department":
        return mapDepartmentValue(t);
      case "geo": {
        const r = parseGeo(t);
        return r?.ok ? formatGeoValue(r.geo) : null;
      }
      default:
        return t.slice(0, 300);
    }
  };

  const edit: RpcOverride = async (a, caller) => {
    const me = await requireAdmin(caller);
    const m = needModel();
    const id = Number(a.id);
    const kind = a.kind === "note" ? "note" : "edit";
    const p = Number.isSafeInteger(id) ? await m.person(id) : null;
    if (!p) throw new RestError(404, "P0002", "That person isn't in the directory.");
    const field = kind === "note" ? null : String(a.field ?? "");
    if (kind === "edit" && !(MERGE_FIELDS as readonly string[]).includes(field!)) throw new RestError(400, "22023", "That field can't be edited.");
    const value = kind === "note" ? str(a.value, 4000) : cleanValue(field!, String(a.value ?? ""), (p.country as string | null) ?? null);
    if (value === null) throw new RestError(400, "22023", kind === "note" ? "Write a note." : "That value isn't valid for this field.");
    if (field === "email" && value === "") throw new RestError(400, "22023", "A person keeps an email address; erase them instead.");
    const [change] = await m.addChanges([
      { record_key: p.key as string, person_id: id, kind, field, value, source: "edit", verified: a.verified === true, made_by: me, confidence: 1 },
    ]);
    if (kind === "edit") await m.applyPending();
    return { change_id: change, person: await m.person(id) };
  };

  const lookup: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const m = needModel();
    const q = (a.keys ?? {}) as Record<string, unknown>;
    const out: Record<string, Record<string, number[]>> = {};
    const c = await m.connect();
    try {
      for (const ix of INDEXES) {
        const raw = Array.isArray(q[ix]) ? (q[ix] as unknown[]).map(String).slice(0, 10_000) : [];
        if (!raw.length) continue;
        // Normalised exactly as the index keys are.
        const norm = await rows<{ raw: string; k: string | null }>(c, `select raw, ${normaliseKeySql(ix as IndexName, "raw")} as k from (select unnest([${raw.map(lit).join(", ")}]::varchar[]) as raw)`);
        const hits = await m.indexes.lookup(c, ix as IndexName, norm.flatMap((n) => (n.k ? [n.k] : [])));
        out[ix] = Object.fromEntries(norm.map((n) => [n.raw, (n.k && hits.get(n.k)) || []]));
      }
    } finally {
      c.closeSync();
    }
    return { ready: m.indexes.ready, results: out };
  };

  /** Both sides of these pairs, as the list shows them. */
  const withSides = async <R extends { record_type: string; a_key: string; b_key: string; a_id: string | null; b_id: string | null }>(m: DirectoryModel, list: R[]) => {
    const ids = [...new Set(list.flatMap((r) => [r.a_id, r.b_id]).filter((x): x is string => !!x).map(Number))];
    const people = ids.length && store.manifest.people
      ? await duckRows<Record<string, unknown>>(
          `select id, full_name, title, company_name, company_domain, city, state, country, email, phone, linkedin_url from ${store.visibleSql()} where id in (${ids.join(", ")})`,
        )
      : [];
    const byId = new Map(people.map((p) => [Number(p.id), p]));
    const companyKeys = list.filter((r) => r.record_type === "company").flatMap((r) => [r.a_key, r.b_key]);
    const companies = companyKeys.length && m.companies.manifest.base
      ? await duckRows<Record<string, unknown>>(`select key, name, domain, website, city, state, country, people from ${m.companies.sql()} where key in (${companyKeys.map(() => "?").join(", ")})`, companyKeys)
      : [];
    const byKey = new Map(companies.map((x) => [String(x.key), x]));
    return list.map((r) => ({
      ...r,
      a: r.record_type === "person" ? (byId.get(Number(r.a_id)) ?? null) : (byKey.get(r.a_key) ?? null),
      b: r.record_type === "person" ? (byId.get(Number(r.b_id)) ?? null) : (byKey.get(r.b_key) ?? null),
    }));
  };

  type CandidateRow = { id: string; record_type: string; a_key: string; b_key: string; a_id: string | null; b_id: string | null; score: number; pct: number; reasons: string[]; created_at: string };
  const CANDIDATE_COLUMNS = `id::text, record_type, a_key, b_key, a_id::text, b_id::text, score, ${PCT_SQL} as pct, reasons, created_at`;

  /**
   * Open pairs, a page at a time (lim, offset), optionally filtered (record_type, min_pct, max_pct, reasons: any of).
   * total: every open pair; matching: those the filter keeps; pcts: how many at each similarity under the type and
   * reason filter (for the bands and "Select all X% alike or more"); reasons: how many per reason under the type and
   * band filter.
   */
  const candidates: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const m = needModel();
    const lim = Math.min(Math.max(Number(a.lim ?? 50) || 50, 1), 200);
    const offset = Math.min(Math.max(Math.floor(Number(a.offset ?? 0)) || 0, 0), BULK_MAX);
    const f = parseFilter(a);
    const p1: unknown[] = [];
    const where = filterWhere(f, p1);
    const list = (
      await pg.db.query<CandidateRow>(
        `select ${CANDIDATE_COLUMNS} from public.directory_match_candidates where ${where} order by score desc, created_at, id limit ${lim} offset ${offset}`,
        p1,
      )
    ).rows;
    const total = (await pg.db.query<{ n: number }>("select count(*)::int as n from public.directory_match_candidates where status = 'open'")).rows[0]!.n;
    const matching = (await pg.db.query<{ n: number }>(`select count(*)::int as n from public.directory_match_candidates where ${where}`, p1)).rows[0]!.n;
    const p2: unknown[] = [];
    const pcts = (
      await pg.db.query<{ pct: number; n: number }>(
        `select ${PCT_SQL} as pct, count(*)::int as n from public.directory_match_candidates where ${filterWhere(f, p2, { pct: true })} group by 1 order by 1 desc`,
        p2,
      )
    ).rows;
    const p3: unknown[] = [];
    const reasons = (
      await pg.db.query<{ reason: string; n: number }>(
        `select r as reason, count(*)::int as n from public.directory_match_candidates, jsonb_array_elements_text(reasons) r
          where ${filterWhere(f, p3, { reasons: true })} group by 1 order by 2 desc, 1`,
        p3,
      )
    ).rows;
    return { total, matching, pcts, reasons, candidates: await withSides(m, list) };
  };

  /** The pairs a bulk decision names: `ids`, or every open pair matching `filter` but those in `except`, plus those in `include`. Sorted. */
  const selectedPairs = async (a: Record<string, unknown>): Promise<string[]> => {
    const valid = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && UUID.test(x)) : []);
    if (Array.isArray(a.ids)) {
      const ids = [...new Set(valid(a.ids))];
      if (ids.length > BULK_MAX) throw new RestError(400, "22023", `Choose at most ${BULK_MAX.toLocaleString("en-GB")} pairs at a time.`);
      return ids.sort();
    }
    if (!a.filter || typeof a.filter !== "object") throw new RestError(400, "22023", "Choose some pairs.");
    const params: unknown[] = [];
    const where = filterWhere(parseFilter(a.filter), params);
    params.push(valid(a.except));
    const except = params.length;
    // Pairs ticked one by one that the filter doesn't cover.
    params.push(valid(a.include).slice(0, BULK_MAX));
    return (
      await pg.db.query<{ id: string }>(
        `select id::text from public.directory_match_candidates
          where (${where} and not (id = any($${except}::uuid[]))) or (id = any($${params.length}::uuid[]) and status = 'open')
          order by id limit ${BULK_MAX}`,
        params,
      )
    ).rows.map((r) => r.id);
  };

  /**
   * Merge or "Not the same" for many pairs (bulk.ts). dry_run: the count, how the records join up and three
   * examples, for the confirmation. Up to BULK_INLINE_MAX pairs are decided in the request; more become a
   * directory_bulk_decide job (one bar under the list). Platform owners and admins, as the single buttons.
   */
  const bulk: RpcOverride = async (a, caller) => {
    const me = await requireAdmin(caller);
    const m = needModel();
    const decision = a.decision === "merge" ? "merge" : a.decision === "separate" ? "separate" : null;
    if (!decision) throw new RestError(400, "22023", "Choose Merge or Not the same.");
    const ids = await selectedPairs(a);
    if (a.dry_run === true) {
      const pairs = ids.length
        ? (await pg.db.query<CandidateRow>(`select ${CANDIDATE_COLUMNS} from public.directory_match_candidates where id = any($1::uuid[]) and status = 'open' order by score desc, created_at, id`, [ids])).rows
        : [];
      const people = pairs.filter((p) => p.record_type === "person");
      return {
        count: pairs.length,
        people: people.length,
        companies: pairs.length - people.length,
        ...groupsOf(pairs),
        inline: ids.length <= BULK_INLINE_MAX,
        examples: await withSides(m, pairs.slice(0, 3)),
      };
    }
    if (!ids.length) throw new RestError(400, "22023", "None of the chosen pairs is still waiting for a decision.");
    if (ids.length <= BULK_INLINE_MAX) {
      const batch = randomUUID();
      const result = await runBulkDecide({ db: pg.db, model: m }, { ids, decision, me, batch });
      await auditBatch(pg, me, { type: "directory_match_batch", id: batch }, result);
      return { mode: "inline", result, summary: bulkSummary(result) };
    }
    // A job: the pairs go in a local list (a job payload holds 64 kB), then the job, its audit and its dispatch.
    const job = randomUUID();
    for (let i = 0; i < ids.length; i += 5000)
      await pg.db.query("insert into climbos_local.directory_bulk_items (job_id, candidate_id) select $1, unnest($2::uuid[]) on conflict do nothing", [job, ids.slice(i, i + 5000)]);
    try {
      await asChecker(caller, async (tx) => {
        const who = (await tx.query<{ me: string }>("select public.require_platform_admin() as me")).rows[0]!.me;
        await tx.query(
          "insert into public.directory_jobs (id, kind, requested_by, payload, progress) values ($1, 'directory_bulk_decide', $2, $3::jsonb, $4::jsonb)",
          [job, who, JSON.stringify({ decision, count: ids.length }), JSON.stringify({ stage: "Waiting to start", detail: `${ids.length.toLocaleString("en-GB")} pairs to ${decision === "merge" ? "merge" : "mark not the same"}` })],
        );
        await tx.query("select public.dispatch_directory_job($1::uuid)", [job]);
      });
    } catch (e) {
      await pg.db.query("delete from climbos_local.directory_bulk_items where job_id = $1", [job]);
      throw e;
    }
    return { mode: "job", job_id: job, count: ids.length };
  };

  const decide: RpcOverride = async (a, caller) => {
    const me = await requireAdmin(caller);
    const m = needModel();
    const id = typeof a.id === "string" && UUID.test(a.id) ? a.id : null;
    const decision = a.decision === "merge" ? "merge" : a.decision === "separate" ? "separate" : null;
    if (!id || !decision) throw new RestError(400, "22023", "Choose Merge or Not the same.");
    const r = (
      await pg.db.query<{ record_type: "person" | "company"; a_key: string; b_key: string; b_id: string | null }>(
        "update public.directory_match_candidates set status = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'open' returning record_type, a_key, b_key, b_id::text",
        [id, decision === "merge" ? "merged" : "separate", me],
      )
    ).rows[0];
    if (!r) throw new RestError(404, "P0002", "That pair was already decided.");
    const [change] = await m.addChanges([{ record_type: r.record_type, record_key: r.b_key, person_id: r.b_id ? Number(r.b_id) : null, kind: decision, value: r.a_key, source: "edit", made_by: me }]);
    if (decision === "merge") await m.applyPending();
    // A merge is an entry in the merge log (its change row's id), which Undo takes for 30 days.
    return { decided: decision, entry: decision === "merge" ? change : null };
  };

  /** The merge log: staff merges, single and bulk, newest first, with who undid what (unmerge.ts). */
  const mergeLogRpc: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const m = needModel();
    const lim = Math.min(Math.max(Number(a.lim ?? 20) || 20, 1), 100);
    const offset = Math.min(Math.max(Math.floor(Number(a.offset ?? 0)) || 0, 0), 100_000);
    return mergeLog({ db: pg.db, model: m }, { lim, offset });
  };

  /**
   * Undo a merge-log entry (a single merge or a whole batch) for 30 days. dry_run: what comes back, for the
   * confirmation. Up to BULK_INLINE_MAX merges are undone in the request; more become a directory_unmerge job.
   * Platform owners and admins, as merging.
   */
  const unmergeRpc: RpcOverride = async (a, caller) => {
    const me = await requireAdmin(caller);
    const m = needModel();
    const entry = typeof a.entry === "string" && UUID.test(a.entry) ? a.entry : null;
    if (!entry) throw new RestError(400, "22023", "Choose a merge from the merge log.");
    let preview: Awaited<ReturnType<typeof unmergePreview>>;
    try {
      preview = await unmergePreview({ db: pg.db, model: m }, entry);
    } catch (e) {
      throw new RestError(400, "22023", e instanceof Error ? e.message : "That merge can't be undone.");
    }
    if (a.dry_run === true) return preview;
    const merges = (await entryMerges(pg.db, entry)).filter((x) => !x.undone);
    const kind = merges.length > 1 || (await entryMerges(pg.db, entry)).length > 1 ? "bulk" : "single";
    if (merges.length <= BULK_INLINE_MAX) {
      const result = await runUnmerge({ db: pg.db, model: m }, { entry, me, batch: randomUUID() });
      await auditUnmerge(pg, me, result, kind);
      return { mode: "inline", result, summary: unmergeSummary(result) };
    }
    const job = randomUUID();
    const ids = merges.map((x) => x.id);
    for (let i = 0; i < ids.length; i += 5000)
      await pg.db.query("insert into climbos_local.directory_bulk_items (job_id, candidate_id) select $1, unnest($2::uuid[]) on conflict do nothing", [job, ids.slice(i, i + 5000)]);
    try {
      await asChecker(caller, async (tx) => {
        const who = (await tx.query<{ me: string }>("select public.require_platform_admin() as me")).rows[0]!.me;
        await tx.query(
          "insert into public.directory_jobs (id, kind, requested_by, payload, progress) values ($1, 'directory_unmerge', $2, $3::jsonb, $4::jsonb)",
          [job, who, JSON.stringify({ entry, count: ids.length }), JSON.stringify({ stage: "Waiting to start", detail: `${ids.length.toLocaleString("en-GB")} merges to undo` })],
        );
        await tx.query("select public.dispatch_directory_job($1::uuid)", [job]);
      });
    } catch (e) {
      await pg.db.query("delete from climbos_local.directory_bulk_items where job_id = $1", [job]);
      throw e;
    }
    return { mode: "job", job_id: job, count: ids.length };
  };

  const trust: RpcOverride = async (_a, caller) => {
    await requireAdmin(caller);
    const m = needModel();
    const saved = await m.loadTrust();
    const datasets = (await pg.db.query<{ id: string; name: string }>("select id::text, name from public.directory_datasets where status = 'ready' order by created_at")).rows;
    return {
      defaults: DEFAULT_TRUST,
      saved,
      // Admin › Directory › Settings: Rebuild is its own action, so it says when there's something to rebuild.
      pending: m.rebuildPending(),
      rebuild_job: (await pg.db.query<{ id: string }>("select id::text from public.directory_jobs where kind = 'directory_rebuild' and status in ('queued', 'running') order by created_at desc limit 1")).rows[0]?.id ?? null,
      sources: [
        ...Object.entries(DEFAULT_TRUST).map(([source, t]) => ({ source, label: source, trust: saved[source] ?? t })),
        ...datasets.map((d) => ({ source: `ds:${d.id}`, label: d.name, trust: saved[`ds:${d.id}`] ?? saved.dataset ?? DEFAULT_TRUST.dataset! })),
      ],
    };
  };

  const saveTrust: RpcOverride = async (a, caller) => {
    await requireAdmin(caller, true);
    needModel();
    const t = (a.trust ?? {}) as Record<string, unknown>;
    const entries = Object.entries(t).filter(([k, v]) => /^(ds:[0-9a-f-]{36}|[a-z_]{2,40})$/.test(k) && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 999);
    if (!entries.length) throw new RestError(400, "22023", "Give each source a trust from 0 to 999.");
    return asChecker(caller, async (tx) => {
      const me = (await tx.query<{ me: string }>("select public.require_platform_admin(true) as me")).rows[0]!.me;
      for (const [k, v] of entries)
        await tx.query(
          "insert into public.directory_source_trust (source, trust, updated_by) values ($1, $2, $3) on conflict (source) do update set trust = excluded.trust, updated_by = excluded.updated_by, updated_at = now()",
          [k, Number(v), me],
        );
      // Admin › Directory › Settings saves each number as it's typed (rebuild: false) and rebuilds only when asked.
      if (a.rebuild === false) {
        await tx.query("select public.write_platform_audit(null, 'admin.directory_trust_changed', 'directory_trust', null, $1::jsonb)", [JSON.stringify(Object.fromEntries(entries))]);
        return { job_id: null, saved: entries.length };
      }
      // Every merged record is rebuilt under the new ranking, as a job with a bar.
      const r = await queueRebuild(tx, me, "Rebuilding merged records with the new trust ranking");
      if (!r.job_id) return r;
      await tx.query("select public.write_platform_audit(null, 'admin.directory_trust_changed', 'directory_job', $1, $2::jsonb)", [r.job_id, JSON.stringify(Object.fromEntries(entries))]);
      return r;
    });
  };

  /**
   * Renames a dataset (Admin › Directory, the row's name or ⋯ › Rename; platform Owners and Admins), even while it
   * imports. Everything that shows a dataset reads its name by id (jobs, Which source wins, a person's sources), so
   * the new name shows everywhere; directory_datasets is a synced table, so it reaches the team's Macs.
   */
  const renameDataset: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const id = typeof a.dataset_id === "string" && UUID.test(a.dataset_id) ? a.dataset_id : null;
    const name = String(a.name ?? "").replace(/\s+/g, " ").trim();
    if (!name) throw new RestError(400, "22023", "Give the dataset a name.");
    if (name.length > 120) throw new RestError(400, "22023", "Keep the name to 120 characters.");
    return asChecker(caller, async (tx) => {
      const me = (await tx.query<{ me: string }>("select public.require_platform_admin() as me")).rows[0]!.me;
      const ds = id ? (await tx.query<{ name: string }>("select name from public.directory_datasets where id = $1 for update", [id])).rows[0] : undefined;
      if (!id || !ds) throw new RestError(404, "P0002", "Dataset not found.");
      if (ds.name === name) return { id, name, changed: false };
      const taken = await tx.query("select 1 from public.directory_datasets where lower(name) = lower($1) and id <> $2", [name, id]);
      if (taken.rows.length) throw new RestError(409, "23505", "Another dataset already has that name.");
      await tx.query("update public.directory_datasets set name = $2, updated_at = now() where id = $1", [id, name]);
      await tx.query("select public.write_platform_audit(null, 'admin.directory_dataset_renamed', 'directory_dataset', $1, $2::jsonb)", [id, JSON.stringify({ from: ds.name, to: name, by: me })]);
      return { id, name, changed: true };
    });
  };

  // ------------------------------------------------------------ disk space (Admin › Directory › Overview)
  // Measured from the files and kept for a few minutes; measured again sooner when the people files change or a
  // Directory job finishes (imports, deletes, compaction, clean-up), or when the page asks (refresh).
  let disk: { at: number; key: string; report: DiskReport } | null = null;
  let weights: { key: string; map: Map<string, number> } | null = null;
  const DISK_TTL_MS = 3 * 60_000;
  const diskReport = async (refresh = false): Promise<DiskReport> => {
    const m = store.manifest;
    const peopleKey = `${m.version}:${m.updated_at}`;
    const last = (await pg.db.query<{ t: string | null }>("select max(finished_at)::text as t from public.directory_jobs")).rows[0]?.t ?? "";
    const key = `${peopleKey}|${last}`;
    if (!refresh && disk && disk.key === key && Date.now() - disk.at < DISK_TTL_MS) return disk.report;
    if (!weights || weights.key !== peopleKey) weights = { key: peopleKey, map: await datasetWeights(store).catch(() => new Map<string, number>()) };
    const datasets = (await pg.db.query<{ id: string }>("select id::text from public.directory_datasets order by created_at")).rows.map((r) => r.id);
    const jobs = (await pg.db.query<JobInfo>("select id::text, kind, dataset_id::text, status from public.directory_jobs")).rows;
    const report: DiskReport = measureDisk(store, deps.model ?? null, { datasets, jobs, weights: weights.map });
    // The last Clean up or Compact of the past 15 minutes, so the page can say how it went after it reloads.
    const lastJob = (
      await pg.db.query<{ kind: string; status: string; detail: string | null; error: string | null; finished_at: string }>(
        `select kind, status, progress->>'detail' as detail, error, finished_at::text from public.directory_jobs
          where kind in ('data_compact', 'data_clear_temp') and finished_at > now() - interval '15 minutes' order by finished_at desc limit 1`,
      )
    ).rows[0];
    report.last_job = lastJob ?? null;
    disk = { at: Date.now(), key, report };
    return report;
  };

  const diskRpc: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    return diskReport(a.refresh === true);
  };

  /** "Remove rejected rows file" on a dataset: its rejects file goes ("Show rejected rows" goes with it). */
  const removeRejects: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const id = typeof a.dataset_id === "string" && UUID.test(a.dataset_id) ? a.dataset_id : null;
    const ds = id ? (await pg.db.query<{ name: string }>("select name from public.directory_datasets where id = $1", [id])).rows[0] : undefined;
    if (!id || !ds) throw new RestError(404, "P0002", "Dataset not found.");
    const importing = await pg.db.query("select 1 from public.directory_jobs where dataset_id = $1 and kind in ('directory_import', 'data_reimport', 'data_reclean') and status in ('queued', 'running')", [id]);
    if (importing.rows.length) throw new RestError(400, "P0001", "This dataset is importing; its rejected rows file is still being written.");
    const file = join(store.root, "rejects", `${id}.csv`);
    if (!existsSync(file)) return { removed: false, bytes: 0 };
    const bytes = statSync(file).size;
    rmSync(file, { force: true });
    await asChecker(caller, (tx) => tx.query("select public.write_platform_audit(null, 'admin.directory_rejects_removed', 'directory_dataset', $1, $2::jsonb)", [id, JSON.stringify({ name: ds.name, bytes })]));
    disk = null;
    return { removed: true, bytes };
  };

  /** A directory_rebuild job, unless one is already waiting or running (that one is returned). */
  const queueRebuild = async (tx: Tx, me: string, detail: string): Promise<{ job_id: string | null; note?: string; already?: boolean }> => {
    const running = (await tx.query<{ id: string }>("select id::text from public.directory_jobs where kind = 'directory_rebuild' and status in ('queued', 'running') order by created_at desc limit 1")).rows[0];
    if (running) return { job_id: running.id, already: true, note: "A rebuild is already waiting or running; it uses the current ranking." };
    const job = (
      await tx.query<{ id: string }>(
        "insert into public.directory_jobs (kind, requested_by, payload, progress) values ('directory_rebuild', $1, '{}'::jsonb, $2::jsonb) returning id",
        [me, JSON.stringify({ stage: "Waiting to start", detail })],
      )
    ).rows[0]!.id;
    await tx.query("select public.dispatch_directory_job($1::uuid)", [job]);
    return { job_id: job };
  };

  /** Admin › Directory › Settings › Rebuild: every merged record under the current ranking, as a job with a bar (platform owners). */
  const rebuild: RpcOverride = async (_a, caller) => {
    await requireAdmin(caller, true);
    needModel();
    return asChecker(caller, async (tx) => {
      const me = (await tx.query<{ me: string }>("select public.require_platform_admin(true) as me")).rows[0]!.me;
      const r = await queueRebuild(tx, me, "Rebuilding merged records with the current trust ranking");
      if (r.job_id && !r.already) await tx.query("select public.write_platform_audit(null, 'admin.directory_rebuild_started', 'directory_job', $1, '{}'::jsonb)", [r.job_id]);
      return r;
    });
  };

  /**
   * "Show rejected rows" on an import: the rejects file in Finder. The path is worked out here from the job's
   * dataset (rejects/<dataset id>.csv in the directory's folder), never taken from the page.
   */
  const revealRejects: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const id = typeof a.job_id === "string" && UUID.test(a.job_id) ? a.job_id : null;
    const job = id ? (await pg.db.query<{ dataset_id: string | null }>("select dataset_id::text from public.directory_jobs where id = $1 and kind = 'directory_import'", [id])).rows[0] : undefined;
    if (!job?.dataset_id) throw new RestError(404, "P0002", "That import wasn't found.");
    const file = join(store.root, "rejects", `${job.dataset_id}.csv`);
    if (!existsSync(file)) throw new RestError(404, "P0002", "The rejected rows file is gone (it's removed with its dataset).");
    (deps.reveal ?? revealFile)(file);
    return { shown: true };
  };

  const company: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const m = needModel();
    const key = str(a.key, 400);
    if (!key) throw new RestError(400, "22023", "Choose a company.");
    const [row] = await duckRows<Record<string, unknown>>(`select * from ${m.companies.sql()} where key = ?`, [key]);
    if (!row) throw new RestError(404, "P0002", "That company isn't in the directory.");
    const history = (await pg.db.query("select id, kind, field, value, source, confidence, verified, made_at from public.directory_changes where record_type = 'company' and record_key = $1 order by made_at desc limit 100", [key])).rows;
    return { ...row, fields: COMPANY_FIELDS, history };
  };

  const searching = searchOverrides({
    pg,
    store,
    model,
    requireMember,
    canEdit: async (caller, w) => !!(await asChecker(caller, async (tx) => (await tx.query<{ ok: boolean }>("select public.can_edit_workspace($1::uuid) as ok", [w])).rows[0]?.ok)),
    suppressed,
    addToLeads,
  });

  // Enrich on Directory people in Find: the Directory record itself, for the whole team (never adds to leads).
  const canEditWs = async (caller: RpcCaller, w: string) => !!(await asChecker(caller, async (tx) => (await tx.query<{ ok: boolean }>("select public.can_edit_workspace($1::uuid) as ok", [w])).rows[0]?.ok));
  const enrichNow = directoryEnrichNow({
    pg,
    model: model ?? null,
    requireMember,
    canEdit: canEditWs,
    isTeamAdmin: async (caller) => !!(await asChecker(caller, async (tx) => (await tx.query<{ ok: boolean }>("select public.is_team_admin() as ok")).rows[0]?.ok)),
    matchingIds: searching.matchingIds,
    enrich: deps.enrich,
  });

  const rpcs = new Map<string, RpcOverride>([
    ...searching.rpc,
    ["climbos_directory_enrich_now", enrichNow.rpc],
    ["climbos_directory_linkedin_decide", linkedInDecide({ model: needModel, requireMember, canEdit: canEditWs })],
    ["climbos_directory_person", person],
    ["climbos_directory_edit", edit],
    ["climbos_directory_lookup", lookup],
    ["climbos_directory_candidates", candidates],
    ["climbos_directory_decide", decide],
    ["climbos_directory_bulk_decide", bulk],
    ["climbos_directory_merge_log", mergeLogRpc],
    ["climbos_directory_unmerge", unmergeRpc],
    ["climbos_directory_trust", trust],
    ["climbos_directory_save_trust", saveTrust],
    ["climbos_directory_rebuild", rebuild],
    ["climbos_directory_rename_dataset", renameDataset],
    ["climbos_directory_disk", diskRpc],
    ["climbos_directory_remove_rejects", removeRejects],
    ["climbos_directory_reveal_rejects", revealRejects],
    ["climbos_directory_company", company],
    ["directory_search", directorySearch],
    ["directory_company_matches", companyMatches],
    ["directory_add_to_leads", addToLeads],
    ["admin_directory_overview", overview],
    ["admin_directory_erase", erase],
    ["admin_directory_delete_dataset", deleteDataset],
    ["admin_directory_stop_job", stopJob],
    ["climbos_directory_delete_datasets", deleteDatasets],
    ["climbos_directory_remove_failed_imports", removeFailed],
    ["climbos_directory_pick_file", pick],
    ["climbos_directory_working_space", workingSpaceView],
    ["climbos_directory_set_working_space", setWorkingSpace],
    ["climbos_directory_preview", preview],
    ["climbos_directory_import_local", importLocal],
    ["climbos_directory_jobs", jobs],
    ["climbos_directory_retry_job", retryJob],
    ["climbos_directory_pdl_check", pdlCheckRpc],
    ["climbos_directory_pdl_import", pdlImport],
    ["climbos_directory_db_connections", dbConnections],
    ["climbos_directory_db_connect", dbConnect],
    ["climbos_directory_db_forget", dbForget],
    // Admin › Directory › AI clean-up (ai-clean/rpc.ts).
    ...(model ? aiCleanRpc({ pg, model, requireAdmin, modelsInstalled: deps.modelsInstalled }) : []),
  ]);
  return { rpc: rpcs, addMatchingTask: searching.addMatchingTask, enrichNowTask: enrichNow.task };
}

/** Shows a file in Finder (`open -R`, as Admin › Data's Save to Downloads does). */
export function revealFile(path: string): void {
  if (process.platform === "darwin") execFile("open", ["-R", path], () => {});
}

/** The Mac's folder chooser (AppleScript), from the engine without the app's shell; null when the person cancels. */
export function macFolderPicker(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (process.platform !== "darwin") return reject(new RestError(400, "P0001", "Type or paste the folder's path instead."));
    execFile(
      "osascript",
      ["-e", 'set f to choose folder with prompt "Choose a folder on another drive for big imports\' working files"', "-e", "POSIX path of f"],
      { timeout: 15 * 60_000 },
      (err, stdout) => {
        if (err) return /-128|cancel/i.test(String(err.message) + String((err as { stderr?: string }).stderr ?? "")) ? resolve(null) : reject(err);
        resolve(stdout.trim().replace(/\/+$/, "") || null);
      },
    );
  });
}

/** The Mac's file chooser (AppleScript), from the engine; null when the person cancels. */
export function macFilePicker(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (process.platform !== "darwin") return reject(new RestError(400, "P0001", "Type or paste the file's path instead."));
    execFile(
      "osascript",
      ["-e", 'set f to choose file with prompt "Choose a contact file to import into the climbOS Directory (CSV, Excel, JSON, Parquet, SQL dump or SQLite)"', "-e", "POSIX path of f"],
      { timeout: 15 * 60_000 },
      (err, stdout) => {
        if (err) return /-128|cancel/i.test(String(err.message) + String((err as { stderr?: string }).stderr ?? "")) ? resolve(null) : reject(err);
        resolve(stdout.trim() || null);
      },
    );
  });
}
