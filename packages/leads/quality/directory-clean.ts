// The quality gate for the Directory's AI clean-up (docs/mac-architecture-plan.md, stage 2, "AI clean-up").
//
// Labelled values: job titles from the 2b gate's real team pages (companies/*/truth.json, the ones the import's
// rules leave without a department or with a region) plus hand-labelled titles, industry texts, places, company
// name pairs and junk rows in English, German, French and Spanish (directory-clean/labels.json). Every value goes
// to the tuning half or the held-out half by a hash of its text. Per field and method, the auto-apply threshold
// is the lowest confidence at which the tuning half is at least 95% precise (5 suggestions or more); the
// held-out half's precision and recall at that threshold are what the plan reports.
//
//   node packages/leads/quality/run.mjs --gate directory-clean [--tiers none,8gb,16gb] [--models <folder>] [--bin <climbos-models>]

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { departmentOfTitle } from "../src/clean/titles";
import { standardIndustry } from "../src/clean/industries";
import { isPlaceholderName } from "../src/clean/names";
import { isTestEmail } from "../src/clean/emails";
import {
  companyGroupByRules,
  fold,
  industryByQwen,
  industryByRules,
  IndustryE5,
  junkOf,
  nameSimilarity,
  placeByGliner,
  placeByQwen,
  placeByRules,
  readsAsPerson,
  TitleE5,
  titleByQwen,
  titleByRules,
  titleRegion,
  valueKey,
  type CleanItem,
  type CleanModels,
} from "../src/directory-clean";
import type { ModelTier } from "../src/models";
import { cliModels } from "./cli-models";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = resolve(HERE, "../../..");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const TIERS = arg("tiers", "none,8gb,16gb").split(",") as (ModelTier | "none")[];
const MODELS = arg("models", join(homedir(), ".climbos-worktrees/stage2b-models/models"));
const BIN = arg("bin", join(REPO, "apps/mac/src-tauri/target/release/climbos-models"));
const OUT = arg("out", join(HERE, "results-directory-clean.json"));
const QWEN_MAX = Number(arg("qwen-max", "60"));

type Labels = {
  titles: [string, string, string, string][];
  industries: [string, string, string | null][];
  places: [string | null, string | null, string | null, string | null, string | null, string | null][];
  companies: [string, string, string, string, boolean][];
  junk: [string | null, string | null, boolean][];
};
const L = JSON.parse(readFileSync(join(HERE, "directory-clean/labels.json"), "utf8")) as Labels;

/** 0: the tuning half, 1: held out. */
const half = (s: string) => createHash("sha1").update(s).digest()[0]! % 2;

type Rec = { field: string; method: string; conf: number; correct: boolean; split: number; lang?: string };
type Gold = { field: string; split: number; resolvable: boolean };

const out: Record<string, unknown> = { at: new Date().toISOString(), tiers: {} as Record<string, unknown> };

// ------------------------------------------------------------------ titles
type TitleGold = { value: string; dept: string; level: string; lang: string; split: number };
function titleGold(): TitleGold[] {
  const byTitle = new Map<string, TitleGold>();
  const dir = join(HERE, "companies");
  for (const c of readdirSync(dir)) {
    const f = join(dir, c, "truth.json");
    if (!existsSync(f)) continue;
    const t = JSON.parse(readFileSync(f, "utf8")) as { country: string; people: { title: string; seniority: string; department: string }[] };
    for (const p of t.people) {
      const v = p.title?.trim();
      if (!v || byTitle.has(valueKey(v)!)) continue;
      // Only what the AI clean-up sees: no department from the import's rules, or a region in the title.
      if (departmentOfTitle(v) !== "other" && !titleRegion(v).region) continue;
      byTitle.set(valueKey(v)!, { value: v, dept: p.department, level: p.seniority, lang: `pages:${t.country}`, split: half(v) });
    }
  }
  for (const [lang, v, dept, level] of L.titles) {
    if (departmentOfTitle(v) !== "other" && !titleRegion(v).region) continue;
    byTitle.set(valueKey(v)!, { value: v, dept, level, lang, split: half(v) });
  }
  return [...byTitle.values()];
}

// ------------------------------------------------------------------ the runs
async function evaluate(models: CleanModels | null) {
  const recs: Rec[] = [];
  const golds: Gold[] = [];
  const level: { method: string; correct: boolean; split: number }[] = [];
  const ms: Record<string, { n: number; ms: number }> = {};
  const time = async <T>(k: string, fn: () => Promise<T>): Promise<T> => {
    const t = performance.now();
    try {
      return await fn();
    } finally {
      const m = (ms[k] ??= { n: 0, ms: 0 });
      m.n++;
      m.ms += performance.now() - t;
    }
  };

  // Titles.
  const titles = titleGold();
  const titleRest: TitleGold[] = [];
  for (const g of titles) {
    golds.push({ field: "title", split: g.split, resolvable: g.dept !== "other" });
    const r = titleByRules(g.value);
    if (r?.suggestion.department) {
      recs.push({ field: "title", method: "rule", conf: r.confidence, correct: r.suggestion.department === g.dept, split: g.split, lang: g.lang });
      level.push({ method: "rule", correct: r.suggestion.seniority === g.level, split: g.split });
    } else titleRest.push(g);
  }
  const e5Unsure: TitleGold[] = [];
  if (models?.has.embed) {
    const e5 = new TitleE5(models);
    const guesses = await time("title e5", () => e5.guess(titleRest.map((g) => g.value)));
    titleRest.forEach((g, i) => {
      const x = guesses[i]!;
      recs.push({ field: "title", method: "e5", conf: x.score, correct: x.department === g.dept, split: g.split, lang: g.lang });
      level.push({ method: "e5", correct: x.seniority === g.level, split: g.split });
      if (x.score < 0.9) e5Unsure.push(g);
    });
  }
  if (models?.has.llm) {
    for (const g of e5Unsure.slice(0, QWEN_MAX)) {
      const q = await time("title qwen", () => titleByQwen(models, g.value));
      if (q) recs.push({ field: "title", method: "qwen", conf: 0.75, correct: q.department === g.dept, split: g.split, lang: g.lang });
      else recs.push({ field: "title", method: "qwen-none", conf: 0, correct: g.dept === "other", split: g.split, lang: g.lang });
    }
  }

  // Industries.
  const indRest: { v: string; want: string | null; split: number; lang: string }[] = [];
  for (const [lang, v, want] of L.industries) {
    // Only what the AI clean-up sees: text the import's rules couldn't match.
    if (standardIndustry(v)) continue;
    const split = half(v);
    golds.push({ field: "industry", split, resolvable: want !== null });
    const r = industryByRules(v);
    if (r) recs.push({ field: "industry", method: "rule", conf: r.confidence, correct: r.industry === want, split, lang });
    if (!r || r.confidence < 0.9) indRest.push({ v, want, split, lang });
  }
  if (models?.has.embed) {
    const e5 = new IndustryE5(models);
    const guesses = await time("industry e5", () => e5.guess(indRest.map((x) => x.v)));
    const unsure: { x: (typeof indRest)[number]; top: string[] }[] = [];
    indRest.forEach((x, i) => {
      const g = guesses[i]!;
      recs.push({ field: "industry", method: "e5", conf: g.score, correct: g.industry === x.want, split: x.split, lang: x.lang });
      recs.push({ field: "industry", method: "e5-top3", conf: g.score, correct: !!x.want && g.top.slice(0, 3).includes(x.want), split: x.split, lang: x.lang });
      if (g.score < 0.9) unsure.push({ x, top: g.top });
    });
    if (models.has.llm)
      for (const { x, top } of unsure.slice(0, QWEN_MAX)) {
        const q = await time("industry qwen", () => industryByQwen(models, x.v, top));
        if (q) recs.push({ field: "industry", method: "qwen", conf: 0.75, correct: q === x.want, split: x.split, lang: x.lang });
      }
  }

  // Places: right when the city (folded), the country and any expected state agree.
  const placeRight = (got: { city: string | null; state: string | null; country: string | null }, want: [string | null, string | null, string | null]) =>
    (got.city ? fold(got.city) : null) === (want[0] ? fold(want[0]) : null) && got.country === want[2] && (want[1] === null || (got.state !== null && fold(got.state) === fold(want[1])));
  const placeRest: { text: string; want: [string | null, string | null, string | null]; split: number }[] = [];
  for (const [city, state, country, wc, ws, wn] of L.places) {
    const text = [city, state, country].filter(Boolean).join(", ");
    const split = half(text);
    golds.push({ field: "place", split, resolvable: true });
    const r = placeByRules(city, state, country);
    if (r) recs.push({ field: "place", method: "rule", conf: r.confidence, correct: placeRight(r.suggestion, [wc, ws, wn]), split });
    if (!r || !r.complete) placeRest.push({ text, want: [wc, ws, wn], split });
  }
  if (models?.has.entities)
    for (const x of placeRest) {
      const g = await time("place gliner", () => placeByGliner(models, x.text));
      if (g) recs.push({ field: "place", method: "gliner", conf: g.score, correct: placeRight(g.suggestion, x.want), split: x.split });
    }
  if (models?.has.llm)
    for (const x of placeRest.slice(0, QWEN_MAX)) {
      const q = await time("place qwen", () => placeByQwen(models, x.text));
      if (q) recs.push({ field: "place", method: "qwen", conf: 0.7, correct: placeRight(q, x.want), split: x.split });
    }

  // Company name pairs: "same" is the claim; right when the label says they are the same company.
  const unsure: { a: string; b: string; same: boolean; split: number }[] = [];
  for (const [evidence, group, a, b, same] of L.companies) {
    const split = half(`${a}|${b}`);
    golds.push({ field: "company", split, resolvable: same });
    if (evidence === "none") continue; // No evidence: never grouped, by design.
    const item: CleanItem = {
      key: group,
      value: group,
      rows: 11,
      company: { group, evidence: evidence as "domain" | "place", names: [{ key: `a:${a}`, value: a, rows: 10 }, { key: `b:${b}`, value: b, rows: 1 }] },
    };
    const g = companyGroupByRules(item);
    const r = g.rulings.find((x) => x.key === `b:${b}`);
    if (r) recs.push({ field: "company", method: "rule", conf: r.confidence, correct: same, split });
    else if (g.unsure.some((u) => u.key === `b:${b}`)) unsure.push({ a, b, same, split });
  }
  if (models?.has.embed) {
    const sims = await time("company e5", () => nameSimilarity(models, unsure.map((u) => ({ a: u.b, b: u.a }))));
    unsure.forEach((u, i) => recs.push({ field: "company", method: "e5", conf: sims[i]!, correct: u.same, split: u.split }));
  }

  // Junk rows: "junk" is the claim.
  for (const [name, email, junk] of L.junk) {
    // Rows the import refuses (test addresses, exact placeholder names) never reach the pass.
    if ((name && isPlaceholderName(name)) || (email && isTestEmail(email))) continue;
    const split = half(`${name}|${email}`);
    golds.push({ field: "junk", split, resolvable: junk });
    const j = junkOf({ full_name: name, email });
    if (!j) continue;
    let conf = j.confidence;
    let method = `rule:${j.reason}`;
    if (models?.has.entities && name && ["no_vowels", "repeated", "digits"].includes(j.reason)) {
      const s = await time("junk gliner", () => readsAsPerson(models, fold(name)));
      if (s >= 0.5) (conf = 0.3), (method = `gliner-rescued:${j.reason}`);
    }
    recs.push({ field: "junk", method, conf, correct: junk, split });
  }
  return { recs, golds, level, ms };
}

// ------------------------------------------------------------------ thresholds and tables
const GRID = [0, 0.5, 0.6, 0.7, 0.75, 0.8, 0.82, 0.84, 0.85, 0.86, 0.87, 0.88, 0.89, 0.9, 0.91, 0.92, 0.93, 0.94, 0.95, 0.96, 0.97, 0.98, 0.99];

function table(recs: Rec[], golds: Gold[]) {
  const fields = [...new Set(golds.map((g) => g.field))];
  const rows: Record<string, unknown>[] = [];
  for (const field of fields) {
    // Junk rules are judged per rule (each has its own threshold); everything else per method.
    const key = (r: Rec) => (field === "junk" ? r.method : r.method.split(":")[0]!);
    const methods = [...new Set(recs.filter((r) => r.field === field).map(key))];
    for (const method of methods) {
      const mine = recs.filter((r) => r.field === field && key(r) === method);
      const at = (split: number, t: number) => {
        const got = mine.filter((r) => r.split === split && r.conf >= t);
        const right = got.filter((r) => r.correct).length;
        const want = golds.filter((g) => g.field === field && g.split === split && g.resolvable).length;
        return { n: got.length, right, precision: got.length ? right / got.length : null, recall: want ? right / want : null };
      };
      // The auto threshold: the lowest at which the tuning half is at least 95% precise on 5 or more (3 for a junk rule).
      const auto = GRID.find((t) => {
        const a = at(0, t);
        return a.n >= (field === "junk" ? 3 : 5) && (a.precision ?? 0) >= 0.95;
      });
      const tune = at(0, auto ?? 2);
      const held = at(1, auto ?? 2);
      const all = at(1, 0);
      const tuneAll = at(0, 0);
      // Precision by threshold on each half (for the review floor: the lowest at which the tuning half is 70% precise).
      const sweep = [0.8, 0.84, 0.86, 0.88, 0.9, 0.92, 0.94, 0.96].map((t) => {
        const a = at(0, t);
        const b = at(1, t);
        return { t, tuning: `${a.right}/${a.n}`, heldout: `${b.right}/${b.n}` };
      });
      const review = GRID.find((t) => {
        const a = at(0, t);
        return a.n >= 5 && (a.precision ?? 0) >= 0.7;
      });
      rows.push({
        field,
        method,
        review_threshold: review ?? null,
        sweep: method === "rule" || method.startsWith("rule:") ? undefined : sweep,
        suggestions_heldout: all.n,
        precision_heldout_any: round(all.precision),
        precision_tuning_any: round(tuneAll.precision),
        auto_threshold: auto ?? null,
        tuning: { n: tune.n, precision: round(tune.precision), recall: round(tune.recall) },
        heldout: { n: held.n, precision: round(held.precision), recall: round(held.recall) },
      });
    }
  }
  return rows;
}
const round = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 10);

async function main() {
  const tiers = out.tiers as Record<string, unknown>;
  for (const tier of TIERS) {
    let models: (CleanModels & { close?: () => void; status?: () => Promise<Record<string, unknown>> }) | null = null;
    if (tier !== "none") {
      const cli = cliModels(BIN, MODELS, tier);
      models = {
        ...cli,
        versions: { embed: cli.has.embed ? "e5-small" : null, entities: cli.has.entities ? "gliner-multi" : null, llm: cli.has.llm ? (tier === "24gb" ? "qwen3-4b" : "qwen3-1.7b") : null },
      };
      // The 8 GB tier has no language model.
      if (tier === "8gb") models.has = { ...models.has, llm: false };
    }
    const t0 = performance.now();
    const r = await evaluate(models);
    const status = models?.status ? await models.status().catch(() => null) : null;
    models?.close?.();
    const levels = ["rule", "e5"].map((m) => {
      const l = r.level.filter((x) => x.method === m && x.split === 1);
      return { method: m, heldout_level_right: round(l.length ? l.filter((x) => x.correct).length / l.length : null), n: l.length };
    });
    const counts = Object.fromEntries(
      [...new Set(r.golds.map((g) => g.field))].map((f) => [f, { values: r.golds.filter((g) => g.field === f).length, heldout: r.golds.filter((g) => g.field === f && g.split === 1).length }]),
    );
    tiers[tier] = { secs: Math.round((performance.now() - t0) / 100) / 10, counts, rows: table(r.recs, r.golds), levels, ms: r.ms, status };
    console.log(`\n== ${tier} (${(tiers[tier] as { secs: number }).secs} s) ${JSON.stringify(counts)}`);
    for (const row of table(r.recs, r.golds)) console.log(JSON.stringify(row));
    console.log(JSON.stringify(levels), JSON.stringify(r.ms));
  }
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`\nwritten ${OUT}`);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
