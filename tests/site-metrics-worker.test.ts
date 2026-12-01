// Real visitors' Core Web Vitals and Common Crawl, end to end on PGlite
// (supabase/migrations/20261201130000_site_metrics.sql): the switches are on
// by default, a day's readings are one row per site and source (a second
// reading the same day replaces it), the team reads them and nobody but the
// service role writes them, competitors are capped at five, and enrichment saves
// a company's Common Crawl rank from the index on this computer.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { buildRankIndex, RankStore, type SiteCheck } from "../packages/seo/src";
import type { Queryable } from "../apps/worker/src/db";
import { loadCruxKey, loadSiteMetricFlags, saveCompanyRank, saveSiteCheck } from "../apps/worker/src/site-metrics";

let db: PGlite;
let owner: string;
let outsider: string;
let ws: string;
const dirs: string[] = [];

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asService = <T>(fn: (q: Queryable) => Promise<T>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
const cruxCheck = (domain: string, lcp: number): SiteCheck => ({
  domain,
  crux: { ok: true, row: { source: "Chrome UX Report", via: "crux", origin: `https://${domain}`, fetchedAt: "2026-12-01T00:00:00Z", originRecords: { phone: { target: `https://${domain}`, scope: "origin", formFactor: "phone", period: null, metrics: { lcp: { p75: lcp, good: 0.8, needsImprovement: 0.1, poor: 0.1 } } }, desktop: null }, urls: [], trend: { phone: null, desktop: null }, notes: [] } },
  rank: null,
});

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("switches and key", () => {
  it("CrUX and the archived copy are on by default, link ranks off; each setting turns its own source", async () => {
    expect(await asService(loadSiteMetricFlags)).toEqual({ crux: true, commonCrawl: true, ranks: false });
    await svc("update public.platform_settings set value = 'false' where key = 'source_common_crawl'");
    await svc("update public.platform_settings set value = 'true' where key = 'source_common_crawl_ranks'");
    expect(await asService(loadSiteMetricFlags)).toEqual({ crux: true, commonCrawl: false, ranks: true });
    await svc("update public.platform_settings set value = 'true' where key = 'source_common_crawl'");
    await svc("update public.platform_settings set value = 'false' where key = 'source_common_crawl_ranks'");
  });

  it("the CrUX key falls back to the PageSpeed key in the environment", async () => {
    expect(await asService((q) => loadCruxKey(q, {}))).toBeNull();
    expect(await asService((q) => loadCruxKey(q, { PAGESPEED_API_KEY: " psk " }))).toBe("psk");
    expect(await asService((q) => loadCruxKey(q, { CRUX_API_KEY: "ck", PAGESPEED_API_KEY: "psk" }))).toBe("ck");
  });
});

describe("site_metrics", () => {
  it("keeps one row per site, source and day; a second reading the same day replaces it", async () => {
    await asService((q) => saveSiteCheck(q, ws, cruxCheck("acme.com", 2600)));
    await asService((q) => saveSiteCheck(q, ws, cruxCheck("https://www.acme.com/", 1900)));
    const rows = await svc<{ domain: string; source: string; lcp: number }>("select domain, source, (data #>> '{originRecords,phone,metrics,lcp,p75}')::int as lcp from public.site_metrics where workspace_id = $1", [ws]);
    expect(rows).toEqual([{ domain: "acme.com", source: "crux", lcp: 1900 }]);
  });

  it("the team reads the rows, someone off the team reads none, and nobody writes them but the service role", async () => {
    const mine = await as(db, { userId: owner }, async (tx) => (await tx.query<{ domain: string }>("select domain from public.site_metrics")).rows);
    expect(mine.map((r) => r.domain)).toEqual(["acme.com"]);
    const theirs = await as(db, { userId: outsider }, async (tx) => (await tx.query<{ domain: string }>("select domain from public.site_metrics")).rows);
    expect(theirs).toEqual([]);
    await expect(as(db, { userId: owner }, (tx) => tx.query("insert into public.site_metrics (workspace_id, domain, source, data) values ($1, 'x.com', 'crux', '{}')", [ws]))).rejects.toThrow();
  });

  it("refuses rows that aren't a domain or a known source", async () => {
    await expect(svc("insert into public.site_metrics (workspace_id, domain, source, data) values ($1, 'Not A Domain', 'crux', '{}')", [ws])).rejects.toThrow();
    await expect(svc("insert into public.site_metrics (workspace_id, domain, source, data) values ($1, 'a.com', 'moz', '{}')", [ws])).rejects.toThrow();
  });
});

describe("seo_competitors", () => {
  it("editors add up to five competitors; someone off the team can't", async () => {
    for (const d of ["a.com", "b.com", "c.com", "d.com", "e.com"]) {
      await as(db, { userId: owner }, (tx) => tx.query("insert into public.seo_competitors (workspace_id, domain) values ($1, $2)", [ws, d]));
    }
    await expect(as(db, { userId: owner }, (tx) => tx.query("insert into public.seo_competitors (workspace_id, domain) values ($1, 'f.com')", [ws]))).rejects.toThrow(/at most five/);
    await as(db, { userId: owner }, (tx) => tx.query("delete from public.seo_competitors where workspace_id = $1 and domain = 'd.com'", [ws]));
    await expect(as(db, { userId: outsider }, (tx) => tx.query("insert into public.seo_competitors (workspace_id, domain) values ($1, 'g.com')", [ws]))).rejects.toThrow();
    await as(db, { userId: owner }, (tx) => tx.query("delete from public.seo_competitors where workspace_id = $1 and domain = 'e.com'", [ws]));
    const left = await as(db, { userId: owner }, async (tx) => (await tx.query<{ n: number }>("select count(*)::int as n from public.seo_competitors")).rows[0]!.n);
    expect(left).toBe(3);
  });
});

describe("company rank after enrichment", () => {
  it("saves the Common Crawl rank from a downloaded index when ranks are on; nothing while they're off (the default)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-rank-"));
    dirs.push(dir);
    writeFileSync(join(dir, "r.gz"), gzipSync("#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev\t#n_hosts\n1\t9\t1\t0.1\tcom.big\t3\n2\t8\t2\t0.1\tcom.acme\t1\n"));
    await buildRankIndex({ path: join(dir, "r.gz") }, join(dir, "cc-main-test-domain"), { release: "cc-main-test", level: "domain" });
    writeFileSync(join(dir, "current-domain.json"), JSON.stringify({ dir: "cc-main-test-domain" }));
    writeFileSync(join(dir, "release-check.json"), JSON.stringify({ at: Date.now(), release: "cc-main-test" }));
    const store = new RankStore({ dir });
    expect(await asService((q) => saveCompanyRank(q, ws, "https://shop.acme.com/", { store }))).toBeNull();
    await svc("update public.platform_settings set value = 'true' where key = 'source_common_crawl_ranks'");
    const r = await asService((q) => saveCompanyRank(q, ws, "https://shop.acme.com/", { store }));
    expect(r).toMatchObject({ ok: true, row: { source: "Common Crawl", release: "cc-main-test", rank: { name: "acme.com", rank: 2, of: 2 } } });
    const saved = await svc<{ rank: number }>("select (data #>> '{rank,rank}')::int as rank from public.site_metrics where workspace_id = $1 and domain = 'shop.acme.com' and source = 'commoncrawl'", [ws]);
    expect(saved).toEqual([{ rank: 2 }]);
    expect(await asService((q) => saveCompanyRank(q, ws, "big.com", { store, flags: { crux: true, commonCrawl: true, ranks: false } }))).toBeNull();
    expect(await asService((q) => saveCompanyRank(q, ws, "big.com", { store: null }))).toBeNull();
  });

  it("never starts a download: without the index there's no rank and no request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-none-"));
    dirs.push(dir);
    const calls: string[] = [];
    const store = new RankStore({ dir, fetch: (async (u: string) => (calls.push(String(u)), new Response("", { status: 200 }))) as typeof fetch });
    expect(await asService((q) => saveCompanyRank(q, ws, "acme.com", { store, flags: { crux: true, commonCrawl: true, ranks: true } }))).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([]);
  });
});
