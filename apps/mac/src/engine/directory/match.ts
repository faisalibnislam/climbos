import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { lit, rows } from "./duck";
import { keysSql, type IndexName, type KeyIndexes } from "./keys";

// Finding the same person or company under different keys (docs/Plan.md
// 10.17, layer 5). Exact matches on a second key come from the key indexes;
// near matches come from blocking (people at the same company domain; for
// companies the same place and first name word) and are scored with rules.
// At or above AUTO the pair is merged automatically (as a merge change row,
// so the team gets the decision too); between REVIEW and AUTO it goes to the
// review list in Admin › Directory; below, nothing.

export const AUTO_MERGE = 0.95;
export const REVIEW = 0.7;
/** Same surname at the same company with nickname first names (Bob and Robert): reviewed, below AUTO_MERGE even with another rule. */
const NICKNAME_SCORE = 0.8;

/** Keys shared by more records than this say little (a switchboard number, a common name at a big firm), so they are skipped. */
const MAX_SHARED = 20;
/** At most this many candidates per record and per run (the review list is for people to read). */
const PER_RECORD = 3;
const MAX_REVIEW = 5000;
/** Pairs handed back per run (sure ones first); the rest are found by the next run over the same people. */
const MAX_PAIRS = 200_000;
/** Near matches compare names within each company; above this many new or changed people that pass waits for a smaller batch. */
export const NEAR_MATCH_MAX_SCOPE = 2_000_000;

export type Pair = { a: number; b: number; score: number; reasons: string[] };

const RULES: { ix: IndexName; score: number; reason: string; needsName?: boolean }[] = [
  { ix: "social", score: 0.97, reason: "Same social profile" },
  { ix: "phone", score: 0.95, reason: "Same phone and a similar name", needsName: true },
  { ix: "name_company", score: 0.9, reason: "Same name at the same company" },
  { ix: "name_postcode", score: 0.85, reason: "Same name and postcode" },
];

/**
 * Candidate pairs between the people in `scope` (a people relation: the new
 * and changed records) and everyone, from the indexes. `people` is the
 * current people relation (for names and to skip records that are gone).
 */
export async function personPairs(c: DuckDBConnection, idx: KeyIndexes, scope: string, people: string, opts: { near?: boolean; work: string } = { work: "" }): Promise<Pair[]> {
  // Nothing about the scope is held in memory: it is a view, and its keys go to a Parquet file (10M people have ~40M keys).
  const keysFile = join(opts.work, `mp-keys-${process.pid}-${Date.now()}.parquet`);
  const hitsFile = `${keysFile}.hits.parquet`;
  await c.run(`create or replace temp view mp_scope as select * from ${scope}`);
  await c.run(`copy (select * from ${keysSql("mp_scope")} where k is not null and ix in ('social', 'phone', 'name_company', 'name_postcode', 'domain')) to ${lit(keysFile)} (format parquet)`);
  await c.run(`create or replace temp view mp_keys as select * from read_parquet(${lit(keysFile)})`);
  await c.run("create or replace temp table mp_pairs (a bigint, b bigint, score double, reason varchar)");
  try {
  for (const r of RULES) {
    await c.run(`create or replace temp view mp_k as select k, id from mp_keys where ix = ${lit(r.ix)}`);
    const rel = await idx.relationFor(c, r.ix, "mp_k");
    if (!rel) continue;
    // Keys held by few records only; pairs between different records. In steps, so each one can spill to disk.
    await c.run(`copy (select distinct k, id from (select i.k, i.id from ${rel} i semi join mp_k q on q.k = i.k union all select k, id from mp_k)) to ${lit(hitsFile)} (format parquet)`);
    await c.run(`insert into mp_pairs
      with hits as (select * from read_parquet(${lit(hitsFile)})),
           few as (select k from hits group by k having count(*) between 2 and ${MAX_SHARED})
      select distinct least(q.id, h.id) as a, greatest(q.id, h.id) as b, ${r.score}, ${lit(r.reason)}
      from (select * from mp_k semi join few using (k)) q join (select * from hits semi join few using (k)) h on h.k = q.k and h.id <> q.id`);
  }
  // Near matches: people at the same company domain with similar names (not caught above).
  await c.run(`create or replace temp view mp_k as select k, id from mp_keys where ix = 'domain'`);
  const dom = opts.near === false ? null : await idx.relationFor(c, "domain", "mp_k");
  if (dom) {
    await c.run(`insert into mp_pairs
      with peers as (select i.k, i.id from ${dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id), greatest(q.id, p.id), 0.5 + 0.4 * jaro_winkler_similarity(q.nk, p.nk), 'Similar name at the same company'
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from ${people} where id in (select id from peers)) p on p.id = pp.id
      where q.nk is not null and p.nk is not null and q.nk <> p.nk and jaro_winkler_similarity(q.nk, p.nk) >= 0.88
        and (split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1) or left(q.nk, 1) = left(p.nk, 1))`);
    // Nicknames (Bob and Robert Smith at the same company): a possible duplicate for review, never merged on its own.
    await c.run(`insert into mp_pairs
      with peers as (select i.k, i.id from ${dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id), greatest(q.id, p.id), ${NICKNAME_SCORE}, 'Same surname at the same company, first names a nickname apart'
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from ${people} where id in (select id from peers)) p on p.id = pp.id
      where contains(q.nk, ' ') and contains(p.nk, ' ') and split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1)
        and split_part(q.nk, ' ', 1) <> split_part(p.nk, ' ', 1) and list_contains(first_variants(split_part(q.nk, ' ', 1)), split_part(p.nk, ' ', 1))`);
  }
  // Keep pairs whose records both still exist; phone matches need similar names; combine the rules of each pair.
  const out = await rows<{ a: number; b: number; score: number; reasons: string[] }>(
    c,
    `with live as (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from ${people}
                   where id in (select a from mp_pairs union select b from mp_pairs)),
     live2 as (select id, company_domain as cd from ${people} where id in (select a from mp_pairs union select b from mp_pairs) and company_domain is not null),
     scored as (
      select p.a, p.b, p.score, p.reason from mp_pairs p join live la on la.id = p.a join live lb on lb.id = p.b
      where p.reason <> 'Same phone and a similar name' or (la.nk is not null and lb.nk is not null and jaro_winkler_similarity(la.nk, lb.nk) >= 0.9)),
     -- A shared phone and name at two different companies is likely a switchboard or a namesake: review, not merge.
     conflict as (select a, b from mp_pairs p join live2 la on la.id = p.a join live2 lb on lb.id = p.b where la.cd <> lb.cd and p.reason <> 'Same social profile'),
     combined as (
      select a, b, least(case when (a, b) in (select (a, b) from conflict) then 0.85 else 0.99 end, max(score) + 0.03 * (count(distinct reason) - 1)) as score,
        list(distinct reason order by reason) as reasons
      from scored group by a, b)
     select * from combined where score >= ${REVIEW}
     qualify row_number() over (partition by a order by score desc, b) <= ${PER_RECORD}
     order by score desc, a, b limit ${MAX_PAIRS}`,
  );
  return out;
  } finally {
    await c.run("drop view if exists mp_scope; drop view if exists mp_keys; drop table if exists mp_pairs; drop view if exists mp_k").catch(() => {});
    rmSync(keysFile, { force: true });
    rmSync(hitsFile, { force: true });
  }
}

export type CompanyPair = { a: string; b: string; score: number; reasons: string[] };

/** Candidate pairs between the companies with keys in `scopeKeys` (a relation with column key) and every company in `companies`. */
export async function companyPairs(c: DuckDBConnection, companies: string, scopeKeys: string | null): Promise<CompanyPair[]> {
  const block = `coalesce(country, '') || '|' || coalesce(lower(city), '') || '|' || split_part(co_key(name), ' ', 1)`;
  return rows<CompanyPair>(
    c,
    `with c as (select key, name, domain, website, phone, city, country, co_key(name) as ck, ${block} as blk from ${companies} where co_key(name) is not null and city is not null),
     s as (select * from c ${scopeKeys ? `where key in (select key from ${scopeKeys})` : ""}),
     big as (select blk from c group by blk having count(*) > 200),
     pairs as (
       select least(s.key, o.key) as a, greatest(s.key, o.key) as b,
         jaro_winkler_similarity(s.ck, o.ck) as jw,
         s.domain is not null and o.domain is not null and s.domain <> o.domain as two_domains,
         (s.website is not null and s.website = o.website) or (s.phone is not null and s.phone = o.phone) as same_contact,
         s.ck = o.ck as same_name
       from s join c o on o.blk = s.blk and o.key <> s.key
       where s.blk not in (select blk from big)),
     scored as (
       select a, b,
         least(0.99, greatest(0, case when same_name and not two_domains then 0.96 else 0.55 + 0.4 * jw end
           + case when same_contact then 0.05 else 0 end - case when two_domains then 0.3 else 0 end)) as score,
         list_filter([case when same_name then 'Same name in the same place' else 'Similar name in the same place' end,
           case when same_contact then 'Same website or phone' end, case when two_domains then 'Different websites' end], x -> x is not null) as reasons
       from pairs where jw >= 0.88)
     select distinct a, b, score, reasons from scored where score >= ${REVIEW}
     qualify row_number() over (partition by a order by score desc, b) <= ${PER_RECORD}
     order by score desc limit ${MAX_REVIEW * 2}`,
  );
}

export const MATCH_LIMITS = { MAX_SHARED, PER_RECORD, MAX_REVIEW };
