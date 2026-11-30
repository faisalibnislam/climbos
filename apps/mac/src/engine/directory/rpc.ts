import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { DuckDBValue } from "@duckdb/node-api";
import type { LocalPg, Tx } from "../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../local-supabase/rest";
import { rows } from "./duck";
import { previewSource } from "./sources";
import type { DirectoryStore } from "./store";
import { stampKeys } from "./links";
import { personKey, type DirectoryModel } from "./merged";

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
// Plus the Mac app's own calls for importing a file on this computer:
// climbos_directory_pick_file, climbos_directory_preview,
// climbos_directory_import_local and climbos_directory_jobs.

export type DirectoryRpcDeps = {
  pg: LocalPg;
  store: DirectoryStore;
  /** The merged-record layers (Plan 10.17); without it only the people files are used. */
  model?: DirectoryModel | null;
  /** Opens the system's file chooser; null when cancelled. */
  pickFile?: () => Promise<string | null>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TARGETS = new Set(["full_name", "first_name", "last_name", "email", "company", "website", "domain", "title", "phone", "linkedin", "city", "state", "country", "extra", "ignore"]);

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
  has_phone: boolean;
  has_linkedin: boolean;
  email_status: string;
};

const maskEmail = (e: string | null) => (!e || e.indexOf("@") < 1 ? null : `${e[0]}•••@${e.split("@")[1]}`);

export function directoryRpcOverrides(deps: DirectoryRpcDeps): Map<string, RpcOverride> {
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
    phone is not null as has_phone, linkedin_url is not null as has_linkedin, email_status`;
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
      email_masked: maskEmail(p.email),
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
        email_masked: maskEmail(p.email),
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
           city, state, country, region_blocked, email_status, extra, dataset_ids from ${store.visibleSql()} where id in (${ids.map(() => "?").join(", ")})`,
        ids,
      );
      await pg.db.transaction(async (tx) => {
        for (const p of people) {
          if (p.email) await tx.query("delete from public.directory_people where email = $1 and id <> $2", [p.email, p.id]);
          await tx.query(
            `insert into public.directory_people (id, email, email_domain, full_name, first_name, last_name, title, company_name, company_domain,
               website, phone, linkedin_url, city, state, country, region_blocked, email_status, extra, dataset_ids)
             overriding system value
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19::uuid[])
             on conflict (id) do update set email = excluded.email, email_domain = excluded.email_domain, full_name = excluded.full_name,
               first_name = excluded.first_name, last_name = excluded.last_name, title = excluded.title, company_name = excluded.company_name,
               company_domain = excluded.company_domain, website = excluded.website, phone = excluded.phone, linkedin_url = excluded.linkedin_url,
               city = excluded.city, state = excluded.state, country = excluded.country, region_blocked = excluded.region_blocked,
               email_status = excluded.email_status, extra = excluded.extra, dataset_ids = excluded.dataset_ids, updated_at = now()`,
            [
              p.id, p.email, p.email_domain, p.full_name, p.first_name, p.last_name, p.title, p.company_name, p.company_domain, p.website,
              p.phone, p.linkedin_url, p.city, p.state, p.country, p.region_blocked, p.email_status, p.extra ?? "{}",
              `{${(p.dataset_ids as string[]).join(",")}}`,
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
    return {
      ...base,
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

  const deleteDataset: RpcOverride = async (a, caller) => {
    await requireAdmin(caller, true);
    const id = typeof a.dataset_in === "string" && UUID.test(a.dataset_in) ? a.dataset_in : null;
    if (!id || !(await pg.db.query("select 1 from public.directory_datasets where id = $1", [id])).rows.length) throw new RestError(404, "P0002", "Dataset not found.");
    const running = await pg.db.query("select 1 from public.directory_jobs where dataset_id = $1 and status in ('queued', 'running')", [id]);
    if (running.rows.length) throw new RestError(400, "P0001", "This dataset is importing. Stop the import first.");
    const counts = await store.deleteDataset(id);
    const r = await asCaller(caller, async (tx) => (await tx.query<{ v: { file_path: string | null } }>("select public.admin_directory_delete_dataset($1::uuid) as v", [id])).rows[0]!.v);
    rmSync(join(store.root, "rejects", `${id}.csv`), { force: true });
    return { file_path: r.file_path, people_removed: counts.removed, people_kept: counts.kept };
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

  const preview: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    try {
      return await previewSource(expand(a.path), str(a.table, 300));
    } catch (e) {
      if (e instanceof RestError) throw e;
      throw new RestError(400, "22023", e instanceof Error ? e.message : "That file can't be read.");
    }
  };

  const importLocal: RpcOverride = async (a, caller) => {
    await requireAdmin(caller);
    const name = str(a.name, 120);
    if (!name) throw new RestError(400, "22023", "Give the dataset a name.");
    const path = expand(a.path);
    const mapping = (a.mapping ?? {}) as Record<string, unknown>;
    if (typeof mapping !== "object" || Array.isArray(mapping) || Object.entries(mapping).some(([k, v]) => !/^\d{1,4}$/.test(k) || typeof v !== "string" || !TARGETS.has(v)))
      throw new RestError(400, "22023", "The column mapping is not valid.");
    const targets = Object.values(mapping) as string[];
    if (!targets.some((t) => t === "email" || t === "linkedin")) throw new RestError(400, "22023", "Map a column to Email or LinkedIn: people are matched by them.");
    const used = targets.filter((t) => t !== "extra" && t !== "ignore");
    if (new Set(used).size !== used.length) throw new RestError(400, "22023", "Each field can be used for one column only.");
    const pv = await previewSource(path, str(a.table, 300)).catch((e: unknown) => {
      throw new RestError(400, "22023", e instanceof Error ? e.message : "That file can't be read.");
    });
    if (pv.kind !== "csv" && !pv.table) throw new RestError(400, "22023", "Choose which table to import.");
    const payload = { local_path: path, format: pv.kind, table: pv.table ?? null, encoding: pv.encoding ?? null, delimiter: pv.delimiter ?? null };
    return asChecker(caller, async (tx) => {
      const me = (await tx.query<{ me: string }>("select public.require_platform_admin() as me")).rows[0]!.me;
      const ds = (
        await tx.query<{ id: string }>(
          `insert into public.directory_datasets (name, source, licence, filename, file_bytes, headers, mapping, keep_blocked, status, created_by)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, 'importing', $9) returning id`,
          [name, str(a.source, 2000), str(a.licence, 2000), basename(path).slice(0, 200), pv.bytes, JSON.stringify(pv.headers.slice(0, 300).map((h) => String(h).slice(0, 100))), JSON.stringify(mapping), a.keep_blocked !== false, me],
        )
      ).rows[0]!.id;
      const job = (
        await tx.query<{ id: string }>(
          `insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
           values ('directory_import', $1, $2, $3::jsonb, $4::jsonb) returning id`,
          [ds, me, JSON.stringify(payload), JSON.stringify({ bytes_total: pv.bytes, stage: "Waiting to start", detail: `${basename(path)} on this computer` })],
        )
      ).rows[0]!.id;
      await tx.query("select public.write_platform_audit(null, 'admin.directory_import_started', 'directory_dataset', $1, $2::jsonb)", [
        ds,
        JSON.stringify({ job_id: job, source: "local_file", filename: basename(path), bytes: pv.bytes, keep_blocked: a.keep_blocked !== false }),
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

  return new Map<string, RpcOverride>([
    ["directory_search", directorySearch],
    ["directory_company_matches", companyMatches],
    ["directory_add_to_leads", addToLeads],
    ["admin_directory_overview", overview],
    ["admin_directory_erase", erase],
    ["admin_directory_delete_dataset", deleteDataset],
    ["climbos_directory_pick_file", pick],
    ["climbos_directory_preview", preview],
    ["climbos_directory_import_local", importLocal],
    ["climbos_directory_jobs", jobs],
  ]);
}

/** The Mac's file chooser (AppleScript), from the engine; null when the person cancels. */
export function macFilePicker(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (process.platform !== "darwin") return reject(new RestError(400, "P0001", "Type or paste the file's path instead."));
    execFile(
      "osascript",
      ["-e", 'set f to choose file with prompt "Choose a contact file to import into the climbOS Directory"', "-e", "POSIX path of f"],
      { timeout: 15 * 60_000 },
      (err, stdout) => {
        if (err) return /-128|cancel/i.test(String(err.message) + String((err as { stderr?: string }).stderr ?? "")) ? resolve(null) : reject(err);
        resolve(stdout.trim() || null);
      },
    );
  });
}
