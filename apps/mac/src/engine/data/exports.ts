import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBValue } from "../directory/duck";
import { lit, rows, runWithProgress } from "../directory/duck";
import { short, size } from "../directory/import";
import { LIGHT_QUEUE } from "../directory/lanes";
import type { DirectoryStore } from "../directory/store";
import { audit, makeDataTask, Permanent, type DataJobDeps } from "./jobs";
import { loadSuppressions } from "./trash";

// Filtered exports of people (docs/Plan.md 10.20) to CSV or Parquet, as a
// job, into <data>/exports/, logged in the audit log. Region-blocked people,
// erased people and anyone on the platform suppression list are never
// exported.

export type ExportFilters = {
  dataset_id?: string | null;
  countries?: string[];
  has_email?: boolean;
  email_status?: ("valid" | "unverified" | "risky")[];
  has_phone?: boolean;
  has_linkedin?: boolean;
};

export const EXPORT_COLUMNS = [
  "id", "email", "full_name", "first_name", "last_name", "title", "company_name", "company_domain", "website", "phone", "linkedin_url",
  "city", "state", "country", "email_status", "extra", "created_at", "updated_at",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function cleanFilters(input: unknown): ExportFilters {
  const f = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: ExportFilters = {};
  if (typeof f.dataset_id === "string" && UUID.test(f.dataset_id)) out.dataset_id = f.dataset_id;
  if (Array.isArray(f.countries)) out.countries = f.countries.filter((c): c is string => typeof c === "string" && /^[A-Za-z]{2}$/.test(c)).map((c) => c.toUpperCase()).slice(0, 50);
  if (typeof f.has_email === "boolean") out.has_email = f.has_email;
  if (typeof f.has_phone === "boolean") out.has_phone = f.has_phone;
  if (typeof f.has_linkedin === "boolean") out.has_linkedin = f.has_linkedin;
  if (Array.isArray(f.email_status)) out.email_status = f.email_status.filter((s): s is "valid" | "unverified" | "risky" => s === "valid" || s === "unverified" || s === "risky");
  return out;
}

/** The WHERE clause for these filters (with params). */
export function exportWhere(store: DirectoryStore, f: ExportFilters): { where: string; params: DuckDBValue[] } {
  const conds = ["not region_blocked", "email_status <> 'invalid'", "(email is null or (email not in (select value from supp) and coalesce(email_domain, '') not in (select value from supp)))"];
  const params: DuckDBValue[] = [];
  const erased = store.manifest.pending_erase;
  if (erased.length) conds.push(`(email is null or email not in (${erased.map(lit).join(", ")}))`);
  if (f.dataset_id) conds.push(`list_contains(dataset_ids, ${lit(f.dataset_id)})`);
  if (f.countries?.length) conds.push(`country in (${f.countries.map(lit).join(", ")})`);
  if (f.has_email === true) conds.push("email is not null");
  if (f.has_email === false) conds.push("email is null");
  if (f.has_phone) conds.push("phone is not null");
  if (f.has_linkedin) conds.push("linkedin_url is not null");
  if (f.email_status?.length) conds.push(`email_status in (${f.email_status.map(lit).join(", ")})`);
  return { where: conds.join(" and "), params };
}

export const exportsRoot = (dataDir: string) => join(dataDir, "exports");

export function listExports(dataDir: string): { file: string; path: string; bytes: number; created_at: string }[] {
  const root = exportsRoot(dataDir);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((f) => /\.(csv|parquet)$/.test(f))
    .map((f) => {
      const st = statSync(join(root, f));
      return { file: f, path: join(root, f), bytes: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export type ExportDeps = DataJobDeps & { store: DirectoryStore; dataDir: string };

export function makeExportTask(deps: ExportDeps) {
  return makeDataTask(deps, "data_export", async (ctx) => {
    const { store, pg, dataDir } = deps;
    const filters = cleanFilters(ctx.job.payload.filters);
    const format = ctx.job.payload.format === "parquet" ? "parquet" : "csv";
    const name = String(ctx.job.payload.name ?? "People").replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 60) || "People";
    if (!store.manifest.people) throw new Permanent("The directory is empty: there's nobody to export.");
    mkdirSync(exportsRoot(dataDir), { recursive: true });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const out = join(exportsRoot(dataDir), `${stamp} ${name}.${format}`);
    const write = async () => {
      const c = await store.duck.connect();
      try {
        ctx.stage("Exporting", "Loading the suppression list", 2);
        await loadSuppressions(c, pg);
        // Worked out when the copy starts: someone erased while it waited is left out too.
        const { where } = exportWhere(store, filters);
        const onCopy = ctx.timer("Exporting", `Writing ${format === "csv" ? "CSV" : "Parquet"} from ${short(store.manifest.totals.people)} people`, 5, 85);
        onCopy({ percent: 0 });
        await runWithProgress(
          c,
          `copy (select ${EXPORT_COLUMNS.join(", ")} from ${store.peopleSql()} where ${where} order by id) to ${lit(`${out}.tmp`)}
             (${format === "csv" ? "header, delimiter ','" : "format parquet, compression zstd"})`,
          onCopy,
          { everyMs: ctx.every, shouldStop: ctx.halt },
        );
      } finally {
        c.closeSync();
      }
    };
    if (ctx.queue === LIGHT_QUEUE) {
      // Beside a long job (directory/lanes.ts): a small export reads the people while no switch can remove the files
      // under it, so it holds the Directory's lock for its few seconds and a long job's switch waits for it. It opens
      // no DuckDB connection while it waits, so the long job's DuckDB can still restart between steps (duck.relieve).
      ctx.stage("Exporting", store.locked ? "Waiting for another change to the directory to finish" : "Starting", 1);
      await store.withLock(async () => {
        await ctx.save();
        ctx.check();
        await write();
      });
    } else await write();
    ctx.check();
    renameSync(`${out}.tmp`, out);
    ctx.stage("Exporting", "Counting rows", 95);
    const c = await store.duck.connect();
    try {
      const [n] = await rows<{ n: number }>(c, format === "csv" ? `select count(*) as n from read_csv(${lit(out)}, header = true, all_varchar = true)` : `select count(*) as n from read_parquet(${lit(out)})`);
      ctx.result.people = n?.n ?? 0;
    } finally {
      c.closeSync();
    }
    ctx.result.path = out;
    ctx.result.bytes = statSync(out).size;
    await audit(pg, ctx.job.requested_by, "admin.data_exported", "data_export", null, { file: out, format, filters, people: ctx.result.people });
    return `Exported ${short(Number(ctx.result.people))} people to ${out} (${size(Number(ctx.result.bytes) || 1)}).`;
  });
}
