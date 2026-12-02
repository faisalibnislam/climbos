import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import type { CleanModels } from "@climbos/leads/directory-clean";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { covers, makeLocalDirectoryAiClean, pipelineOf, queueAiClean, upsertValues } from "./ai-clean/job";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpc } from "./rpc";
import { DirectoryStore } from "./store";

// The Directory's AI clean-up end to end on a small directory: distinct values
// collected once, rules then (fake) models, results applied to searches by a
// join, provenance and undo, review decisions, junk rows hidden by default, the
// cache reused by a second import, company names grouped only with evidence,
// and a run stopped mid-way carrying on.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let rpcs: ReturnType<typeof directoryRpc>["rpc"];
let admin: string;
let ws: string;
let tmp: string;

const req = (method: string, path: string, body?: unknown): RestRequest => ({
  method,
  path,
  query: new URLSearchParams(),
  headers: { prefer: "return=representation" },
  body,
  role: "authenticated",
  claims: { sub: admin, email: "owner@example.com" },
});
const rpc = async <T = unknown>(name: string, body: unknown = {}) => {
  const r = await handleRest(pg, () => schema, req("POST", `rpc/${name}`, body), rpcs);
  if (r.status >= 400) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body as T;
};

type Person = { full_name: string; job_title: string; seniority: string; department: string; country: string | null; state: string | null; company: { name: string; industry: string | null } };
type Result = { total: number; people: Person[] };
const search = (body: Record<string, unknown>) => rpc<Result>("climbos_directory_search", { ws, limit: 100, ...body });
const names = (r: Result) => r.people.map((p) => p.full_name).sort();

/** Fake models: bag-of-words vectors (so near texts are near), GLiNER spans of capitalised words as cities, no Qwen. */
function fakeModels() {
  const calls = { embed: 0, entities: 0, llm: 0 };
  const dims = 96;
  const vec = (t: string) => {
    const v = new Array(dims).fill(0.001);
    for (const w of t.toLowerCase().replace(/^(query|passage): /, "").split(/[^a-z]+/).filter(Boolean)) {
      let h = 7;
      for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % dims;
      v[h] += 1;
    }
    const n = Math.hypot(...v);
    return v.map((x) => x / n);
  };
  const m: CleanModels = {
    has: { embed: true, entities: true, llm: false },
    versions: { embed: "e5-small@fake001", entities: "gliner-multi@fake001", llm: null },
    async embed(texts) {
      calls.embed += texts.length;
      return texts.map(vec);
    },
    async extractEntities(text) {
      calls.entities++;
      return [...text.matchAll(/\p{Lu}\p{Ll}{2,}/gu)].slice(0, 1).map((x) => ({ text: x[0], label: "city", score: 0.62, start: x.index!, end: x.index! + x[0].length }));
    },
    async generateJson() {
      calls.llm++;
      return null;
    },
  };
  return { m, calls };
}

const HEAD = "Name,Email,Title,Company,Website,City,State,Country,Industry";
const ROWS_A = [
  HEAD,
  // German, French and Spanish titles the import's English rules leave without a department (people in the US:
  // anyone in the EU, EEA, UK or Switzerland is region-blocked and never searched).
  "Anna Albrecht,anna@alpha-gmbh.com,Vertriebsleiterin,Alpha GmbH,alpha-gmbh.com,Austin,TX,US,Maschinenbau",
  "Bert Brandt,bert@alpha-gmbh.com,Vertriebsleiterin,ALPHA,alpha-gmbh.com,Austin,TX,US,Maschinenbau",
  "Chloé Caron,chloe@bravo-sas.com,Ingénieur commercial,Bravo SAS,bravo-sas.com,Austin,TX,US,Services informatiques",
  "Diego Díaz,diego@charlie-sl.com,Jefe de ventas,Charlie SL,charlie-sl.com,Dallas,TX,US,Construcción",
  // A title with a region; a messy place with a street and a postcode; a place without a country.
  "Eve Evans,eve@delta.com,Head of Sales - North America,Delta Inc,delta.com,\"500 Main St, Springfield, IL 62704\",,,Software",
  "Finn Ford,finn@delta.com,Store Associate,Delta Holdings Ltd.,delta.com,Denver,CO,,Software",
  // Similar names at different domains: never grouped.
  "Gail Grant,gail@echo-one.com,Store Associate,Echo,echo-one.com,Austin,TX,US,Retail",
  "Hank Hill,hank@echo-two.com,Store Associate,Echo Ltd,echo-two.com,Austin,TX,US,Retail",
  // Junk: a team inbox without a name, a test name, garbage.
  ",info@foxtrot.com,,Foxtrot,foxtrot.com,Austin,TX,US,Retail",
  "Demo Account 2,demo2@foxtrot.com,Store Associate,Foxtrot,foxtrot.com,Austin,TX,US,Retail",
  "Xkcdq Zrtpw,xz@foxtrot.com,Store Associate,Foxtrot,foxtrot.com,Austin,TX,US,Retail",
];
const ROWS_B = [
  HEAD,
  "Ida Ivers,ida@golf-ag.com,Vertriebsleiterin,Golf AG,golf-ag.com,Austin,TX,US,Maschinenbau",
  "Jon Jung,jon@golf-ag.com,Store Associate,Golf AG,golf-ag.com,Austin,TX,US,Maschinenbau",
];

async function importRows(name: string, lines: string[]) {
  const f = join(tmp, `${name}.csv`);
  writeFileSync(f, lines.join("\n"));
  const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: f });
  const { job_id } = await rpc<{ job_id: string }>("climbos_directory_import_local", { name, path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, freeBytes: () => 1e12, model });
  await task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } });
  return (await pg.db.query<{ dataset_id: string }>("select dataset_id from public.directory_jobs where id = $1", [job_id])).rows[0]!.dataset_id;
}

const helpers = (signal?: AbortSignal) => ({ job: { attempts: 1, max_attempts: 3 }, abortSignal: signal });
const fake = fakeModels();
const cleanTask = (models = fake.m, more: Record<string, unknown> = {}) => makeLocalDirectoryAiClean({ db: pg.db, model, models: async () => models, progressEveryMs: 10, pauseMs: 5, ...more });
const job = async (id: string) =>
  (await pg.db.query<{ status: string; progress: Record<string, unknown>; result: Record<string, unknown> | null; error: string | null }>("select status, progress, result, error from public.directory_jobs where id = $1", [id])).rows[0]!;
const runClean = async (dataset: string | null, task = cleanTask()) => {
  const id = (await queueAiClean(pg.db, { dataset_id: dataset, mode: "run", dispatch: false }))!;
  await task({ directory_job_id: id }, helpers());
  return job(id);
};
/** Runs the apply jobs the RPCs queued (no job runner here), or one of its own. */
const runApply = async () => {
  await queueAiClean(pg.db, { mode: "apply", dispatch: false });
  const ids = (await pg.db.query<{ id: string }>("select id from public.directory_jobs where kind = 'directory_ai_clean' and status = 'queued' order by created_at")).rows;
  for (const { id } of ids) await cleanTask()({ directory_job_id: id }, helpers());
};
const value = async (field: string, key: string) =>
  (await pg.db.query<Record<string, unknown>>("select * from public.directory_clean_values where field = $1 and value_key = $2", [field, key])).rows[0];

let dsA: string;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-aiclean-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  ws = (await handleRest(pg, () => schema, req("POST", "rpc/create_workspace", { ws_name: "Clean", ws_slug: "clean" }))).body as string;
  rpcs = directoryRpc({ pg, store, model }).rpc;
  dsA = await importRows("Set A", ROWS_A);
}, 120_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("the AI clean-up pass", () => {
  it("before it runs, the import's rules leave the foreign titles without a department", async () => {
    // ("Ingénieur commercial" is sales by the import's own rules.)
    expect(names(await search({ person: { department: ["sales"] } }))).toEqual(["Chloé Caron", "Eve Evans"]);
  });

  it("collects each distinct value once, applies rules then models, and searches see the result", async () => {
    const before = { ...fake.calls };
    const j = await runClean(dsA);
    expect(j.status).toBe("done");
    const f = j.result!.fields as Record<string, { found: number; rules: number; models: number; auto: number }>;
    // Two people share "Vertriebsleiterin": one value, rows counted.
    expect((await value("title", "vertriebsleiterin"))!).toMatchObject({ cleaned_by: "rule", status: "auto", rows_seen: 2, stage: 3, value: "Vertriebsleiterin" });
    // ("Ingénieur commercial" is sales by the import's own rules: not collected.)
    expect(f.title!.found).toBe(4);
    // The model saw only what the rules left ("store associate": the labelled set is embedded once, then one batch).
    expect(fake.calls.embed - before.embed).toBeGreaterThan(0);
    expect((await value("title", "store associate"))!).toMatchObject({ stage: 3, cleaned_by: "e5" });
    // Searches: the foreign titles are in sales now; the original titles are untouched.
    const sales = await search({ person: { department: ["sales"] } });
    expect(names(sales)).toEqual(["Anna Albrecht", "Bert Brandt", "Chloé Caron", "Diego Díaz", "Eve Evans"]);
    expect(sales.people.find((p) => p.full_name === "Anna Albrecht")!).toMatchObject({ job_title: "Vertriebsleiterin", seniority: "head" });
    // Industries in other languages feed the industry filter.
    expect(names(await search({ company: { industries: { include: ["industrial machinery"] } } }))).toEqual(["Anna Albrecht", "Bert Brandt"]);
    // The messy place: street and postcode gone, state and country filled.
    const eve = sales.people.find((p) => p.full_name === "Eve Evans")!;
    expect(eve).toMatchObject({ state: "IL", country: "US" });
    // (Denver, CO without a country: the import's own rules say US.)
    expect(names(await search({ person: { states: ["US:CO"] } }))).toEqual(["Finn Ford"]);
  });

  it("keeps provenance and the original on every value", async () => {
    // A street and house number never go into the shared cache: the value is kept by a hash of its key, the street left out.
    expect(await value("place", "500 main st, springfield, il 62704||")).toBeUndefined();
    const hashed = (await pg.db.query<{ value_key: string; value: string; context: unknown }>("select value_key, value, context from public.directory_clean_values where field = 'place' and value_key like 'h:%'")).rows;
    expect(hashed).toHaveLength(1);
    expect(hashed[0]!.value).toBe("Springfield, IL, US");
    expect(JSON.stringify(hashed[0])).not.toMatch(/main st|62704/i);
    const t = (await value("title", "jefe de ventas"))!;
    expect(t).toMatchObject({ value: "Jefe de ventas", cleaned_by: "rule", model: "rules@1", first_dataset: dsA });
    expect(Number(t.confidence)).toBeGreaterThan(0.9);
    // The merged record keeps the title as imported.
    const [p] = await rows<{ title: string }>(await model.connect(), `select title from ${store.peopleSql()} where full_name = 'Diego Díaz'`);
    expect(p!.title).toBe("Jefe de ventas");
  });

  it("groups company names only with evidence: same domain yes, a similar name elsewhere never", async () => {
    // Delta Inc and Delta Holdings Ltd. share delta.com: one name.
    const delta = (await search({ keywords: "delta" })).people.map((p) => p.company.name);
    expect(new Set(delta)).toEqual(new Set(["Delta"]));
    expect((await value("company", "delta.com|delta holdings ltd."))!).toMatchObject({ cleaned_by: "rule", status: "auto" });
    // Echo (echo-one.com) and Echo Ltd (echo-two.com): two companies, kept apart.
    const echo = (await search({ keywords: "echo" })).people.map((p) => p.company.name).sort();
    expect(echo).toEqual(["Echo", "Echo Ltd"]);
  });

  it("leaves junk and team-inbox rows out of searches by default, and shows them on request", async () => {
    const all = names(await search({}));
    expect(all).not.toContain("Demo Account 2");
    const flagged = names(await search({ person: { showFlagged: true } }));
    expect(flagged).toContain("Demo Account 2");
    expect(flagged.length).toBeGreaterThan(all.length);
    // The garbage name waits for review; clearing the review list's flag... accepting it hides the row.
    const r = await rpc<{ items: { key: string }[] }>("climbos_directory_ai_clean_review", { field: "junk" });
    const nv = r.items.find((i) => i.key.startsWith("no_vowels|"))!;
    expect(nv).toBeTruthy();
    expect(names(await search({}))).toContain("Xkcdq Zrtpw");
    await rpc("climbos_directory_ai_clean_decide", { field: "junk", keys: [nv.key], decision: "accept" });
    await runApply();
    expect(names(await search({}))).not.toContain("Xkcdq Zrtpw");
  });

  it("routes by threshold: unsure values wait for review; accepting applies, undo takes it back", async () => {
    const st = await rpc<{ fields: Record<string, { review: number; auto: number }> }>("climbos_directory_ai_clean_status");
    expect(st.fields.title!.auto).toBeGreaterThan(0);
    // Make one applied value unsure, as a model's guess would be.
    await pg.db.query("update public.directory_clean_values set status = 'review', confidence = 0.88 where field = 'title' and value_key = 'jefe de ventas'");
    await runApply();
    expect(names(await search({ person: { department: ["sales"] } }))).not.toContain("Diego Díaz");
    const list = await rpc<{ items: { key: string; value: string; confidence: number }[] }>("climbos_directory_ai_clean_review", { field: "title" });
    expect(list.items.map((i) => i.value)).toContain("Jefe de ventas");
    // Accept all above 85%.
    const d = await rpc<{ changed: number }>("climbos_directory_ai_clean_decide", { field: "title", min_confidence: 0.85, decision: "accept" });
    expect(d.changed).toBeGreaterThanOrEqual(1);
    await runApply();
    expect(names(await search({ person: { department: ["sales"] } }))).toContain("Diego Díaz");
    // Undo the whole title field: back to what the import's rules said.
    await rpc("climbos_directory_ai_clean_undo", { field: "title" });
    await runApply();
    expect(names(await search({ person: { department: ["sales"] } }))).toEqual(["Chloé Caron", "Eve Evans"]);
    expect((await value("title", "vertriebsleiterin"))!.status).toBe("undone");
    // Accepting brings it back.
    await rpc("climbos_directory_ai_clean_decide", { field: "title", keys: ["vertriebsleiterin"], decision: "accept" });
    await runApply();
    expect(names(await search({ person: { department: ["sales"] } }))).toEqual(["Anna Albrecht", "Bert Brandt", "Chloé Caron", "Eve Evans"]);
  });

  it("a switch turns a field off and on", async () => {
    await rpc("climbos_directory_ai_clean_switch", { field: "industry", on: false });
    await runApply();
    expect(names(await search({ company: { industries: { include: ["industrial machinery"] } } }))).toEqual([]);
    await rpc("climbos_directory_ai_clean_switch", { field: "industry", on: true });
    await runApply();
    expect(names(await search({ company: { industries: { include: ["industrial machinery"] } } }))).toEqual(["Anna Albrecht", "Bert Brandt"]);
  });

  it("reuses the cache on a later import: no model calls for values already worked out", async () => {
    const dsB = await importRows("Set B", ROWS_B);
    const before = { ...fake.calls };
    const j = await runClean(dsB);
    const f = j.result!.fields as Record<string, { found: number; cached: number }>;
    // Both titles of B were worked out for A.
    expect(f.title).toMatchObject({ found: 2, cached: 2 });
    expect(fake.calls.embed - before.embed).toBe(0);
    // Golf's people are in sales right away (the value is applied for every dataset).
    expect(names(await search({ person: { department: ["sales"] } }))).toContain("Ida Ivers");
  });

  it("a cleaned place in a blocked region hides the person", async () => {
    await pg.db.query(
      `insert into public.directory_clean_values (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status)
       values ('place', 'denver|co|us', 'Denver, CO, US', '{"city":"Denver","state":null,"country":"DE"}', 'rule', 0.99, 'test', 'r1', 3, 'accepted')
       on conflict (field, value_key) do update set suggestion = excluded.suggestion, status = 'accepted'`,
    );
    await runApply();
    expect(names(await search({}))).not.toContain("Finn Ford");
    await pg.db.query("update public.directory_clean_values set status = 'undone' where field = 'place' and value_key = 'denver|co|us'");
    await runApply();
  });

  it("stops part-way and carries on from where it was, without redoing finished values", async () => {
    // A fresh set of values the cache hasn't seen, and models slow enough to stop in the middle.
    const lines = [HEAD, ...Array.from({ length: 40 }, (_, i) => `P${i} Person,p${i}@hotel${i}.com,Odd Role ${String.fromCharCode(65 + (i % 26))}${i},Hotel ${i},hotel${i}.com,Austin,TX,US,Retail`)];
    const ds = await importRows("Set C", lines);
    const slow = fakeModels();
    let batches = 0;
    const m: CleanModels = { ...slow.m, embed: async (t) => (batches++, slow.m.embed(t)) };
    const id = (await queueAiClean(pg.db, { dataset_id: ds, mode: "run", dispatch: false }))!;
    const stop = new AbortController();
    // Quits climbOS after the labelled set and two batches of titles.
    const task = makeLocalDirectoryAiClean({ db: pg.db, model, models: async () => ({ ...m, embed: async (t) => (batches >= 3 && stop.abort(), m.embed(t)) }), progressEveryMs: 10, chunk: 1000, modelBatch: 5 });
    await expect(task({ directory_job_id: id }, helpers(stop.signal))).rejects.toThrow(/carries on/);
    const paused = await job(id);
    expect(paused.status).toBe("queued");
    expect(paused.progress.phase).toBe("models");
    const doneBefore = (await pg.db.query<{ n: number }>("select count(*)::integer as n from public.directory_clean_values where run_id = $1 and stage >= 2", [id])).rows[0]!.n;
    expect(doneBefore).toBeGreaterThan(0);
    const calls = { n: 0 };
    const resumed = makeLocalDirectoryAiClean({ db: pg.db, model, models: async () => ({ ...m, embed: async (t) => ((calls.n += t.length), m.embed(t)) }), progressEveryMs: 10 });
    await resumed({ directory_job_id: id }, helpers());
    expect((await job(id)).status).toBe("done");
    // Only the values left (plus the labelled set, embedded again by the new run) went to the model.
    const left = (await pg.db.query<{ n: number }>("select count(*)::integer as n from public.directory_clean_values where field = 'title' and value_key like 'odd role%'")).rows[0]!.n;
    expect(left).toBe(40);
    expect(calls.n).toBeLessThan(40 + 5000);
    expect((await pg.db.query<{ n: number }>("select count(*)::integer as n from public.directory_clean_values where stage < 3")).rows[0]!.n).toBe(0);
  });

  it("hands the title vectors it works out to smart search's title store", async () => {
    const ds = await importRows("Set E", [HEAD, "Kay Kim,kay@juliet.com,Lighthouse Keeper,Juliet,juliet.com,Austin,TX,US,Retail"]);
    const shared: string[] = [];
    const task = cleanTask(fake.m, { shareTitleVectors: async (titles: string[], vectors: number[][]) => (expect(vectors).toHaveLength(titles.length), shared.push(...titles)) });
    await runClean(ds, task);
    expect(shared).toContain("Lighthouse Keeper");
  });

  it("cancelling (Stop) keeps what's done and ends the job", async () => {
    const lines = [HEAD, ...Array.from({ length: 10 }, (_, i) => `Q${i} Person,q${i}@india${i}.com,Strange Job ${i},India ${i},india${i}.com,Austin,TX,US,Retail`)];
    const ds = await importRows("Set D", lines);
    const id = (await queueAiClean(pg.db, { dataset_id: ds, mode: "run", dispatch: false }))!;
    const m: CleanModels = {
      ...fake.m,
      embed: async (t) => {
        await pg.db.query("update public.directory_jobs set status = 'failed', error = 'Stopped' where id = $1", [id]);
        await new Promise((r) => setTimeout(r, 40));
        return fake.m.embed(t);
      },
    };
    await makeLocalDirectoryAiClean({ db: pg.db, model, models: async () => m, progressEveryMs: 5 })({ directory_job_id: id }, helpers());
    expect((await job(id)).status).toBe("failed");
  });
});

describe("the cache key", () => {
  it("reuses a value worked out with at least today's models", () => {
    const withAll = pipelineOf(fake.m, true);
    const rulesOnly = pipelineOf(null, true);
    expect(covers(withAll, rulesOnly)).toBe(true);
    expect(covers(rulesOnly, withAll)).toBe(false);
    expect(covers(withAll.replace("r1", "r0"), withAll)).toBe(false);
  });
});

describe("clean-up values", () => {
  const row = (over: Record<string, unknown> = {}) =>
    ({
      field: "title",
      value_key: "noop-test",
      value: "Ceo",
      suggestion: { title: "CEO" },
      context: {},
      cleaned_by: "rule",
      confidence: 0.9,
      model: "",
      pipeline: "r1|e5:-|gl:-|qw:-",
      stage: 3,
      status: "auto",
      reason: "case",
      rows_seen: 5,
      first_dataset: null,
      run_id: "00000000-0000-4000-8000-000000000001",
      batch: 1,
      ...over,
    }) as Parameters<typeof upsertValues>[1][number];
  const version = async () =>
    (await pg.db.query<{ ctid: string; run_id: string }>("select ctid::text, run_id::text from public.directory_clean_values where field = 'title' and value_key = 'noop-test'")).rows[0]!;

  it("aren't rewritten when nothing changed, only when something did", async () => {
    await upsertValues(pg.db, [row()]);
    const first = await version();
    // Same answer from a later run: no new row version.
    await upsertValues(pg.db, [row({ run_id: "00000000-0000-4000-8000-000000000002" })]);
    expect(await version()).toEqual(first);
    // Seen in more rows: written.
    await upsertValues(pg.db, [row({ rows_seen: 9 })]);
    expect((await version()).ctid).not.toBe(first.ctid);
    // A different suggestion: written.
    const second = await version();
    await upsertValues(pg.db, [row({ rows_seen: 9, suggestion: { title: "Chief Executive Officer" } })]);
    expect((await version()).ctid).not.toBe(second.ctid);
  });
});
