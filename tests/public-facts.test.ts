// The public facts store (docs/local-compute-plan.md phase 1, migration
// 20261210100000_public_facts.sql) on PGlite: subject normalisation,
// upsert-if-changed with history, batched coarse touches, the freshness
// policy (paid kinds on demand only), reads under row-level security, the
// tech scan writing its result as a fact, a second workspace reusing a fact
// without fetching, and what all of it costs in sync changes and query time.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import type { SiteSnapshot } from "../packages/leads/src";
import type { DetectedTool } from "../packages/leads/src/tools";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeWatchSignals } from "../apps/worker/src/tasks/watch-signals";
import { FactTouches, factOrFetch, factsDue, factsFor, freshFact, recordFact, techFactValue, touchFacts } from "../apps/worker/src/facts";
import { installSync } from "../apps/mac/src/engine/sync/store";

let db: PGlite;
let owner: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asSvc = <T>(fn: (q: Queryable) => Promise<T>) => as(db, { role: "service_role" }, (tx) => fn(tx as unknown as Queryable));
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  await as(db, { userId: owner }, (tx) => tx.query("select public.create_workspace('acme', 'acme')"));
});

describe("subjects", () => {
  it("normalises domains, URLs, registry ids and feeds, and refuses anything else", async () => {
    const norm = async (raw: string) => (await svc<{ s: string | null }>("select public.fact_subject($1) as s", [raw]))[0]!.s;
    expect(await norm("https://www.Example.co.uk/about?x=1")).toBe("example.co.uk");
    expect(await norm("EXAMPLE.com.")).toBe("example.com");
    expect(await norm("http://user@shop.example.com:8080/")).toBe("shop.example.com");
    expect(await norm("lei:5493001kjtiigc8y1r12")).toBe("lei:5493001KJTIIGC8Y1R12");
    expect(await norm("GB-COH: 0123 4567")).toBe("gb-coh:01234567");
    expect(await norm("url:https://example.com/feed.xml")).toBe("url:https://example.com/feed.xml");
    expect(await norm("not a domain")).toBeNull();
    expect(await norm("")).toBeNull();
    expect(await norm("localhost")).toBeNull();
  });
});

describe("writing facts", () => {
  it("stores a value once, keeps history on change, and never lets a late result overwrite a newer one", async () => {
    const at = (d: string) => new Date(`2026-11-${d}T10:00:00Z`);
    const tech = (names: string[]) => ({ tools: names.map((name) => ({ name, group: "crm", category: null, vendor: null })) });
    const rec = (value: unknown, d: string) => asSvc((q) => recordFact(q, { subject: "https://www.hist.test/", kind: "tech", value, source: "website", observedAt: at(d) }));
    expect(await rec(tech(["HubSpot"]), "01")).toBe("new");
    expect(await rec(tech(["HubSpot"]), "02")).toBe("same");
    expect(await rec(tech(["HubSpot", "Stripe"]), "05")).toBe("changed");
    // Observed on the 3rd, reported after the 5th's: history only.
    expect(await rec(tech(["Pipedrive"]), "03")).toBe("older");
    const [cur] = await svc<{ value: unknown; observed_at: Date }>("select value, observed_at from public.public_facts where subject = 'hist.test'");
    expect(cur!.value).toEqual(tech(["HubSpot", "Stripe"]));
    expect(cur!.observed_at.toISOString()).toBe(at("05").toISOString());
    const history = await svc<{ value: unknown; superseded_at: Date }>("select value, superseded_at from public.public_fact_history where subject = 'hist.test' order by observed_at");
    expect(history.map((h) => h.value)).toEqual([tech(["HubSpot"]), tech(["Pipedrive"])]);
    expect(history[0]!.superseded_at.toISOString()).toBe(at("05").toISOString());
    // A subject that isn't one is skipped, not an error.
    expect(await asSvc((q) => recordFact(q, { subject: "nope", kind: "tech", value: {}, source: "website" }))).toBe("skipped");
  });

  it("touches in batches, and only moves a stamp that is old enough to matter", async () => {
    const subjects = Array.from({ length: 50 }, (_, i) => `touch${i}.test`);
    expect(await asSvc((q) => touchFacts(q, subjects.map((subject) => ({ subject, kind: "dns" }))))).toBe(50);
    // Checked again a minute later: nothing written (DNS is 7 days; stamps move after 21 hours).
    expect(await asSvc((q) => touchFacts(q, subjects.map((subject) => ({ subject, kind: "dns" })), new Date(Date.now() + 60_000)))).toBe(0);
    // A day later: written.
    expect(await asSvc((q) => touchFacts(q, subjects.map((subject) => ({ subject, kind: "dns" })), new Date(Date.now() + 86_400_000)))).toBe(50);
    // An outcome change is always written.
    expect(await asSvc((q) => touchFacts(q, [{ subject: "touch1.test", kind: "dns", outcome: "failed" }]))).toBe(1);
    // The batcher writes in groups.
    const writes: number[] = [];
    const t = new FactTouches(async (items) => (writes.push(items.length), asSvc((q) => touchFacts(q, items))), 20);
    for (const subject of Array.from({ length: 45 }, (_, i) => `batch${i}.test`)) await t.add({ subject, kind: "robots" });
    await t.flush();
    expect(writes).toEqual([20, 20, 5]);
    expect(t.written).toBe(45);
  });

  it("only the service role writes; every signed-in person reads", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.fact_record('x.test', 'tech', '{}'::jsonb, 'website')"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("insert into public.public_facts (subject, kind, value, content_hash, source, observed_at) values ('x.test', 'tech', '{}', repeat('a', 64), 'website', now())"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.fact_touch(array['x.test'], array['tech'])"))).rejects.toThrow(/permission denied/);
    const read = await as(db, { userId: owner }, async (tx) => (await tx.query<{ kind: string }>("select kind from public.public_facts where subject = 'hist.test'")).rows);
    await expect(as(db, { userId: owner }, (tx) => tx.query("select * from public.facts_for('hist.test')"))).rejects.toThrow(/permission denied/);
    expect(read).toEqual([{ kind: "tech" }]);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.public_facts"))).rejects.toThrow(/permission denied/);
  });
});

describe("freshness", () => {
  it("says what is stale by kind, and never schedules paid kinds", async () => {
    const old = new Date(Date.now() - 10 * 86_400_000);
    await asSvc(async (q) => {
      await recordFact(q, { subject: "stale.test", kind: "tech", value: { tools: [] }, source: "website", observedAt: old });
      await recordFact(q, { subject: "fresh.test", kind: "tech", value: { tools: [] }, source: "website" });
      await recordFact(q, { subject: "paid.test", kind: "seo_metrics", value: { organic_traffic: 10 }, source: "dataforseo", observedAt: new Date(Date.now() - 40 * 86_400_000), verification: "estimated" });
    });
    const stale = await svc<{ subject: string }>("select subject from public.fact_staleness('tech') where subject in ('stale.test', 'fresh.test')");
    expect(stale.map((s) => s.subject)).toEqual(["stale.test"]);
    expect(await svc("select * from public.fact_staleness('seo_metrics')")).toEqual([]);
    const [policy] = await svc<{ paid: boolean; on_demand_only: boolean }>("select paid, on_demand_only from public.public_fact_kinds where kind = 'seo_metrics'");
    expect(policy).toEqual({ paid: true, on_demand_only: true });
    // The cache check: never-checked and stale subjects are due; paid kinds only when a person asks.
    expect(await asSvc((q) => factsDue(q, "tech", ["stale.test", "https://fresh.test", "never.test"]))).toEqual(["never.test", "stale.test"]);
    expect(await asSvc((q) => factsDue(q, "seo_metrics", ["paid.test", "never.test"]))).toEqual([]);
    expect(await asSvc((q) => factsDue(q, "seo_metrics", ["paid.test", "never.test"], { onDemand: true }))).toEqual(["never.test", "paid.test"]);
    // A touch makes it fresh again without changing the fact.
    await asSvc((q) => touchFacts(q, [{ subject: "stale.test", kind: "tech" }]));
    expect(await asSvc((q) => freshFact(q, "stale.test", "tech"))).not.toBeNull();
    const view = await svc<{ stale: boolean }>("select stale from public.public_fact_staleness where subject = 'stale.test' and kind = 'tech'");
    expect(view).toEqual([{ stale: false }]);
  });
});

describe("producers and readers", () => {
  it("the tech scan writes its result as a fact alongside company_tools, once per change", async () => {
    const wsB = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('bravo', 'bravo') as id")).rows[0]!.id);
    const wsA = (await svc<{ id: string }>("select id from public.workspaces where slug = 'acme'"))[0]!.id;
    for (const ws of [wsA, wsB]) {
      const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, website, domain) values ($1, 'Shared', 'https://www.shared.test', 'shared.test') returning id", [ws]))[0]!.id;
      await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'Shared deal', $2)", [ws, id]);
    }
    const tools: DetectedTool[] = [
      { name: "Stripe", group: "payments", source: "webappanalyzer", evidence: "script https://js.stripe.com/v3?cb=123", confidence: 0.85 },
      { name: "HubSpot", group: "crm", source: "climbos", evidence: "script https://js.hs-scripts.com/1.js?v=9", confidence: 0.7 },
    ];
    const snap: SiteSnapshot = { url: "https://www.shared.test/", pages: [{ kind: "home", url: "https://www.shared.test/", hash: "c".repeat(64), content: "Home" }], boards: [] };
    await makeWatchSignals({ db: workerDb(), snapshot: async (_w, o) => (o.onHome("<html></html>", {}), snap), hiring: async () => null, tools: () => tools })({}, ctx);
    // Both workspaces' company_tools, one fact.
    expect((await svc<{ n: number }>("select count(*)::int as n from public.company_tools t join public.companies c on c.id = t.company_id where c.domain = 'shared.test'"))[0]!.n).toBe(4);
    const facts = await asSvc((q) => factsFor(q, "shared.test"));
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ kind: "tech", source: "website", verification: "verified", evidence_url: "https://www.shared.test/", value: techFactValue(tools), stale: false });
    expect(facts[0]!.confidence).toBeCloseTo(0.7);
    // Evidence strings (cache-busting query strings) aren't part of the value, so its hash is stable.
    expect(JSON.stringify(facts[0]!.value)).not.toMatch(/cb=|v=9/);
  });

  it("a second workspace reuses a fact without fetching again", async () => {
    let fetches = 0;
    const fetch = async () => (fetches++, { value: { mx: ["mx1.reuse.test"], spf: "v=spf1 -all" }, source: "dns", verification: "verified" as const });
    const first = await factOrFetch(asSvc, "https://reuse.test", "dns", fetch);
    const second = await factOrFetch(asSvc, "www.reuse.test", "dns", fetch);
    expect(first.fetched).toBe(true);
    expect(second.fetched).toBe(false);
    expect(fetches).toBe(1);
    expect(second.fact?.value).toEqual({ mx: ["mx1.reuse.test"], spf: "v=spf1 -all" });
    // Nothing found is remembered too (a not_found check), so it isn't asked again while fresh.
    let misses = 0;
    await factOrFetch(asSvc, "empty.test", "dns", async () => (misses++, null));
    expect(await asSvc((q) => factsDue(q, "dns", ["empty.test"]))).toEqual([]);
    expect(misses).toBe(1);
  });
});

describe("sync volume and query speed", () => {
  it("sends a fact once per change and keeps re-checks small; reads stay fast at 100k facts", async () => {
    await installSync(db, "a1b2c3d4e5f60718");
    const changes = async () => (await db.query<{ n: number; bytes: number }>("select count(*)::int as n, coalesce(sum(octet_length(row::text) + octet_length(pk::text) + 80), 0)::int as bytes from climbos_sync.changes where tbl like 'public.public_fact%'")).rows[0]!;
    const base = await changes();
    const subjects = Array.from({ length: 1000 }, (_, i) => `vol${i}.test`);
    const value = (i: number, extra = "") => ({ tools: [{ name: `Tool${i % 7}${extra}`, group: "crm", category: "CRM", vendor: null }, { name: "Stripe", group: "payments", category: "Payments", vendor: "Stripe" }] });
    const recordAll = (extra: string) =>
      asSvc(async (q) => {
        for (const [i, s] of subjects.entries()) await recordFact(q, { subject: s, kind: "tech", value: value(i, extra), source: "website", evidenceUrl: `https://${s}/` });
      });

    let t0 = performance.now();
    await recordAll("");
    const recordMs = performance.now() - t0;
    const afterNew = await changes();
    t0 = performance.now();
    await recordAll("");
    const sameMs = performance.now() - t0;
    const afterSame = await changes();
    await recordAll("x");
    const afterChange = await changes();
    t0 = performance.now();
    await asSvc((q) => touchFacts(q, subjects.map((subject) => ({ subject, kind: "tech" })), new Date(Date.now() + 2 * 86_400_000)));
    const touchMs = performance.now() - t0;
    const afterTouch = await changes();

    const delta = (a: { n: number; bytes: number }, b: { n: number; bytes: number }) => ({ n: a.n - b.n, bytes: a.bytes - b.bytes });
    const newFacts = delta(afterNew, base);
    const same = delta(afterSame, afterNew);
    const changed = delta(afterChange, afterSame);
    const touched = delta(afterTouch, afterChange);
    expect(newFacts.n).toBe(1000);
    expect(same.n).toBe(0);
    expect(changed.n).toBe(2000); // the new value and the old one into history
    expect(touched.n).toBe(1000);
    expect(touched.bytes / touched.n).toBeLessThan(300);

    // 100k facts over 25k subjects for the read path (seeded without sync capture: only the reads are measured).
    await db.exec(`set session_replication_role = replica;
      set role service_role;
      insert into public.public_facts (subject, kind, fact_key, value, content_hash, source, observed_at)
      select 'bulk' || (g / 4) || '.test', (array['tech', 'dns', 'tls', 'robots'])[1 + g % 4], '', jsonb_build_object('n', g), md5(g::text) || md5(g::text), 'website', now() - (g % 40) * interval '1 day'
      from generate_series(0, 99999) g;
      insert into public.public_fact_checks (subject, kind, checked_at)
      select 'bulk' || (g / 4) || '.test', (array['tech', 'dns', 'tls', 'robots'])[1 + g % 4], now() - (g % 20) * interval '1 day' from generate_series(0, 99999, 3) g;
      reset role;
      set session_replication_role = origin;
      analyze public.public_facts; analyze public.public_fact_checks;`);
    t0 = performance.now();
    for (let i = 0; i < 200; i++) await asSvc((q) => factsFor(q, `bulk${(i * 97) % 25000}.test`));
    const readMs = (performance.now() - t0) / 200;
    const askFor = Array.from({ length: 1000 }, (_, i) => `bulk${(i * 13) % 25000}.test`);
    t0 = performance.now();
    const due = await asSvc((q) => factsDue(q, "tech", askFor));
    const dueMs = performance.now() - t0;
    t0 = performance.now();
    const stale = await svc("select * from public.fact_staleness('dns', 500)");
    const staleMs = performance.now() - t0;
    expect(due.length).toBeGreaterThan(0);
    expect(stale.length).toBe(500);

    const report = {
      sync: {
        newFact: { changes: newFacts.n / 1000, bytesEach: Math.round(newFacts.bytes / newFacts.n) },
        sameAgain: same,
        changedFact: { changes: changed.n / 1000, bytesEach: Math.round(changed.bytes / changed.n) },
        touch: { changes: touched.n / 1000, bytesEach: Math.round(touched.bytes / touched.n) },
      },
      ms: {
        record1000New: Math.round(recordMs),
        record1000Same: Math.round(sameMs),
        touch1000: Math.round(touchMs),
        factsForOneSubject: Number(readMs.toFixed(2)),
        due1000Subjects: Math.round(dueMs),
        staleness500: Math.round(staleMs),
      },
    };
    console.log(`[public facts] ${JSON.stringify(report)}`);
    expect(readMs).toBeLessThan(25);
    expect(dueMs).toBeLessThan(1500);
    expect(staleMs).toBeLessThan(1500);
  });
});
