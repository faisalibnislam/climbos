// The quality gate for topic groups, similar companies and look-alikes
// (docs/mac-architecture-plan.md stage 2c item 12). Separate from evaluate.ts.
//
// Uses the same ~200 real companies (companies/<slug>/: saved pages, and the
// industry written down by hand in truth.json). Each company's text is what
// climbOS stores after enrichment: its site text (title, description, about
// page) and e5's top industries. Measures, per half (even: tuning, odd:
// held out):
//   - group purity against the hand-written industry and its broad sector
//     (the ten intent industries), how many companies are grouped, and
//     pair precision and recall;
//   - similar-company precision at 5 (does a company's nearest neighbour share
//     its industry?), English and other languages apart;
//   - look-alikes: two to three "customers" per industry, every other company
//     scored; points for same-industry companies against the rest;
//   - links from groups to the intent industries;
//   - with --qwen, Qwen's group names kept by the terms check.
//
//   node packages/leads/quality/run-topics.mjs [--qwen 16gb] [--models <folder>] [--bin <climbos-models>]

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { extractPage } from "../src/extract";
import { INDUSTRIES } from "../src/clean/industries";
import { IndustryClassifier, industryQuery, joinedText, pageText } from "../src/models";
import type { Topic, TopicKind } from "../src/intel/topics";
import { topicPassage } from "../src/intel/topics";
import {
  centre,
  centreBy,
  centroidOf,
  describeGroups,
  nearestGroup,
  centreMeans,
  checkGroupLabel,
  textLanguage,
  withoutName,
  companyTopicText,
  groupCompanies,
  knnExact,
  linkGroupToTopic,
  LOOKALIKE,
  lookalikes,
  quantize,
  similarTo,
  topicQuery,
  topicTokens,
  type GroupingOptions,
} from "../src/topics";
import { siteTopicText } from "../src/topics/site-text";
import { cliModels } from "./cli-models";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = resolve(HERE, "../../..");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const MODELS = arg("models", join(homedir(), ".climbos-worktrees/stage2b-models/models"));
const BIN = arg("bin", join(REPO, "apps/mac/src-tauri/target/release/climbos-models"));
const OUT = arg("out", join(HERE, "results-topics.json"));
const QWEN = arg("qwen", "");

type Truth = { name: string; domain: string; country: string; industry: string };
type Page = { url: string; finalUrl: string; file: string; kind: string; html: string };
type Company = { slug: string; truth: Truth; pages: Page[]; fine: string; sector: string; lang: string };

/** The broad sector (one of the ten intent industries, or "other") of a standard industry's group. */
const SECTOR: Record<string, string> = {
  Technology: "technology-industry",
  Retail: "retail",
  Wholesale: "retail",
  "Professional Services": "professional-services",
  Health: "healthcare",
  Finance: "finance",
  Transportation: "logistics",
  Construction: "construction",
  "Real Estate": "construction",
  Hospitality: "hospitality",
  Education: "education",
  Manufacturing: "manufacturing",
  Consumer: "manufacturing",
};
const groupOf = new Map(INDUSTRIES.map((i) => [i.name, i.group]));

function load(): Company[] {
  const root = join(HERE, "companies");
  return readdirSync(root)
    .sort()
    .map((slug) => {
      const truth = JSON.parse(readFileSync(join(root, slug, "truth.json"), "utf8")) as Truth;
      const index = JSON.parse(readFileSync(join(root, slug, "pages.json"), "utf8")) as Omit<Page, "html">[];
      const pages = index.map((p) => ({ ...p, html: gunzipSync(readFileSync(join(root, slug, "pages", p.file))).toString("utf8") }));
      const group = groupOf.get(truth.industry) ?? "?";
      return { slug, truth, pages, fine: truth.industry, sector: SECTOR[group] ?? "other", lang: "" };
    });
}

/** The intent topics as the migrations seed them (built in, workspace null). */
function seededTopics(): Topic[] {
  const sql = readFileSync(join(REPO, "supabase/migrations/20261202100000_intelligence.sql"), "utf8");
  const out: Topic[] = [];
  const row = /\('([a-z0-9-]+)', (null|'[a-z0-9-]+'), '(category|industry|competitor|product|service|problem)', '((?:[^']|'')+)', (?:null|'(?:[^']|'')*'), array\[([^\]]*)\]\)/g;
  for (const m of sql.matchAll(row)) {
    const keywords = [...m[5]!.matchAll(/'((?:[^']|'')+)'/g)].map((k) => k[1]!.replace(/''/g, "'"));
    out.push({ id: m[1]!, parentId: m[2] === "null" ? null : m[2]!.slice(1, -1), kind: m[3] as TopicKind, slug: m[1]!, name: m[4]!.replace(/''/g, "'"), keywords, workspaceId: null });
  }
  return out;
}

const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : 0;
};
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]! : 0;
};

type Vectors = { data: Int8Array; dims: number };
const subset = (v: Vectors, rows: number[]): Vectors => {
  const data = new Int8Array(rows.length * v.dims);
  rows.forEach((r, i) => data.set(v.data.subarray(r * v.dims, (r + 1) * v.dims), i * v.dims));
  return { data, dims: v.dims };
};

/** Group purity, coverage and pair precision and recall for one half and one setting. */
function groupScores(cs: Company[], rows: number[], v: Vectors, tokens: string[][], opts: GroupingOptions) {
  const sub = subset(v, rows);
  const knn = knnExact(sub.data, sub.dims, 15);
  const res = groupCompanies(sub.data, sub.dims, knn, rows.map((r) => tokens[r]!), opts);
  const out: Record<string, number> = { groups: res.groups.length };
  const grouped = rows.filter((_, i) => res.labels[i]! >= 0).length;
  out.grouped = pct(grouped, rows.length);
  for (const key of ["fine", "sector"] as const) {
    let agree = 0;
    for (const g of res.groups) {
      const counts = new Map<string, number>();
      for (const m of g.members) counts.set(cs[rows[m]!]![key], (counts.get(cs[rows[m]!]![key]) ?? 0) + 1);
      agree += Math.max(...counts.values());
    }
    out[`${key}Purity`] = pct(agree, grouped);
    // Pairs: of the pairs grouped together, how many share the label; of the grouped pairs sharing it, how many are together.
    let together = 0;
    let togetherSame = 0;
    let same = 0;
    for (let a = 0; a < rows.length; a++) {
      if (res.labels[a]! < 0) continue;
      for (let b = a + 1; b < rows.length; b++) {
        if (res.labels[b]! < 0) continue;
        const s = cs[rows[a]!]![key] === cs[rows[b]!]![key];
        const t = res.labels[a] === res.labels[b];
        if (t) together++;
        if (s) same++;
        if (s && t) togetherSame++;
      }
    }
    out[`${key}PairPrecision`] = pct(togetherSame, together);
    out[`${key}PairRecall`] = pct(togetherSame, same);
  }
  return { scores: out, res };
}

async function main() {
  const companies = load();
  const models = cliModels(BIN, MODELS, "8gb");
  if (!models.has.embed) throw new Error(`No e5 model under ${MODELS}.`);
  const t0 = performance.now();
  const industries = new IndustryClassifier(models);
  // Recipes: the site text with the name left in, without it, with e5's industries added; and e5's passage prefix.
  const recipes: Record<string, string[]> = { "site, name kept": [], "site, name kept, centred": [], "site, name kept, centred by language": [], "site, name out, centred by language": [], "site+industries, centred by language": [], "site, passage prefix": [] };
  for (const c of companies) {
    const home = c.pages.find((p) => p.kind === "home") ?? c.pages[0]!;
    const facts = extractPage(home.html, home.finalUrl, null);
    const about = c.pages.find((p) => p.kind === "about") ?? home;
    const pages = [home, ...c.pages.filter((p) => p !== home && p.kind === "about")].map((p) => ({ url: p.finalUrl, html: p.html }));
    const siteText = siteTopicText({ title: facts.title, description: facts.description, pages });
    const guessed = await industries.top(industryQuery({ title: facts.title, description: facts.description, text: joinedText(pageText(about.html), 1500) }), 2);
    c.lang = textLanguage(siteText ?? "") === "en" ? "en" : "other";
    const kept = companyTopicText({ siteText }) ?? "";
    recipes["site, name kept"]!.push(kept);
    recipes["site, name kept, centred"]!.push(kept);
    recipes["site, name kept, centred by language"]!.push(kept);
    recipes["site, name out, centred by language"]!.push(withoutName(kept, c.truth.name));
    recipes["site, passage prefix"]!.push(kept);
    recipes["site+industries, centred by language"]!.push(companyTopicText({ industries: guessed.map((g) => g.name), siteText }) ?? "");
  }
  const prepMs = performance.now() - t0;
  const report: Record<string, unknown> = { at: new Date().toISOString(), companies: companies.length };
  const langs = new Map<string, number>();
  for (const c of companies) langs.set(c.lang, (langs.get(c.lang) ?? 0) + 1);
  report.languages = Object.fromEntries(langs);
  report.sectors = Object.fromEntries([...new Set(companies.map((c) => c.sector))].map((s) => [s, companies.filter((c) => c.sector === s).length]));

  const even = companies.map((_, i) => i).filter((i) => i % 2 === 0);
  const odd = companies.map((_, i) => i).filter((i) => i % 2 === 1);
  const all = companies.map((_, i) => i);
  const recipeRows: Record<string, unknown>[] = [];
  let chosen: { recipe: string; v: Vectors; tokens: string[][]; texts: string[] } | null = null;
  let bestP5 = -1;
  const embedMs: Record<string, number> = {};
  const rawVectors = new Map<string, Vectors>();
  for (const [recipe, texts] of Object.entries(recipes)) {
    const usable = texts.map((t) => Boolean(t));
    const t1 = performance.now();
    const vecs = await models.embed(texts.map((t) => (recipe.includes("passage") ? `passage: ${t || "-"}` : topicQuery(t || "-"))));
    embedMs[recipe] = Math.round(performance.now() - t1);
    const dims = vecs[0]!.length;
    let data = new Int8Array(vecs.length * dims);
    vecs.forEach((x, i) => data.set(quantize(x), i * dims));
    rawVectors.set(recipe, { data, dims });
    const langs = texts.map((t) => textLanguage(t));
    if (recipe.includes("centred by language")) data = centreBy(data, dims, langs, centreMeans(data, dims, langs));
    else if (recipe.includes("centred")) data = centre(data, dims).data;
    const v = { data, dims };
    const tokens = texts.map(topicTokens);
    // Similar-company precision at 5 among companies with text, by language.
    const ids = companies.map((c) => c.slug);
    const set = { ids, data, dims };
    const p5 = { all: [0, 0], en: [0, 0], other: [0, 0], fineAll: [0, 0] };
    const bySector = new Map<string, [number, number]>();
    for (let i = 0; i < companies.length; i++) {
      if (!usable[i]) continue;
      const c = companies[i]!;
      const peers = companies.filter((x, j) => j !== i && usable[j] && x.sector === c.sector).length;
      if (!peers) continue;
      const hits = similarTo(set, [c.slug], 5, { filter: (id) => usable[ids.indexOf(id)]! });
      const sameSector = hits.filter((h) => companies[ids.indexOf(h.id)]!.sector === c.sector).length;
      const sameFine = hits.filter((h) => companies[ids.indexOf(h.id)]!.fine === c.fine).length;
      const bucket = c.lang === "en" ? p5.en : p5.other;
      p5.all[0]! += sameSector;
      p5.all[1]! += hits.length;
      bucket[0]! += sameSector;
      bucket[1]! += hits.length;
      p5.fineAll[0]! += sameFine;
      p5.fineAll[1]! += hits.length;
      // Per sector: precision at min(5, peers), so a sector with 3 other companies can still reach 100%.
      const kk = Math.min(5, peers);
      const top = hits.slice(0, kk).filter((h) => companies[ids.indexOf(h.id)]!.sector === c.sector).length;
      const sec = bySector.get(c.sector) ?? [0, 0];
      bySector.set(c.sector, [sec[0] + top, sec[1] + kk]);
    }
    const row = {
      recipe,
      withText: usable.filter(Boolean).length,
      sectorP5: pct(p5.all[0]!, p5.all[1]!),
      sectorP5English: pct(p5.en[0]!, p5.en[1]!),
      sectorP5Other: pct(p5.other[0]!, p5.other[1]!),
      industryP5: pct(p5.fineAll[0]!, p5.fineAll[1]!),
      sectorP5BySector: Object.fromEntries([...bySector].sort().map(([k, [a, b]]) => [k, { p5: pct(a, b), companies: companies.filter((x) => x.sector === k).length }])),
    };
    recipeRows.push(row);
    if (row.sectorP5 > bestP5) (bestP5 = row.sectorP5), (chosen = { recipe, v, tokens, texts });
  }
  report.recipes = recipeRows;
  report.chosenRecipe = chosen!.recipe;
  const { v, tokens, texts } = chosen!;
  const withText = (rows: number[]) => rows.filter((r) => texts[r]);

  // Tune the grouping on the even half, report it on the odd half and on all.
  const grid: GroupingOptions[] = [];
  const thresholds = chosen!.recipe.includes("centred") ? [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5] : [0.8, 0.81, 0.82, 0.83, 0.84, 0.85, 0.86, 0.87, 0.88, 0.89, 0.9];
  for (const threshold of thresholds)
    for (const minClusterSize of [3, 4, 5]) grid.push({ method: "average", threshold, minClusterSize });
  for (const selection of ["eom", "leaf"] as const)
    for (const minClusterSize of [3, 4, 5])
      for (const minSamples of [2, 3, 5])
        for (const minStrength of [0, 0.2, 0.35, 0.5]) grid.push({ method: "hdbscan", selection, minClusterSize, minSamples, minStrength });
  const tuning = grid.map((opts) => ({ opts, ...groupScores(companies, withText(even), v, tokens, opts).scores }));
  // Best: sector purity x share grouped (a setting that groups 10% at 100% purity isn't useful), ties to more groups.
  const value = (s: Record<string, number>) => (s.sectorPurity! / 100) * Math.sqrt(s.grouped! / 100) * (s.sectorPairRecall! > 0 ? 1 : 0);
  tuning.sort((a, b) => value(b as never) - value(a as never));
  const best = tuning[0]!.opts;
  report.tuningTop = tuning.slice(0, 8);
  report.tuningBestHdbscan = tuning.find((t) => t.opts.method === "hdbscan");
  report.tuningAverage = tuning.filter((t) => t.opts.method === "average" && t.opts.minClusterSize === best.minClusterSize).sort((a, b) => a.opts.threshold! - b.opts.threshold!);
  report.chosen = best;
  const held = groupScores(companies, withText(odd), v, tokens, best);
  const whole = groupScores(companies, withText(all), v, tokens, best);
  report.groupsHeldOut = held.scores;
  report.groupsAll = whole.scores;
  // Between rebuilds new companies join the nearest group within its radius: group the even half, place the odd half.
  {
    const evenRows = withText(even);
    const ev = subset(v, evenRows);
    const base = groupScores(companies, evenRows, v, tokens, best).res;
    const majority = base.groups.map((g) => {
      const counts = new Map<string, number>();
      for (const m of g.members) counts.set(companies[evenRows[m]!]!.sector, (counts.get(companies[evenRows[m]!]!.sector) ?? 0) + 1);
      return [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    });
    const rows: Record<string, unknown>[] = [];
    for (const th of [best.threshold! * 2, best.threshold! * 1.5, best.threshold!, best.threshold! * 0.75]) {
      const shapes = describeGroups(ev.data, ev.dims, base.labels, base.groups.length, th).groups;
      let placed = 0;
      let right = 0;
      const oddRows = withText(odd);
      for (const r of oddRows) {
        const near = nearestGroup(v.data.subarray(r * v.dims, (r + 1) * v.dims), shapes);
        if (!near) continue;
        placed++;
        if (majority[near.group] === companies[r]!.sector) right++;
      }
      rows.push({ joinAt: Math.round(th * 1000) / 1000, placedPct: pct(placed, oddRows.length), sectorRightPct: pct(right, placed) });
    }
    report.assignNew = rows;
  }
  report.groupExamples = whole.res.groups.map((g) => ({
    label: g.label,
    terms: g.terms,
    size: g.members.length,
    radius: g.radius,
    industries: [...new Set(g.members.map((m) => companies[withText(all)[m]!]!.fine))].slice(0, 6),
    examples: g.typical.slice(0, 3).map((m) => companies[withText(all)[m]!]!.truth.name),
  }));

  // Links from groups to the ten intent industries (rules on terms, then e5 on the centroid).
  const topics = seededTopics();
  const usableTopics = topics.filter((t) => ["industry", "service", "product"].includes(t.kind));
  const topicVecs = await models.embed(usableTopics.map(topicPassage));
  const topicVectors = usableTopics.map((t, i) => ({ id: t.id, vector: topicVecs[i]! }));
  const byId = new Map(topics.map((t) => [t.id, t]));
  const industryOf = (id: string): string | null => {
    let t = byId.get(id);
    while (t && t.kind !== "industry") t = t.parentId ? byId.get(t.parentId) : undefined;
    return t?.slug ?? null;
  };
  const raw = subset(rawVectors.get(chosen!.recipe)!, withText(all));
  const sweep: Record<string, unknown>[] = [];
  for (const min of [0.8, 0.82, 0.84, 0.86, 1.01]) {
    let linked = 0;
    let judged = 0;
    let right = 0;
    for (const g of whole.res.groups) {
      const link = linkGroupToTopic(g.terms, Array.from(centroidOf(raw.data, raw.dims, g.members), (x) => x / 127), topics, topicVectors, { min, margin: 0.01 });
      if (!link) continue;
      linked++;
      const ind = industryOf(link.topicId);
      if (!ind) continue;
      judged++;
      const counts = new Map<string, number>();
      for (const m of g.members) counts.set(companies[withText(all)[m]!]!.sector, (counts.get(companies[withText(all)[m]!]!.sector) ?? 0) + 1);
      if ([...counts].sort((a, b) => b[1] - a[1])[0]![0] === ind) right++;
    }
    sweep.push({ e5Min: min > 1 ? "rules only" : min, linkedPct: pct(linked, whole.res.groups.length), rightPct: pct(right, judged), judged });
  }
  report.topicLinkSweep = sweep;
  const links = { linked: 0, right: 0, rules: 0, e5: 0, total: whole.res.groups.length, details: [] as unknown[] };
  for (const g of whole.res.groups) {
    const centroid = Array.from(centroidOf(raw.data, raw.dims, g.members), (x) => x / 127);
    const link = linkGroupToTopic(g.terms, centroid, topics, topicVectors);
    const counts = new Map<string, number>();
    for (const m of g.members) counts.set(companies[withText(all)[m]!]!.sector, (counts.get(companies[withText(all)[m]!]!.sector) ?? 0) + 1);
    const majority = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    if (!link) continue;
    links.linked++;
    links[link.by]++;
    const ind = industryOf(link.topicId);
    if (ind === majority || !ind) links.right++;
    links.details.push({ label: g.label, topic: byId.get(link.topicId)?.name, by: link.by, score: link.score, majority });
  }
  report.topicLinks = { ...links, linkedPct: pct(links.linked, links.total), rightPct: pct(links.right, links.linked) };

  // Look-alikes: per industry with 4+ companies, the first 2 (even) or 3 are customers; every other company is scored.
  const ids = companies.map((c) => c.slug);
  const set = { ids, ...v };
  const posEven: number[] = [];
  const negEven: number[] = [];
  const posOdd: number[] = [];
  const negOdd: number[] = [];
  const precision: number[] = [];
  const byFine = new Map<string, number[]>();
  companies.forEach((c, i) => texts[i] && byFine.set(c.fine, [...(byFine.get(c.fine) ?? []), i]));
  let n = 0;
  for (const [, members] of byFine) {
    if (members.length < 4) continue;
    const seeds = members.slice(0, members.length >= 8 ? 3 : 2);
    const rest = members.filter((m) => !seeds.includes(m));
    const scores = lookalikes(set, seeds.map((s) => ids[s]!));
    const pos = n % 2 === 0 ? posEven : posOdd;
    const neg = n % 2 === 0 ? negEven : negOdd;
    n++;
    const ranked = companies
      .map((_, i) => i)
      .filter((i) => texts[i] && !seeds.includes(i))
      .map((i) => ({ i, s: scores.get(ids[i]!)!.score }))
      .sort((a, b) => b.s - a.s);
    for (const { i, s } of ranked) (rest.includes(i) ? pos : neg).push(s);
    precision.push(ranked.slice(0, rest.length).filter((r) => rest.includes(r.i)).length / rest.length);
  }
  // Thresholds from the even industries: weak = 95th percentile of unrelated companies, strong = median of the right ones.
  const weak = Math.round(quantile(negEven, 0.95) * 100) / 100;
  const strong = Math.max(weak + 0.02, Math.round(median(posEven) * 100) / 100);
  const pointsAt = (s: number) => (s >= strong ? LOOKALIKE.points : s <= weak ? 0 : Math.round(((s - weak) / (strong - weak)) * LOOKALIKE.points));
  const meanPts = (xs: number[]) => Math.round((xs.reduce((a, s) => a + pointsAt(s), 0) / Math.max(1, xs.length)) * 10) / 10;
  report.lookalikes = {
    industries: n,
    suggested: { weak, strong },
    inUse: { weak: LOOKALIKE.weak, strong: LOOKALIKE.strong },
    heldOut: {
      sameIndustryMeanPoints: meanPts(posOdd),
      othersMeanPoints: meanPts(negOdd),
      sameIndustryWithPoints: pct(posOdd.filter((s) => s > weak).length, posOdd.length),
      othersWithPoints: pct(negOdd.filter((s) => s > weak).length, negOdd.length),
    },
    rankingPrecision: pct(precision.reduce((a, b) => a + b, 0), precision.length),
  };

  // Qwen's names for the groups, kept only when they match the terms.
  if (QWEN) {
    const qwen = cliModels(BIN, MODELS, QWEN as "16gb" | "24gb");
    if (qwen.has.llm) {
      const named: unknown[] = [];
      let kept = 0;
      const t2 = performance.now();
      for (const g of whole.res.groups) {
        const examples = g.typical.slice(0, 5).map((m) => texts[withText(all)[m]!]!.slice(0, 200));
        const { groupLabelPrompt, GROUP_LABEL_SCHEMA } = await import("../src/topics/label");
        const out = await qwen.generateJson<{ label?: string }>(groupLabelPrompt(g.terms, examples), GROUP_LABEL_SCHEMA, { maxTokens: 40 });
        const ok = checkGroupLabel(out?.label, g.terms);
        if (ok) kept++;
        named.push({ terms: g.label, qwen: out?.label ?? null, kept: Boolean(ok) });
      }
      report.qwenLabels = { tier: QWEN, kept, total: whole.res.groups.length, keptPct: pct(kept, whole.res.groups.length), msPerGroup: Math.round((performance.now() - t2) / Math.max(1, whole.res.groups.length)), named };
    }
    qwen.close();
  }
  report.ms = { textsAndIndustries: Math.round(prepMs), embed: embedMs };
  models.close();
  writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);
  const show = { recipes: report.recipes, chosen: report.chosen, groupsHeldOut: report.groupsHeldOut, groupsAll: report.groupsAll, topicLinks: { ...links, details: undefined }, lookalikes: report.lookalikes, qwen: report.qwenLabels ? { ...(report.qwenLabels as object), named: undefined } : null };
  console.log(JSON.stringify(show, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
