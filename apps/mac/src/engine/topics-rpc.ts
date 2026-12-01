import { centreBy, fromBytea, similarTo, TOPIC_DIMS, type CentreMeans, type VectorSet } from "@climbos/leads/topics";
import type { LocalPg } from "./local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "./local-supabase/rest";

// Similar companies and look-alikes for the window (docs/mac-architecture-plan.md
// stage 2c item 12): the RPC climbos_similar_companies(ws, seeds, lim), answered
// here because it is an exact scan over the workspace's vectors, which SQL
// can't do quickly. The caller's membership is checked as the caller, then the
// workspace's rows are read directly; no Node-only APIs (it moves into the
// window with the engine).
//
//   rpc climbos_similar_companies { ws, seeds: uuid[], lim?: 1..200 } -> [{ id, score, seed }]
//
// The workspace's centred vectors are kept for the next call (one workspace at
// a time, ~400 bytes a company) until its vectors or means change.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function topicsRpc(pg: LocalPg): Map<string, RpcOverride> {
  let cache: { ws: string; key: string; set: VectorSet } | null = null;

  const similar: RpcOverride = async (a, caller: RpcCaller) => {
    const ws = String(a.ws ?? "");
    if (!UUID.test(ws)) throw new RestError(400, "22023", "Choose a workspace.");
    const seeds = (Array.isArray(a.seeds) ? a.seeds : []).map(String).filter((s) => UUID.test(s)).slice(0, 200);
    if (!seeds.length) throw new RestError(400, "22023", "Choose at least one company.");
    const lim = Math.min(Math.max(Math.floor(Number(a.lim ?? 50)) || 50, 1), 200);
    const member = await pg.as("authenticated", caller.claims, async (tx) => (await tx.query<{ ok: boolean }>("select public.is_workspace_member($1::uuid) as ok", [ws])).rows[0]?.ok);
    if (!member) throw new RestError(404, "P0002", "Workspace not found.");
    // Membership checked once; the vectors are read without row-level security's per-row check (seconds at 50,000).
    return pg.as("service_role", caller.claims, async (tx) => {
      const head = (
        await tx.query<{ n: number; newest: string | null; built: string | null }>(
          `select (select count(*)::integer from public.company_embeddings where workspace_id = $1) as n,
             (select max(embedded_at)::text from public.company_embeddings where workspace_id = $1) as newest,
             (select built_at::text from public.topic_state where workspace_id = $1) as built`,
          [ws],
        )
      ).rows[0]!;
      const key = `${head.n}|${head.newest}|${head.built}`;
      if (!cache || cache.ws !== ws || cache.key !== key) {
        const state = (await tx.query<{ means: { all?: number[]; by?: Record<string, number[]> } | null }>("select means from public.topic_state where workspace_id = $1", [ws])).rows[0];
        const rows = (await tx.query<{ company_id: string; lang: string; vector: unknown }>("select company_id, lang, vector from public.company_embeddings where workspace_id = $1 order by company_id", [ws])).rows;
        const ids: string[] = [];
        const langs: string[] = [];
        const data = new Int8Array(rows.length * TOPIC_DIMS);
        for (const r of rows) {
          const v = fromBytea(r.vector);
          if (!v || v.length !== TOPIC_DIMS) continue;
          data.set(v, ids.length * TOPIC_DIMS);
          ids.push(r.company_id);
          langs.push(r.lang);
        }
        const raw = data.subarray(0, ids.length * TOPIC_DIMS);
        const means: CentreMeans | null = state?.means?.all?.length === TOPIC_DIMS ? { all: Float32Array.from(state.means.all), by: Object.fromEntries(Object.entries(state.means.by ?? {}).map(([k, x]) => [k, Float32Array.from(x)])) } : null;
        // Before the first grouping there are no means yet: compare the raw vectors.
        cache = { ws, key, set: { ids, data: means ? centreBy(raw, TOPIC_DIMS, langs, means) : raw, dims: TOPIC_DIMS } };
      }
      return similarTo(cache.set, seeds, lim);
    });
  };

  return new Map([["climbos_similar_companies", similar]]);
}
