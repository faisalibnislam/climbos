import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, RestError, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { BULK_INLINE_MAX, groupsOf, makeLocalBulkDecide, parseFilter, runBulkDecide, type BulkResult } from "./bulk";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryImport, type ImportTask } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";
import { makeLocalBulkUnmerge } from "./unmerge";

// Bulk "Merge" and "Not the same" on Admin › Directory › Possible duplicates (bulk.ts): filters and pages,
// "select every pair matching", chains, stale pairs, reruns, the job for big batches, the audit entry, who may
// do it, and how long a few hundred merges take on a directory with thousands of pairs.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let overrides: ReturnType<typeof directoryRpcOverrides>;
let task: ImportTask;
let admin: string;
let member: string;
let tmp: string;
let n = 0;

const req = (path: string, body: unknown, sub: string): RestRequest => ({
  method: "POST",
  path,
  query: new URLSearchParams(),
  headers: {},
  body,
  role: "authenticated",
  claims: { sub, email: sub === admin ? "owner@example.com" : "member@example.com" },
});
const call = async (name: string, body: unknown = {}, sub = admin): Promise<{ status: number; body: unknown }> => {
  try {
    return await handleRest(pg, () => schema, req(`rpc/${name}`, body, sub), overrides);
  } catch (e) {
    if (e instanceof RestError) return { status: e.status, body: { code: e.code, message: e.message } };
    throw e;
  }
};
const rpc = async <T = unknown>(name: string, body: unknown = {}) => {
  const r = await call(name, body);
  if (r.status >= 400) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body as T;
};
const helpers = () => ({ job: { attempts: 1, max_attempts: 3 } });

async function importCsv(lines: string[], name = `Set ${++n}`): Promise<void> {
  const f = join(tmp, `${name.replace(/\W/g, "_")}.csv`);
  writeFileSync(f, lines.join("\n"));
  const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: f });
  const { job_id } = await rpc<{ job_id: string }>("climbos_directory_import_local", { name, path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
  await task({ directory_job_id: job_id }, helpers());
  const j = (await pg.db.query<{ status: string; error: string | null }>("select status, error from public.directory_jobs where id = $1", [job_id])).rows[0]!;
  expect(j.error).toBeNull();
  expect(j.status).toBe("done");
}

async function q<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const c = await model.connect();
  try {
    return await rows<T>(c, sql.replaceAll("$people", store.visibleSql()));
  } finally {
    c.closeSync();
  }
}

type Cand = { id: string; record_type: string; a_key: string; b_key: string; a_id: string | null; b_id: string | null; score: number; pct: number; reasons: string[] };
type List = { total: number; matching: number; pcts: { pct: number; n: number }[]; reasons: { reason: string; n: number }[]; candidates: Cand[] };

const pairFor = async (a: string, b: string) =>
  (await pg.db.query<Cand>("select id::text, record_type, a_key, b_key, a_id::text, b_id::text, status from public.directory_match_candidates where (a_key, b_key) in (($1, $2), ($2, $1))", [`e:${a}`, `e:${b}`])).rows[0]!;
const personOf = async (email: string) =>
  (await q<{ id: number; email: string; other_emails: string[] | null }>(`select id, email, other_emails from $people where email = '${email}' or list_contains(other_emails, '${email}')`))[0];

/** Letters for a number (0 -> "ba", 1 -> "be", …): names and domains the clean-up rules leave alone. */
const word = (i: number) => {
  const c = "bcdfghjklmnpqrstvwxz";
  const v = "aeiou";
  let s = "";
  let x = i;
  do {
    s += c[x % 20]! + v[Math.floor(x / 20) % 5]!;
    x = Math.floor(x / 100);
  } while (x > 0);
  return s;
};
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-bulk-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  member = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('member@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  overrides = directoryRpcOverrides({ pg, store, model });
  task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, progressEveryMs: 10, freeBytes: () => 1e12, model });
  await importCsv(
    [
      "Email,Name,Company,Website,City,Country",
      // A chain: three addresses for one Jo Ray (three pairs, A~B, A~C, B~C).
      "jo.ray@chain.com,Jo Ray,Chain,chain.com,Austin,US",
      "jray@chain.com,Jo Ray,Chain,chain.com,Austin,US",
      "j.ray@chain.com,Jo Ray,Chain,chain.com,Austin,US",
      // Nicknames.
      "bob.ware@nick.com,Bob Ware,Nick,nick.com,Austin,US",
      "rware@nick.com,Robert Ware,Nick,nick.com,Austin,US",
      // Plain pairs.
      "kim.lo@pair.com,Kim Lo,Pair,pair.com,Austin,US",
      "klo@pair.com,Kim Lo,Pair,pair.com,Austin,US",
      "ann.ode@pair2.com,Ann Ode,Pair Two,pair2.com,Austin,US",
      "aode@pair2.com,Ann Ode,Pair Two,pair2.com,Austin,US",
      "lee.vu@pair3.com,Lee Vu,Pair Three,pair3.com,Austin,US",
      "lvu@pair3.com,Lee Vu,Pair Three,pair3.com,Austin,US",
    ],
    "Small",
  );
}, 180_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("filters, pages and selection", () => {
  it("lists a page at a time, filters by similarity and reason, and counts what each filter would keep", async () => {
    const all = await rpc<List>("climbos_directory_candidates", { lim: 2 });
    expect(all.total).toBeGreaterThanOrEqual(7);
    expect(all.matching).toBe(all.total);
    expect(all.candidates).toHaveLength(2);
    const page2 = await rpc<List>("climbos_directory_candidates", { lim: 2, offset: 2 });
    expect(page2.candidates.map((c) => c.id)).not.toContain(all.candidates[0]!.id);
    // Whole percents, as the list shows them, and their counts.
    expect(all.candidates[0]!.pct).toBe(Math.round(all.candidates[0]!.score * 100));
    expect(all.pcts.reduce((s, x) => s + x.n, 0)).toBe(all.total);
    const nick = "Same surname at the same company, first names a nickname apart";
    expect(all.reasons.find((r) => r.reason === nick)?.n).toBe(1);
    expect(all.reasons.find((r) => r.reason === "Same name at the same company")?.n).toBeGreaterThanOrEqual(6);

    const byReason = await rpc<List>("climbos_directory_candidates", { reasons: [nick] });
    expect(byReason.matching).toBe(1);
    expect(byReason.candidates[0]!.reasons).toContain(nick);
    const top = Math.max(...all.pcts.map((p) => p.pct));
    const band = await rpc<List>("climbos_directory_candidates", { min_pct: top, max_pct: 100 });
    expect(band.matching).toBe(all.pcts.find((p) => p.pct === top)!.n);
    expect(band.candidates.every((c) => c.pct >= top)).toBe(true);
    const none = await rpc<List>("climbos_directory_candidates", { min_pct: 100, record_type: "company" });
    expect(none.matching).toBe(0);
  });

  it("a filter selects every matching pair across pages, less the ones unticked, and the dry run shows how records join", async () => {
    const all = await rpc<List>("climbos_directory_candidates", { lim: 200, reasons: ["Same name at the same company"] });
    const except = all.candidates[0]!.id;
    const dry = await rpc<{ count: number; people: number; records: number; groups: number; inline: boolean; examples: Cand[] }>("climbos_directory_bulk_decide", {
      decision: "merge",
      filter: { reasons: ["Same name at the same company"] },
      except: [except],
      dry_run: true,
    });
    expect(dry.count).toBe(all.matching - 1);
    expect(dry.people).toBe(dry.count);
    expect(dry.inline).toBe(true);
    expect(dry.examples.length).toBe(3);
    expect(dry.examples.every((e) => e.id !== except)).toBe(true);
    expect(dry.examples[0]).toHaveProperty("a");
    // A pair outside the filter, ticked by hand, comes along.
    const nick = (await rpc<List>("climbos_directory_candidates", { reasons: ["Same surname at the same company, first names a nickname apart"] })).candidates[0]!;
    const plus = await rpc<{ count: number }>("climbos_directory_bulk_decide", {
      decision: "merge",
      filter: { reasons: ["Same name at the same company"] },
      except: [except],
      include: [nick.id],
      dry_run: true,
    });
    expect(plus.count).toBe(dry.count + 1);
    // Nothing was decided by the dry run.
    expect((await rpc<List>("climbos_directory_candidates", {})).total).toBe((await rpc<List>("climbos_directory_candidates", {})).matching);
    expect((await pg.db.query("select 1 from public.directory_match_candidates where status <> 'open'")).rows).toEqual([]);
  });

  it("groups pairs into the records they join (a chain is one group)", () => {
    const p = (a: string, b: string) => ({ record_type: "person", a_key: a, b_key: b });
    expect(groupsOf([p("a", "b"), p("b", "c"), p("d", "e")])).toEqual({ records: 5, groups: 2 });
    expect(groupsOf([p("a", "b"), p("a", "b")])).toEqual({ records: 2, groups: 1 });
    expect(groupsOf([])).toEqual({ records: 0, groups: 0 });
    expect(parseFilter({ min_pct: "90.4", max_pct: 140, reasons: [], record_type: "x" })).toEqual({ record_type: null, min_pct: 90, max_pct: 100, reasons: null });
  });
});

describe("merging", () => {
  it("joins a chain (A~B, B~C) into one person, the smallest id, whatever the order", async () => {
    const ab = await pairFor("jo.ray@chain.com", "jray@chain.com");
    const bc = await pairFor("jray@chain.com", "j.ray@chain.com");
    const ac = await pairFor("jo.ray@chain.com", "j.ray@chain.com");
    expect(ab && bc && ac).toBeTruthy();
    const ids = await Promise.all(["jo.ray@chain.com", "jray@chain.com", "j.ray@chain.com"].map(async (e) => (await personOf(e))!.id));
    const r = await rpc<{ mode: string; result: BulkResult }>("climbos_directory_bulk_decide", { decision: "merge", ids: [bc.id, ab.id] });
    expect(r.mode).toBe("inline");
    expect(r.result).toMatchObject({ requested: 2, decided: 2, already_decided: 0, gone: 0, records_merged: 2 });
    const jo = await q<{ id: number; email: string; other_emails: string[] }>(
      "select id, email, other_emails from $people where email like '%@chain.com' or list_has_any(other_emails, ['jo.ray@chain.com', 'jray@chain.com', 'j.ray@chain.com'])",
    );
    expect(jo).toHaveLength(1);
    expect(jo[0]!.id).toBe(Math.min(...ids));
    expect([jo[0]!.email, ...jo[0]!.other_emails].sort()).toEqual(["j.ray@chain.com", "jo.ray@chain.com", "jray@chain.com"]);
    // Recorded as the single button would: merge change rows (b -> a), marked with the batch.
    const changes = (await pg.db.query<{ kind: string; source: string; detail: { bulk?: string }; made_by: string }>("select kind, source, detail, made_by::text from public.directory_changes where kind = 'merge' and source = 'edit' and record_key like 'e:%@chain.com'")).rows;
    expect(changes).toHaveLength(2);
    expect(changes.every((c) => c.made_by === admin && typeof c.detail.bulk === "string")).toBe(true);
    // One audit entry for the batch.
    const audit = (await pg.db.query<{ actor_id: string; details: BulkResult }>("select actor_id::text, details from public.audit_log where action = 'admin.directory_bulk_merge'")).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor_id).toBe(admin);
    expect(audit[0]!.details.decided).toBe(2);

    // The third pair (A~C) is now one record: merging it closes it without another change row.
    const again = await rpc<{ result: BulkResult }>("climbos_directory_bulk_decide", { decision: "merge", ids: [ac.id] });
    expect(again.result).toMatchObject({ decided: 0, already_one: 1 });
    expect((await pg.db.query<{ status: string }>("select status from public.directory_match_candidates where id = $1", [ac.id])).rows[0]!.status).toBe("merged");
    expect((await pg.db.query("select 1 from public.directory_changes where kind = 'merge' and record_key like 'e:%@chain.com'")).rows).toHaveLength(2);
  });

  it("is safe to run again: decided pairs are skipped and nothing is recorded twice", async () => {
    const p = await pairFor("kim.lo@pair.com", "klo@pair.com");
    const first = await runBulkDecide({ db: pg.db, model }, { ids: [p.id], decision: "merge", me: admin, batch: "t1" });
    expect(first).toMatchObject({ decided: 1, already_decided: 0 });
    const changes = async () => (await pg.db.query("select 1 from public.directory_changes where record_key like 'e:%@pair.com'")).rows.length;
    const before = await changes();
    const second = await runBulkDecide({ db: pg.db, model }, { ids: [p.id, p.id], decision: "merge", me: admin, batch: "t2" });
    expect(second).toMatchObject({ requested: 1, decided: 0, already_decided: 1 });
    expect(await changes()).toBe(before);
    expect(await q("select count(*) as n from $people where email like '%@pair.com' or list_has_any(other_emails, ['kim.lo@pair.com', 'klo@pair.com'])")).toEqual([{ n: 1 }]);
  });

  it("skips a pair whose record is no longer in the directory, and leaves it in the list", async () => {
    const stale = (
      await pg.db.query<{ id: string }>(
        "insert into public.directory_match_candidates (record_type, a_key, b_key, a_id, b_id, score, reasons) values ('person', 'e:ann.ode@pair2.com', 'e:nobody@gone.com', 1, 999999, 0.9, '[\"Same name at the same company\"]') returning id::text",
      )
    ).rows[0]!.id;
    const ok = await pairFor("ann.ode@pair2.com", "aode@pair2.com");
    const r = await runBulkDecide({ db: pg.db, model }, { ids: [stale, ok.id], decision: "merge", me: admin, batch: "t3" });
    expect(r).toMatchObject({ requested: 2, decided: 1, gone: 1 });
    expect((await pg.db.query<{ status: string }>("select status from public.directory_match_candidates where id = $1", [stale])).rows[0]!.status).toBe("open");
    expect((await pg.db.query("select 1 from public.directory_changes where record_key = 'e:nobody@gone.com'")).rows).toEqual([]);
    await pg.db.query("delete from public.directory_match_candidates where id = $1", [stale]);
  });
});

describe("not the same", () => {
  it("marks many pairs apart, recorded as separate change rows, and never merges them later", async () => {
    const bob = await pairFor("bob.ware@nick.com", "rware@nick.com");
    const lee = await pairFor("lee.vu@pair3.com", "lvu@pair3.com");
    const r = await rpc<{ result: BulkResult; summary: string }>("climbos_directory_bulk_decide", { decision: "separate", ids: [bob.id, lee.id] });
    expect(r.result).toMatchObject({ decision: "separate", decided: 2, records_merged: 0 });
    expect(r.summary).toBe("2 of 2 pairs marked not the same");
    const st = (await pg.db.query<{ status: string }>("select status from public.directory_match_candidates where id = any($1::uuid[])", [[bob.id, lee.id]])).rows;
    expect(st.map((s) => s.status)).toEqual(["separate", "separate"]);
    expect((await pg.db.query("select 1 from public.directory_changes where kind = 'separate' and detail ? 'bulk'")).rows).toHaveLength(2);
    expect(await q("select count(*) as n from $people where email in ('lee.vu@pair3.com', 'lvu@pair3.com')")).toEqual([{ n: 2 }]);
    expect((await pg.db.query("select 1 from public.audit_log where action = 'admin.directory_bulk_separate'")).rows).toHaveLength(1);
  });
});

describe("who may do it", () => {
  it("only platform owners and admins, as the single buttons", async () => {
    const r = await call("climbos_directory_bulk_decide", { decision: "merge", filter: {} }, member);
    expect(r.status).toBeGreaterThanOrEqual(400);
    const dry = await call("climbos_directory_bulk_decide", { decision: "merge", filter: {}, dry_run: true }, member);
    expect(dry.status).toBeGreaterThanOrEqual(400);
    const list = await call("climbos_directory_candidates", {}, member);
    expect(list.status).toBeGreaterThanOrEqual(400);
    // A platform admin (not owner) may.
    await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'admin', $2)", [member, admin]);
    const ok = await call("climbos_directory_bulk_decide", { decision: "merge", filter: {}, dry_run: true }, member);
    expect(ok.status).toBe(200);
    await pg.db.query("delete from public.platform_admins where user_id = $1", [member]);
    // Bad input.
    expect((await call("climbos_directory_bulk_decide", { decision: "maybe", ids: [] })).status).toBe(400);
    expect((await call("climbos_directory_bulk_decide", { decision: "merge" })).status).toBe(400);
  });
});

describe("a big batch, on a directory with thousands of pairs", () => {
  const PAIRS = 3000;

  it(
    "runs as a job with a live bar, merges 755 pairs quickly, and the list pages stay quick",
    async () => {
      const lines = ["Email,Name,Company,Website,City,Country"];
      for (let i = 0; i < PAIRS; i++) {
        const w = word(i);
        const [first, last] = [cap(word(i + 7)), cap(w)];
        lines.push(`${first.toLowerCase()}.${w}@${w}corp.com,${first} ${last},${cap(w)} Corp,${w}corp.com,Denver,US`);
        lines.push(`${first[0]!.toLowerCase()}${w}@${w}corp.com,${first} ${last},${cap(w)} Corp,${w}corp.com,Denver,US`);
      }
      let t = Date.now();
      await importCsv(lines, "Seeded");
      const importMs = Date.now() - t;
      const filter = { record_type: "person", min_pct: 90, max_pct: 90, reasons: ["Same name at the same company"] };

      t = Date.now();
      const page = await rpc<List>("climbos_directory_candidates", { lim: 50, offset: 1500, ...filter });
      const pageMs = Date.now() - t;
      expect(page.matching).toBeGreaterThanOrEqual(PAIRS);
      expect(page.candidates).toHaveLength(50);

      // 755 pairs, chosen as "every pair matching" less the ones unticked.
      const ids = (await pg.db.query<{ id: string }>("select id::text from public.directory_match_candidates where status = 'open' and a_key like '%corp.com' order by id")).rows.map((r) => r.id);
      const except = ids.slice(755);
      t = Date.now();
      const dry = await rpc<{ count: number; groups: number; inline: boolean }>("climbos_directory_bulk_decide", { decision: "merge", filter, except, dry_run: true });
      const dryMs = Date.now() - t;
      expect(dry.count).toBe(755 + (page.matching - ids.length));
      expect(dry.inline).toBe(false);

      t = Date.now();
      const started = await rpc<{ mode: string; job_id: string; count: number }>("climbos_directory_bulk_decide", { decision: "merge", filter, except });
      expect(started.mode).toBe("job");
      await makeLocalBulkDecide({ pg, model, progressEveryMs: 5 })({ directory_job_id: started.job_id }, helpers());
      const jobMs = Date.now() - t;
      const job = (await pg.db.query<{ status: string; error: string | null; result: BulkResult & { detail: string; history: string[] } }>("select status, error, result from public.directory_jobs where id = $1", [started.job_id])).rows[0]!;
      expect(job.error).toBeNull();
      expect(job.status).toBe("done");
      expect(job.result.decided).toBe(started.count);
      // (A chain left from the small set, run alone, merges three records with two pairs.)
      expect(job.result.records_merged).toBeGreaterThanOrEqual(755);
      expect(job.result.detail).toMatch(/pairs merged/);
      // The bar went through its stages (each one reported to the page every few milliseconds here, half a second in the app).
      expect(job.result.history).toEqual(["Checking pairs", "Recording decisions", "Merging records"]);
      const outcomes = (await pg.db.query<{ outcome: string; n: number }>("select outcome, count(*)::int as n from climbos_local.directory_bulk_items where job_id = $1 group by 1", [started.job_id])).rows;
      expect(outcomes).toEqual([{ outcome: "merged", n: started.count }]);
      expect((await pg.db.query("select 1 from public.audit_log where action = 'admin.directory_bulk_merge' and target_id = $1", [started.job_id])).rows).toHaveLength(1);
      expect(await q("select count(*) as n from $people where email like '%corp.com'")).toEqual([{ n: 2 * PAIRS - 755 }]);

      // The rest (2,245 and more) in one go, inline-free: everything still open that matches.
      t = Date.now();
      const rest = await rpc<{ mode: string; job_id: string; count: number }>("climbos_directory_bulk_decide", { decision: "merge", filter });
      await makeLocalBulkDecide({ pg, model, progressEveryMs: 50 })({ directory_job_id: rest.job_id }, helpers());
      const restMs = Date.now() - t;
      expect((await pg.db.query<{ status: string }>("select status from public.directory_jobs where id = $1", [rest.job_id])).rows[0]!.status).toBe("done");
      expect(await q("select count(*) as n from $people where email like '%corp.com'")).toEqual([{ n: PAIRS }]);

      // Up to BULK_INLINE_MAX run in the request.
      expect(BULK_INLINE_MAX).toBeGreaterThanOrEqual(200);

      // Undo the first batch from the merge log (unmerge.ts), as a job: its people are separate records again.
      t = Date.now();
      const undo = await rpc<{ mode: string; job_id: string; count: number }>("climbos_directory_unmerge", { entry: started.job_id });
      expect(undo.mode).toBe("job");
      await makeLocalBulkUnmerge({ pg, model, progressEveryMs: 50 })({ directory_job_id: undo.job_id }, helpers());
      const undoMs = Date.now() - t;
      const undone = (await pg.db.query<{ status: string; result: { undone: number; records_back: number } }>("select status, result from public.directory_jobs where id = $1", [undo.job_id])).rows[0]!;
      expect(undone.status).toBe("done");
      expect(undone.result.undone).toBe(started.count);
      expect(await q("select count(*) as n from $people where email like '%corp.com'")).toEqual([{ n: PAIRS + started.count }]);
      console.log(
        `[bulk] ${PAIRS} pairs seeded (import ${importMs} ms); list page ${pageMs} ms; dry run ${dryMs} ms; ` +
          `${started.count} merged as a job in ${jobMs} ms; ${rest.count} more in ${restMs} ms; the first ${started.count} undone as a job in ${undoMs} ms`,
      );
    },
    600_000,
  );
});
