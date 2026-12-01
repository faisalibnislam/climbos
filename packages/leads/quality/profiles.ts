// The quality gate for company profiles and job-post needs (feat/ai-profiles).
//
//   node packages/leads/quality/run.mjs --gate profiles [--tiers rules,8gb,16gb,24gb] [--bin <climbos-models>] [--models <folder>]
//
// Profiles: 48 recorded sites (quality/profiles/, 14 industries, 11 languages),
// labelled by hand. Needs: 71 real job posts (quality/job-posts/, 13
// industries, 7 languages). Even positions are the tuning half (thresholds and
// the gate's switches were set there); the table is the held-out odd half.
// Each step is scored on its own, per field: precision (its values that are
// right) and recall (the labelled values it found). Speed is per company and
// per post on this Mac, with the CLI's peak memory.

import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { ModelTier } from "../src/models";
import {
  buildCompanyProfile,
  PROFILE_GATE,
  dedupePosts,
  e5BusinessModel,
  e5IndustriesServed,
  extractJobNeeds,
  glinerLocations,
  profilePage,
  qwenProfile,
  ruleProfile,
  type JobNeeds,
  type JobPostInput,
  type ProfileField,
  type ProfileFieldKey,
  type ProfilePage,
  type ProfilePageKind,
  type TextModels,
} from "../src/profile";
import { cliModels, type CliModels } from "./cli-models";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "../../..");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const TIERS = arg("tiers", "rules,8gb,16gb,24gb").split(",");
const MODELS = arg("models", join(homedir(), ".climbos-worktrees/stage2b-models/models"));
const BIN = arg("bin", join(REPO, "apps/mac/src-tauri/target/release/climbos-models"));
const OUT = arg("out", join(HERE, "results-profiles.json"));
const ONLY = arg("only", "both");

// ---------------------------------------------------------------- loading

type Truth = {
  slug: string;
  industry: string;
  lang: string[];
  sells: string[];
  sellsTo: { customerTypes: string[]; industries: string[]; audience: string; sizes: string[] };
  businessModel: string | null;
  locations: string[];
  markets: string[];
  certifications: string[];
};

const KINDS = new Set<ProfilePageKind>(["home", "about", "products", "services", "solutions", "industries", "customers", "locations", "contact", "certifications"]);

function loadSites(): { slug: string; truth: Truth; pages: ProfilePage[] }[] {
  const root = join(HERE, "profiles");
  const slugs = JSON.parse(readFileSync(join(root, "index.json"), "utf8")) as string[];
  return slugs.map((slug) => {
    const truth = JSON.parse(readFileSync(join(root, slug, "truth.json"), "utf8")) as Truth;
    const index = JSON.parse(readFileSync(join(root, slug, "pages.json"), "utf8")) as { url: string; finalUrl: string; kind: string; file: string }[];
    const pages = index.map((p) => {
      const html = gunzipSync(readFileSync(join(root, slug, p.file))).toString("utf8");
      const kind = (KINDS.has(p.kind as ProfilePageKind) ? p.kind : "other") as ProfilePageKind;
      const { links: _l, ...page } = profilePage(p.finalUrl || p.url, html, kind);
      return page;
    });
    return { slug, truth, pages };
  });
}

// ---------------------------------------------------------------- matching

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const STOP = new Set(["and", "the", "for", "with", "services", "service", "products", "product", "solutions", "solution", "their", "your", "from", "of", "in", "to", "a", "an", "&"]);
const stems = (s: string) => fold(s).split(" ").filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => w.slice(0, 5));
const overlap = (a: string, b: string) => {
  const sa = new Set(stems(a));
  return stems(b).some((w) => sa.has(w));
};
const looseEq = (a: string, b: string) => {
  const x = fold(a);
  const y = fold(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};
const certKey = (s: string) => fold(s).replace(/\b(iso)\s*(\d{4,5}).*/, "$1 $2").replace(/\s+/g, "");
const city = (s: string) => fold(s.split(",")[0] ?? s);

type Score = { tp: number; fp: number; found: number; truth: number };
const empty = (): Score => ({ tp: 0, fp: 0, found: 0, truth: 0 });

function scoreField(key: ProfileFieldKey, f: ProfileField | undefined, t: Truth): Score {
  const pred = [...new Set(f?.items.map((i) => i.value) ?? [])];
  const truthOf: Record<ProfileFieldKey, string[]> = {
    summary: [],
    sells: t.sells,
    customer_types: t.sellsTo.customerTypes,
    industries_served: t.sellsTo.industries,
    audience: t.sellsTo.audience && t.sellsTo.audience !== "unknown" ? [t.sellsTo.audience] : [],
    sizes: t.sellsTo.sizes,
    business_model: t.businessModel ? [t.businessModel] : [],
    locations: t.locations,
    markets: t.markets,
    certifications: t.certifications,
    languages: t.lang,
  };
  const truth = truthOf[key];
  const same = (p: string, x: string) => {
    switch (key) {
      case "sells":
      case "customer_types":
        return overlap(p, x);
      case "locations":
        return fold(p).includes(city(x)) || fold(x).includes(fold(p));
      case "markets":
        return looseEq(p, x) || (p === "Worldwide" && /international|global|worldwide/i.test(x));
      case "certifications":
        return certKey(p) === certKey(x) || looseEq(p, x);
      default:
        return p === x;
    }
  };
  const tp = pred.filter((p) => truth.some((x) => same(p, x))).length;
  const found = truth.filter((x) => pred.some((p) => same(p, x))).length;
  return { tp, fp: pred.length - tp, found, truth: truth.length };
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

// ---------------------------------------------------------------- runs

type Method = "rules" | "e5" | "gliner" | "qwen";
type Row = { half: "tuning" | "heldout"; tier: string; method: Method; field: ProfileFieldKey; precision: number | null; recall: number | null; values: number };

async function profiles(models: TextModels | null, tier: string, cli: CliModels | null) {
  const sites = loadSites();
  const acc = new Map<string, Score>();
  const add = (half: string, method: Method, key: ProfileFieldKey, s: Score) => {
    const k = `${half}|${method}|${key}`;
    const a = acc.get(k) ?? empty();
    a.tp += s.tp;
    a.fp += s.fp;
    a.found += s.found;
    a.truth += s.truth;
    acc.set(k, a);
  };
  const ms: Record<string, number[]> = { rules: [], e5: [], gliner: [], qwen: [], total: [] };
  const summaries: { slug: string; summary: string; quote: string }[] = [];
  for (let i = 0; i < sites.length; i++) {
    const { truth, pages, slug } = sites[i]!;
    const half = i % 2 === 0 ? "tuning" : "heldout";
    const t0 = performance.now();
    const by: Partial<Record<Method, Partial<Record<ProfileFieldKey, ProfileField>>>> = {};
    let t = performance.now();
    by.rules = ruleProfile(pages).fields;
    ms.rules!.push(performance.now() - t);
    if (models?.has.embed) {
      t = performance.now();
      by.e5 = {};
      const bm = await e5BusinessModel(models, pages);
      if (bm) by.e5.business_model = bm;
      const ind = await e5IndustriesServed(models, pages);
      if (ind) by.e5.industries_served = ind;
      ms.e5!.push(performance.now() - t);
    }
    if (models?.has.entities) {
      t = performance.now();
      const loc = await glinerLocations(models, pages);
      by.gliner = loc ? { locations: loc } : {};
      ms.gliner!.push(performance.now() - t);
    }
    if (models?.has.llm) {
      t = performance.now();
      by.qwen = await qwenProfile(models, pages, null);
      ms.qwen!.push(performance.now() - t);
      if (by.qwen.summary) summaries.push({ slug, summary: by.qwen.summary.items[0]!.value, quote: by.qwen.summary.items[0]!.quote });
    }
    ms.total!.push(performance.now() - t0);
    for (const [method, fields] of Object.entries(by) as [Method, Partial<Record<ProfileFieldKey, ProfileField>>][]) {
      for (const key of ["sells", "customer_types", "industries_served", "audience", "sizes", "business_model", "locations", "markets", "certifications", "languages"] as ProfileFieldKey[]) {
        if (method !== "rules" && !fields[key]) {
          // A model step only counts for the fields it supplies.
          if (!(method === "e5" && (key === "business_model" || key === "industries_served")) && !(method === "gliner" && key === "locations") && !(method === "qwen" && ["sells", "customer_types", "industries_served", "business_model"].includes(key))) continue;
        }
        add(half, method, key, scoreField(key, fields[key], truth));
      }
      if (fields.summary) add(half, method, "summary", { tp: 0, fp: 0, found: 1, truth: 1 });
    }
    process.stderr.write(`\r${tier} profiles ${i + 1}/${sites.length}`);
  }
  process.stderr.write("\n");
  const rows: Row[] = [];
  for (const [k, s] of acc) {
    const [half, method, field] = k.split("|") as [Row["half"], Method, ProfileFieldKey];
    rows.push({ half, tier, method, field, precision: field === "summary" ? null : pct(s.tp, s.tp + s.fp), recall: pct(s.found, s.truth), values: s.tp + s.fp || s.found });
  }
  const avg = (a: number[]) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const p95 = (a: number[]) => (a.length ? Math.round([...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)]!) : null);
  const speed = Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, { avg: avg(v), p95: p95(v) }]));
  const peak = cli ? Math.round(Number((await cli.status()).peakMemory ?? 0) / 1024 / 1024) : null;
  return { rows, speed, peakMb: peak, summaries };
}

type PostTruth = { tools: string[]; initiatives: { what: string; quote: string }[]; department: string; seniority: string; location: string | null; remote: string; budget: string | null };
type Post = JobPostInput & { id: string; duplicateOf?: string; text: string };

async function needs(models: TextModels | null, tier: string) {
  const posts = JSON.parse(readFileSync(join(HERE, "job-posts/posts.json"), "utf8")) as (Post & { compensation: string | null })[];
  const truth = JSON.parse(readFileSync(join(HERE, "job-posts/truth.json"), "utf8")) as Record<string, PostTruth>;
  const acc = new Map<string, Score>();
  const add = (k: string, s: Score) => {
    const a = acc.get(k) ?? empty();
    for (const f of ["tp", "fp", "found", "truth"] as const) a[f] += s[f];
    acc.set(k, a);
  };
  const ms: number[] = [];
  const unique = posts.filter((p) => !p.duplicateOf);
  for (let i = 0; i < unique.length; i++) {
    const p = unique[i]!;
    const tr = truth[p.id]!;
    const half = i % 2 === 0 ? "tuning" : "heldout";
    const t0 = performance.now();
    const [n] = (await extractJobNeeds([p], { models, steps: { e5: !!models?.has.embed, qwen: !!models?.has.llm } })) as JobNeeds[];
    ms.push(performance.now() - t0);
    const methods = new Set<string>(["rules", ...(models?.has.embed ? ["e5"] : []), ...(models?.has.llm ? ["qwen"] : [])]);
    // tools (rules only)
    const tools = n!.tools.map((t) => t.name);
    const tTp = tools.filter((x) => tr.tools.some((y) => looseEq(x, y))).length;
    add(`${half}|rules|tools`, { tp: tTp, fp: tools.length - tTp, found: tr.tools.filter((y) => tools.some((x) => looseEq(x, y))).length, truth: tr.tools.length });
    // initiatives per method
    for (const m of methods) {
      if (m === "e5") continue;
      const ini = n!.initiatives.filter((x) => x.method === m);
      const hit = (x: { what: string; quote: string }, y: { what: string; quote: string }) => {
        const a = new Set(stems(x.quote));
        const b = stems(y.quote);
        return b.filter((w) => a.has(w)).length >= Math.max(2, b.length * 0.3) || overlap(x.what, y.what) && overlap(x.quote, y.quote);
      };
      const tp = ini.filter((x) => tr.initiatives.some((y) => hit(x, y))).length;
      add(`${half}|${m}|initiatives`, { tp, fp: ini.length - tp, found: tr.initiatives.filter((y) => ini.some((x) => hit(x, y))).length, truth: tr.initiatives.length });
    }
    const one = (field: string, method: string, value: string | null | undefined, want: string | null, eq = (a: string, b: string) => a === b) =>
      add(`${half}|${method}|${field}`, { tp: value && want && eq(value, want) ? 1 : 0, fp: value && (!want || !eq(value, want)) ? 1 : 0, found: value && want && eq(value, want) ? 1 : 0, truth: want ? 1 : 0 });
    one("department", n!.department?.method ?? "rules", n!.department?.value, tr.department);
    one("seniority", "rules", n!.seniority?.value, tr.seniority);
    one("remote", "rules", n!.remote?.value, tr.remote === "unknown" ? null : tr.remote);
    one("budget", "rules", n!.budget?.value, tr.budget, (a, b) => {
      const d = (s: string) => (s.match(/\d+/g) ?? []).join("");
      return d(a).slice(0, 3) === d(b).slice(0, 3);
    });
    process.stderr.write(`\r${tier} posts ${i + 1}/${unique.length}`);
  }
  process.stderr.write("\n");
  // Dedupe: the duplicate records must fold into their originals, and nothing else may.
  const deduped = dedupePosts(posts);
  const dupPairs = posts.filter((p) => p.duplicateOf).length;
  const merged = posts.length - deduped.length;
  const rows: { half: string; tier: string; method: string; field: string; precision: number | null; recall: number | null; values: number }[] = [];
  for (const [k, s] of acc) {
    const [half, method, field] = k.split("|");
    rows.push({ half: half!, tier, method: method!, field: field!, precision: pct(s.tp, s.tp + s.fp), recall: pct(s.found, s.truth), values: s.tp + s.fp });
  }
  const avg = Math.round(ms.reduce((a, b) => a + b, 0) / ms.length);
  return { rows, msPerPost: avg, dedupe: { records: posts.length, duplicates: dupPairs, merged } };
}

/** The shipped recipe (PROFILE_GATE, Qwen for the summary alone): time per company end to end, and what is shown. */
async function shipped(models: TextModels | null) {
  const sites = loadSites();
  const ms: number[] = [];
  const shown: Record<string, number> = {};
  const summaries: { slug: string; summary: string; method: string }[] = [];
  for (const s of sites) {
    const t0 = performance.now();
    const p = await buildCompanyProfile({ url: s.pages[0]!.url, pages: s.pages }, { models, gate: PROFILE_GATE });
    ms.push(performance.now() - t0);
    for (const k of Object.keys(p.fields)) shown[k] = (shown[k] ?? 0) + 1;
    if (p.fields.summary) summaries.push({ slug: s.slug, summary: p.fields.summary.items[0]!.value, method: p.fields.summary.method });
    process.stderr.write(`\rshipped ${summaries.length}/${sites.length}`);
  }
  const sorted = [...ms].sort((a, b) => a - b);
  return { avgMs: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length), p50Ms: Math.round(sorted[Math.floor(ms.length / 2)]!), p95Ms: Math.round(sorted[Math.floor(ms.length * 0.95)]!), shown, summaries };
}

async function main() {
  const results: Record<string, unknown> = {};
  for (const tier of TIERS) {
    let cli: CliModels | null = null;
    if (tier !== "rules") cli = cliModels(BIN, MODELS, tier as ModelTier);
    const models: TextModels | null = cli
      ? Object.assign(cli, { tier, versions: { embed: "e5-small", entities: "gliner-multi", llm: tier === "24gb" ? "qwen3-4b" : tier === "16gb" ? "qwen3-1.7b" : null } })
      : null;
    try {
      results[tier] = ONLY === "shipped" ? { shipped: await shipped(models), peakMb: cli ? Math.round(Number((await cli.status()).peakMemory ?? 0) / 1024 / 1024) : null } : {
        ...(ONLY !== "needs" ? { profiles: await profiles(models, tier, cli) } : {}),
        ...(ONLY !== "profiles" ? { needs: await needs(models, tier) } : {}),
      };
    } finally {
      cli?.close();
    }
  }
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  process.stdout.write(`${OUT}\n`);
}

void main();
