// Topic groups, similar companies and look-alikes on the worker
// (apps/worker/src/tasks/topics.ts) and the engine's similar-companies RPC
// (apps/mac/src/engine/topics-rpc.ts), on a throwaway database. The e5 model
// is replaced by a fake that embeds words (texts sharing words point the same
// way), so groups follow the fixtures' wording. Fixtures are named as fixtures.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeTopicRefresh, refreshTopics, rescoreIds, type TopicsDeps } from "../apps/worker/src/tasks/topics";
import { wrapLocalPg } from "../apps/mac/src/engine/local-supabase/pg-core";
import { topicsRpc } from "../apps/mac/src/engine/topics-rpc";
import { stemOf, topicTokens } from "../packages/leads/src/topics";

let db: PGlite;
let ws: string;
let other: string;
let owner: string;
let outsider: string;
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);

/** A stand-in for e5: each word stem is a fixed random direction; a text is the unit sum of its words. */
function fakeVector(text: string): number[] {
  const v = new Array(384).fill(0);
  for (const w of topicTokens(text.replace(/^query: |^passage: /, ""))) {
    let h = 2166136261;
    for (const ch of stemOf(w)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    for (let d = 0; d < 384; d++) {
      h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
      v[d] += (h / 2 ** 32 - 0.5) * 2;
    }
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
let embedCalls = 0;
let embedded = 0;
const deps = (extra: Partial<TopicsDeps> = {}): TopicsDeps => ({
  db: workerDb(),
  embed: async (texts) => {
    embedCalls++;
    embedded += texts.length;
    return texts.map(fakeVector);
  },
  ...extra,
});

const THEMES = {
  dental: ["Fixture family dental practice offering dental implants, teeth whitening and hygiene appointments for patients", "Fixture dentist clinic with dental implants, orthodontics and emergency dental appointments for patients", "Fixture dental surgery for patients: hygiene, teeth whitening, implants and orthodontics appointments"],
  law: ["Fixture law firm of solicitors advising on conveyancing, employment law and litigation for clients", "Fixture solicitors and law firm: litigation, conveyancing, wills and employment law advice", "Fixture legal practice of solicitors handling litigation, employment law, conveyancing and probate"],
  freight: ["Fixture freight forwarding and logistics: haulage, warehousing, customs clearance and pallet delivery", "Fixture logistics company offering freight haulage, pallet delivery, warehousing and customs brokerage", "Fixture haulage and freight logistics with warehousing, pallet networks and customs clearance"],
};

const ids: Record<string, string[]> = { dental: [], law: [], freight: [] };
let thin: string;

const addCompany = async (name: string, siteText: string | null, workspace = ws) =>
  (
    await svc<{ id: string }>(
      "insert into public.companies (workspace_id, name, enrichment) values ($1, $2, $3::jsonb) returning id",
      [workspace, name, JSON.stringify(siteText ? { site_text: { source: "website", value: siteText } } : {})],
    )
  )[0]!.id;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-topics-owner@example.test");
  outsider = await createUser(db, "fixture-topics-outsider@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Topics', 'fixture-topics') as id")).rows[0]!.id);
  other = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Other', 'fixture-other') as id")).rows[0]!.id);
  for (const [theme, texts] of Object.entries(THEMES)) {
    for (let i = 0; i < 8; i++) ids[theme]!.push(await addCompany(`Fixture ${theme} ${i}`, `${texts[i % 3]} in fixture town ${i}`));
  }
  thin = await addCompany("Fixture Thin Ltd", "Welcome");
}, 120_000);

describe("embedding and grouping", () => {
  it("embeds companies with enough text, groups them by topic and names each group by its words", async () => {
    const r = await refreshTopics(deps(), ws, ctx);
    expect(r.embedded).toBe(24);
    expect(r.rebuilt).toBe(true);
    const vectors = await svc<{ n: number; bytes: number }>("select count(*)::integer as n, min(octet_length(vector)) as bytes from public.company_embeddings where workspace_id = $1", [ws]);
    expect(vectors[0]).toEqual({ n: 24, bytes: 384 });
    expect(await svc("select 1 from public.company_embeddings where company_id = $1", [thin])).toHaveLength(0);
    const groups = await svc<{ id: string; label: string; terms: string[]; size: number; examples: { id: string; name: string }[] }>("select id, label, terms, size, examples from public.topic_clusters where workspace_id = $1 order by size desc", [ws]);
    expect(groups).toHaveLength(3);
    for (const g of groups) {
      expect(g.size).toBe(8);
      expect(g.examples.length).toBeGreaterThan(0);
      expect(g.examples[0]!.name).toMatch(/^Fixture /);
    }
    const byTheme = (theme: string) => groups.find((g) => g.examples.some((e) => ids[theme]!.includes(e.id)))!;
    expect(byTheme("dental").terms.join(" ")).toMatch(/dental|implants|patients/);
    expect(byTheme("law").terms.join(" ")).toMatch(/solicitors|law|litigation|conveyancing/);
    expect(byTheme("freight").terms.join(" ")).toMatch(/freight|haulage|logistics|customs/);
    // Words every group shares ("fixture", "town") don't name a group.
    for (const g of groups) expect(g.terms).not.toContain("town");
    const state = (await svc<{ grouped: number; clusters: number; means: { all: number[] } }>("select grouped, clusters, means from public.topic_state where workspace_id = $1", [ws]))[0]!;
    expect(state.grouped).toBe(24);
    expect(state.means.all).toHaveLength(384);
  });

  it("re-embeds only changed text, and a new company joins the nearest group between rebuilds", async () => {
    embedded = 0;
    const r1 = await refreshTopics(deps(), ws, ctx);
    expect(r1.embedded).toBe(0);
    expect(r1.rebuilt).toBe(false);
    const fresh = await addCompany("Fixture New Dental", "Fixture dental implants and teeth whitening practice for patients, hygiene appointments in fixture town 9");
    const r2 = await refreshTopics(deps(), ws, ctx);
    expect(r2.embedded).toBe(1);
    expect(r2.assigned).toBe(1);
    const placed = (await svc<{ cluster_id: string; assigned: string }>("select cluster_id, assigned from public.company_topics where company_id = $1", [fresh]))[0]!;
    const dentalGroup = (await svc<{ cluster_id: string }>("select cluster_id from public.company_topics where company_id = $1", [ids.dental![0]]))[0]!.cluster_id;
    expect(placed).toEqual({ cluster_id: dentalGroup, assigned: "nearest" });
    expect((await svc<{ size: number }>("select size from public.topic_clusters where id = $1", [dentalGroup]))[0]!.size).toBe(9);
    await svc("update public.companies set enrichment = jsonb_set(enrichment, '{site_text,value}', to_jsonb('Fixture solicitors and law firm for litigation, conveyancing and employment law clients in fixture town 9'::text)) where id = $1", [fresh]);
    const r3 = await refreshTopics(deps(), ws, ctx);
    expect(r3.embedded).toBe(1);
    const lawGroup = (await svc<{ cluster_id: string }>("select cluster_id from public.company_topics where company_id = $1", [ids.law![0]]))[0]!.cluster_id;
    expect((await svc<{ cluster_id: string }>("select cluster_id from public.company_topics where company_id = $1", [fresh]))[0]!.cluster_id).toBe(lawGroup);
  });

  it("keeps group ids across a rebuild when the groups barely change", async () => {
    const before = (await svc<{ id: string }>("select id from public.topic_clusters where workspace_id = $1 order by id", [ws])).map((r) => r.id);
    const r = await refreshTopics(deps(), ws, ctx, { force: true });
    expect(r.rebuilt).toBe(true);
    expect((await svc<{ id: string }>("select id from public.topic_clusters where workspace_id = $1 order by id", [ws])).map((r) => r.id)).toEqual(before);
  });

  it("filters Companies by topic, and by no topic", async () => {
    const group = (await svc<{ cluster_id: string }>("select cluster_id from public.company_topics where company_id = $1", [ids.freight![0]]))[0]!.cluster_id;
    const page = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string; total: number }>("select id, total from public.company_search($1, $2::jsonb)", [ws, JSON.stringify({ topic: group })])).rows);
    expect(page.map((r) => r.id).sort()).toEqual([...ids.freight!].sort());
    const none = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select id from public.company_search($1, $2::jsonb)", [ws, JSON.stringify({ topic: "none" })])).rows);
    expect(none.map((r) => r.id)).toContain(thin);
    expect(none.map((r) => r.id)).not.toContain(ids.dental![0]);
  });

  it("is read by the workspace's members only, and written only by the jobs", async () => {
    const mine = await as(db, { userId: owner }, async (tx) => (await tx.query("select id from public.topic_clusters where workspace_id = $1", [ws])).rows);
    expect(mine.length).toBe(3);
    const theirs = await as(db, { userId: outsider }, async (tx) => (await tx.query("select id from public.topic_clusters where workspace_id = $1", [ws])).rows);
    expect(theirs).toHaveLength(0);
    await expect(as(db, { userId: owner }, (tx) => tx.query("update public.topic_clusters set label = 'x' where workspace_id = $1", [ws]))).rejects.toThrow();
  });

  it("does nothing without the Mac's model", async () => {
    await addCompany("Fixture Waiting", "Fixture freight haulage and logistics warehousing with customs clearance", other);
    await makeTopicRefresh({ db: workerDb() })(null, ctx);
    expect(await svc("select 1 from public.company_embeddings where workspace_id = $1", [other])).toHaveLength(0);
  });
});

describe("similar companies", () => {
  it("ranks the workspace's companies by similarity, for members only", async () => {
    const pg = wrapLocalPg(db);
    const rpc = topicsRpc(pg).get("climbos_similar_companies")!;
    const caller = { role: "authenticated" as const, claims: { sub: owner, role: "authenticated" as const } };
    const hits = (await rpc({ ws, seeds: [ids.dental![0]], lim: 7 }, caller)) as { id: string; score: number; seed: string }[];
    expect(hits).toHaveLength(7);
    expect(hits.every((h) => ids.dental!.includes(h.id) || h.id !== ids.law![0])).toBe(true);
    expect(hits.filter((h) => ids.dental!.includes(h.id)).length).toBeGreaterThanOrEqual(6);
    expect(hits.map((h) => h.id)).not.toContain(ids.dental![0]);
    const stranger = { role: "authenticated" as const, claims: { sub: outsider, role: "authenticated" as const } };
    await expect(rpc({ ws, seeds: [ids.dental![0]] }, stranger)).rejects.toThrow(/Workspace not found/);
    await expect(rpc({ ws, seeds: [] }, caller)).rejects.toThrow(/at least one/);
  });
});

describe("look-alikes in the fit score", () => {
  const reasons = async (id: string) => (await svc<{ score_reasons: { factor: string; points: number; text: string; missing?: boolean }[] }>("select score_reasons from public.companies where id = $1", [id]))[0]!.score_reasons;

  it("scores companies like the example customers, explains it, and leaves it out when off", async () => {
    await as(db, { userId: owner }, async (tx) => {
      await tx.query("select public.save_lookalike_settings($1, true)", [ws]);
      await tx.query("select public.set_lookalike_seed($1, $2, true)", [ws, ids.dental![0]]);
      await tx.query("select public.set_lookalike_seed($1, $2, true)", [ws, ids.dental![1]]);
    });
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.set_lookalike_seed($1, $2, true)", [other, ids.dental![2]]))).rejects.toThrow(/Company not found/);
    const r = await refreshTopics(deps(), ws, ctx);
    expect(r.lookalikes).toBeGreaterThan(20);
    expect(r.rescored).toBeGreaterThan(0);
    const dental = (await reasons(ids.dental![3]!)).find((x) => x.factor === "lookalike")!;
    expect(dental.points).toBeGreaterThan(0);
    expect(dental.text).toMatch(/^Reads like your customer "Fixture dental [01]" \(similarity [0-9.]+ by website text, local model, 2 example customers\)\.$/);
    const law = (await reasons(ids.law![3]!)).find((x) => x.factor === "lookalike")!;
    expect(law.points).toBe(0);
    expect(law.text).toMatch(/^Not much like your example customers/);
    const thinReason = (await reasons(thin)).find((x) => x.factor === "lookalike")!;
    expect(thinReason).toMatchObject({ points: 0, missing: true });
    // Won deals count as example customers too.
    await svc("insert into public.deals (workspace_id, title, stage, company_id) values ($1, 'Fixture won deal', 'won', $2)", [ws, ids.freight![0]]);
    expect(((await svc<{ s: string[] }>("select public.lookalike_seeds($1) as s", [ws]))[0]!.s).length).toBe(3);

    await as(db, { userId: owner }, (tx) => tx.query("select public.save_lookalike_settings($1, false)", [ws]));
    await refreshTopics(deps(), ws, ctx);
    expect((await reasons(ids.dental![3]!)).some((x) => x.factor === "lookalike")).toBe(false);
    expect((await svc("select 1 from public.company_topics where workspace_id = $1 and lookalike is not null", [ws]))).toHaveLength(0);
  });

  it("rescoring without look-alikes worked out leaves the factor out", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("select public.save_lookalike_settings($1, true)", [ws]));
    await rescoreIds(workerDb(), ws, [ids.law![4]!]);
    expect((await reasons(ids.law![4]!)).some((x) => x.factor === "lookalike")).toBe(false);
  });
});
