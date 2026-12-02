import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, RestError, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { makeLocalBulkDecide } from "./bulk";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryImport, type ImportTask } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpcOverrides } from "./rpc";
import { DirectoryStore } from "./store";
import { makeLocalBulkUnmerge, type LogEntry, type UnmergeResult } from "./unmerge";

// Undo for Directory merges (unmerge.ts, merged.ts): the merge log, a single merge undone with its workspace link
// moved back, a bulk batch of hundreds with chains (A~B~C) undone as a job, undo after a full rebuild, the 30 days,
// who may do it, and an unmerge arriving from a teammate's Mac.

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
let ws: string;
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
}

async function q<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const c = await model.connect();
  try {
    return await rows<T>(c, sql.replaceAll("$people", store.visibleSql()));
  } finally {
    c.closeSync();
  }
}
const count = async (where: string) => Number((await q<{ n: number }>(`select count(*) as n from $people where ${where}`))[0]!.n);
const pairFor = async (a: string, b: string) =>
  (await pg.db.query<{ id: string; status: string }>("select id::text, status from public.directory_match_candidates where (a_key, b_key) in (($1, $2), ($2, $1))", [`e:${a}`, `e:${b}`])).rows[0]!;
const personOf = async (email: string) =>
  (await q<{ id: number; email: string; other_emails: string[] | null; title: string | null }>(`select id, email, other_emails, title from $people where email = '${email}' or list_contains(other_emails, '${email}')`))[0];
const log = async () => (await rpc<{ entries: LogEntry[]; days: number; total: number }>("climbos_directory_merge_log", { lim: 50 })).entries;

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
  tmp = mkdtempSync(join(tmpdir(), "dir-unmerge-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{\"full_name\": \"Olive Owner\"}') returning id")).rows[0]!.id;
  member = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('member@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  overrides = directoryRpcOverrides({ pg, store, model });
  task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, progressEveryMs: 10, freeBytes: () => 1e12, model });
  ws = (await handleRest(pg, () => schema, req("rpc/create_workspace", { ws_name: "One", ws_slug: "one" }, admin))).body as string;
  await importCsv(
    [
      "Email,Name,Title,Company,Website,City,Country",
      "kim.lo@single.com,Kim Lo,Analyst,Single,single.com,Austin,US",
      "klo@single.com,Kim Lo,Lead Analyst,Single,single.com,Austin,US",
      "ann.ode@rebuild.com,Ann Ode,CEO,Rebuild,rebuild.com,Austin,US",
      "aode@rebuild.com,Ann Ode,Founder,Rebuild,rebuild.com,Austin,US",
      "lee.vu@old.com,Lee Vu,CTO,Old,old.com,Austin,US",
      "lvu@old.com,Lee Vu,CTO,Old,old.com,Austin,US",
      "mo.ray@sync.com,Mo Ray,COO,Sync,sync.com,Austin,US",
      "mray@sync.com,Mo Ray,COO,Sync,sync.com,Austin,US",
    ],
    "Small",
  );
}, 180_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("a single merge", () => {
  it("is in the merge log, and Undo splits the records, moves the linked contact back and reopens the pair", async () => {
    const pair = await pairFor("kim.lo@single.com", "klo@single.com");
    const before = await Promise.all(["kim.lo@single.com", "klo@single.com"].map(async (e) => (await personOf(e))!));
    // The second Kim is in a workspace already.
    await rpc("directory_add_to_leads", { ws, people: [before[1]!.id] });
    const contact = (await pg.db.query<{ id: string }>("select id from public.contacts where email = 'klo@single.com'")).rows[0]!.id;

    const decided = await rpc<{ decided: string; entry: string }>("climbos_directory_decide", { id: pair.id, decision: "merge" });
    expect(decided.entry).toBeTruthy();
    expect(await count("email like '%@single.com'")).toBe(1);
    const linked = async () => (await pg.db.query<{ source: Record<string, string> }>("select source from public.contacts where id = $1", [contact])).rows[0]!.source;
    expect(Number((await linked()).person_id)).toBe(Math.min(before[0]!.id, before[1]!.id));
    expect((await linked()).origin_key).toBe("e:klo@single.com");

    const entry = (await log()).find((e) => e.id === decided.entry)!;
    expect(entry).toMatchObject({ kind: "single", record_type: "person", pairs: 1, records: 2, can_undo: true, undone_pairs: 0, made_by: { id: admin, name: "Olive Owner" } });
    expect(entry.examples[0]!.a.key).toBe("e:kim.lo@single.com");

    const dry = await rpc<{ count: number; records: number; groups: number; inline: boolean }>("climbos_directory_unmerge", { entry: decided.entry, dry_run: true });
    expect(dry).toMatchObject({ count: 1, records: 2, groups: 1, inline: true });
    const r = await rpc<{ mode: string; result: UnmergeResult; summary: string }>("climbos_directory_unmerge", { entry: decided.entry });
    expect(r.mode).toBe("inline");
    expect(r.result).toMatchObject({ undone: 1, records_back: 1, contacts: 1, reopened: 1 });
    expect(r.summary).toMatch(/1 merge undone/);

    // Two people again, each with their own title, ids as before.
    const after = await q<{ id: number; email: string; other_emails: string[] | null; title: string }>("select id, email, other_emails, title from $people where email like '%@single.com' order by id");
    expect(after.map((p) => [p.id, p.email, p.other_emails])).toEqual(
      [...before].sort((x, y) => x.id - y.id).map((p) => [p.id, p.email, null]),
    );
    expect(after.find((p) => p.email === "klo@single.com")!.title).toBe("Lead Analyst");
    // The workspace contact is linked to the record it was added from again.
    expect(Number((await linked()).person_id)).toBe(before[1]!.id);
    expect((await linked()).record_key).toBe("e:klo@single.com");
    // The pair is back for review; the log says who undid it; the audit has it as the person.
    expect((await pairFor("kim.lo@single.com", "klo@single.com")).status).toBe("open");
    expect((await log()).find((e) => e.id === decided.entry)).toMatchObject({ undone_pairs: 1, can_undo: false, undone_by: { id: admin } });
    expect((await pg.db.query("select actor_id::text from public.audit_log where action = 'admin.directory_unmerge' and target_id = $1", [decided.entry])).rows).toEqual([{ actor_id: admin }]);
    // Undoing again says so.
    expect((await call("climbos_directory_unmerge", { entry: decided.entry })).body).toMatchObject({ message: "That merge was already undone." });
    // Searching finds both again.
    expect(await count("email = 'klo@single.com'")).toBe(1);
  });
});

describe("after a full rebuild", () => {
  it("keeps the merge through the rebuild, and Undo still splits the records (and they stay split after another)", async () => {
    const pair = await pairFor("ann.ode@rebuild.com", "aode@rebuild.com");
    const { entry } = await rpc<{ entry: string }>("climbos_directory_decide", { id: pair.id, decision: "merge" });
    await model.rebuild({ onProgress: () => {}, mode: "full" });
    expect(await count("email like '%@rebuild.com'")).toBe(1);
    // An incremental rebuild (the dirty-id path) keeps it too.
    await model.rebuild({ onProgress: () => {} });
    expect(await count("email like '%@rebuild.com'")).toBe(1);
    await rpc("climbos_directory_unmerge", { entry });
    expect(await count("email like '%@rebuild.com'")).toBe(2);
    await model.rebuild({ onProgress: () => {}, mode: "full" });
    expect(await count("email like '%@rebuild.com'")).toBe(2);
    expect(await count("email like '%@single.com'")).toBe(2);
  });
});

describe("the 30 days and who may undo", () => {
  it("shows an older merge without Undo, refuses it, and only platform owners and admins may undo", async () => {
    const pair = await pairFor("lee.vu@old.com", "lvu@old.com");
    const { entry } = await rpc<{ entry: string }>("climbos_directory_decide", { id: pair.id, decision: "merge" });
    expect((await call("climbos_directory_merge_log", {}, member)).status).toBeGreaterThanOrEqual(400);
    expect((await call("climbos_directory_unmerge", { entry, dry_run: true }, member)).status).toBeGreaterThanOrEqual(400);
    expect((await call("climbos_directory_unmerge", { entry }, member)).status).toBeGreaterThanOrEqual(400);
    await pg.db.query("update public.directory_changes set made_at = now() - interval '31 days' where id = $1", [entry]);
    expect((await log()).find((e) => e.id === entry)).toMatchObject({ can_undo: false, undone_pairs: 0 });
    const r = await call("climbos_directory_unmerge", { entry });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ message: "Merges can be undone for 30 days. This one is older." });
    expect(await count("email like '%@old.com'")).toBe(1);
  });
});

describe("an unmerge from a teammate's Mac", () => {
  it("is a change row with keys only, and folding it in here splits the records the same way", async () => {
    const pair = await pairFor("mo.ray@sync.com", "mray@sync.com");
    const { entry } = await rpc<{ entry: string }>("climbos_directory_decide", { id: pair.id, decision: "merge" });
    expect(await count("email like '%@sync.com'")).toBe(1);
    // What sync brings: the row as another Mac wrote it (no local ids), written with triggers off, folded in by the
    // engine's auto-apply.
    const merge = (await pg.db.query<{ record_key: string; value: string }>("select record_key, value from public.directory_changes where id = $1", [entry])).rows[0]!;
    await model.addChanges([{ record_key: merge.record_key, kind: "unmerge", value: merge.value, source: "edit", made_by: member, detail: { merge: entry, bulk: "from-mac-b", entry } }]);
    expect(await model.pendingCount()).toBe(1);
    const r = await model.applyPending();
    expect(r.unmerged).toBe(1);
    expect(await count("email like '%@sync.com'")).toBe(2);
    expect((await log()).find((e) => e.id === entry)).toMatchObject({ undone_pairs: 1, undone_by: { id: member } });
    // The same merge and unmerge arriving together on a Mac that never folded the merge in: nothing merges.
    const pair2 = (await pg.db.query<{ a_key: string; b_key: string }>("select a_key, b_key from public.directory_match_candidates where id = $1", [pair.id])).rows[0]!;
    const [m2] = await model.addChanges([{ record_key: pair2.b_key, kind: "merge", value: pair2.a_key, source: "edit", made_by: member, detail: { bulk: "late" } }]);
    await model.addChanges([{ record_key: pair2.b_key, kind: "unmerge", value: pair2.a_key, source: "edit", made_by: member, detail: { merge: m2, entry: "late" } }]);
    await model.applyPending();
    expect(await count("email like '%@sync.com'")).toBe(2);
  });
});

describe("a bulk batch of hundreds, with chains", () => {
  const CHAINS = 150;
  const PAIRS = 300;

  it(
    "undoes a whole batch as a job with a live bar, chains A~B~C included",
    async () => {
      // 150 chains of three addresses for one person (pairs A~B and B~C) and 300 plain pairs: 600 pairs.
      const lines = ["Email,Name,Title,Company,Website,City,Country"];
      for (let i = 0; i < CHAINS; i++) {
        const w = word(i + 5000);
        const [first, last] = [cap(word(i + 11)), cap(w)];
        lines.push(`${first.toLowerCase()}.${w}@${w}chain.com,${first} ${last},CEO,${cap(w)} Chain,${w}chain.com,Denver,US`);
        lines.push(`${first[0]!.toLowerCase()}${w}@${w}chain.com,${first} ${last},Founder,${cap(w)} Chain,${w}chain.com,Denver,US`);
        lines.push(`${first.toLowerCase()}${w}@${w}chain.com,${first} ${last},Owner,${cap(w)} Chain,${w}chain.com,Denver,US`);
      }
      for (let i = 0; i < PAIRS; i++) {
        const w = word(i);
        const [first, last] = [cap(word(i + 7)), cap(w)];
        lines.push(`${first.toLowerCase()}.${w}@${w}corp.com,${first} ${last},CFO,${cap(w)} Corp,${w}corp.com,Denver,US`);
        lines.push(`${first[0]!.toLowerCase()}${w}@${w}corp.com,${first} ${last},Finance,${cap(w)} Corp,${w}corp.com,Denver,US`);
      }
      await importCsv(lines, "Seeded");
      const people = 3 * CHAINS + 2 * PAIRS;
      expect(await count("email like '%chain.com' or email like '%corp.com'")).toBe(people);
      // A~B and B~C of each chain (not A~C), and every plain pair.
      const chainPairs = (
        await pg.db.query<{ id: string; a_key: string; b_key: string }>("select id::text, a_key, b_key from public.directory_match_candidates where status = 'open' and a_key like '%chain.com'")
      ).rows;
      const byChain = new Map<string, typeof chainPairs>();
      for (const p of chainPairs) byChain.set(p.a_key.split("@")[1]!, [...(byChain.get(p.a_key.split("@")[1]!) ?? []), p]);
      const picked = [...byChain.values()].flatMap((list) => list.slice(0, 2));
      const plain = (await pg.db.query<{ id: string }>("select id::text from public.directory_match_candidates where status = 'open' and a_key like '%corp.com'")).rows;
      const ids = [...picked.map((p) => p.id), ...plain.map((p) => p.id)];
      expect(ids.length).toBeGreaterThanOrEqual(2 * CHAINS + PAIRS - 10);

      // Workspace contacts from people that the merge folds away (the larger id of their pair) follow the kept records.
      const sample = (await q<{ id: number }>("select max(id) as id from $people where email like '%corp.com' group by company_domain order by 1 limit 5")).map((p) => Number(p.id));
      await rpc("directory_add_to_leads", { ws, people: sample });
      const started = await rpc<{ mode: string; job_id: string }>("climbos_directory_bulk_decide", { decision: "merge", ids });
      expect(started.mode).toBe("job");
      await makeLocalBulkDecide({ pg, model, progressEveryMs: 5 })({ directory_job_id: started.job_id }, helpers());
      const merged = await count("email like '%chain.com' or email like '%corp.com'");
      expect(merged).toBeLessThanOrEqual(CHAINS + PAIRS + 10);
      const moved = (await pg.db.query<{ pid: string }>("select source ->> 'person_id' as pid from public.contacts where source ->> 'kind' = 'directory' and email like '%corp.com'")).rows;
      expect(moved.filter((m) => sample.includes(Number(m.pid)))).toEqual([]);

      const entry = (await log()).find((e) => e.id === started.job_id)!;
      expect(entry).toMatchObject({ kind: "bulk", pairs: ids.length, can_undo: true });
      const dry = await rpc<{ count: number; groups: number; records: number; inline: boolean }>("climbos_directory_unmerge", { entry: started.job_id, dry_run: true });
      expect(dry).toMatchObject({ count: ids.length, inline: false });

      const t = Date.now();
      const undo = await rpc<{ mode: string; job_id: string; count: number }>("climbos_directory_unmerge", { entry: started.job_id });
      expect(undo.mode).toBe("job");
      await makeLocalBulkUnmerge({ pg, model, progressEveryMs: 5 })({ directory_job_id: undo.job_id }, helpers());
      const undoMs = Date.now() - t;
      const job = (await pg.db.query<{ status: string; error: string | null; result: UnmergeResult & { history: string[]; detail: string } }>("select status, error, result from public.directory_jobs where id = $1", [undo.job_id])).rows[0]!;
      expect(job.error).toBeNull();
      expect(job.status).toBe("done");
      expect(job.result.history).toEqual(["Recording the undo", "Splitting records"]);
      expect(job.result.undone).toBe(ids.length);
      expect(job.result.detail).toMatch(/merges undone/);

      // Every person is their own record again, chains included.
      expect(await count("email like '%chain.com' or email like '%corp.com'")).toBe(people);
      expect(await count("(email like '%chain.com' or email like '%corp.com') and other_emails is not null")).toBe(0);
      // The pairs are back for review; the audit has one entry for the batch.
      const open = (await pg.db.query<{ n: number }>("select count(*)::int as n from public.directory_match_candidates where id = any($1::uuid[]) and status = 'open'", [ids])).rows[0]!.n;
      expect(open).toBe(ids.length);
      expect((await pg.db.query("select 1 from public.audit_log where action = 'admin.directory_bulk_unmerge' and target_id = $1", [started.job_id])).rows).toHaveLength(1);
      // Linked contacts each point at a record that exists and carries their address.
      const linked = (await pg.db.query<{ email: string; pid: string }>("select email, source ->> 'person_id' as pid from public.contacts where source ->> 'kind' = 'directory' and email like '%corp.com'")).rows;
      expect(linked).toHaveLength(5);
      for (const l of linked) expect((await personOf(l.email))!.id).toBe(Number(l.pid));
      expect(linked.map((l) => Number(l.pid)).sort()).toEqual([...sample].sort());
      console.log(`[unmerge] ${ids.length} pairs (${CHAINS} chains of three, ${PAIRS} plain pairs) undone as a job in ${undoMs} ms`);
    },
    600_000,
  );
});
