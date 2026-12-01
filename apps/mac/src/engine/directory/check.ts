import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import type { LocalPg } from "../local-supabase/pg";
import type { RpcCaller } from "../local-supabase/rest";
import type { LocalDirectory } from "./index";

/**
 * CLIMBOS_DIRECTORY_CHECK=<csv file>: at launch, imports the file into the Directory, searches it (filters, facets,
 * keywords through the search index) and writes what happened to <data dir>/directory-check.json. For release launch
 * checks on a scratch data folder: it runs the real path, DuckDB and the readers in the app's shell.
 */
export async function runDirectoryCheck(dir: LocalDirectory, pg: LocalPg, file: string, dataDir: string): Promise<void> {
  const out: Record<string, unknown> = { file, started: new Date().toISOString(), duckPid: dir.duck.pid() };
  const save = () => writeFileSync(join(dataDir, "directory-check.json"), JSON.stringify(out, null, 2));
  try {
    // The signed-in (or development) Owner, once the launch has set them up.
    let admin: string | undefined;
    for (let i = 0; i < 120 && !admin; i++) {
      admin = (await pg.db.query<{ user_id: string }>("select user_id from public.platform_admins order by created_at limit 1")).rows[0]?.user_id;
      if (!admin) await new Promise((r) => setTimeout(r, 500));
    }
    if (!admin) throw new Error("No platform admin to run the check as.");
    const caller: RpcCaller = { role: "authenticated", claims: { sub: admin } as RpcCaller["claims"] };
    const call = async <T>(name: string, body: Record<string, unknown>): Promise<T> => (await dir.rpc.get(name)!(body, caller)) as T;
    let ws = (await pg.db.query<{ id: string }>("select id from public.workspaces order by created_at limit 1")).rows[0]?.id;
    ws ??= (await pg.as("authenticated", { sub: admin }, (tx) => tx.query<{ id: string }>("select public.create_workspace('Directory check', 'directory-check') as id"))).rows[0]!.id;
    const t0 = Date.now();
    const pv = await call<{ headers: string[]; kind: string }>("climbos_directory_preview", { path: file });
    out.preview = { kind: pv.kind, headers: pv.headers, ms: Date.now() - t0 };
    const { job_id } = await call<{ job_id: string }>("climbos_directory_import_local", { name: "Directory check", path: file, mapping: guessDirectoryMapping(pv.headers) });
    const t1 = Date.now();
    const bars: string[] = [];
    for (;;) {
      const j = (await pg.db.query<{ status: string; progress: { stage?: string; detail?: string; rows_read?: number; inserted?: number }; error: string | null }>("select status, progress, error from public.directory_jobs where id = $1", [job_id])).rows[0]!;
      const bar = `${j.progress.stage}: ${j.progress.detail}`;
      if (bars.at(-1) !== bar) bars.push(bar);
      if (j.status === "done" || j.status === "failed") {
        out.import = { status: j.status, error: j.error, rows: j.progress.rows_read, inserted: j.progress.inserted, ms: Date.now() - t1, progress: bars.slice(0, 40) };
        break;
      }
      if (Date.now() - t1 > 600_000) throw new Error("The import didn't finish in 10 minutes.");
      await new Promise((r) => setTimeout(r, 300));
    }
    out.textIndex = dir.model.search.textPath();
    const searches: Record<string, unknown> = {};
    for (const [label, body] of [
      ["everyone + facets", { limit: 5, facets: ["country", "seniority"] }],
      ["keyword", { limit: 5, keywords: (out.preview as { headers: string[] }).headers.length ? "a" : "x" }],
      ["keyword name", { limit: 5, keywords: "mary" }],
      ["title + country", { limit: 5, person: { titles: { include: ["engineer"] }, countries: ["US"] } }],
    ] as const) {
      const t = Date.now();
      const r = await call<{ total: number; people: { full_name: string }[]; facets: unknown }>("climbos_directory_search", { ws, ...body });
      searches[label] = { total: r.total, names: r.people.map((p) => p.full_name), facets: r.facets, ms: Date.now() - t };
    }
    out.searches = searches;
    out.ok = (out.import as { status: string }).status === "done";
  } catch (e) {
    out.ok = false;
    out.error = e instanceof Error ? e.message : String(e);
  }
  out.finished = new Date().toISOString();
  save();
}
