import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import type { EmailCheck } from "@climbos/leads";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, RestError, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpc } from "./rpc";
import { DirectoryStore } from "./store";
import { lastArrival, resetArrivals } from "../sync/arrivals";

// Enrich on Directory people in Find (enrich-now.ts): the Directory record
// itself is updated as change rows (synced to the team) and folded into the
// merged records; nobody is added to leads. Fresh checks are skipped unless
// forced, LinkedIn searches are paid (an Owner or Admin's tick only), and the
// web search and mail checks are stubs.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let owner: string;
let member: string;
let ws: string;
let tmp: string;
let checks: string[] = [];
let searches: string[] = [];

const ROWS = [
  "Name,Email,Title,Company,Website,Phone,LinkedIn,City,State,Country",
  "Amy Ash,amy@alpha.io,Chief Executive Officer,Alpha,alpha.io,+1 512 555 0001,https://linkedin.com/in/amy-ash,Austin,TX,US",
  "Ben Birch,ben@alpha.io,VP Sales,Alpha,alpha.io,,,Austin,TX,US",
  "Cal Cedar,cal@beta.co,Engineer,Beta,beta.co,,,Denver,CO,US",
  // One name only: a profile can match the first name and the company, not more (a possible match).
  "Dee,dee@gamma.io,Founder,Gamma,gamma.io,,,Boise,ID,US",
  // A catch-all mail server: the check can't say.
  "Eve Elm,eve@delta.io,Engineer,Delta,delta.io,,,Austin,TX,US",
];

const req = (sub: string, body: unknown): RestRequest => ({ method: "POST", path: "", query: new URLSearchParams(), headers: {}, body, role: "authenticated", claims: { sub, email: "x@example.test" } });

let d: ReturnType<typeof directoryRpc>;
const call = async <T = unknown>(name: string, body: unknown, sub = owner): Promise<T> => (await handleRest(pg, () => schema, { ...req(sub, body), path: `rpc/${name}` }, d.rpc)).body as T;
const run = async (body: Record<string, unknown>, sub = owner) => {
  const { job_request_id } = await call<{ job_request_id: string }>("climbos_directory_enrich_now", { ws, ...body }, sub);
  await d.enrichNowTask({ request_id: job_request_id, workspace_id: ws }, { job: { attempts: 1, max_attempts: 3 } });
  return (await pg.db.query<{ status: string; result: any; error: string | null }>("select status, result, error from public.job_requests where id = $1", [job_request_id])).rows[0]!;
};
const idOf = async (email: string) => {
  const c = await model.connect();
  try {
    return Number((await rows<{ id: number }>(c, `select id from ${model.store.visibleSql()} where email = '${email}'`))[0]!.id);
  } finally {
    c.closeSync();
  }
};
const texts = (r: { result: any }, id: number) => (r.result.items as { ref: string; outcomes: { text: string }[] }[]).find((i) => i.ref === `directory:${id}`)!.outcomes.map((o) => o.text);

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-enrich-now-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  owner = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.test', '{}') returning id")).rows[0]!.id;
  member = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('member@example.test', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [owner]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  d = directoryRpc({
    pg,
    store,
    model,
    enrich: {
      checkEmail: async (email): Promise<EmailCheck> => (
        checks.push(email), { email, status: email.endsWith("@delta.io") ? "unknown" : "valid", reason: "", checks: { syntax: true, disposable: false, role: false, mx: true, mxHosts: [] } }
      ),
      reacher: null,
      searchService: async () =>
        ({
          available: true,
          forPurpose: () => async (q: string) => {
            searches.push(q);
            if (q.includes("Ben Birch")) return [{ title: "Ben Birch - VP Sales - Alpha | LinkedIn", url: "https://www.linkedin.com/in/ben-birch-example", snippet: "Ben Birch. VP Sales at Alpha. Austin, Texas." }];
            if (q.includes('"Dee"')) return [{ title: "Dee - Founder - Gamma | LinkedIn", url: "https://www.linkedin.com/in/dee-gamma", snippet: "Founder at Gamma." }];
            return [];
          },
        }) as never,
    },
  });
  ws = (await handleRest(pg, () => schema, { ...req(owner, { ws_name: "Find", ws_slug: "find" }), path: "rpc/create_workspace" })).body as string;
  await pg.db.query("insert into public.team_members (user_id, role) values ($1, 'member') on conflict (user_id) do update set role = 'member'", [member]);
  const f = join(tmp, "people.csv");
  writeFileSync(f, ROWS.join("\n"));
  const pv = await call<{ headers: string[] }>("climbos_directory_preview", { path: f });
  const { job_id } = await call<{ job_id: string }>("climbos_directory_import_local", { name: "Fixture set", path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
  await makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, freeBytes: () => 1e12, model })({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } });
}, 120_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

describe("climbos_directory_enrich_now", () => {
  it("estimates first: the LinkedIn searches the tick would add, against the workspace's searches", async () => {
    const r = await run({ person_ids: [await idOf("ben@alpha.io"), await idOf("cal@beta.co")], dry_run: true });
    expect(r.status).toBe("done");
    expect(r.result.estimate.rows).toEqual([expect.objectContaining({ provider: "web_search", calls: 2, source: "workspace", fits: true })]);
    expect(checks).toEqual([]);
  });

  it("updates the Directory record as change rows, free sources only without the tick, and adds nobody to leads", async () => {
    const ben = await idOf("ben@alpha.io");
    const before = (await pg.db.query<{ n: number }>("select count(*)::int n from public.directory_changes")).rows[0]!.n;
    const r = await run({ person_ids: [ben] }, member);
    expect(r.status).toBe("done");
    expect(texts(r, ben)).toEqual(["Other records: nothing to add", "Email checked: valid", "Find the LinkedIn profile (Web search (Serper or DataForSEO)) is paid, not included"]);
    expect(checks).toEqual(["ben@alpha.io"]);
    expect(searches).toEqual([]);
    const rows = (await pg.db.query<{ field: string; value: string; source: string; made_by: string; workspace_id: string }>("select field, value, source, made_by, workspace_id from public.directory_changes order by made_at desc limit 1")).rows;
    expect((await pg.db.query<{ n: number }>("select count(*)::int n from public.directory_changes")).rows[0]!.n).toBe(before + 1);
    expect(rows[0]).toMatchObject({ field: "email_status", value: "valid", source: "email_check", made_by: member, workspace_id: ws });
    expect((await pg.db.query("select 1 from public.contacts where workspace_id = $1", [ws])).rows).toHaveLength(0);
  });

  it("skips an email checked within the window unless forced", async () => {
    checks = [];
    const ben = await idOf("ben@alpha.io");
    expect(texts(await run({ person_ids: [ben] }), ben)).toContain("Email verified today, skipped");
    expect(checks).toEqual([]);
    await run({ person_ids: [ben], force: true });
    expect(checks).toEqual(["ben@alpha.io"]);
  });

  it("with the tick (Owner or Admin only): finds the LinkedIn profile and folds it into the merged record", async () => {
    const ben = await idOf("ben@alpha.io");
    await expect(call("climbos_directory_enrich_now", { ws, person_ids: [ben], include_paid: true }, member)).rejects.toThrow(RestError);
    const r = await run({ person_ids: [ben], include_paid: true });
    expect(texts(r, ben)).toContain("LinkedIn saved");
    expect(r.result.paid_used).toEqual({ web_search: 1 });
    // The cost line says what was paid and what it bought (counts, never prices).
    expect(r.result.cost).toBe("Paid: 1 web search: LinkedIn saved.");
    expect(r.result.message).toBe("Enrichment done: 1 updated. Paid: 1 web search: LinkedIn saved.");
    expect(r.result.touched).toEqual({ directory_person_ids: [ben] });
    expect(searches).toHaveLength(1);
    const c = await model.connect();
    try {
      const got = (await rows<{ linkedin_url: string }>(c, `select linkedin_url from ${model.store.visibleSql()} where id = ${ben}`))[0]!;
      expect(String(got.linkedin_url)).toContain("linkedin.com/in/ben-birch-example");
    } finally {
      c.closeSync();
    }
    expect((await pg.db.query("select 1 from public.contacts where workspace_id = $1", [ws])).rows).toHaveLength(0);
  });

  it("the Find search shows the saved LinkedIn at once, without a rebuild", async () => {
    const ben = await idOf("ben@alpha.io");
    const res = await call<{ people: { id: number; linkedin_url: string | null }[] }>("climbos_directory_search", { ws, keywords: "Ben Birch", limit: 5 });
    expect(res.people.find((p) => p.id === ben)?.linkedin_url).toContain("linkedin.com/in/ben-birch-example");
  });

  it("a possible match is kept for review, not saved, and the dialog says so; Accept saves it", async () => {
    const dee = await idOf("dee@gamma.io");
    searches = [];
    const r = await run({ person_ids: [dee], include_paid: true });
    expect(texts(r, dee)).toContain("Possible LinkedIn: review");
    expect(r.result.cost).toBe("Paid: 1 web search: Possible LinkedIn to review.");
    const find = async () => (await call<{ people: any[] }>("climbos_directory_search", { ws, ids: [dee], limit: 5 })).people.find((p) => p.id === dee);
    expect((await find()).linkedin_url).toBeNull();
    expect((await find()).linkedin_candidate).toMatchObject({ url: "https://www.linkedin.com/in/dee-gamma" });

    // Never paid twice: a re-run (even forced) within 30 days reuses the stored search.
    const again = await run({ person_ids: [dee], include_paid: true, force: true });
    expect(searches).toHaveLength(1);
    expect(again.result.paid_used).toEqual({});
    expect(again.result.cost).toBe("");
    expect(texts(again, dee).join(" ")).toMatch(/LinkedIn search from .* reused, no new charge: Possible LinkedIn: review/);
    const est = await run({ person_ids: [dee], include_paid: true, dry_run: true });
    expect(est.result.estimate.rows).toEqual([]);

    // A member who can edit accepts it: saved to the record at once, and no longer suggested.
    await expect(call("climbos_directory_linkedin_decide", { ws, id: dee, url: "https://www.linkedin.com/in/other", decision: "accept" }, member)).rejects.toThrow(RestError);
    await call("climbos_directory_linkedin_decide", { ws, id: dee, url: "https://www.linkedin.com/in/dee-gamma", decision: "accept" }, member);
    expect((await find()).linkedin_url).toBe("https://www.linkedin.com/in/dee-gamma");
    expect((await find()).linkedin_candidate).toBeNull();
  });

  it("an email no server will confirm is stored as checked with its date (can't verify), not 'not checked'", async () => {
    const eve = await idOf("eve@delta.io");
    const r = await run({ person_ids: [eve] });
    expect(texts(r, eve)).toContain("Email checked: can't verify (catch-all, or the server won't say)");
    const p = (await call<{ people: any[] }>("climbos_directory_search", { ws, keywords: "Eve Elm", limit: 5 })).people.find((x) => x.id === eve);
    expect(p.email_status).toBe("unverified");
    expect(new Date(p.email_checked_at).toDateString()).toBe(new Date().toDateString());
    // A person never checked has no date.
    const cal = (await call<{ people: any[] }>("climbos_directory_search", { ws, keywords: "Cal Cedar", limit: 5 })).people[0];
    expect(cal.email_checked_at).toBeNull();
  });

  it("a teammate's change rows arriving by sync are folded in and announced to the window (sync center's lastAppliedAt)", async () => {
    resetArrivals();
    const cal = await idOf("cal@beta.co");
    // As sync writes them: rows in directory_changes made on another Mac, not yet applied here.
    await pg.db.query(
      `insert into public.directory_changes (record_key, person_id, kind, field, value, source, confidence, made_by, workspace_id)
       values ('e:cal@beta.co', 999999, 'edit', 'title', 'Staff Engineer', 'edit', 1, $1, $2)`,
      [owner, ws],
    );
    model.startAutoApply(50);
    try {
      await expect.poll(() => lastArrival().at, { timeout: 20_000 }).not.toBeNull();
    } finally {
      await model.stop();
    }
    const p = (await call<{ people: any[] }>("climbos_directory_search", { ws, ids: [cal], limit: 1 })).people[0];
    expect(p.job_title).toBe("Staff Engineer");
    resetArrivals();
  });

  it("all matching: everyone a Find search matches", async () => {
    const r = await run({ filters: { keywords: "alpha" }, dry_run: true });
    expect(r.result.estimate.targets).toBe(2);
  });
});
