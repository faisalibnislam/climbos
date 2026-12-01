import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guessDirectoryMapping } from "@climbos/leads/directory";
import { JOBS_SCHEMA } from "../jobs";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { handleRest, type RestRequest } from "../local-supabase/rest";
import { loadSchema, type SchemaCache } from "../local-supabase/schema";
import { openDuck, rows, type Duck } from "./duck";
import { makeLocalDirectoryImport } from "./import";
import { LOCAL_DIRECTORY_SQL } from "./index";
import { DirectoryModel } from "./merged";
import { directoryRpc } from "./rpc";
import { pagePhones, type AddMatchingTask } from "./search";
import { DirectoryStore } from "./store";

// climbos_directory_search, _suggest and _add_matching over the merged
// directory: filters, facets, sorting, cursor paging, full contact details,
// saved searches and the add-matching job.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let schema: SchemaCache;
let duck: Duck;
let store: DirectoryStore;
let model: DirectoryModel;
let rpcs: ReturnType<typeof directoryRpc>["rpc"];
let addMatching: AddMatchingTask;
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
const rpc = async <T = unknown>(name: string, body: unknown = {}) => (await handleRest(pg, () => schema, req("POST", `rpc/${name}`, body), rpcs)).body as T;

type Person = { id: number; full_name: string; job_title: string; seniority: string; department: string; country: string; state: string; email: string | null; email_masked: string; phone: string | null; phone_display: string | null; has_phone: boolean; email_class: string; has_email: boolean; linkedin_url: string | null; in_workspace: boolean; contact_id: string | null; company: { name: string; industry: string | null; employees: number | null; revenue: number | null } };
type Result = { total: number; totalIsEstimate: boolean; people: Person[]; facets: Record<string, { value: string; count: number }[]>; nextCursor: string | null; tookMs: number };
const search = (body: Record<string, unknown>) => rpc<Result>("climbos_directory_search", { ws, ...body });

const ROWS = [
  "Name,Email,Title,Company,Website,Phone,LinkedIn,City,State,Country,Industry,Employees,Revenue,Technologies",
  "Amy Ash,amy@alpha.io,Chief Executive Officer,Alpha,alpha.io,+1 512 555 0001,https://linkedin.com/in/amy-ash,Austin,TX,US,Software,51-200,$12M,\"react, aws\"",
  "Ben Birch,ben@alpha.io,VP Sales,Alpha,alpha.io,,,Austin,TX,US,Software,51-200,$12M,\"react, aws\"",
  "Cal Cedar,cal@alpha.io,Software Engineer,Alpha,alpha.io,,,Austin,TX,US,Software,51-200,$12M,\"react, aws\"",
  "Dee Dale,dee@beta.co,Head of Marketing,Beta,beta.co,,,Denver,CO,US,Retail,11-50,800000,shopify",
  "Eve Elm,eve@beta.co,Marketing Manager,Beta,beta.co,,,Denver,CO,US,Retail,11-50,800000,shopify",
  "Fay Fir,fay@gamma.ca,Founder,Gamma,gamma.ca,,,Toronto,ON,CA,Software,1-10,,",
  "Gus Gum,gus@gmail.com,Plumber,Gus Plumbing,,,,Toronto,ON,CA,,,,",
  "Hal Hazel,hal@delta.com.au,Account Executive,Delta,delta.com.au,,,Sydney,NSW,AU,Finance,5000,1.5B,salesforce",
  "Ivy Ivy,ivy@delta.com.au,Senior Accountant,Delta,delta.com.au,,,Sydney,NSW,AU,Finance,5000,1.5B,salesforce",
  "Jon Juniper,jon@epsilon.com,Sales Intern,Epsilon,epsilon.com,,,Austin,TX,US,Retail,201-500,40M,",
  "Kit Kale,kit@epsilon.com,Chief Financial Officer,Epsilon,epsilon.com,,,Austin,TX,US,Retail,201-500,40M,",
  "Uma UK,uma@london.co.uk,CEO,London Ltd,london.co.uk,,,London,,United Kingdom,Software,11-50,,",
];

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-search-"));
  pg = await openLocalPg(null, MIGRATIONS);
  await pg.db.exec(JOBS_SCHEMA);
  await pg.db.exec(LOCAL_DIRECTORY_SQL);
  admin = (await pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ('owner@example.com', '{}') returning id")).rows[0]!.id;
  await pg.db.query("insert into public.platform_admins (user_id, role, added_by) values ($1, 'owner', $1)", [admin]);
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "1GB" });
  store = new DirectoryStore(join(tmp, "directory"), duck);
  model = await DirectoryModel.open(store, pg.db);
  schema = await loadSchema(pg.db);
  ws = (await handleRest(pg, () => schema, req("POST", "rpc/create_workspace", { ws_name: "Search", ws_slug: "search" }))).body as string;
  const d = directoryRpc({ pg, store, model });
  rpcs = d.rpc;
  addMatching = d.addMatchingTask;
  const f = join(tmp, "people.csv");
  writeFileSync(f, ROWS.join("\n"));
  const pv = await rpc<{ headers: string[] }>("climbos_directory_preview", { path: f });
  const { job_id } = await rpc<{ job_id: string }>("climbos_directory_import_local", { name: "Search set", path: f, mapping: guessDirectoryMapping(pv.headers), keep_blocked: true });
  const task = makeLocalDirectoryImport({ db: pg.db, store, storageRoot: join(tmp, "storage"), log: { info: () => {}, warn: () => {} }, freeBytes: () => 1e12, model });
  await task({ directory_job_id: job_id }, { job: { attempts: 1, max_attempts: 3 } });
  await pg.db.query("insert into public.outreach_platform_suppressions (value, reason, source) values ('jon@epsilon.com', 'test', 'admin')");
}, 120_000);

afterAll(async () => {
  await store?.settled();
  duck?.close();
  await pg?.close();
});

const names = (r: Result) => r.people.map((p) => p.full_name).sort();

describe("climbos_directory_search", () => {
  it("shows only visible people, in full, with company facts and derived seniority and department", async () => {
    const r = await search({ limit: 100 });
    // Uma (UK) is region-blocked, Jon is suppressed.
    expect(names(r)).not.toContain("Uma UK");
    expect(names(r)).not.toContain("Jon Juniper");
    expect(r.people).toHaveLength(10);
    expect(r.totalIsEstimate).toBe(true);
    const amy = r.people.find((p) => p.full_name === "Amy Ash")!;
    // Nothing hidden: the full email, phone and LinkedIn link before anyone adds them (email_masked stays for older callers).
    expect(amy).toMatchObject({
      seniority: "c_suite",
      department: "executive",
      email: "amy@alpha.io",
      email_masked: "a•••@alpha.io",
      phone: "+15125550001",
      phone_display: "+1 512 555 0001",
      has_phone: true,
      email_class: "work",
      linkedin_url: "https://www.linkedin.com/in/amy-ash",
      in_workspace: false,
      contact_id: null,
    });
    expect(amy.company).toMatchObject({ name: "Alpha", industry: "Software Development", employees: 101, revenue: 12_000_000 });
    expect(r.people.find((p) => p.full_name === "Gus Gum")!.email_class).toBe("sole_trader");
    expect(typeof r.tookMs).toBe("number");
  });

  it("gives everyone's full email, phone and LinkedIn, never for erased, suppressed or region-blocked people", async () => {
    const r = await search({ limit: 100 });
    for (const p of r.people) {
      expect(p.email).toMatch(/@/);
      expect(p.email).not.toContain("•");
      expect(p.has_phone).toBe(p.phone !== null);
    }
    const ben = r.people.find((p) => p.full_name === "Ben Birch")!;
    expect(ben).toMatchObject({ email: "ben@alpha.io", phone: null, phone_display: null, has_phone: false, linkedin_url: null });
    // Searching for them by name or email finds nothing: their details can't leak.
    const all = JSON.stringify(r);
    for (const hidden of ["jon@epsilon.com", "uma@london.co.uk"]) expect(all).not.toContain(hidden);
    expect((await search({ keywords: "jon" })).people).toEqual([]);
    expect((await search({ keywords: "uma" })).people).toEqual([]);
    // The older Directory RPCs (the website's list and company matches) send the full details too, with the same people left out.
    const old = await rpc<{ full_name: string; email: string | null; phone: string | null; phone_display: string | null; linkedin_url: string | null }[]>("directory_search", { ws, q: "", lim: 100 });
    expect(old.map((p) => p.full_name)).not.toEqual(expect.arrayContaining(["Jon Juniper"]));
    expect(old.map((p) => p.full_name)).not.toContain("Uma UK");
    expect(old.find((p) => p.full_name === "Amy Ash")).toMatchObject({ email: "amy@alpha.io", phone: "+15125550001", phone_display: "+1 512 555 0001", linkedin_url: "https://www.linkedin.com/in/amy-ash" });
  });

  it("reads the page's phone numbers in one small query, fast at 50 results", async () => {
    const ids = (await search({ limit: 100 })).people.map((p) => p.id);
    // 50 ids (the real ones repeated past the end, as a full page would be).
    const page = Array.from({ length: 50 }, (_, i) => ids[i % ids.length]! + (i >= ids.length ? 1_000_000 : 0));
    const c = await model.connect();
    try {
      await pagePhones(c, store, page);
      const times: number[] = [];
      for (let i = 0; i < 9; i++) {
        const t0 = performance.now();
        const got = await pagePhones(c, store, page);
        times.push(performance.now() - t0);
        expect([...got.values()]).toEqual(["+15125550001"]);
      }
      times.sort((a, b) => a - b);
      const median = times[4]!;
      console.log(`page phone lookup, 50 ids: median ${median.toFixed(2)} ms, worst ${times[8]!.toFixed(2)} ms`);
      expect(median).toBeLessThan(15);
    } finally {
      c.closeSync();
    }
  });

  it("include means any of, exclude means none of; ranges and bands narrow by company", async () => {
    expect(names(await search({ person: { titles: { include: ["chief", "vp"] } } }))).toEqual(["Amy Ash", "Ben Birch", "Kit Kale"]);
    expect(names(await search({ person: { titles: { include: ["chief", "vp"], exclude: ["financial"] } } }))).toEqual(["Amy Ash", "Ben Birch"]);
    // Smart search's "Title like" chip: exact titles, any case, not words inside them.
    expect(names(await search({ person: { titleValues: ["chief executive officer", "VP Sales", "Chief"] } }))).toEqual(["Amy Ash", "Ben Birch"]);
    expect(names(await search({ person: { seniority: ["founder"] } }))).toEqual(["Fay Fir"]);
    expect(names(await search({ person: { seniority: ["head", "vp"] } }))).toEqual(["Ben Birch", "Dee Dale"]);
    expect(names(await search({ person: { department: ["marketing"] } }))).toEqual(["Dee Dale", "Eve Elm"]);
    expect(names(await search({ person: { countries: ["ca"] } }))).toEqual(["Fay Fir", "Gus Gum"]);
    expect(names(await search({ person: { states: ["US:CO"] } }))).toEqual(["Dee Dale", "Eve Elm"]);
    expect(names(await search({ person: { cities: ["AU:NSW:Sydney", "Denver"] } }))).toEqual(["Dee Dale", "Eve Elm", "Hal Hazel", "Ivy Ivy"]);
    expect(names(await search({ person: { hasPhone: true } }))).toEqual(["Amy Ash"]);
    expect(names(await search({ person: { hasWorkEmail: false } }))).toEqual(["Gus Gum"]);
    expect(names(await search({ person: { personalEmailOnly: true } }))).toEqual(["Gus Gum"]);
    expect(names(await search({ company: { industries: { include: ["financial services"] } } }))).toEqual(["Hal Hazel", "Ivy Ivy"]);
    expect(names(await search({ company: { industries: { exclude: ["software", "retail"] } } }))).toEqual(["Gus Gum", "Hal Hazel", "Ivy Ivy"]);
    // A range counts by its middle: "51-200" is about 101, "201-500" about 317.
    expect(names(await search({ company: { employees: { min: 50, max: 300 } } }))).toEqual(["Amy Ash", "Ben Birch", "Cal Cedar"]);
    expect(names(await search({ company: { employees: { bands: ["11-50", "1-10"] } } }))).toEqual(["Dee Dale", "Eve Elm", "Fay Fir"]);
    expect(names(await search({ company: { revenue: { bands: ["0-1M", "1B+"] } } }))).toEqual(["Dee Dale", "Eve Elm", "Hal Hazel", "Ivy Ivy"]);
    expect(names(await search({ company: { technologies: ["shopify", "salesforce"] } }))).toEqual(["Dee Dale", "Eve Elm", "Hal Hazel", "Ivy Ivy"]);
    expect(names(await search({ company: { domains: { include: ["https://www.alpha.io"] } }, keywords: "engineer" }))).toEqual(["Cal Cedar"]);
  });

  it("counts each facet with every other filter applied but not its own", async () => {
    const r = await search({ person: { countries: ["US"], department: ["marketing"] }, facets: ["country", "department", "employees_band", "revenue_band", "email_class", "industry"] });
    expect(names(r)).toEqual(["Dee Dale", "Eve Elm"]);
    // Country counts keep the department filter, not the country one.
    expect(r.facets.country).toEqual([{ value: "US", count: 2 }]);
    // Department counts keep the country filter, not the department one (Jon is suppressed but counted: counts are before suppression).
    expect(Object.fromEntries(r.facets.department!.map((x) => [x.value, x.count]))).toMatchObject({ marketing: 2, sales: 2, executive: 1, engineering: 1, finance: 1 });
    expect(r.facets.employees_band).toEqual([{ value: "11-50", count: 2 }]);
    expect(r.facets.revenue_band).toEqual([{ value: "0-1M", count: 2 }]);
    expect(r.facets.industry).toEqual([{ value: "Retail", count: 2 }]);
  });

  it("sorts, and pages with a cursor without repeats or gaps", async () => {
    const asc = await search({ sort: { field: "name", dir: "asc" }, limit: 100 });
    expect(asc.people.map((p) => p.full_name)).toEqual([...names(asc)]);
    const desc = await search({ sort: { field: "name", dir: "desc" }, limit: 100 });
    expect(desc.people.map((p) => p.full_name)).toEqual([...names(desc)].reverse());
    const byEmp = await search({ sort: { field: "employees" }, limit: 3 });
    expect(byEmp.people.map((p) => p.company.employees)).toEqual([5000, 5000, 317]);
    for (const sort of [{ field: "name", dir: "asc" }, { field: "employees", dir: "desc" }, { field: "relevance" }, { field: "updated" }]) {
      const seen: number[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 10; i++) {
        const page: Result = await search({ sort, limit: 3, cursor });
        seen.push(...page.people.map((p) => p.id));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      expect(seen.length, JSON.stringify(sort)).toBe(10);
      expect(new Set(seen).size, JSON.stringify(sort)).toBe(10);
    }
    // A first name finds its nicknames and the names it's short for, as whole words: "kitty" finds Kit, "benjamin" finds Ben.
    expect(names(await search({ keywords: "benjamin" }))).toEqual(["Ben Birch"]);
    expect(names(await search({ keywords: "ben" }))).toEqual(["Ben Birch"]);
    // Keywords rank name matches first.
    const kw = await search({ keywords: "alpha", sort: { field: "relevance" } });
    expect(names(kw)).toEqual(["Amy Ash", "Ben Birch", "Cal Cedar"]);
  });

  it("finds keywords through the search index on disk with the same answers as scanning the words", async () => {
    expect(model.search.textPath()).toBeTruthy();
    const cases = ["alpha", "ben", "benjamin", "chief fin", "a", "eng", "sales austin", "nobody", "kitty", "ivy accountant", "o'neill", "x-ray"];
    const run = async () => {
      const out: Record<string, { total: number; names: string[]; facets: unknown }> = {};
      for (const k of cases) {
        const r = await search({ keywords: k, limit: 100, facets: ["country", "seniority"] });
        out[k] = { total: r.total, names: names(r), facets: r.facets };
      }
      return out;
    };
    const withIndex = await run();
    const saved = model.search.manifest.text;
    model.search.manifest.text = null;
    try {
      expect(await run()).toEqual(withIndex);
    } finally {
      model.search.manifest.text = saved;
    }
    expect(withIndex.alpha!.names).toEqual(["Amy Ash", "Ben Birch", "Cal Cedar"]);
  });

  it("suggests values for the filter boxes", async () => {
    // Counts are before suppression (Jon counts), like the facets.
    expect(await rpc("climbos_directory_suggest", { ws, field: "state", prefix: "t" })).toEqual([{ value: "TX", count: 5 }]);
    expect(await rpc("climbos_directory_suggest", { ws, field: "technology", prefix: "" })).toEqual(
      expect.arrayContaining([
        { value: "aws", count: 3 },
        { value: "shopify", count: 2 },
      ]),
    );
    expect(await rpc("climbos_directory_suggest", { ws, field: "industry", prefix: "fin" })).toEqual([{ value: "Financial Services", count: 2 }]);
  });

  it("saves searches per workspace", async () => {
    const r = await handleRest(pg, () => schema, req("POST", "directory_saved_searches", { workspace_id: ws, name: "Austin execs", filters: { person: { states: ["US:TX"] } } }));
    expect(r.status).toBe(201);
    const [row] = r.body as { created_by: string; name: string }[];
    expect(row).toMatchObject({ name: "Austin execs", created_by: admin });
  });
});

describe("the search table", () => {
  it("is built by the import, follows edits through a delta, and loses erased people from its files", async () => {
    expect(model.search.ready).toBe(true);
    expect(model.search.manifest.rows).toBe(11);
    const r1 = await search({ limit: 5 });
    expect(r1).toMatchObject({ facetsAreEstimates: false });
    // A team edit changes the title: searches see it at once.
    const amy = (await search({ keywords: "amy" })).people[0]!;
    await rpc("climbos_directory_edit", { id: amy.id, field: "title", value: "Chief Growth Officer" });
    expect(model.search.manifest.delta.length).toBeGreaterThan(0);
    expect(names(await search({ person: { titles: { include: ["growth officer"] } } }))).toEqual(["Amy Ash"]);
    // Erasure removes the row from every search file, the sample included.
    const ivy = (await search({ keywords: "ivy" })).people[0]!;
    await rpc("admin_directory_erase", { email_in: "ivy@delta.com.au" });
    await store.settled();
    expect(names(await search({ keywords: "ivy" }))).toEqual([]);
    const c = await model.connect();
    try {
      const [left] = await rows<{ n: number }>(c, `select count(*) as n from read_parquet([${model.search.files().map((f) => `'${f}'`).join(", ")}], union_by_name = true) where id = ${ivy.id}`);
      expect(left!.n).toBe(0);
    } finally {
      c.closeSync();
    }
  });
});

describe("climbos_directory_add_matching", () => {
  it("adds every matching person to leads in the background, and their companies to a list", async () => {
    const list = (await pg.db.query<{ id: string }>("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Directory adds', 'static') returning id", [ws])).rows[0]!.id;
    const { job_request_id } = await rpc<{ job_request_id: string }>("climbos_directory_add_matching", { ws, max: 50, list_id: list, person: { countries: ["US"] } });
    const seen: { stage: string }[] = [];
    const watch = setInterval(() => void pg.db.query<{ p: { stage: string } }>("select progress as p from public.job_requests where id = $1", [job_request_id]).then((r) => r.rows[0]?.p && seen.push(r.rows[0].p)), 1);
    await addMatching({ request_id: job_request_id, workspace_id: ws }, { job: { attempts: 1, max_attempts: 3 } });
    clearInterval(watch);
    const j = (await pg.db.query<{ status: string; result: Record<string, unknown> }>("select status, result from public.job_requests where id = $1", [job_request_id])).rows[0]!;
    expect(j.status).toBe("done");
    // Seven US people match; Jon is suppressed, so he is found but never added.
    expect(j.result).toMatchObject({ added: 6, already: 0, limited: 0 });
    expect(j.result.history).toEqual(expect.arrayContaining(["Finding everyone who matches", "Adding people to your leads"]));
    const contacts = (await pg.db.query("select email from public.contacts where workspace_id = $1", [ws])).rows;
    expect(contacts).toHaveLength(6);
    expect((await pg.db.query("select count(*)::int as n from public.lead_list_members where list_id = $1", [list])).rows[0]).toEqual({ n: 3 });
    // Search now says they're in the workspace, with the contact and the LinkedIn link.
    const amy = (await search({ keywords: "amy" })).people[0]!;
    expect(amy.in_workspace).toBe(true);
    expect(amy.contact_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(amy.linkedin_url).toBe("https://www.linkedin.com/in/amy-ash");
  });
});

describe("the Leads › Directory search UI's client against these RPCs", () => {
  it("searches, pages, filters by band and starts the add-matching job through createDirectoryClient", async () => {
    // The web app's own client (apps/web/src/lib/directory-search.ts), with a Supabase stand-in that sends RPCs to the engine.
    const lib = (await import("../../../../web/src/lib/directory-search" as string)) as {
      createDirectoryClient: (s: unknown) => {
        search(req: Record<string, unknown>): Promise<{ total: number; people: { id: number; full_name: string; company: { employees: number | null } | null }[]; facets: Record<string, { value: string; count: number }[]>; nextCursor: string | null }>;
        addMatching(req: Record<string, unknown>): Promise<{ job_request_id: string }>;
      };
      EMPLOYEE_BANDS: { value: string }[];
      SENIORITIES: { value: string }[];
      DEPARTMENTS: { value: string }[];
    };
    const supabase = {
      rpc(name: string, args: unknown) {
        const p = rpc(name, args).then(
          (data) => ({ data, error: null }),
          (e: Error) => ({ data: null, error: { message: e.message, code: "P0001" } }),
        );
        return Object.assign(p, { abortSignal: () => p });
      },
    };
    const client = lib.createDirectoryClient(supabase);
    const first = await client.search({ ws, limit: 4, sort: { field: "name", dir: "asc" }, facets: ["seniority", "department", "employees_band"] });
    expect(first.total).toBeGreaterThan(4);
    expect(first.people).toHaveLength(4);
    const second = await client.search({ ws, limit: 4, sort: { field: "name", dir: "asc" }, cursor: first.nextCursor });
    expect(second.people.map((p) => p.id)).not.toContain(first.people[0]!.id);
    // Every facet value the engine returns is one the UI knows.
    const known = (xs: { value: string }[]) => new Set(xs.map((x) => x.value));
    for (const f of first.facets.seniority ?? []) expect(known(lib.SENIORITIES).has(f.value), f.value).toBe(true);
    for (const f of first.facets.department ?? []) expect(known(lib.DEPARTMENTS).has(f.value), f.value).toBe(true);
    for (const f of first.facets.employees_band ?? []) expect(known(lib.EMPLOYEE_BANDS).has(f.value), f.value).toBe(true);
    const banded = await client.search({ ws, limit: 50, company: { employees: { min: 11, max: 50 } } });
    expect(banded.people.every((p) => p.company && p.company.employees! >= 11 && p.company.employees! <= 50)).toBe(true);
    const { job_request_id } = await client.addMatching({ ws, max: 2, person: { countries: ["CA"] } });
    expect(job_request_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("DuckDB in Rust", () => {
  it("runs the same SQL through the Rust host, replays macros after a recycle, and reports its memory", async () => {
    const child = await openDuck({ tempDir: join(tmp, "child-tmp"), threads: 2, memoryLimit: "512MB" });
    try {
      const c = await child.connect();
      expect(await rows(c, "select norm_email('  Jane@ACME.com ') as e, 40::bigint + 2 as n")).toEqual([{ e: "jane@acme.com", n: 42 }]);
      await expect(c.run("select * from no_such_table")).rejects.toThrow(/no_such_table/);
      c.closeSync();
      await child.define("test", "create or replace macro twice(x) as x * 2");
      expect(await child.rss()).toBeGreaterThan(10_000_000);
      child.recycle();
      await new Promise((r) => setTimeout(r, 200));
      const c2 = await child.connect();
      expect(await rows(c2, "select twice(21) as n, jtrim('  a ') as t")).toEqual([{ n: 42, t: "a" }]);
      c2.closeSync();
    } finally {
      child.close();
    }
  });
});
