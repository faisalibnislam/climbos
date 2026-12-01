import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DuckDBConnection } from "./duck";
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
const NEAR_REASON = "Similar name at the same company";
const NICKNAME_REASON = "Same surname at the same company, first names a nickname apart";
/** Every reason a pair can have, in order (a pair's reasons are listed in this order). */
const REASONS = [...RULES.map((r) => r.reason), NEAR_REASON, NICKNAME_REASON].sort();
/** A list of reasons kept as a bit mask in SQL (bit i for REASONS[i]), so sorting a million pairs carries no text. */
const REASON_LIST = `[${REASONS.map(lit).join(", ")}]`;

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
  // Each rule's pairs go to a Parquet file of their own (millions of pairs in a temp table filled the 488 MB cap).
  const pairFiles: string[] = [];
  const addPairs = async (sql: string) => {
    const file = `${keysFile}.pairs-${pairFiles.length}.parquet`;
    await c.run(`copy (${sql}) to ${lit(file)} (format parquet)`);
    pairFiles.push(file);
  };
  try {
  for (const r of RULES) {
    await c.run(`create or replace temp view mp_k as select k, id from mp_keys where ix = ${lit(r.ix)}`);
    const rel = await idx.relationFor(c, r.ix, "mp_k");
    if (!rel) continue;
    // Keys held by few records only; pairs between different records. In steps, so each one can spill to disk.
    await c.run(`copy (select distinct k, id from (select i.k, i.id from ${rel} i semi join mp_k q on q.k = i.k union all select k, id from mp_k)) to ${lit(hitsFile)} (format parquet)`);
    await addPairs(`      with hits as (select * from read_parquet(${lit(hitsFile)})),
           few as (select k from hits group by k having count(*) between 2 and ${MAX_SHARED})
      select distinct least(q.id, h.id) as a, greatest(q.id, h.id) as b, ${r.score}::double as score, ${lit(r.reason)} as reason
      from (select * from mp_k semi join few using (k)) q join (select * from hits semi join few using (k)) h on h.k = q.k and h.id <> q.id`);
  }
  // Near matches: people at the same company domain with similar names (not caught above).
  await c.run(`create or replace temp view mp_k as select k, id from mp_keys where ix = 'domain'`);
  const dom = opts.near === false ? null : await idx.relationFor(c, "domain", "mp_k");
  if (dom) {
    await addPairs(`      with peers as (select i.k, i.id from ${dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id) as a, greatest(q.id, p.id) as b, 0.5 + 0.4 * jaro_winkler_similarity(q.nk, p.nk) as score, ${lit(NEAR_REASON)} as reason
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from ${people} where id in (select id from peers)) p on p.id = pp.id
      where q.nk is not null and p.nk is not null and q.nk <> p.nk and jaro_winkler_similarity(q.nk, p.nk) >= 0.88
        and (split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1) or left(q.nk, 1) = left(p.nk, 1))`);
    // Nicknames (Bob and Robert Smith at the same company): a possible duplicate for review, never merged on its own.
    await addPairs(`      with peers as (select i.k, i.id from ${dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id) as a, greatest(q.id, p.id) as b, ${NICKNAME_SCORE}::double as score, ${lit(NICKNAME_REASON)} as reason
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from ${people} where id in (select id from peers)) p on p.id = pp.id
      where contains(q.nk, ' ') and contains(p.nk, ' ') and split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1)
        and split_part(q.nk, ' ', 1) <> split_part(p.nk, ' ', 1) and list_contains(first_variants(split_part(q.nk, ' ', 1)), split_part(p.nk, ' ', 1))`);
  }
  if (!pairFiles.length) return [];
  return await scorePairs(c, `read_parquet([${pairFiles.map(lit).join(", ")}])`, people, keysFile);
  } finally {
    await c.run("drop view if exists mp_scope; drop view if exists mp_keys; drop view if exists mp_pairs; drop view if exists mp_k").catch(() => {});
    rmSync(keysFile, { force: true });
    rmSync(hitsFile, { force: true });
    for (const f of pairFiles) rmSync(f, { force: true });
  }
}

/**
 * Scores candidate pairs (`pairs`: a relation with a, b, score, reason; a row per rule that found the pair) for the
 * people in `people`; `base` names its work files. The best MAX_PAIRS pairs, PER_RECORD per person at most.
 */
export async function scorePairs(c: DuckDBConnection, pairs: string, people: string, base: string): Promise<Pair[]> {
  await c.run(`create or replace temp view mp_pairs as select a, b, score, reason from ${pairs}`);
  // Keep pairs whose records both still exist; phone matches need similar names; combine the rules of each pair. In
  // steps through Parquet files, so no step holds more than a small hash table and each can spill:
  //   1. the people in a pair: name and company domain;
  //   2. each pair once, both people looked up by id (hash joins) and the company check worked out per row, its
  //      reasons as a bit mask (bit i for REASONS[i]; their number is the mask's bit count). It used to be a join of the
  //      people on "different company domains", which DuckDB ran as a nested loop of everyone in a pair with everyone
  //      else before narrowing it to the pairs: 100,000 people sharing phone numbers made 10^10 rows (out of memory at
  //      488 MB, or 50 GB of spill); and a sorted list of reasons per pair ran out of memory at 5M pairs;
  //   3. the best pairs, the reasons spelt out for those only.
  const liveFile = `${base}.live.parquet`;
  const scoredFile = `${base}.scored.parquet`;
  try {
    await c.run(`copy (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk, company_domain as cd from ${people}
        where id in (select a from mp_pairs union select b from mp_pairs)) to ${lit(liveFile)} (format parquet)`);
    await c.run(`copy (
        select a, b, least(case when bool_or(conflict) then 0.85 else 0.99 end, max(score) filter (where kept) + 0.03 * (bit_count(bit_or(bit) filter (where kept)) - 1)) as score,
          bit_or(bit) filter (where kept) as rm
        from (
          select p.a, p.b, p.score, 1::bigint << (list_position(${REASON_LIST}, p.reason) - 1) as bit,
            p.reason <> 'Same phone and a similar name' or (la.nk is not null and lb.nk is not null and jaro_winkler_similarity(la.nk, lb.nk) >= 0.9) as kept,
            -- A shared phone and name at two different companies is likely a switchboard or a namesake: review, not merge.
            coalesce(la.cd <> lb.cd, false) and p.reason <> 'Same social profile' as conflict
          from mp_pairs p join read_parquet(${lit(liveFile)}) la on la.id = p.a join read_parquet(${lit(liveFile)}) lb on lb.id = p.b)
        group by a, b having bool_or(kept)) to ${lit(scoredFile)} (format parquet)`);
    return await rows<{ a: number; b: number; score: number; reasons: string[] }>(
      c,
      `select a, b, score, list_filter(${REASON_LIST}, (x, i) -> (rm >> (i - 1)) & 1 = 1) as reasons from read_parquet(${lit(scoredFile)}) where score >= ${REVIEW}
       qualify row_number() over (partition by a order by score desc, b) <= ${PER_RECORD}
       order by score desc, a, b limit ${MAX_PAIRS}`,
    );
  } finally {
    rmSync(liveFile, { force: true });
    rmSync(scoredFile, { force: true });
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
