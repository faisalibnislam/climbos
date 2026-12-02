import {
  addMeaning,
  isPageId,
  modelAsk,
  ParseCache,
  cacheKey,
  parseQuery,
  readModelAnswer,
  type DynamicVocab,
  type PaletteItem,
  type ParseResult,
} from "@climbos/leads/search";
import { loadPlaces, needsPlaces } from "@climbos/leads/directory-fields";
import { fromBytea, quantize, TOPIC_DIMS } from "@climbos/leads/topics";
import type { LocalPg } from "../local-supabase/pg";
import { RestError, type RpcCaller, type RpcOverride } from "../local-supabase/rest";
import type { ValueVectors } from "./values";

// Smart search in the Mac app (docs/intelligence-reference.md "Search"). The
// window reads a query with the rules as it's typed; these add what needs the
// Mac: meaning (e5 nearest values) and the small Qwen for leftover words, and
// ⌘K's meaning results. Membership is checked as the caller; no Node-only
// APIs (they move into the window with the engine).
//
//   rpc climbos_smart_parse   { ws, page, q }          -> ParseResult & { timings }
//   rpc climbos_smart_palette { ws, q, pages? }        -> { items: PaletteItem[], ms }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SearchRpcDeps = {
  pg: LocalPg;
  values: ValueVectors | null;
  /** e5 for one query, interactive (null when off, paused or not installed). */
  embed: ((texts: string[]) => Promise<number[][] | null>) | null;
  /** The small Qwen with a JSON schema (null when off, paused or not installed). */
  generate: (<T>(prompt: string, schema: Record<string, unknown>, o: { system?: string; maxTokens?: number }) => Promise<T | null>) | null;
  /** The Directory's search, for ⌘K's people by name. */
  directorySearch?: RpcOverride;
  /** How long a search waits for meaning and for Qwen before answering without them. */
  meaningMs?: number;
  modelMs?: number;
  log?: (m: string) => void;
};

type Timed = ParseResult & { timings: { rules: number; meaning: number | null; model: number | null } };

const within = <T>(p: Promise<T>, ms: number): Promise<T | "late"> => Promise.race([p, new Promise<"late">((r) => setTimeout(() => r("late"), ms).unref?.())]);

export function searchRpc(deps: SearchRpcDeps): Map<string, RpcOverride> {
  const { pg } = deps;
  const parsed = new ParseCache<Timed>(500);
  const vocabs = new Map<string, { at: number; vocab: DynamicVocab; version: string }>();
  const pageVectors = new Map<string, Int8Array>();
  // The word lists are built on first use (about 20-70 ms): build them soon after start, not on the first search.
  setTimeout(() => void parseQuery("warm up", { page: "find" }), 3_000).unref?.();
  let companies: { ws: string; key: string; ids: string[]; data: Int8Array } | null = null;

  const member = async (caller: RpcCaller, ws: string) => {
    if (!UUID.test(ws)) throw new RestError(400, "22023", "Choose a workspace.");
    const ok = await pg.as("authenticated", caller.claims, async (tx) => (await tx.query<{ ok: boolean }>("select public.is_workspace_member($1::uuid) as ok", [ws])).rows[0]?.ok);
    if (!ok) throw new RestError(404, "P0002", "Workspace not found.");
  };

  /** The workspace's topics (its own and the built-in ones), kept a minute. */
  const vocabFor = async (caller: RpcCaller, ws: string) => {
    const was = vocabs.get(ws);
    if (was && Date.now() - was.at < 60_000) return was;
    const topics = await pg.as("authenticated", caller.claims, async (tx) =>
      (await tx.query<{ id: string; name: string }>("select id, name from public.intent_topics where (workspace_id = $1 or workspace_id is null) and archived_at is null order by name limit 500", [ws])).rows,
    );
    const v = { at: Date.now(), vocab: { topics }, version: topics.map((t) => t.id).join(",").length.toString(36) + topics.length };
    vocabs.set(ws, v);
    return v;
  };

  const parse: RpcOverride = async (a, caller) => {
    const ws = String(a.ws ?? "");
    const page = a.page;
    const q = String(a.q ?? "").slice(0, 300);
    if (!isPageId(page)) throw new RestError(400, "22023", "Unknown page.");
    await member(caller, ws);
    const { vocab, version } = await vocabFor(caller, ws);
    const key = `${ws}\u0000${cacheKey(page, q, version)}`;
    const hit = parsed.get(key);
    if (hit) return hit;
    const t0 = performance.now();
    // "near Chicago": the place list loads the first time such words come (directory-fields/places.ts).
    if (needsPlaces(q)) await loadPlaces().catch(() => {});
    let r: ParseResult = parseQuery(q, { page, vocab });
    const rules = performance.now() - t0;
    let meaning: number | null = null;
    if (deps.values && r.meaning.length) {
      const t = performance.now();
      try {
        const m = await within(addMeaning(r, deps.values.nearest), deps.meaningMs ?? 1_500);
        if (m !== "late") r = m;
      } catch (e) {
        deps.log?.(`meaning failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      meaning = performance.now() - t;
    }
    let model: number | null = null;
    // Qwen only for leftover words no question covers yet.
    const asked = new Set(r.ambiguities.flatMap((x) => x.text.toLowerCase().split(/\s+/)));
    const leftover = r.keywords.split(/\s+/).filter((w) => w && !asked.has(w.toLowerCase())).join(" ");
    const ask = deps.generate && leftover ? modelAsk(page, leftover, vocab) : null;
    let pending: Promise<unknown> | null = null;
    if (ask && deps.generate) {
      const t = performance.now();
      pending = deps.generate(ask.prompt, ask.schema, { system: ask.system, maxTokens: ask.maxTokens }).catch(() => null);
      const answer = await within(pending, deps.modelMs ?? 2_500);
      if (answer !== "late" && answer) {
        const asks = readModelAnswer(r, answer, vocab);
        if (asks.length) r = { ...r, ambiguities: [...r.ambiguities, ...asks], by: [...new Set([...r.by, "model" as const])] };
        pending = null;
      }
      model = performance.now() - t;
    }
    const out: Timed = { ...r, ms: Math.round(performance.now() - t0), timings: { rules: Math.round(rules * 100) / 100, meaning: meaning === null ? null : Math.round(meaning), model: model === null ? null : Math.round(model) } };
    parsed.set(key, out);
    // A late answer still lands in the cache, so the next identical search has it.
    if (pending)
      void pending.then((answer) => {
        const asks = answer ? readModelAnswer(r, answer, vocab) : [];
        if (asks.length) parsed.set(key, { ...out, ambiguities: [...out.ambiguities, ...asks], by: [...new Set([...out.by, "model" as const])] });
      });
    return out;
  };

  /** One query's e5 vector (int8), or null without the model. */
  const queryVector = async (q: string): Promise<Int8Array | null> => {
    const v = await deps.embed?.([`query: ${q}`]);
    return v?.[0] ? quantize(v[0]) : null;
  };
  const cos = (a: Int8Array, b: Int8Array, bo: number) => {
    let s = 0;
    for (let i = 0; i < TOPIC_DIMS; i++) s += a[i]! * b[bo + i]!;
    return s / (127 * 127);
  };

  const palette: RpcOverride = async (a, caller) => {
    const ws = String(a.ws ?? "");
    const q = String(a.q ?? "").trim().slice(0, 100);
    await member(caller, ws);
    const t0 = performance.now();
    const items: PaletteItem[] = [];
    if (q.length < 2) return { items, ms: 0 };
    const pages = (Array.isArray(a.pages) ? a.pages : []).slice(0, 300).map((p) => p as { id?: unknown; label?: unknown; kind?: unknown; hint?: unknown });
    const jobs: Promise<void>[] = [];
    // People in the Directory by name (keyword; the Directory's own index).
    if (deps.directorySearch)
      jobs.push(
        (async () => {
          const r = (await deps.directorySearch!({ ws, keywords: q, limit: 5, facets: [], sort: { field: "relevance", dir: "desc" } }, caller).catch(() => null)) as { people?: { id: number; full_name: string | null; job_title: string | null; company?: { name: string | null } | null }[] } | null;
          (r?.people ?? []).forEach((p, i) => items.push({ kind: "directory", id: String(p.id), title: p.full_name ?? "Someone", subtitle: [p.job_title, p.company?.name].filter(Boolean).join(" · ") || null, rank: i, source: "keyword" }));
        })(),
      );
    const vec = await queryVector(q).catch(() => null);
    if (vec) {
      // Companies by what their websites say (the topic groups' vectors).
      jobs.push(
        (async () => {
          await pg.as("service_role", caller.claims, async (tx) => {
            const head = (await tx.query<{ n: number; newest: string | null }>("select count(*)::integer as n, max(embedded_at)::text as newest from public.company_embeddings where workspace_id = $1", [ws])).rows[0]!;
            const key = `${head.n}|${head.newest}`;
            if (!companies || companies.ws !== ws || companies.key !== key) {
              const rows = (await tx.query<{ company_id: string; vector: unknown }>("select company_id, vector from public.company_embeddings where workspace_id = $1", [ws])).rows;
              const data = new Int8Array(rows.length * TOPIC_DIMS);
              const ids: string[] = [];
              for (const r of rows) {
                const v = fromBytea(r.vector);
                if (!v || v.length !== TOPIC_DIMS) continue;
                data.set(v, ids.length * TOPIC_DIMS);
                ids.push(r.company_id);
              }
              companies = { ws, key, ids, data };
            }
            const c = companies;
            const top: { id: string; score: number }[] = [];
            for (let i = 0; i < c.ids.length; i++) {
              const s = cos(vec, c.data, i * TOPIC_DIMS);
              if (s < 0.8) continue;
              top.push({ id: c.ids[i]!, score: s });
            }
            top.sort((x, y) => y.score - x.score);
            const best = top.slice(0, 5);
            if (!best.length) return;
            const names = (await tx.query<{ id: string; name: string; domain: string | null }>("select id, name, domain from public.companies where workspace_id = $1 and id = any($2::uuid[])", [ws, best.map((b) => b.id)])).rows;
            const byId = new Map(names.map((n) => [n.id, n]));
            for (const b of best) {
              const n = byId.get(b.id);
              if (n) items.push({ kind: "company", id: n.id, title: n.name, subtitle: n.domain, score: b.score, source: "meaning" });
            }
          });
        })(),
      );
      // Pages and settings by meaning (their names, embedded once).
      if (pages.length && deps.embed)
        jobs.push(
          (async () => {
            const missing = pages.filter((p) => !pageVectors.has(String(p.label)));
            if (missing.length) {
              const vs = await deps.embed!(missing.map((p) => `query: ${String(p.label)} ${String(p.hint ?? "")}`.trim()));
              vs?.forEach((v, i) => pageVectors.set(String(missing[i]!.label), quantize(v)));
            }
            for (const p of pages) {
              const v = pageVectors.get(String(p.label));
              const s = v ? cos(vec, v, 0) : 0;
              if (s >= 0.85) items.push({ kind: String(p.kind ?? "page"), id: String(p.id), title: String(p.label), score: s, source: "meaning" });
            }
          })(),
        );
    }
    // Signals and tenders by meaning: the nearest texts, then this workspace's records with them.
    if (deps.values)
      jobs.push(
        (async () => {
          const [sig, ten] = await Promise.all([deps.values!.nearest("signal", [q], { k: 20, floor: 0.86 }), deps.values!.nearest("tender", [q], { k: 20, floor: 0.86 })]);
          const score = new Map([...(sig[0] ?? []), ...(ten[0] ?? [])].map((h) => [h.value, h.score]));
          await pg.as("authenticated", caller.claims, async (tx) => {
            if (sig[0]?.length) {
              const rows = (await tx.query<{ id: string; title: string; company: string | null }>("select s.id, s.title, c.name as company from public.company_signals s left join public.companies c on c.id = s.company_id where s.workspace_id = $1 and s.title = any($2::text[]) order by s.detected_at desc limit 5", [ws, sig[0].map((h) => h.value)])).rows;
              for (const r of rows) items.push({ kind: "signal", id: r.id, title: r.title, subtitle: r.company, score: score.get(r.title) ?? 0.86, source: "meaning" });
            }
            if (ten[0]?.length) {
              const rows = (await tx.query<{ id: string; title: string; buyer: string | null }>("select t.id, t.title, t.buyer from public.tender_matches x join public.tenders t on t.id = x.tender_id where x.workspace_id = $1 and t.title = any($2::text[]) limit 5", [ws, ten[0].map((h) => h.value)])).rows;
              for (const r of rows) items.push({ kind: "tender", id: r.id, title: r.title, subtitle: r.buyer, score: score.get(r.title) ?? 0.86, source: "meaning" });
            }
          });
        })().catch(() => {}),
      );
    await Promise.all(jobs.map((j) => j.catch((e: unknown) => deps.log?.(`palette: ${e instanceof Error ? e.message : String(e)}`))));
    return { items, ms: Math.round(performance.now() - t0) };
  };

  return new Map([
    ["climbos_smart_parse", parse],
    ["climbos_smart_palette", palette],
  ]);
}
