// The quality gate for smart search (docs/intelligence-reference.md "Search").
//
//   node packages/leads/quality/run.mjs --gate search [--bin <climbos-models>] [--models <folder>] [--tier 16gb]
//        [--no-models] [--no-llm] [--bench 2000000] [--out results-search.json]
//
// 1. Parse precision and recall per chip type, the share of queries asked
//    about, and what one click on "Did you mean" recovers, on ~150 labelled
//    queries across pages, industries and eight languages (queries.json). The
//    even half tuned the rules; the odd half is held out.
// 2. With e5: the same with meaning (title and industry stores built from the
//    ~4,600 labelled titles and the standard industries), and title expansion
//    precision by floor on 22 labelled role phrases (titles.json).
// 3. With Qwen (the smallest tier model): what it asks about leftover words, and
//    how often that question is right (it never applies a chip on its own).
// 4. Speed: query to chips, meaning, Qwen, embedding throughput, and a value
//    store of N synthetic titles (search time, memory, disk).

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INDUSTRIES } from "../../src/clean/industries";
import { labelledTitles } from "../../src/models/titles";
import { loadPlaces } from "../../src/directory-fields";
import { addMeaning, MEANING, modelAsk, roleQuery, parseQuery, readModelAnswer, type Chip, type Field, type Nearest, type PageId, type ParseResult } from "../../src/search";
import { quantize, toBase64 } from "../../src/topics/vectors";
import { cliModels, type CliModels } from "../cli-models";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string, dflt?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

type Gold = { q: string; page: PageId; lang: string; chips: Partial<Record<Field, string[]>>; ask?: Field[]; keywords?: string };
const queries = JSON.parse(readFileSync(join(here, "queries.json"), "utf8")) as Gold[];
const titleSet = JSON.parse(readFileSync(join(here, "titles.json"), "utf8")) as { level: string; roles: { query: string; domain: string; level?: boolean }[]; extraPool: string[] };

const NOW = new Date("2026-12-01T12:00:00Z");
const valuesOf = (c: Chip) => (c.range ? [`${c.range.min ?? ""}-${c.range.max ?? ""}`] : c.field === "title_like" ? ["*"] : c.values);
const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : null);
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]! * 100) / 100;
};

type Score = { tp: number; fp: number; fn: number; oneClick: number };
type Report = {
  queries: number;
  byField: Record<string, Score & { precision: number | null; recall: number | null; recallWithOneClick: number | null }>;
  overall: Score & { precision: number | null; recall: number | null; recallWithOneClick: number | null };
  askedRate: number | null;
  askHandled: { expected: number; handled: number };
  wrong: { q: string; page: string; field: string; got: string[]; want: string[] }[];
};

function score(golds: Gold[], results: ParseResult[]): Report {
  const by: Record<string, Score> = {};
  let asked = 0;
  const askHandled = { expected: 0, handled: 0 };
  const wrong: Report["wrong"] = [];
  golds.forEach((g, i) => {
    const r = results[i]!;
    if (r.ambiguities.length) asked++;
    const fields = new Set<string>([...Object.keys(g.chips), ...r.chips.map((c) => c.field)]);
    for (const f of fields) {
      const s = (by[f] ??= { tp: 0, fp: 0, fn: 0, oneClick: 0 });
      const got = new Set(r.chips.filter((c) => c.field === f).flatMap(valuesOf));
      const want = new Set(g.chips[f as Field] ?? []);
      const offered = new Set(r.ambiguities.flatMap((a) => a.choices.flatMap((ch) => ch.chips.filter((c) => c.field === f).flatMap(valuesOf))));
      for (const v of got) want.has(v) ? s.tp++ : s.fp++;
      for (const v of want)
        if (!got.has(v)) {
          s.fn++;
          if (offered.has(v)) s.oneClick++;
        }
      if ([...got].some((v) => !want.has(v)) || [...want].some((v) => !got.has(v) && !offered.has(v))) wrong.push({ q: g.q, page: g.page, field: f, got: [...got], want: [...want] });
    }
    for (const f of g.ask ?? []) {
      askHandled.expected++;
      if (r.ambiguities.some((a) => a.choices.some((ch) => ch.chips.some((c) => c.field === f)))) askHandled.handled++;
    }
  });
  const fin = (s: Score) => ({ ...s, precision: pct(s.tp, s.tp + s.fp), recall: pct(s.tp, s.tp + s.fn), recallWithOneClick: pct(s.tp + s.oneClick, s.tp + s.fn) });
  const all = Object.values(by).reduce((a, s) => ({ tp: a.tp + s.tp, fp: a.fp + s.fp, fn: a.fn + s.fn, oneClick: a.oneClick + s.oneClick }), { tp: 0, fp: 0, fn: 0, oneClick: 0 });
  return { queries: golds.length, byField: Object.fromEntries(Object.entries(by).map(([k, s]) => [k, fin(s)])), overall: fin(all), askedRate: pct(asked, golds.length), askHandled, wrong };
}

const split = (which: "even" | "odd" | "all") => queries.map((g, i) => ({ g, i })).filter(({ i }) => which === "all" || (which === "even" ? i % 2 === 0 : i % 2 === 1));

function report(label: string, results: ParseResult[]) {
  const out: Record<string, Report> = {};
  for (const s of ["even", "odd", "all"] as const) {
    const part = split(s);
    out[s] = score(part.map((p) => p.g), part.map((p) => results[p.i]!));
  }
  const o = out.odd!;
  const a = out.all!;
  console.log(`\n## ${label}: held-out (odd) precision ${o.overall.precision}%, recall ${o.overall.recall}% (${o.overall.recallWithOneClick}% with one click), asked ${o.askedRate}%; all ${a.overall.precision}% / ${a.overall.recall}% / ${a.overall.recallWithOneClick}% / asked ${a.askedRate}%`);
  console.log("| chip | precision % | recall % | with one click % | values (all) |");
  console.log("|---|---|---|---|---|");
  for (const [f, s] of Object.entries(a.byField).sort((x, y) => y[1].tp + y[1].fn - (x[1].tp + x[1].fn))) console.log(`| ${f} | ${s.precision ?? "–"} | ${s.recall ?? "–"} | ${s.recallWithOneClick ?? "–"} | ${s.tp + s.fn} |`);
  return out;
}

// ---------------------------------------------------------------------------

async function main() {
  // "near Chicago" reads against GeoNames' place list, which loads lazily.
  await loadPlaces();
  const results: Record<string, unknown> = { generatedAt: new Date().toISOString(), queries: queries.length, machine: machine() };

  // 1. Rules.
  const rules = queries.map((g) => parseQuery(g.q, { page: g.page, now: NOW }));
  results.rules = report("Rules", rules);
  const times: number[] = [];
  for (let round = 0; round < 20; round++)
    for (const g of queries) {
      const t = performance.now();
      parseQuery(g.q, { page: g.page, now: NOW });
      if (round) times.push(performance.now() - t);
    }
  const speed: Record<string, unknown> = { rulesMs: { p50: quantile(times, 0.5), p95: quantile(times, 0.95), p99: quantile(times, 0.99) } };
  results.speed = speed;
  console.log(`\nQuery to chips (rules): p50 ${quantile(times, 0.5)} ms, p95 ${quantile(times, 0.95)} ms`);

  const bin = arg("bin", join(here, "../../../../apps/mac/src-tauri/target/release/climbos-models"))!;
  const root = arg("models", join(homedir(), ".climbos-worktrees/stage2b-models/models"))!;
  if (flag("no-models")) return finish(results);
  const tier = (arg("tier", "16gb") ?? "16gb") as "8gb" | "16gb" | "24gb";
  const models: CliModels = cliModels(bin, root, flag("no-llm") ? "8gb" : tier);
  const dir = mkdtempSync(join(tmpdir(), "climbos-search-gate-"));
  try {
    if (!models.has.embed) throw new Error(`e5 isn't in ${root}`);
    // 2. Meaning: the title and industry stores.
    const pool = [...new Set([...labelledTitles().map((t) => t.title), ...titleSet.extraPool])];
    const store = async (kind: string, values: string[], batch = 64) => {
      const t0 = performance.now();
      for (let i = 0; i < values.length; i += batch) {
        const part = values.slice(i, i + batch);
        const vs = await models.embed(part.map((v) => `query: ${v}`));
        const bytes = new Int8Array(part.length * 384);
        vs.forEach((v, n) => bytes.set(quantize(v), n * 384));
        await models.request("models.values_append", { dir: join(dir, kind), dims: 384, values: part, vectors: toBase64(new Uint8Array(bytes.buffer)) });
      }
      return performance.now() - t0;
    };
    const titleMs = await store("title", pool);
    await store("industry", [...new Set(INDUSTRIES.map((i) => i.name))]);
    speed.embedding = { titles: pool.length, ms: Math.round(titleMs), perSecond: Math.round((pool.length / titleMs) * 1000), batch: 64 };
    console.log(`\nEmbedding throughput: ${pool.length} titles in ${Math.round(titleMs)} ms (${Math.round((pool.length / titleMs) * 1000)}/s, batches of 64, with the store appends)`);
    const nearest: Nearest = async (kind, qs, { k, floor }) => {
      const vs = await models.embed(qs.map((q) => `query: ${q}`));
      const bytes = new Int8Array(vs.length * 384);
      vs.forEach((v, n) => bytes.set(quantize(v), n * 384));
      const r = await models.request<{ hits: { value: string; score: number }[][] }>("models.values_search", { dir: join(dir, kind), dims: 384, queries: toBase64(new Uint8Array(bytes.buffer)), k, floor });
      return r.hits;
    };
    await nearest("title", ["warm up"], { k: 1, floor: 0 });

    // Title expansion precision by floor, band (titles within this much of the best) and the text embedded.
    const level = new RegExp(titleSet.level, "i");
    const sweep: Record<string, { precision: number | null; titles: number; rolesWithTwo: number }> = {};
    const expansionMs: number[] = [];
    const fp: string[] = [];
    const found = new Map<string, { value: string; score: number }[]>();
    for (const [name, text] of [["as written", (s: string) => s], ["Head of X for leadership", roleQuery]] as const) {
      for (const r of titleSet.roles) {
        const t = performance.now();
        const [hits] = await nearest("title", [text(r.query)], { k: MEANING.maxTitles, floor: 0.8 });
        expansionMs.push(performance.now() - t);
        found.set(`${name}|${r.query}`, hits ?? []);
      }
      for (const floor of [0.86, 0.88, 0.9, 0.91, 0.92])
        for (const band of [1, 0.05, 0.03]) {
          let ok = 0;
          let n = 0;
          let two = 0;
          for (const r of titleSet.roles) {
            const all = found.get(`${name}|${r.query}`)!;
            const best = all[0]?.score ?? 0;
            const hits = all.filter((h) => h.score >= floor && h.score >= best - band);
            const dom = new RegExp(r.domain, "i");
            const good = hits.filter((h) => dom.test(h.value) && (!r.level || level.test(h.value)));
            ok += good.length;
            n += hits.length;
            if (hits.length >= 2) two++;
            if (name !== "as written" && floor === MEANING.titleFloor && band === MEANING.titleBand) for (const h of hits) if (!good.includes(h)) fp.push(`${r.query} -> ${h.value} (${h.score})`);
          }
          sweep[`${name}, floor ${floor.toFixed(2)}, band ${band === 1 ? "none" : band}`] = { precision: pct(ok, n), titles: Math.round((n / titleSet.roles.length) * 10) / 10, rolesWithTwo: two };
        }
    }
    results.titleExpansion = { roles: titleSet.roles.length, pool: pool.length, byConfig: sweep, chosen: { floor: MEANING.titleFloor, band: MEANING.titleBand, text: "Head of X for leadership" }, falsePositives: fp.slice(0, 40) };
    console.log("\n## Title expansion (22 role phrases, en/de/fr/es/it)\n| text, floor, band | precision % | titles per role | roles with 2+ |\n|---|---|---|---|");
    for (const [f, s] of Object.entries(sweep)) console.log(`| ${f} | ${s.precision ?? "–"} | ${s.titles} | ${s.rolesWithTwo}/${titleSet.roles.length} |`);
    console.log(`Wrong at the chosen setting: ${fp.slice(0, 15).join("; ")}`);
    if (flag("titles-only")) return;

    // Parse with meaning.
    const meaningMs: number[] = [];
    const withMeaning: ParseResult[] = [];
    for (const r of rules) {
      const t = performance.now();
      withMeaning.push(r.meaning.length ? await addMeaning(r, nearest) : r);
      if (r.meaning.length) meaningMs.push(performance.now() - t);
    }
    results.meaning = report("Rules and meaning (e5)", withMeaning);
    speed.meaningMs = { p50: quantile(meaningMs, 0.5), p95: quantile(meaningMs, 0.95), n: meaningMs.length };
    speed.expansionMs = { p50: quantile(expansionMs, 0.5), p95: quantile(expansionMs, 0.95) };
    console.log(`\nMeaning (embed the phrase, scan the title store of ${pool.length}): p50 ${quantile(meaningMs, 0.5)} ms, p95 ${quantile(meaningMs, 0.95)} ms`);

    // 3. Qwen for leftover words.
    if (models.has.llm && !flag("no-llm")) {
      const modelMs: number[] = [];
      let asks = 0;
      let right = 0;
      let rescued = 0;
      const samples: { q: string; asked: string; right: boolean }[] = [];
      for (const [i, r] of withMeaning.entries()) {
        const askedWords = new Set(r.ambiguities.flatMap((x) => x.text.toLowerCase().split(/\s+/)));
        const leftover = r.keywords.split(/\s+/).filter((w) => w && !askedWords.has(w.toLowerCase())).join(" ");
        const ask = leftover ? modelAsk(r.page, leftover) : null;
        if (!ask) continue;
        const t = performance.now();
        const answer = await models.generateJson(ask.prompt, ask.schema, { system: ask.system, maxTokens: ask.maxTokens });
        modelMs.push(performance.now() - t);
        const g = queries[i]!;
        for (const a of readModelAnswer(r, answer)) {
          asks++;
          const c = a.choices[0]!.chips[0]!;
          const ok = (g.chips[c.field] ?? []).some((v) => c.values.includes(v)) || (g.ask ?? []).includes(c.field);
          if (ok) right++;
          if (ok && !r.chips.some((x) => x.field === c.field)) rescued++;
          samples.push({ q: g.q, asked: `${c.field}=${c.values.join("|")}`, right: ok });
        }
      }
      const llm = tier === "24gb" ? "qwen3-4b" : "qwen3-1.7b";
      results.model = { model: llm, calls: modelMs.length, asks, right, askPrecision: pct(right, asks), rescued, samples, ms: { p50: quantile(modelMs, 0.5), p95: quantile(modelMs, 0.95) } };
      speed.modelMs = { p50: quantile(modelMs, 0.5), p95: quantile(modelMs, 0.95), n: modelMs.length };
      console.log(`\n## ${llm} on leftover words: ${modelMs.length} calls, ${asks} questions, ${right} right (${pct(right, asks)}%), ${rescued} filters recovered by one click; p50 ${quantile(modelMs, 0.5)} ms, p95 ${quantile(modelMs, 0.95)} ms`);
      await models.request("models.unload", {});
    }

    // 4. A big synthetic store (no model: random unit vectors).
    const big = Number(arg("bench", "0"));
    if (big > 0) speed.store = await bench(models, join(dir, "big"), big);
    speed.memory = { cliFootprintMb: footprintMb(models.pid) };
  } finally {
    models.close();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(dir, { recursive: true, force: true });
  }
  finish(results);
}

async function bench(models: CliModels, dir: string, n: number) {
  console.log(`\nBuilding a store of ${n.toLocaleString("en-GB")} synthetic titles…`);
  const before = footprintMb(models.pid);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;
  const t0 = performance.now();
  const per = 10_000;
  for (let i = 0; i < n; i += per) {
    const m = Math.min(per, n - i);
    const bytes = new Int8Array(m * 384);
    for (let r = 0; r < m; r++) {
      const v = new Float32Array(384);
      let s = 0;
      for (let d = 0; d < 384; d++) s += (v[d] = rnd()) ** 2;
      const k = 1 / Math.sqrt(s);
      for (let d = 0; d < 384; d++) bytes[r * 384 + d] = Math.round(v[d]! * k * 127);
    }
    const values = Array.from({ length: m }, (_, r) => `Synthetic title ${i + r}`);
    await models.request("models.values_append", { dir, dims: 384, values, vectors: toBase64(new Uint8Array(bytes.buffer)) });
  }
  const buildMs = performance.now() - t0;
  const withHashes = footprintMb(models.pid);
  await models.request("models.values_close", { dir });
  const disk = statSync(join(dir, "vectors.i8")).size + statSync(join(dir, "values.txt")).size;
  const q = new Int8Array(384);
  const ms: number[] = [];
  for (let i = 0; i < 25; i++) {
    for (let d = 0; d < 384; d++) q[d] = Math.round(rnd() * 127);
    const t = performance.now();
    const r = await models.request<{ ms: number }>("models.values_search", { dir, dims: 384, queries: toBase64(new Uint8Array(q.buffer)), k: 60, floor: 0.86 });
    if (i) ms.push(performance.now() - t);
    void r;
  }
  const searching = footprintMb(models.pid);
  const out = { values: n, buildSeconds: Math.round(buildMs / 100) / 10, diskMb: Math.round(disk / 1e6), searchMs: { p50: quantile(ms, 0.5), p95: quantile(ms, 0.95) }, footprintMb: { before, whileIndexing: withHashes, whileSearching: searching } };
  console.log(`Store of ${n.toLocaleString("en-GB")}: ${out.diskMb} MB on disk; search p50 ${out.searchMs.p50} ms, p95 ${out.searchMs.p95} ms; shell footprint ${before} MB before (e5 loaded), ${withHashes} MB while indexing (hashes of every value), ${searching} MB while searching (the vectors are mapped, not counted)`);
  await models.request("models.values_close", { dir });
  return out;
}

function footprintMb(pid: number | undefined): number | null {
  if (!pid) return null;
  try {
    const out = execFileSync("footprint", ["-p", String(pid)], { encoding: "utf8" });
    const m = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(out);
    if (!m) return null;
    const v = Number(m[1]);
    return Math.round(m[2] === "KB" ? v / 1024 : m[2] === "GB" ? v * 1024 : v);
  } catch {
    return null;
  }
}

function machine() {
  try {
    return execFileSync("sysctl", ["-n", "machdep.cpu.brand_string"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function finish(results: Record<string, unknown>) {
  const out = arg("out", join(here, "results-search.json"))!;
  // Keep the file short: the per-query misses only for the held-out half.
  const strip = (r: unknown) => {
    const x = r as Record<string, Report> | undefined;
    if (!x) return x;
    return { even: { ...x.even, wrong: undefined }, odd: x.odd, all: { ...x.all, wrong: undefined } };
  };
  writeFileSync(out, JSON.stringify({ ...results, rules: strip(results.rules), meaning: strip(results.meaning) }, null, 2) + "\n");
  console.log(`\nWrote ${out}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
