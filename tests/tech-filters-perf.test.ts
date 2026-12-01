// The technology filters at size on PGlite (the Mac app's database): 50,000
// companies with about ten tools each, then each filter through
// companies_matching() and a page of company_search(). Off by default (a
// minute or two to build):
//   CLIMBOS_TECH_PERF=1 CLIMBOS_TECH_PERF_OUT=/tmp/tech-perf.json pnpm vitest run tests/tech-filters-perf.test.ts
//   CLIMBOS_TECH_PERF=1 CLIMBOS_TECH_PERF_COMPANIES=80000 pnpm vitest run tests/tech-filters-perf.test.ts
// Every company is a fixture.
import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

const ON = process.env.CLIMBOS_TECH_PERF === "1";
const COMPANIES = Number(process.env.CLIMBOS_TECH_PERF_COMPANIES ?? 50_000);
const TOOLS: [string, string][] = [
  ["WordPress", "cms"], ["Shopify", "ecommerce"], ["Google Analytics", "analytics"], ["Google Tag Manager", "other"], ["HubSpot", "email"], ["Mailchimp", "email"],
  ["Intercom", "chat"], ["Cookiebot", "consent"], ["Cloudflare", "cdn"], ["Stripe", "payments"], ["Calendly", "booking"], ["jQuery", "other"], ["Meta Pixel", "ads"],
  ["Salesforce", "crm"], ["Nginx", "other"], ["PHP", "other"], ["Bootstrap", "other"], ["React", "other"], ["Hotjar", "analytics"], ["Zendesk", "support"],
];

let db: PGlite;
let ws: string;
let owner: string;
const timings: Record<string, number> = {};
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);

describe.skipIf(!ON)("technology filters at size", () => {
  beforeAll(async () => {
    db = await freshDatabase();
    owner = await createUser(db, "owner@example.com");
    ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
    // Built in bulk with the row triggers off (as a restore would), then the summaries in one statement.
    await db.exec("set session_replication_role = replica");
    await db.query(
      `insert into public.companies (workspace_id, name, domain, tech_read_at, tech_pages)
       select $1, 'Company ' || g, 'c' || g || '.test', case when g % 10 <> 0 then now() end, case when g % 10 <> 0 then 4 end
       from generate_series(1, $2) g`,
      [ws, COMPANIES],
    );
    await db.query(
      `insert into public.company_tools (company_id, workspace_id, name, grp, grps, version, version_status, version_confidence)
       select c.id, c.workspace_id, t.name, t.grp, array[t.grp],
         case when t.name = 'WordPress' then '6.' || (c.n % 10) end,
         case when t.name = 'WordPress' and c.n % 7 = 0 then 'outdated' when t.name = 'WordPress' and c.n % 31 = 0 then 'eol' end,
         case when t.name = 'WordPress' then 0.9 end
       from (select id, workspace_id, row_number() over () as n from public.companies) c
       cross join lateral (select * from jsonb_to_recordset($1::jsonb) as x(name text, grp text, i int)) t
       where (c.n + t.i) % 2 = 0 or t.i % 7 = c.n % 7`,
      [JSON.stringify(TOOLS.map(([name, grp], i) => ({ name, grp, i })))],
    );
    await db.exec("set session_replication_role = origin");
    await db.query(`update public.companies c set tech_groups = s.g, tech_outdated = s.o from (
        select t.company_id, array_agg(distinct t.grp) filter (where t.grp <> 'other') as g,
          case when bool_or(t.version_status = 'eol') then 'eol' when bool_or(t.version_status = 'outdated') then 'outdated' end as o
        from public.company_tools t group by t.company_id) s where s.company_id = c.id`);
    await db.exec("analyze");
  }, 900_000);

  const time = async (name: string, f: Record<string, unknown>) => {
    await svc("select count(*) from public.companies_matching($1, $2::jsonb)", [ws, JSON.stringify(f)]); // warm
    const t = performance.now();
    const n = Number((await svc<{ n: number }>("select count(*) n from public.companies_matching($1, $2::jsonb)", [ws, JSON.stringify(f)]))[0]!.n);
    timings[name] = Math.round(performance.now() - t);
    return n;
  };

  it("each filter stays fast", async () => {
    const tools = Number((await svc<{ n: number }>("select count(*) n from public.company_tools"))[0]!.n);
    const counts = {
      none: await time("no filter", {}),
      any: await time("uses any of", { tech_any: "Shopify,Stripe" }),
      all: await time("uses all of", { tech_all: "WordPress,Google Analytics,Cookiebot" }),
      not: await time("doesn't use", { tech_none: "WordPress" }),
      missing: await time("missing analytics and CRM", { tech_missing: "analytics,crm" }),
      outdated: await time("outdated", { tech_outdated: "any" }),
      combined: await time("combined", { tech_any: "WordPress", tech_missing: "consent", tech_outdated: "any" }),
    };
    const t = performance.now();
    await as(db, { userId: owner }, (tx) => tx.query("select * from public.company_search($1, $2::jsonb, 'score', null, 100)", [ws, JSON.stringify({ tech_missing: "analytics", tech_any: "WordPress" })]));
    timings["company_search page (missing + any)"] = Math.round(performance.now() - t);
    const t2 = performance.now();
    await as(db, { userId: owner }, (tx) => tx.query("select * from public.tech_names($1, 1000)", [ws]));
    timings["tech_names (autocomplete)"] = Math.round(performance.now() - t2);
    if (process.env.CLIMBOS_TECH_PERF_OUT) writeFileSync(process.env.CLIMBOS_TECH_PERF_OUT, JSON.stringify({ companies: COMPANIES, tools, counts, ms: timings }, null, 1));
    expect(counts.missing).toBeLessThan(counts.none);
    for (const [k, ms] of Object.entries(timings)) expect(ms, k).toBeLessThan(5_000);
  }, 600_000);
});
