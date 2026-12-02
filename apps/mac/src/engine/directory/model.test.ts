import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryEnrich, makeLocalDirectoryRebuild, PoliteQueue } from "./enrich";
import { makeLocalDirectoryImport, type ImportTask } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { MERGE_FIELDS, parseToken } from "./model";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";

// The merged-record layers of Plan 10.17 end to end on PGlite and DuckDB:
// field rules and provenance, incremental rebuilds, key indexes, fuzzy
// matching, enrichment write-back, erasure from every layer, and workspace
// links in both directions.

/** Each field's provenance token, expanded from the sparse form (prov + src_tok). */
const EFF = `{${MERGE_FIELDS.map((f) => `'${f}': eff_tok(prov.${f}, src_tok, ${f === "email_status" ? "nullif(email_status, 'unverified')" : f})`).join(", ")}} as prov`;

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let overrides: ReturnType<typeof directoryRpcOverrides>;
let task: ImportTask;
let admin: string;
let ws: string;
let ws2: string;
let tmp: string;
let n = 0;

const req = (path: string, body?: unknown, sub = admin): RestRequest => ({
  method: "POST",
  path,
  query: new URLSearchParams(),
  headers: {},
  body,
  role: "authenticated",
  claims: { sub, email: "owner@example.com" },
});
const rpc = async <T = unknown>(name: string, body: unknown = {}) => (await handleRest(pg, () => schema, req(`rpc/${name}`, body), overrides)).body as T;
const helpers = () => ({ job: { attempts: 1, max_attempts: 3 } });

async function importCsv(lines: string[], name = `Set ${++n}`): Promise<string> {
  const f = join(tmp, `${name.replace(/\W/g, "_")}.csv`);
  writeFileSync(f, lines.join("\n"));
  const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: f });
  const { job_id, dataset_id } = await rpc<{ dataset_id: string; job_id: string }>("climbos_directory_import_local", { name, path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
  await task({ directory_job_id: job_id }, helpers());
  const j = (await pg.db.query<{ status: string; error: string | null }>("select status, error from public.directory_jobs where id = $1", [job_id])).rows[0]!;
  expect(j.error).toBeNull();
  expect(j.status).toBe("done");
  return dataset_id;
}

async function q<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const c = await model.connect();
  try {
    return await rows<T>(c, sql.replaceAll("$people", store.visibleSql()));
  } finally {
    c.closeSync();
  }
}
const one = async <T = Record<string, unknown>>(sql: string) => (await q<T>(sql))[0]!;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-model-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  ws = (await handleRest(pg, () => schema, req("rpc/create_workspace", { ws_name: "One", ws_slug: "one" }))).body as string;
  ws2 = (await handleRest(pg, () => schema, req("rpc/create_workspace", { ws_name: "Two", ws_slug: "two" }))).body as string;
  overrides = directoryRpcOverrides({ pg, store, model });
  task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, progressEveryMs: 10, freeBytes: () => 1e12, model });
}, 120_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("field rules", () => {
  let dsA: string;
  let dsB: string;

  it("newer wins at equal trust; a more trusted source beats a newer one; verified beats both; every field says where it came from", async () => {
    dsA = await importCsv(["Email,Name,Title,Company,Website,Phone,Country", "max@rules.com,Max Rule,CEO,Rules Inc,rules.com,(512) 867-5309,US"], "Rules A");
    dsB = await importCsv(["Email,Name,Title,Country", "max@rules.com,Max Rule,CTO,US"], "Rules B");
    let max = await one<{ id: number; title: string; phone: string; prov: Record<string, string> }>(`select * replace (${EFF}) from $people where email = 'max@rules.com'`);
    expect(max.title).toBe("Chief Technology Officer");
    expect(parseToken(max.prov.title)).toMatchObject({ source: `ds:${dsB}`, verified: false, confidence: 1 });
    expect(parseToken(max.prov.phone)!.source).toBe(`ds:${dsA}`);

    // A less trusted source (web search, 40 < dataset 50) doesn't replace it even though it's newer.
    await model.addChanges([{ record_key: "e:max@rules.com", kind: "finding", field: "title", value: "Founder", source: "web_search", confidence: 0.6 }]);
    await model.applyPending();
    max = await one(`select * replace (${EFF}) from $people where email = 'max@rules.com'`);
    expect(max.title).toBe("Chief Technology Officer");

    // Verified beats any trust.
    await model.addChanges([{ record_key: "e:max@rules.com", kind: "finding", field: "title", value: "Chair", source: "web_search", confidence: 0.9, verified: true }]);
    await model.applyPending();
    max = await one(`select * replace (${EFF}) from $people where email = 'max@rules.com'`);
    expect(max.title).toBe("Chair");
    expect(parseToken(max.prov.title)).toMatchObject({ source: "web_search", verified: true, confidence: 0.9 });

    // A team edit (trust 90) still loses to the verified value, but wins over unverified ones; clearing works.
    await rpc("climbos_directory_edit", { id: max.id, field: "phone", value: "" });
    max = await one(`select * replace (${EFF}) from $people where email = 'max@rules.com'`);
    expect(max.phone).toBeNull();
    expect(parseToken(max.prov.phone)!.source).toBe("edit");
    const p = await rpc<{ sources: Record<string, { label: string; source: string } | null>; history: { field: string; source: string }[] }>("climbos_directory_person", { id: max.id });
    expect(p.sources.company_name).toMatchObject({ label: "Rules A" });
    expect(p.history.map((h) => [h.field, h.source])).toEqual(expect.arrayContaining([["phone", "edit"], ["title", "web_search"]]));
  });

  it("rebuilds every record when the owner changes the trust ranking", async () => {
    // Dataset A trusted above the team's edits: its phone comes back; the verified title still wins (verified beats trust).
    const r = await rpc<{ job_id: string }>("climbos_directory_save_trust", { trust: { [`ds:${dsA}`]: 95, web_search: 10 } });
    expect(r.job_id).toBeTruthy();
    const rebuild = makeLocalDirectoryRebuild({ db: pg.db, model, progressEveryMs: 5 });
    await rebuild({ directory_job_id: r.job_id }, helpers());
    const j = (await pg.db.query<{ status: string; progress: { stage: string } }>("select status, progress from public.directory_jobs where id = $1", [r.job_id])).rows[0]!;
    expect(j.status).toBe("done");
    const max = await one<{ title: string; company_name: string; phone: string | null }>("select * from $people where email = 'max@rules.com'");
    expect(max.title).toBe("Chair"); // verified
    expect(max.phone).toBe("+15128675309");
    // Only Max can be ranked differently (two sources and changes): the rest weren't re-merged.
    const res = (await pg.db.query<{ result: { mode: string; remerged: number; people: number } }>("select result from public.directory_jobs where id = $1", [r.job_id])).rows[0]!.result;
    expect(res.mode).toBe("incremental");
    expect(res.remerged).toBe(1);
  });

  it("saves trust without a rebuild, says one is due, and rebuilds only when asked (Admin › Directory › Settings)", async () => {
    const rebuilds = async () => (await pg.db.query<{ n: number }>("select count(*)::int as n from public.directory_jobs where kind = 'directory_rebuild'")).rows[0]!.n;
    const before = await rebuilds();
    type Trust = { sources: { source: string; trust: number }[]; pending: { trust_changed: boolean; people_changed: boolean }; rebuild_job: string | null };
    expect((await rpc<Trust>("climbos_directory_trust")).pending.trust_changed).toBe(false);
    const saved = await rpc<{ job_id: string | null; saved: number }>("climbos_directory_save_trust", { trust: { web_search: 12 }, rebuild: false });
    expect(saved).toMatchObject({ job_id: null, saved: 1 });
    expect(await rebuilds()).toBe(before);
    const t = await rpc<Trust>("climbos_directory_trust");
    expect(t.sources.find((x) => x.source === "web_search")!.trust).toBe(12);
    expect(t.pending.trust_changed).toBe(true);
    expect(t.rebuild_job).toBeNull();

    const r = await rpc<{ job_id: string }>("climbos_directory_rebuild");
    expect(r.job_id).toBeTruthy();
    // Asking again while it waits gives the same job, not a second one.
    expect(await rpc("climbos_directory_rebuild")).toMatchObject({ job_id: r.job_id, already: true });
    expect((await rpc<Trust>("climbos_directory_trust")).rebuild_job).toBe(r.job_id);
    await makeLocalDirectoryRebuild({ db: pg.db, model, progressEveryMs: 5 })({ directory_job_id: r.job_id }, helpers());
    const after = await rpc<Trust>("climbos_directory_trust");
    expect(after.pending.trust_changed).toBe(false);
    expect(after.rebuild_job).toBeNull();
  });

  it("re-merges only the people a later import touched, and gives what a full rebuild gives", async () => {
    await importCsv(["Email,Name,Title,Company,Country", "max@rules.com,Max Rule,Board member,Rules Inc,US", "new@rules.com,New Person,CFO,Rules Inc,US"], "Rules C");
    const dirty = model.rebuildState().dirty.length;
    expect(dirty).toBeGreaterThan(0);
    const seen: string[] = [];
    const inc = await model.rebuild({ onProgress: (_s, d) => seen.push(d) });
    expect(inc.mode).toBe("incremental");
    expect(inc.remerged).toBe(2);
    expect(model.rebuildState().dirty).toEqual([]);
    const after = await q("select id, email, full_name, title, phone, company_name, company_domain, country from $people order by id");
    const full = await model.rebuild({ onProgress: () => {}, mode: "full" });
    expect(full.mode).toBe("full");
    expect(await q("select id, email, full_name, title, phone, company_name, company_domain, country from $people order by id")).toEqual(after);
  });
});

describe("incremental rebuilds", () => {
  it("a batch of changes rewrites only the records it touches, as a delta; the next import folds deltas in", async () => {
    await importCsv(["Email,Name,Title,Country", ...Array.from({ length: 20 }, (_, i) => `inc${i}@delta.io,Inc ${i},Engineer,US`)], "Delta people");
    const version = store.manifest.version;
    const deltas = store.manifest.delta?.length ?? 0;
    await model.addChanges([{ record_key: "e:inc3@delta.io", kind: "edit", field: "title", value: "Lead engineer", source: "edit" }]);
    const r = await model.applyPending();
    expect(r).toMatchObject({ applied: 1, records: 1, unresolved: 0 });
    expect(store.manifest.version).toBe(version);
    expect(store.manifest.delta!.length).toBe(deltas + 1);
    const file = join(store.root, store.manifest.delta!.at(-1)!);
    expect(await q(`select email from read_parquet('${file}')`)).toEqual([{ email: "inc3@delta.io" }]);
    expect(await one("select title from $people where email = 'inc3@delta.io'")).toEqual({ title: "Lead engineer" });
    // Searches see it at once, and totals stay right.
    const totals = store.manifest.totals.people;
    expect(await one<{ n: number }>("select count(*) as n from $people")).toEqual({ n: totals });
    await importCsv(["Email,Name", "late@delta.io,Late One"], "Delta late");
    expect(store.manifest.delta).toEqual([]);
    expect(await one("select title from $people where email = 'inc3@delta.io'")).toEqual({ title: "Lead engineer" });
  });
});

describe("company domain from the email address", () => {
  it("takes it from a business address, never a free mail one, marks it as from the email, and lets a real domain outrank it", async () => {
    const ds = await importCsv(["Email,Name,Company,Website", "sam@widgets.co.uk,Sam Smith,Widgets,", "pat@gmail.com,Pat Free,Pat's Plumbing,", "lee@makers.io,Lee Maker,Makers,makers-hq.com"], "Email domains");
    const sam = await one<{ company_domain: string; prov: Record<string, string> }>(`select company_domain, ${EFF} from $people where email = 'sam@widgets.co.uk'`);
    expect(sam.company_domain).toBe("widgets.co.uk");
    expect(parseToken(sam.prov.company_domain)!.source).toBe(`email:ds:${ds}`);
    expect(await one("select company_domain from $people where email = 'pat@gmail.com'")).toEqual({ company_domain: null });
    // A newer dataset without a website: the older real domain still wins over one taken from the email.
    await importCsv(["Email,Name", "lee@makers.io,Lee Maker"], "Email domains 2");
    const lee = await one<{ company_domain: string; prov: Record<string, string> }>(`select company_domain, ${EFF} from $people where email = 'lee@makers.io'`);
    expect(lee.company_domain).toBe("makers-hq.com");
    expect(parseToken(lee.prov.company_domain)!.source).toBe(`ds:${ds}`);
    // The domain index and the company record use it too.
    const look = await rpc<{ results: Record<string, Record<string, number[]>> }>("climbos_directory_lookup", { keys: { domain: ["https://www.widgets.co.uk/about"] } });
    expect(look.results.domain!["https://www.widgets.co.uk/about"]).toHaveLength(1);
    expect(await q(`select key, name from ${model.companies.sql()} where key = 'd:widgets.co.uk'`)).toEqual([{ key: "d:widgets.co.uk", name: "Widgets" }]);
  });
});

describe("every email of a person", () => {
  it("keeps all addresses with their class, and picks the best: work over personal, never a role inbox", async () => {
    await importCsv(
      [
        "Email,Name,Company,Website,LinkedIn",
        "ann.lee@gmail.com,Ann Lee,Annco,annco.com,https://www.linkedin.com/in/ann-lee-1",
        "ann.lee@annco.com,Ann Lee,Annco,annco.com,https://www.linkedin.com/in/ann-lee-1",
        "info@roleco.com,Front Desk,Roleco,roleco.com,",
      ],
      "Emails",
    );
    // The two rows share a LinkedIn profile: merged automatically (0.97), the work address chosen.
    const ann = await one<{ email: string; other_emails: string[]; emails: { email: string; kind: string }[] }>(
      "select email, other_emails, emails from $people where list_contains(other_emails, 'ann.lee@gmail.com') or email = 'ann.lee@gmail.com'",
    );
    expect(ann.email).toBe("ann.lee@annco.com");
    expect(ann.other_emails).toEqual(["ann.lee@gmail.com"]);
    expect(ann.emails.map((e) => [e.email, e.kind]).sort()).toEqual([
      ["ann.lee@annco.com", "work"],
      ["ann.lee@gmail.com", "personal"],
    ]);
    const desk = await one<{ email: string | null; other_emails: string[]; emails: { kind: string }[] }>("select email, other_emails, emails from $people where list_contains(other_emails, 'info@roleco.com')");
    expect(desk).toMatchObject({ email: null, other_emails: ["info@roleco.com"] });
    expect(desk.emails[0]!.kind).toBe("role");
    // Every address is in the email index, so the next import of either finds the same person.
    const look = await rpc<{ results: { email: Record<string, number[]> } }>("climbos_directory_lookup", { keys: { email: ["ANN.LEE@gmail.com", "info@roleco.com", "nobody@nowhere.com"] } });
    expect(look.results.email["ANN.LEE@gmail.com"]).toHaveLength(1);
    expect(look.results.email["info@roleco.com"]).toHaveLength(1);
    expect(look.results.email["nobody@nowhere.com"]).toEqual([]);
    await importCsv(["Email,Name,Title", "ann.lee@gmail.com,Ann Lee,Owner"], "Emails again");
    expect(await q("select email, title from $people where email = 'ann.lee@annco.com' or list_contains(other_emails, 'ann.lee@gmail.com')")).toEqual([{ email: "ann.lee@annco.com", title: "Owner" }]);
  });
});

describe("key indexes", () => {
  it("finds people by one key or by thousands at once, reading only their buckets", async () => {
    await importCsv(["Email,Name,Company,Website,Phone,Country", ...Array.from({ length: 300 }, (_, i) => `k${i}@keys${i % 7}.com,Key Person ${i},Keys ${i % 7},keys${i % 7}.com,+1 415 555 ${String(1000 + i)},US`)], "Keys");
    const c = await model.connect();
    try {
      const single = await model.indexes.lookup(c, "email", ["k42@keys0.com"]);
      expect(single.get("k42@keys0.com")).toHaveLength(1);
      const keys = [...Array.from({ length: 300 }, (_, i) => `+1415555${1000 + i}`), ...Array.from({ length: 9700 }, (_, i) => `+1999${i}`)];
      const t = Date.now();
      const batch = await model.indexes.lookup(c, "phone", keys);
      expect(Date.now() - t).toBeLessThan(5000);
      expect(batch.size).toBe(300);
      const dom = await model.indexes.lookup(c, "domain", ["keys3.com"]);
      expect(dom.get("keys3.com")!.length).toBeGreaterThanOrEqual(42);
      // Names are compared by their letters: "Key Person 5" and "Key Person 12" are the same name.
      const nc = await model.indexes.lookup(c, "name_company", ["key person|keys5.com"]);
      expect(nc.get("key person|keys5.com")!.length).toBeGreaterThanOrEqual(42);
      expect(model.indexes.manifest!.buckets).toBe(16);
      expect(model.indexes.bucketFiles("email", 3).length).toBeGreaterThan(0);
    } finally {
      c.closeSync();
    }
  });
});

describe("fuzzy matching", () => {
  it("merges sure matches, lists likely ones for review, and leaves the rest", async () => {
    await importCsv(
      [
        "Email,Name,Company,Website,City,Country",
        "jo.ray@fuzz.com,Jo Ray,Fuzz,fuzz.com,Austin,US",
        "jray@fuzz.com,Jo Ray,Fuzz,fuzz.com,Austin,US",
        "jonathan.rayner@fuzz.com,Jonathan Rayner,Fuzz,fuzz.com,Austin,US",
        "kim@acmewidgets.com,Kim Ode,Acme Widgets,acmewidgets.com,Austin,US",
        "lou@gmail.com,Lou Ode,Acme Widgets Inc,,Austin,US",
        "bob.ware@nick.com,Bob Ware,Nick,nick.com,Austin,US",
        "rware@nick.com,Robert Ware,Nick,nick.com,Austin,US",
        "ron.ware@nick.com,Ron Ware,Nick,nick.com,Austin,US",
      ],
      "Fuzzy",
    );
    // Same name at the same company, different addresses: 0.9, below the automatic threshold.
    const list = await rpc<{ candidates: { id: string; record_type: string; score: number; reasons: string[]; a: { full_name: string } | null }[] }>("climbos_directory_candidates", { lim: 200 });
    const jo = list.candidates.find((x) => x.record_type === "person" && x.a?.full_name === "Jo Ray");
    expect(jo).toBeTruthy();
    expect(jo!.score).toBeGreaterThanOrEqual(0.7);
    expect(jo!.score).toBeLessThan(0.95);
    expect(jo!.reasons).toContain("Same name at the same company");
    expect(await q("select count(*) as n from $people where email in ('jo.ray@fuzz.com', 'jray@fuzz.com')")).toEqual([{ n: 2 }]);
    // Different people at the same company aren't listed.
    expect(list.candidates.some((x) => x.a?.full_name === "Jonathan Rayner")).toBe(false);
    // Nicknames: Bob and Robert Ware at the same company are listed for review, never merged; Ron isn't Robert's nickname.
    const bob = list.candidates.filter((x) => x.record_type === "person" && x.reasons.includes("Same surname at the same company, first names a nickname apart"));
    expect(bob).toHaveLength(1);
    expect(bob[0]!.score).toBeLessThan(0.95);
    expect(["Bob Ware", "Robert Ware"]).toContain(bob[0]!.a?.full_name);
    expect(await q("select count(*) as n from $people where email in ('bob.ware@nick.com', 'rware@nick.com')")).toEqual([{ n: 2 }]);
    // The company without a domain, same name in the same place: merged into the one with the domain.
    expect(await q(`select key from ${model.companies.sql()} where key like 'n:acme widgets%'`)).toEqual([]);
    expect(await one<{ merged_keys: string[]; people: number }>(`select merged_keys, people from ${model.companies.sql()} where key = 'd:acmewidgets.com'`)).toEqual({
      merged_keys: ["n:acme widgets|US|austin"],
      people: 2,
    });
    // Staff decide: merge.
    await rpc("climbos_directory_decide", { id: jo!.id, decision: "merge" });
    const merged = await one<{ email: string; other_emails: string[]; merged_ids: number[] }>("select email, other_emails, merged_ids from $people where email in ('jo.ray@fuzz.com', 'jray@fuzz.com')");
    expect([merged.email, ...merged.other_emails].sort()).toEqual(["jo.ray@fuzz.com", "jray@fuzz.com"]);
    expect(merged.merged_ids).toHaveLength(1);
    expect(await q("select count(*) as n from $people where email in ('jo.ray@fuzz.com', 'jray@fuzz.com') or list_has_any(other_emails, ['jo.ray@fuzz.com', 'jray@fuzz.com'])")).toEqual([{ n: 1 }]);
  });
});

describe("enrichment on the merged records", () => {
  it("looks in the directory first, then free checks, then paid; writes every finding back with source, date and confidence", async () => {
    await importCsv(
      ["Email,Name,Company,Website,Phone,Country", "rae@enrich.com,Rae Finch,Enrich,enrich.com,,US", "rae.finch@enrich.com,Rae Finch,Enrich,enrich.com,+1 303 867 0142,US", "bad@enrich.com,Bad Mail,Enrich,enrich.com,,US"],
      "Enrich",
    );
    const job = (
      await pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, payload) values ('directory_enrich', $1::jsonb) returning id", [JSON.stringify({ max_people: 1000, linkedin_budget: 0 })])
    ).rows[0]!.id;
    const seen: Record<string, unknown>[] = [];
    const enrich = makeLocalDirectoryEnrich({
      db: pg.db,
      model,
      progressEveryMs: 2,
      domainGapMs: 0,
      checkEmail: async (email) => {
        await new Promise((r) => setTimeout(r, 2));
        return { email, status: email.startsWith("bad") ? "invalid" : "valid", reason: "test", checks: { syntax: true, disposable: false, role: false, mx: true, mxHosts: [] } };
      },
      // Read when the run starts, as the engine reads Admin › API keys.
      loadReacher: async () => async (email: string) => ({ status: email.startsWith("rae.finch") ? "valid" : "risky" }) as never,
    });
    const watch = setInterval(() => void pg.db.query<{ p: Record<string, unknown> }>("select progress as p from public.directory_jobs where id = $1", [job]).then((r) => seen.push(r.rows[0]!.p)), 1);
    await enrich({ directory_job_id: job }, helpers());
    clearInterval(watch);
    const j = (await pg.db.query<{ status: string; progress: Record<string, number> & { history: string[] } }>("select status, progress from public.directory_jobs where id = $1", [job])).rows[0]!;
    expect(j.status).toBe("done");
    expect(j.progress.found_in_directory).toBeGreaterThanOrEqual(1);
    expect(j.progress.invalid).toBeGreaterThanOrEqual(1);
    expect(seen.some((p) => typeof p.detail === "string" && / of .* people/.test(p.detail as string))).toBe(true);
    // Step 1: the other Rae record (same name at the same company) had the phone.
    const rae = await one<{ id: number; phone: string; email_status: string; prov: Record<string, string> }>(`select id, phone, email_status, ${EFF} from $people where email = 'rae@enrich.com'`);
    expect(rae.phone).toBe("+13038670142");
    expect(parseToken(rae.prov.phone)).toMatchObject({ source: "directory", confidence: 0.85 });
    // Steps 2 and 3: free check said valid, Reacher said risky; Reacher's answer is the newer finding.
    expect(rae.email_status).toBe("risky");
    const finch = await one<{ email_status: string; prov: Record<string, string> }>(`select email_status, ${EFF} from $people where email = 'rae.finch@enrich.com'`);
    expect(finch.email_status).toBe("valid");
    expect(parseToken(finch.prov.email_status)).toMatchObject({ source: "reacher", verified: true });
    expect(await one("select email_status from $people where email = 'bad@enrich.com'")).toEqual({ email_status: "invalid" });
    // History: every finding is a change row.
    const hist = (await pg.db.query<{ field: string; source: string; value: string }>("select field, source, value from public.directory_changes where record_key = 'e:rae@enrich.com' and kind = 'finding' order by made_at")).rows;
    expect(hist.map((h) => [h.field, h.source])).toEqual(expect.arrayContaining([["phone", "directory"], ["email_status", "reacher"]]));
    // Enriched people are skipped next time.
    const again = (await pg.db.query<{ id: string }>("insert into public.directory_jobs (kind, payload) values ('directory_enrich', '{}'::jsonb) returning id")).rows[0]!.id;
    await enrich({ directory_job_id: again }, helpers());
    const p2 = (await pg.db.query<{ progress: { processed: number } }>("select progress from public.directory_jobs where id = $1", [again])).rows[0]!.progress;
    expect(p2.processed).toBe(0);
  });
});

describe("the Directory as a website source for enrichment", () => {
  it("gives a company's domain by its name from the merged companies (findKnownWebsite)", async () => {
    expect(await model.companyDomain("rules inc")).toBe("rules.com");
    expect(await model.companyDomain("  Makers ")).toBe("makers-hq.com");
    // Only companies with people who can be shown: Widgets (a .co.uk domain) has nobody visible.
    expect(await model.companyDomain("Widgets")).toBeNull();
    expect(await model.companyDomain("Nobody Ltd")).toBeNull();
  });
});

describe("workspace links", () => {
  it("fixes and enrichment flow both ways; workspace-only data stays put", async () => {
    await importCsv(["Email,Name,Title,Company,Website,Country", "link@linked.com,Lin Kim,Analyst,Linked,linked.com,US"], "Links");
    const p = await one<{ id: number }>("select id from $people where email = 'link@linked.com'");
    for (const w of [ws, ws2]) await rpc("directory_add_to_leads", { ws: w, people: [p.id] });
    const contacts = (await pg.db.query<{ id: string; workspace_id: string; source: { record_key: string; person_id: number } }>("select id, workspace_id, source from public.contacts where email = 'link@linked.com'")).rows;
    expect(contacts).toHaveLength(2);
    expect(contacts[0]!.source.record_key).toBe("e:link@linked.com");
    const c1 = contacts.find((x) => x.workspace_id === ws)!.id;
    const c2 = contacts.find((x) => x.workspace_id === ws2)!.id;
    await pg.db.query("update public.contacts set lead_score = 77 where id = $1", [c2]);

    // Directory -> workspaces: a team edit reaches both contacts.
    await rpc("climbos_directory_edit", { id: p.id, field: "title", value: "Head of Data" });
    const roles = (await pg.db.query<{ role: string; lead_score: number | null }>("select role, lead_score from public.contacts where email = 'link@linked.com' order by workspace_id = $1 desc", [ws])).rows;
    expect(roles.map((r) => r.role)).toEqual(["Head of Data", "Head of Data"]);
    expect(roles[1]!.lead_score).toBe(77);

    // Workspace -> directory -> the other workspace: a fix to the phone in workspace one.
    await pg.db.query("update public.contacts set phone = '+14155550177' where id = $1", [c1]);
    const ch = (await pg.db.query<{ source: string; field: string; value: string; workspace_id: string }>("select source, field, value, workspace_id from public.directory_changes where record_key = 'e:link@linked.com' and source = 'workspace'")).rows;
    expect(ch).toEqual([{ source: "workspace", field: "phone", value: "+14155550177", workspace_id: ws }]);
    await model.applyPending();
    expect(await one("select phone from $people where email = 'link@linked.com'")).toEqual({ phone: "+14155550177" });
    expect((await pg.db.query<{ phone: string }>("select phone from public.contacts where id = $1", [c2])).rows[0]!.phone).toBe("+14155550177");
    // Workspace two's own edit stays its own when the directory changes again.
    await pg.db.query("update public.contacts set role = 'Our own title' where id = $1", [c2]);
    await rpc("climbos_directory_edit", { id: p.id, field: "full_name", value: "Lin K. Kim" });
    await model.applyPending();
    const after = (await pg.db.query<{ role: string; full_name: string }>("select role, full_name from public.contacts where id = $1", [c2])).rows[0]!;
    expect(after.full_name).toBe("Lin K. Kim");
    // Workspace two's title went to the directory as a fix too, but the team's edit (trust 90) outranks a workspace fix (80): the directory keeps "Head of Data" and workspace two keeps its own.
    expect(after.role).toBe("Our own title");
    expect(await one("select title from $people where email = 'link@linked.com'")).toEqual({ title: "Head of Data" });
  });
});

describe("erasure", () => {
  it("removes a person from source rows, merged records, indexes, change rows and the review list", async () => {
    await importCsv(["Email,Name,Company,Website,Phone,Country", "gone@erase.com,Gone Person,Erase,erase.com,+1 212 867 0123,US", "gone2@erase.com,Gone Person,Erase,erase.com,,US"], "Erase");
    const p = await one<{ id: number }>("select id from $people where email = 'gone@erase.com'");
    await rpc("climbos_directory_edit", { id: p.id, kind: "note", value: "Asked to be removed" });
    await rpc("climbos_directory_edit", { id: p.id, field: "title", value: "Leaving" });
    expect((await pg.db.query("select 1 from public.directory_match_candidates where a_key = 'e:gone@erase.com' or b_key = 'e:gone@erase.com'")).rows.length).toBe(1);
    await rpc("admin_directory_erase", { email_in: "gone@erase.com" });
    await store.settled();
    expect(await q("select count(*) as n from $people where email = 'gone@erase.com' or list_contains(other_emails, 'gone@erase.com')")).toEqual([{ n: 0 }]);
    expect(await q(`select count(*) as n from ${model.sourcesSql()} where email = 'gone@erase.com' or person_id = ${p.id}`)).toEqual([{ n: 0 }]);
    const files = readdirSync(join(store.root, "index"), { recursive: true }).filter((f) => String(f).endsWith(".parquet"));
    const left = await q<{ n: number }>(`select count(*) as n from read_parquet([${files.map((f) => `'${join(store.root, "index", String(f))}'`).join(", ")}]) where id = ${p.id} or k in ('gone@erase.com', '+12128670123')`);
    expect(left).toEqual([{ n: 0 }]);
    expect((await pg.db.query("select 1 from public.directory_changes where record_key = 'e:gone@erase.com' or person_id = $1", [p.id])).rows).toEqual([]);
    expect((await pg.db.query("select 1 from public.directory_match_candidates where a_key = 'e:gone@erase.com' or b_key = 'e:gone@erase.com'")).rows).toEqual([]);
    // The other person stays.
    expect(await q("select count(*) as n from $people where email = 'gone2@erase.com'")).toEqual([{ n: 1 }]);
  });
});

describe("polite mailbox checks", () => {
  it("waits between checks on the same mail server, runs other servers alongside, and backs off when told to slow down", async () => {
    const slept: number[] = [];
    const q = new PoliteQueue(5000, 4, async (ms) => void slept.push(ms));
    const order: string[] = [];
    let tries = 0;
    await Promise.all([
      q.run("mx.acme.com", async () => order.push("acme 1")),
      q.run("mx.acme.com", async () => order.push("acme 2")),
      q.run("mx.other.com", async () => order.push("other 1")),
      q.run("mx.busy.com", async () => {
        if (++tries === 1) throw new Error("421 Too many connections, try again later");
        order.push("busy");
      }),
    ]);
    expect(order).toEqual(expect.arrayContaining(["acme 1", "acme 2", "other 1", "busy"]));
    expect(order.indexOf("acme 1")).toBeLessThan(order.indexOf("acme 2"));
    // The second acme check waited about 5 s; the busy server's retry waited longer (backed off).
    expect(slept.some((ms) => ms > 4000 && ms <= 5000)).toBe(true);
    expect(slept.some((ms) => ms > 5000)).toBe(true);
    expect(tries).toBe(2);
  });
});

describe("rejected rows", () => {
  it("shows an import's rejects file in Finder from the job alone (Admin › Directory › Show rejected rows)", async () => {
    const shown: string[] = [];
    const withReveal = directoryRpcOverrides({ pg, store, model, reveal: (p) => shown.push(p) });
    const call = async (name: string, body: unknown) => handleRest(pg, () => schema, req(`rpc/${name}`, body), withReveal);
    const ds = await importCsv(["Email,Name,Country", "kept@rejects.com,Kept Row,US", "not-an-email,Bad Row,US"], "Rejects");
    const job = (await pg.db.query<{ id: string; progress: { note?: string } }>("select id::text, progress from public.directory_jobs where dataset_id = $1 and kind = 'directory_import'", [ds])).rows[0]!;
    expect(job.progress.note).toMatch(/rejected rows? listed in /);
    const r = await call("climbos_directory_reveal_rejects", { job_id: job.id });
    expect(r.body).toEqual({ shown: true });
    expect(shown).toEqual([join(store.root, "rejects", `${ds}.csv`)]);
    // Only an import's own file, found by its id: anything else is refused.
    await expect(call("climbos_directory_reveal_rejects", { job_id: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow("That import wasn't found.");
    await expect(call("climbos_directory_reveal_rejects", { job_id: "../../etc/passwd" })).rejects.toThrow("That import wasn't found.");
    expect(shown).toHaveLength(1);
  });
});

describe("renaming a dataset", () => {
  it("renames by id, refuses empty and taken names, works while importing, and the new name shows in jobs, the ranking and a person's sources", async () => {
    const ds = await importCsv(["Email,Name,Title,Company,Country", "rena@rename.com,Rena Name,CEO,Rename Co,US"], "93M-US-apollo.io-Personal-csv-2018");
    type Renamed = { id: string; name: string; changed: boolean };
    expect(await rpc<Renamed>("climbos_directory_rename_dataset", { dataset_id: ds, name: "  Apollo US   personal 2018 " })).toEqual({ id: ds, name: "Apollo US personal 2018", changed: true });

    const call = (body: unknown) => handleRest(pg, () => schema, req("rpc/climbos_directory_rename_dataset", body), overrides);
    await expect(call({ dataset_id: ds, name: "   " })).rejects.toThrow("Give the dataset a name.");
    await expect(call({ dataset_id: ds, name: "rules a" })).rejects.toThrow("Another dataset already has that name.");
    await expect(call({ dataset_id: "00000000-0000-4000-8000-000000000000", name: "Nope" })).rejects.toThrow("Dataset not found.");

    // Its jobs (past ones too), Which source wins and a person's sources go by the dataset's id.
    const overview = await rpc<{ jobs: { dataset_id: string | null; dataset_name: string | null }[] }>("admin_directory_overview");
    expect(overview.jobs.filter((j) => j.dataset_id === ds).map((j) => j.dataset_name)).toContain("Apollo US personal 2018");
    const trust = await rpc<{ sources: { source: string; label: string }[] }>("climbos_directory_trust");
    expect(trust.sources.find((x) => x.source === `ds:${ds}`)!.label).toBe("Apollo US personal 2018");
    const rena = await one<{ id: number }>("select id from $people where email = 'rena@rename.com'");
    const p = await rpc<{ sources: Record<string, { label: string } | null> }>("climbos_directory_person", { id: rena.id });
    expect(p.sources.company_name).toMatchObject({ label: "Apollo US personal 2018" });
    // Audited as the person who renamed it.
    const a = (await pg.db.query<{ actor_id: string; details: { from: string; to: string } }>("select actor_id, details from public.audit_log where action = 'admin.directory_dataset_renamed' order by created_at desc limit 1")).rows[0]!;
    expect(a).toMatchObject({ actor_id: admin, details: { from: "93M-US-apollo.io-Personal-csv-2018", to: "Apollo US personal 2018" } });

    // While it imports: the dataset row exists from the start, and the import keeps the new name when it finishes.
    const f = join(tmp, "importing.csv");
    writeFileSync(f, "Email,Name,Country\nlive@rename.com,Live Rename,US\n");
    const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: f });
    const started = await rpc<{ dataset_id: string; job_id: string }>("climbos_directory_import_local", { name: "importing", path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
    expect((await rpc<Renamed>("climbos_directory_rename_dataset", { dataset_id: started.dataset_id, name: "Live list" })).changed).toBe(true);
    await task({ directory_job_id: started.job_id }, helpers());
    const after = (await pg.db.query<{ name: string; status: string }>("select name, status from public.directory_datasets where id = $1", [started.dataset_id])).rows[0]!;
    expect(after).toEqual({ name: "Live list", status: "ready" });
  });
});
