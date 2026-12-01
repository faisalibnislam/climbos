// Companies grouped by topic, and look-alikes (docs/mac-architecture-plan.md
// stage 2c item 12), on the Mac that runs the background jobs:
//
//   1. embed: companies whose text changed (category, registry industry,
//      summary, the site's own words) get an e5 vector, a page at a time,
//      kept as int8 in company_embeddings; companies left with too little
//      text lose theirs.
//   2. group: a full rebuild (first time, weekly, after 20% growth, or Regroup
//      now) centres the vectors per language, finds each company's nearest
//      neighbours (the shell's models.knn), joins them by average linkage,
//      names each group by its terms (and Qwen when on), links it to an intent
//      industry, and keeps group ids that barely changed. Between rebuilds,
//      new companies join the nearest group within its radius.
//   3. look-alikes: with "Similar to your customers" on and 2+ example
//      customers (chosen, or won deals), every company's closest customer is
//      stored and fit scores are refreshed where the points changed.
//
// It runs hourly (topic_refresh, cron) and when someone presses Regroup now
// (topic_rebuild). Without the Mac's model (the Fly worker, or e5 not
// installed) it does nothing and says why in topic_state.note. No Node-only
// APIs here: this runs in the engine's job runner in both runtimes.

import { scoreStoredCompany, type StoredCompany } from "@climbos/leads";
import { topicPassage } from "@climbos/leads/intel";
import {
  centreBy,
  centreMeans,
  centroidOf,
  clusterVectors,
  companyTopicText,
  describeGroups,
  fromBytea,
  keepGroupIds,
  knnExact,
  labelFromTerms,
  linkGroupToTopic,
  lookalikePoints,
  lookalikes,
  minClusterSizeFor,
  nearestGroup,
  quantize,
  readLookalike,
  TermCounter,
  textLanguage,
  TOPIC_DEFAULTS,
  TOPIC_DIMS,
  topicQuery,
  topicTextHash,
  topicTokens,
  type CentreMeans,
  type Knn,
} from "@climbos/leads/topics";
import type { Database, Queryable } from "../db";
import { NO_PROGRESS, runRequest, stopping, type JobContext, type Progress } from "./context";
import { loadTopics } from "./intel";
import { LOOKALIKE_SQL, loadProfile } from "./rescore";
import { COMPANY_PROFILE_SQL } from "../business-profile";

export type TopicsDeps = {
  db: Database;
  /** e5 vectors (texts carry e5's "query: "/"passage: " prefixes); null when the step is off, paused or the model isn't there. */
  embed?: (texts: string[]) => Promise<number[][] | null>;
  /** The shell's exact neighbour search (models.knn); without it the TypeScript one runs, up to TS_KNN_MAX companies. */
  knn?: (data: Int8Array, dims: number, k: number) => Promise<Knn>;
  /** Qwen's checked name for a group (switch "topic_labels"); null when off or there's no language model. */
  label?: (terms: string[], examples: string[]) => Promise<string | null>;
  now?: () => Date;
};

const PAGE = 1000;
const EMBED_BATCH = 64;
/** Without the shell's search, workspaces up to this size are grouped in TypeScript (about a second). */
export const TS_KNN_MAX = 3000;
/** Qwen names at most this many groups a run (about a second each). */
const LABELS_PER_RUN = 40;
const RESCORE_PAGE = 250;
const WRITE_CHUNK = 1000;

type CompanyText = { id: string; name: string; category: string | null; industry: string | null; summary: string | null; site_text: string | null };

const textOf = (c: CompanyText) => companyTopicText({ category: c.category, industry: c.industry, summary: c.summary, siteText: c.site_text });

const hex = (v: Int8Array) => Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), (b) => b.toString(16).padStart(2, "0")).join("");

async function companyPage(q: Queryable, ws: string, after: string | null, limit = PAGE) {
  return (
    await q.query<CompanyText & { text_hash: string | null }>(
      `select c.id, c.name, c.category, c.facts -> 'industry' ->> 'value' as industry,
         -- feat/ai-profiles: the profile's summary and what they sell (from their own site, cited) read better than the site text alone.
         coalesce(c.profile #>> '{fields,summary,items,0,value}', c.enrichment -> 'summary' ->> 'value') as summary,
         nullif(concat_ws('. ', (select string_agg(x ->> 'value', ', ') from jsonb_array_elements(case when jsonb_typeof(c.profile #> '{fields,sells,items}') = 'array' then c.profile #> '{fields,sells,items}' end) x),
           c.enrichment -> 'site_text' ->> 'value'), '') as site_text, e.text_hash
       from public.companies c left join public.company_embeddings e on e.company_id = c.id
       where c.workspace_id = $1 and ($2::uuid is null or c.id > $2::uuid)
       order by c.id limit $3`,
      [ws, after, limit],
    )
  ).rows;
}

async function setNote(db: Database, ws: string, note: string | null) {
  await db.asService((q) =>
    q.query(
      `insert into public.topic_state (workspace_id, note, updated_at) values ($1, $2, now())
       on conflict (workspace_id) do update set note = excluded.note, updated_at = now()`,
      [ws, note],
    ),
  );
}

export type EmbedResult = { embedded: number; removed: number; checked: number; stoppedEarly: string | null };

/** Step 1: embed new and changed companies, a page at a time, until done or out of time. */
export async function embedCompanies(deps: TopicsDeps, ws: string, ctx: JobContext, opts: { deadline: number; progress?: Progress }): Promise<EmbedResult> {
  const out: EmbedResult = { embedded: 0, removed: 0, checked: 0, stoppedEarly: null };
  if (!deps.embed) return { ...out, stoppedEarly: "The local model runs in the climbOS app on a Mac." };
  let after: string | null = null;
  for (;;) {
    if (stopping(ctx)) return { ...out, stoppedEarly: "The app is closing." };
    const page = await deps.db.asService((q) => companyPage(q, ws, after));
    if (!page.length) break;
    after = page[page.length - 1]!.id;
    out.checked += page.length;
    const pending: { id: string; text: string; hash: string }[] = [];
    const gone: string[] = [];
    for (const c of page) {
      const text = textOf(c);
      if (!text) {
        if (c.text_hash) gone.push(c.id);
        continue;
      }
      const hash = topicTextHash(text);
      if (hash !== c.text_hash) pending.push({ id: c.id, text, hash });
    }
    if (gone.length) {
      await deps.db.asService(async (q) => {
        await q.query("delete from public.company_embeddings where workspace_id = $1 and company_id = any($2::uuid[])", [ws, gone]);
        await q.query("delete from public.company_topics where workspace_id = $1 and company_id = any($2::uuid[])", [ws, gone]);
      });
      out.removed += gone.length;
    }
    for (let i = 0; i < pending.length; i += EMBED_BATCH) {
      if (Date.now() > opts.deadline) return { ...out, stoppedEarly: "Out of time for this run; the rest follow in the next." };
      if (stopping(ctx)) return { ...out, stoppedEarly: "The app is closing." };
      const batch = pending.slice(i, i + EMBED_BATCH);
      const vectors = await deps.embed(batch.map((b) => topicQuery(b.text)));
      if (!vectors) return { ...out, stoppedEarly: "The local model is off, not installed, or waiting (battery or memory)." };
      const rows = batch.map((b, j) => ({ id: b.id, h: b.hash, l: textLanguage(b.text), v: hex(quantize(vectors[j]!)) }));
      await deps.db.asService((q) =>
        q.query(
          `insert into public.company_embeddings (company_id, workspace_id, text_hash, lang, vector, embedded_at)
           select x.id, $1, x.h, x.l, decode(x.v, 'hex'), now()
           from jsonb_to_recordset($2::jsonb) as x(id uuid, h text, l text, v text)
           join public.companies c on c.id = x.id and c.workspace_id = $1
           on conflict (company_id) do update set text_hash = excluded.text_hash, lang = excluded.lang, vector = excluded.vector, embedded_at = excluded.embedded_at`,
          [ws, JSON.stringify(rows)],
        ),
      );
      out.embedded += batch.length;
      opts.progress?.report({ stage: "Reading what each company does", detail: `${out.embedded.toLocaleString("en-GB")} companies read by the local model` });
    }
    if (page.length < PAGE) break;
  }
  return out;
}

type Loaded = { ids: string[]; langs: string[]; data: Int8Array };

/** Every vector in the workspace, in company id order. */
async function loadVectors(db: Database, ws: string): Promise<Loaded> {
  const ids: string[] = [];
  const langs: string[] = [];
  const chunks: Int8Array[] = [];
  let after: string | null = null;
  for (;;) {
    const rows = await db.asService(
      async (q) =>
        (
          await q.query<{ company_id: string; lang: string; vector: unknown }>(
            "select company_id, lang, vector from public.company_embeddings where workspace_id = $1 and ($2::uuid is null or company_id > $2::uuid) order by company_id limit 10000",
            [ws, after],
          )
        ).rows,
    );
    for (const r of rows) {
      const v = fromBytea(r.vector);
      if (!v || v.length !== TOPIC_DIMS) continue;
      ids.push(r.company_id);
      langs.push(r.lang);
      chunks.push(v);
    }
    if (rows.length < 10000) break;
    after = rows[rows.length - 1]!.company_id;
  }
  const data = new Int8Array(ids.length * TOPIC_DIMS);
  chunks.forEach((c, i) => data.set(c, i * TOPIC_DIMS));
  return { ids, langs, data };
}

const meansToJson = (m: CentreMeans) => ({ all: Array.from(m.all, (x) => Math.round(x * 1e5) / 1e5), by: Object.fromEntries(Object.entries(m.by).map(([k, v]) => [k, Array.from(v, (x) => Math.round(x * 1e5) / 1e5)])) });
function meansFromJson(v: unknown): CentreMeans | null {
  const o = v as { all?: number[]; by?: Record<string, number[]> } | null;
  if (!o || !Array.isArray(o.all) || o.all.length !== TOPIC_DIMS) return null;
  return { all: Float32Array.from(o.all), by: Object.fromEntries(Object.entries(o.by ?? {}).map(([k, x]) => [k, Float32Array.from(x)])) };
}

type State = { built_at: string | null; built_companies: number; means: unknown; params: Record<string, unknown> | null; lookalike_at: string | null };

async function loadState(db: Database, ws: string): Promise<State | null> {
  return db.asService(async (q) => (await q.query<State>("select built_at, built_companies, means, params, lookalike_at from public.topic_state where workspace_id = $1", [ws])).rows[0] ?? null);
}

/** Step 2: the full grouping. */
export async function rebuildGroups(deps: TopicsDeps, ws: string, ctx: JobContext, progress: Progress = NO_PROGRESS): Promise<{ companies: number; groups: number; grouped: number; ms: Record<string, number> }> {
  const ms: Record<string, number> = {};
  let t = Date.now();
  const lap = (k: string) => ((ms[k] = Date.now() - t), (t = Date.now()));
  progress.report({ stage: "Grouping companies by topic", detail: "loading what each company does" });
  const v = await loadVectors(deps.db, ws);
  const n = v.ids.length;
  lap("load");
  const means = centreMeans(v.data, TOPIC_DIMS, v.langs);
  const centred = centreBy(v.data, TOPIC_DIMS, v.langs, means);
  lap("centre");
  if (n < TOPIC_DEFAULTS.minClusterSize) {
    await writeState(deps.db, ws, { built: n, grouped: 0, clusters: 0, means, note: n ? "Too few companies with enough website text to group yet." : "No company has enough website text to group yet." });
    await deps.db.asService(async (q) => {
      await q.query("delete from public.company_topics where workspace_id = $1", [ws]);
      await q.query("delete from public.topic_clusters where workspace_id = $1", [ws]);
    });
    return { companies: n, groups: 0, grouped: 0, ms };
  }
  if (!deps.knn && n > TS_KNN_MAX) throw new Error("Grouping this many companies needs the climbOS app's own search.");
  progress.report({ stage: "Grouping companies by topic", detail: `finding each of ${n.toLocaleString("en-GB")} companies' nearest neighbours` });
  const knn = deps.knn && n > 200 ? await deps.knn(centred, TOPIC_DIMS, TOPIC_DEFAULTS.k) : knnExact(centred, TOPIC_DIMS, TOPIC_DEFAULTS.k);
  lap("knn");
  if (stopping(ctx)) throw new Error("The app is closing.");
  progress.report({ stage: "Grouping companies by topic", detail: "joining similar companies" });
  const { labels, clusters } = clusterVectors(centred, TOPIC_DIMS, knn, { minClusterSize: minClusterSizeFor(n) });
  const { groups, fit } = describeGroups(centred, TOPIC_DIMS, labels, clusters);
  lap("cluster");

  // Names: the words each group's companies share, counted a page of companies at a time.
  progress.report({ stage: "Naming the groups", detail: `${groups.length} groups` });
  const row = new Map(v.ids.map((id, i) => [id, i]));
  const counter = new TermCounter(groups.length);
  const typicalIds = new Set(groups.flatMap((g) => g.typical.slice(0, 5).map((r) => v.ids[r]!)));
  const typicalText = new Map<string, { name: string; text: string }>();
  let after: string | null = null;
  for (;;) {
    const page = await deps.db.asService((q) => companyPage(q, ws, after));
    for (const c of page) {
      const i = row.get(c.id);
      if (i === undefined) continue;
      const text = textOf(c) ?? "";
      if (labels[i]! >= 0) counter.add(labels[i]!, topicTokens(text));
      if (typicalIds.has(c.id)) typicalText.set(c.id, { name: c.name, text });
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1]!.id;
  }
  const terms = counter.terms();
  lap("terms");

  // Links to intent industries: rules on the terms, then e5 on each group's raw (uncentred) centroid.
  const topics = await deps.db.asService((q) => loadTopics(q, ws));
  const industries = topics.filter((x) => x.kind === "industry");
  const topicVecs = deps.embed && industries.length ? await deps.embed(industries.map(topicPassage)) : null;
  const topicVectors = topicVecs ? industries.map((x, i) => ({ id: x.id, vector: topicVecs[i]! })) : [];

  // Keep ids (and Qwen's names) of groups that barely changed.
  const old = await deps.db.asService(async (q) => {
    const members = (await q.query<{ cluster_id: string; company_id: string }>("select cluster_id, company_id from public.company_topics where workspace_id = $1 and cluster_id is not null", [ws])).rows;
    const named = (await q.query<{ id: string; label: string; label_source: string; terms: string[] }>("select id, label, label_source, terms from public.topic_clusters where workspace_id = $1", [ws])).rows;
    const by = new Map<string, Set<string>>();
    for (const m of members) (by.get(m.cluster_id) ?? by.set(m.cluster_id, new Set()).get(m.cluster_id)!).add(m.company_id);
    return { groups: [...by].map(([id, s]) => ({ id, members: s })), named: new Map(named.map((x) => [x.id, x])) };
  });
  const kept = keepGroupIds(old.groups, groups.map((g) => g.members.map((r) => v.ids[r]!)));
  let asked = 0;
  type ClusterRow = { id: string; label: string; src: "terms" | "qwen"; terms: string[]; size: number; examples: { id: string; name: string }[]; c: string; radius: number; topic: string | null; link: string | null };
  const rows: ClusterRow[] = [];
  for (let g = 0; g < groups.length; g++) {
    const grp = groups[g]!;
    const id = kept[g] ?? crypto.randomUUID();
    const t3 = terms[g]!;
    let label = labelFromTerms(t3);
    let source: "terms" | "qwen" = "terms";
    const before = kept[g] ? old.named.get(kept[g]!) : undefined;
    const sameTerms = before && before.terms.slice(0, 3).join("|") === t3.slice(0, 3).join("|");
    if (before?.label_source === "qwen" && sameTerms) (label = before.label), (source = "qwen");
    else if (deps.label && asked < LABELS_PER_RUN && t3.length) {
      asked++;
      const examples = grp.typical.slice(0, 5).map((r) => typicalText.get(v.ids[r]!)?.text ?? "").filter(Boolean);
      const named = await deps.label(t3, examples).catch(() => null);
      if (named) (label = named), (source = "qwen");
    }
    const raw = centroidOf(v.data, TOPIC_DIMS, grp.members);
    const link = linkGroupToTopic(t3, Array.from(raw, (x) => x / 127), topics, topicVectors);
    rows.push({
      id,
      label: label.slice(0, 80),
      src: source,
      terms: t3.slice(0, 12),
      size: grp.members.length,
      examples: grp.typical.slice(0, 5).map((r) => ({ id: v.ids[r]!, name: typicalText.get(v.ids[r]!)?.name ?? "" })),
      c: hex(grp.centroid),
      radius: grp.radius,
      topic: link?.topicId ?? null,
      link: link?.by ?? null,
    });
  }
  lap("label");

  progress.report({ stage: "Saving the groups", detail: `${groups.length} groups, ${labels.filter((l) => l >= 0).length.toLocaleString("en-GB")} companies` });
  await deps.db.asService(async (q) => {
    await q.query(
      `insert into public.topic_clusters (id, workspace_id, label, label_source, terms, size, examples, centroid, radius, intent_topic_id, topic_link, built_at, updated_at)
       select x.id, $1, x.label, x.src, x.terms, x.size, x.examples, decode(x.c, 'hex'), x.radius, x.topic, x.link, now(), now()
       from jsonb_to_recordset($2::jsonb) as x(id uuid, label text, src text, terms text[], size integer, examples jsonb, c text, radius real, topic uuid, link text)
       on conflict (id) do update set label = excluded.label, label_source = excluded.label_source, terms = excluded.terms, size = excluded.size,
         examples = excluded.examples, centroid = excluded.centroid, radius = excluded.radius, intent_topic_id = excluded.intent_topic_id,
         topic_link = excluded.topic_link, built_at = now(), updated_at = now()`,
      [ws, JSON.stringify(rows)],
    );
    await q.query("delete from public.topic_clusters where workspace_id = $1 and not (id = any($2::uuid[]))", [ws, rows.map((r) => r.id)]);
    await q.query("delete from public.company_topics t where t.workspace_id = $1 and not exists (select 1 from public.company_embeddings e where e.company_id = t.company_id)", [ws]);
  });
  // Each company's group, in chunks; rows that didn't change aren't rewritten (fewer changes to sync).
  for (let i = 0; i < n; i += WRITE_CHUNK) {
    const chunk: { id: string; g: string | null; f: number | null }[] = [];
    for (let r = i; r < Math.min(n, i + WRITE_CHUNK); r++) chunk.push({ id: v.ids[r]!, g: labels[r]! >= 0 ? rows[labels[r]!]!.id : null, f: labels[r]! >= 0 ? Math.round(fit[r]! * 1000) / 1000 : null });
    await deps.db.asService((q) =>
      q.query(
        `insert into public.company_topics (company_id, workspace_id, cluster_id, fit, assigned, updated_at)
         select x.id, $1, x.g, x.f, 'rebuild', now() from jsonb_to_recordset($2::jsonb) as x(id uuid, g uuid, f real)
         join public.companies c on c.id = x.id and c.workspace_id = $1
         on conflict (company_id) do update set cluster_id = excluded.cluster_id, fit = excluded.fit, assigned = 'rebuild', updated_at = now()
         where company_topics.cluster_id is distinct from excluded.cluster_id or company_topics.assigned <> 'rebuild'
           or abs(coalesce(company_topics.fit, 0) - coalesce(excluded.fit, 0)) > 0.02`,
        [ws, JSON.stringify(chunk)],
      ),
    );
  }
  const grouped = labels.filter((l) => l >= 0).length;
  await writeState(deps.db, ws, { built: n, grouped, clusters: groups.length, means, note: null, params: { method: TOPIC_DEFAULTS.method, threshold: TOPIC_DEFAULTS.threshold, minClusterSize: minClusterSizeFor(n), k: TOPIC_DEFAULTS.k, ms } });
  lap("save");
  return { companies: n, groups: groups.length, grouped, ms };
}

async function writeState(db: Database, ws: string, s: { built: number; grouped: number; clusters: number; means: CentreMeans; note: string | null; params?: Record<string, unknown> }) {
  await db.asService((q) =>
    q.query(
      `insert into public.topic_state (workspace_id, built_at, built_companies, grouped, clusters, means, params, note, updated_at)
       values ($1, now(), $2, $3, $4, $5::jsonb, coalesce($6::jsonb, '{}'), $7, now())
       on conflict (workspace_id) do update set built_at = now(), built_companies = excluded.built_companies, grouped = excluded.grouped,
         clusters = excluded.clusters, means = excluded.means, params = topic_state.params || excluded.params, note = excluded.note, updated_at = now()`,
      [ws, s.built, s.grouped, s.clusters, JSON.stringify(meansToJson(s.means)), s.params ? JSON.stringify(s.params) : null, s.note],
    ),
  );
}

/** Between rebuilds: companies with new vectors join the nearest group within its radius (or none). */
export async function assignNew(deps: TopicsDeps, ws: string, means: CentreMeans): Promise<number> {
  const clusters = await deps.db.asService(
    async (q) => (await q.query<{ id: string; centroid: unknown; radius: number | null }>("select id, centroid, radius from public.topic_clusters where workspace_id = $1 and centroid is not null", [ws])).rows,
  );
  const groups = clusters.map((c) => ({ id: c.id, centroid: fromBytea(c.centroid)!, radius: c.radius ?? 1 })).filter((g) => g.centroid?.length === TOPIC_DIMS);
  let assigned = 0;
  for (;;) {
    const rows = await deps.db.asService(
      async (q) =>
        (
          await q.query<{ company_id: string; lang: string; vector: unknown }>(
            // Vectors newer than both the company's placement and the last full grouping (which placed everything before it).
            `select e.company_id, e.lang, e.vector from public.company_embeddings e
             left join public.company_topics t on t.company_id = e.company_id
             left join public.topic_state s on s.workspace_id = e.workspace_id
             where e.workspace_id = $1 and (t.company_id is null or t.updated_at < e.embedded_at)
               and (s.built_at is null or e.embedded_at > s.built_at or t.company_id is null)
             order by e.company_id limit 2000`,
            [ws],
          )
        ).rows,
    );
    if (!rows.length) break;
    const out = rows.map((r) => {
      const raw = fromBytea(r.vector);
      const c = raw && raw.length === TOPIC_DIMS ? centreBy(raw, TOPIC_DIMS, [r.lang], means) : null;
      const near = c ? nearestGroup(c, groups) : null;
      return { id: r.company_id, g: near ? groups[near.group]!.id : null, f: near ? Math.round(near.score * 1000) / 1000 : null };
    });
    await deps.db.asService((q) =>
      q.query(
        `insert into public.company_topics (company_id, workspace_id, cluster_id, fit, assigned, updated_at)
         select x.id, $1, x.g, x.f, 'nearest', now() from jsonb_to_recordset($2::jsonb) as x(id uuid, g uuid, f real)
         join public.companies c on c.id = x.id and c.workspace_id = $1
         on conflict (company_id) do update set cluster_id = excluded.cluster_id, fit = excluded.fit, assigned = 'nearest', updated_at = now()`,
        [ws, JSON.stringify(out)],
      ),
    );
    assigned += out.length;
    if (rows.length < 2000) break;
  }
  if (assigned) {
    await deps.db.asService((q) =>
      q.query("update public.topic_clusters k set size = (select count(*) from public.company_topics t where t.cluster_id = k.id), updated_at = now() where k.workspace_id = $1", [ws]),
    );
  }
  return assigned;
}

/** Step 3: every company's closest example customer, and fit scores where the look-alike points changed. */
export async function refreshLookalikes(deps: TopicsDeps, ws: string, opts: { force?: boolean } = {}): Promise<{ scored: number; rescored: number; note: string | null }> {
  const setup = await deps.db.asService(async (q) => {
    const on = (await q.query<{ on: boolean }>("select lookalike_on as on from public.lead_settings where workspace_id = $1", [ws])).rows[0]?.on ?? false;
    const seeds = (await q.query<{ s: string[] }>("select public.lookalike_seeds($1) as s", [ws])).rows[0]?.s ?? [];
    const st = (await q.query<{ means: unknown; params: Record<string, unknown> | null; lookalike_at: string | null; built_at: string | null; newest: string | null; set: number }>(
      `select s.means, s.params, s.lookalike_at, s.built_at, (select max(embedded_at) from public.company_embeddings where workspace_id = $1) as newest,
         (select count(*)::integer from public.company_topics where workspace_id = $1 and lookalike is not null) as set
       from public.topic_state s where s.workspace_id = $1`,
      [ws],
    )).rows[0];
    return { on, seeds: [...seeds].sort(), st };
  });
  const key = setup.seeds.join(",");
  const st = setup.st;
  const clear = async (note: string | null) => {
    if (!st?.set && !opts.force) return { scored: 0, rescored: 0, note };
    const ids = await deps.db.asService(async (q) => (await q.query<{ company_id: string }>("update public.company_topics set lookalike = null, lookalike_nearest = null, updated_at = now() where workspace_id = $1 and lookalike is not null returning company_id", [ws])).rows.map((r) => r.company_id));
    await deps.db.asService((q) => q.query("update public.topic_state set lookalike_at = null, params = params - 'lookalikeKey' - 'lookalikeSeeds' where workspace_id = $1", [ws]));
    return { scored: 0, rescored: ids.length ? await rescoreIds(deps.db, ws, ids) : 0, note };
  };
  if (!setup.on) return clear(null);
  if (setup.seeds.length < 2) return clear("Choose at least two example customers (or win two deals) for look-alikes.");
  const means = meansFromJson(st?.means);
  if (!means) return { scored: 0, rescored: 0, note: "Companies aren't grouped yet." };
  const fresh = st?.params?.lookalikeKey === key && st?.lookalike_at && (!st.newest || st.newest <= st.lookalike_at) && (!st.built_at || st.built_at <= st.lookalike_at);
  if (fresh && !opts.force) return { scored: 0, rescored: 0, note: null };
  const v = await loadVectors(deps.db, ws);
  const centred = centreBy(v.data, TOPIC_DIMS, v.langs, means);
  const scores = lookalikes({ ids: v.ids, data: centred, dims: TOPIC_DIMS }, setup.seeds);
  const before = await deps.db.asService(async (q) => new Map((await q.query<{ company_id: string; lookalike: number | null }>("select company_id, lookalike from public.company_topics where workspace_id = $1", [ws])).rows.map((r) => [r.company_id, r.lookalike])));
  const changed: string[] = [];
  const rows: { id: string; s: number; n: string }[] = [];
  for (const [id, l] of scores) {
    const old = before.get(id) ?? null;
    if (old === null || Math.abs(old - l.score) > 0.005 || st?.params?.lookalikeKey !== key) rows.push({ id, s: l.score, n: l.nearest });
    if (old === null || lookalikePoints(old) !== lookalikePoints(l.score) || st?.params?.lookalikeKey !== key) changed.push(id);
  }
  for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
    await deps.db.asService((q) =>
      q.query(
        `insert into public.company_topics (company_id, workspace_id, lookalike, lookalike_nearest, updated_at)
         select x.id, $1, x.s, x.n, now() from jsonb_to_recordset($2::jsonb) as x(id uuid, s real, n uuid)
         join public.companies c on c.id = x.id and c.workspace_id = $1
         on conflict (company_id) do update set lookalike = excluded.lookalike, lookalike_nearest = excluded.lookalike_nearest`,
        [ws, JSON.stringify(rows.slice(i, i + WRITE_CHUNK))],
      ),
    );
  }
  await deps.db.asService((q) =>
    q.query("update public.topic_state set lookalike_at = now(), params = params || $2::jsonb where workspace_id = $1", [ws, JSON.stringify({ lookalikeKey: key, lookalikeSeeds: setup.seeds.length })]),
  );
  // Companies with no vector gain the "too little text" reason the first time.
  const noText = st?.lookalike_at
    ? []
    : await deps.db.asService(async (q) => (await q.query<{ id: string }>("select c.id from public.companies c where c.workspace_id = $1 and not exists (select 1 from public.company_embeddings e where e.company_id = c.id)", [ws])).rows.map((r) => r.id));
  return { scored: scores.size, rescored: await rescoreIds(deps.db, ws, [...changed, ...noText]), note: null };
}

/** Fit scores for these companies, from what's stored (as rescore_companies does), with the look-alike. */
export async function rescoreIds(db: Database, ws: string, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  let updated = 0;
  const profile = await db.asService((q) => loadProfile(q, ws));
  // Small pages: the engine's database never gives back memory it grew to for one big statement.
  for (let i = 0; i < ids.length; i += RESCORE_PAGE) {
    updated += await db.asService(async (q) => {
      const { rows } = await q.query<StoredCompany & { id: string; lookalike_row: unknown }>(
        `select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, ${COMPANY_PROFILE_SQL},
           coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status)) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
           ${LOOKALIKE_SQL}
         from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])`,
        [ws, ids.slice(i, i + RESCORE_PAGE)],
      );
      const scores = rows.map((c) => ({ id: c.id, ...scoreStoredCompany({ ...c, lookalike: readLookalike(c.lookalike_row) }, profile) }));
      return Number((await q.query<{ n: number }>("select public.apply_fit_scores($1, $2::jsonb) as n", [ws, JSON.stringify(scores)])).rows[0]?.n ?? 0);
    });
  }
  return updated;
}

export type TopicRefresh = EmbedResult & { rebuilt: boolean; groups?: number; grouped?: number; assigned: number; lookalikes: number; rescored: number; note: string | null; ms?: Record<string, number> };

/** The three steps for one workspace. */
export async function refreshTopics(deps: TopicsDeps, ws: string, ctx: JobContext, opts: { force?: boolean; progress?: Progress; budgetMs?: number } = {}): Promise<TopicRefresh> {
  const progress = opts.progress ?? NO_PROGRESS;
  const now = () => (deps.now?.() ?? new Date()).getTime();
  const embedded = await embedCompanies(deps, ws, ctx, { deadline: Date.now() + (opts.budgetMs ?? 10 * 60_000), progress });
  const st = await loadState(deps.db, ws);
  const count = await deps.db.asService(async (q) => Number((await q.query<{ n: number }>("select count(*)::integer as n from public.company_embeddings where workspace_id = $1", [ws])).rows[0]?.n ?? 0));
  const stale = !st?.built_at || now() - new Date(st.built_at).getTime() > TOPIC_DEFAULTS.rebuildDays * 86_400_000 || count > (st.built_companies || 0) * (1 + TOPIC_DEFAULTS.rebuildGrowth);
  // A first grouping waits until embedding has caught up (unless asked for), so it isn't redone a run later.
  const caughtUp = !embedded.stoppedEarly;
  let rebuilt = false;
  let groups: number | undefined;
  let grouped: number | undefined;
  let ms: Record<string, number> | undefined;
  let assigned = 0;
  if (count && (opts.force || (stale && (caughtUp || st?.built_at)))) {
    const r = await rebuildGroups(deps, ws, ctx, progress);
    rebuilt = true;
    groups = r.groups;
    grouped = r.grouped;
    ms = r.ms;
  } else if (st?.built_at) {
    const means = meansFromJson(st.means);
    if (means) assigned = await assignNew(deps, ws, means);
  }
  progress.report({ stage: "Comparing with your customers", detail: "look-alikes for the fit score" });
  const look = await refreshLookalikes(deps, ws);
  const note = embedded.stoppedEarly && !embedded.embedded && !count ? embedded.stoppedEarly : look.note;
  if (!rebuilt) await setNote(deps.db, ws, note);
  return { ...embedded, rebuilt, ...(groups !== undefined ? { groups, grouped } : {}), assigned, lookalikes: look.scored, rescored: look.rescored, note, ...(ms ? { ms } : {}) };
}

/** Workspaces with companies (and not suspended). */
async function workspacesWithCompanies(db: Database): Promise<string[]> {
  return db.asService(async (q) => (await q.query<{ id: string }>("select w.id from public.workspaces w where w.suspended_at is null and exists (select 1 from public.companies c where c.workspace_id = w.id)")).rows.map((r) => r.id));
}

/** Cron: every workspace, new and changed companies only; nothing without the Mac's model. */
export function makeTopicRefresh(deps: TopicsDeps) {
  return async (_payload: unknown, ctx: JobContext) => {
    if (!deps.embed) return;
    for (const ws of await workspacesWithCompanies(deps.db)) {
      if (stopping(ctx)) break;
      try {
        const r = await refreshTopics(deps, ws, ctx);
        if (r.embedded || r.rebuilt || r.assigned || r.rescored) ctx.log.info("topic refresh", { workspace_id: ws, ...r, ms: undefined });
      } catch (e) {
        ctx.log.warn("topic refresh failed", { workspace_id: ws, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
        await setNote(deps.db, ws, "The last grouping didn't finish; it tries again within the hour.").catch(() => undefined);
      }
    }
  };
}

/** Regroup now (job request topic_rebuild): everything for one workspace, with progress. */
export function makeTopicRebuild(deps: TopicsDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "topic_rebuild", payload, ctx, async (request, progress) => {
      if (!deps.embed) return { groups: 0, note: "Grouping runs in the climbOS app on a Mac with the local model installed." };
      const r = await refreshTopics(deps, request.workspaceId, ctx, { force: true, progress, budgetMs: 30 * 60_000 });
      return { embedded: r.embedded, groups: r.groups ?? 0, grouped: r.grouped ?? 0, lookalikes: r.lookalikes, note: r.note };
    });
}
