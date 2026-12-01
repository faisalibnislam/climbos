import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDuck, rows, type Duck, type DuckDBConnection } from "./duck";
import { KEY_MACROS } from "./keys";
import { MATCH_LIMITS, scorePairs } from "./match";
import { rankMacros } from "./model";
import { TAXONOMY_MACROS } from "./taxonomy";

// Scoring the candidate pairs the key indexes found (match.ts scorePairs): the rules, and the memory it needs when
// many people share phone numbers.

let tmp: string;
let duck: Duck;
let c: DuckDBConnection;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "dir-match-"));
  // The everyday cap and two threads: the scoring must fit in it however many pairs there are.
  duck = await openDuck({ tempDir: join(tmp, "duck-tmp"), threads: 2, memoryLimit: "256MB" });
  await duck.define("model", rankMacros({}, []) + KEY_MACROS + TAXONOMY_MACROS);
  c = await duck.connect();
}, 60_000);

afterAll(() => {
  c?.closeSync();
  duck?.close();
  rmSync(tmp, { recursive: true, force: true });
});

const PHONE = "Same phone and a similar name";
const SOCIAL = "Same social profile";
const NAME_CO = "Same name at the same company";

describe("scoring candidate pairs", () => {
  it("merges a shared phone with a similar name, reviews it across two companies, and combines reasons", async () => {
    await c.run(`create or replace temp table sp_people as select * from (values
      (1, 'Jo Ray', 'fuzz.com'), (2, 'Jo Ray', 'fuzz.com'),
      (3, 'Ann Lee', 'a.com'), (4, 'Ann Lee', 'b.com'),
      (5, 'Kim Ode', 'k.com'), (6, 'Bob Ware', 'k.com'),
      (7, 'Lou Ode', 'l.com'), (8, 'Lou Ode', 'm.com'),
      (9, 'Sam Bell', null), (10, 'Sam Bell', 'n.com'),
      (11, 'Al Fox', 'o.com')) t(id, full_name, company_domain)`);
    await c.run(`create or replace temp view sp_people_v as select id::bigint as id, full_name, null::varchar as first_name, null::varchar as last_name, company_domain from sp_people`);
    await c.run(`create or replace temp table sp_pairs as select a::bigint as a, b::bigint as b, score::double as score, reason from (values
      (1, 2, 0.95, '${PHONE}'), (1, 2, 0.9, '${NAME_CO}'),
      (3, 4, 0.95, '${PHONE}'),
      (5, 6, 0.95, '${PHONE}'),
      (7, 8, 0.97, '${SOCIAL}'),
      (9, 10, 0.95, '${PHONE}'),
      (11, 12, 0.95, '${PHONE}')) t(a, b, score, reason)`);
    const out = await scorePairs(c, "sp_pairs", "sp_people_v", join(tmp, "sp"));
    expect(out).toEqual([
      // Two rules, the same company: the better score plus 0.03 for the second reason, reasons in order.
      { a: 1, b: 2, score: 0.98, reasons: [NAME_CO, PHONE] },
      // A social profile is sure at any company.
      { a: 7, b: 8, score: 0.97, reasons: [SOCIAL] },
      // One without a company domain: no conflict.
      { a: 9, b: 10, score: 0.95, reasons: [PHONE] },
      // Same phone and name at two companies: likely a switchboard, so review.
      { a: 3, b: 4, score: 0.85, reasons: [PHONE] },
    ]);
    // Different names on one number (5, 6) and a person who is gone (12) give nothing; the work files are removed.
    expect(readdirSync(tmp).filter((f) => f.startsWith("sp."))).toEqual([]);
  });

  it("scores 950,000 phone pairs within a 256 MB cap", async () => {
    // 100,000 people in groups of 20 (MAX_SHARED) sharing a phone and a name, each at a company of their own. The old
    // query joined the people on "different company domains" as a nested loop of 10^10 rows and never finished.
    expect(MATCH_LIMITS.MAX_SHARED).toBe(20);
    await c.run(`create or replace temp table big_people as select i::bigint as id, 'Jo Ray ' || (i // 20) as full_name, null::varchar as first_name,
      null::varchar as last_name, 'c' || i || '.com' as company_domain from range(100000) t(i)`);
    await c.run(`copy (select x.id as a, y.id as b, 0.95::double as score, '${PHONE}' as reason from big_people x join big_people y on x.id // 20 = y.id // 20 and x.id < y.id)
      to '${join(tmp, "big-pairs.parquet")}' (format parquet)`);
    const t = Date.now();
    const out = await scorePairs(c, `read_parquet('${join(tmp, "big-pairs.parquet")}')`, "big_people", join(tmp, "big"));
    const ms = Date.now() - t;
    console.log(`scorePairs, 950,000 pairs at 256 MB: ${ms} ms`);
    expect(out).toHaveLength(200_000);
    expect(out.every((p) => p.score === 0.85 && p.reasons.length === 1 && p.reasons[0] === PHONE)).toBe(true);
    // At most three per person.
    const per = new Map<number, number>();
    for (const p of out) per.set(p.a, (per.get(p.a) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(3);
    expect(ms).toBeLessThan(30_000);
    const [m] = await rows<{ n: number }>(c, "select count(*) as n from duckdb_temporary_files()");
    expect(m!.n).toBe(0);
  }, 120_000);
});
